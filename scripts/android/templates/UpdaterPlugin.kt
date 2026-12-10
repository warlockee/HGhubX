package com.hghubx.app

import android.app.Activity
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.webkit.WebView
import app.tauri.plugin.JSArray
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import android.util.Log
import java.io.File

@InvokeArg
class InstallArgs {
    lateinit var path: String
}

@InvokeArg
class AckArgs {
    var newest: Long = 0
}

/**
 * 应用内更新的原生一半（Rust 侧见 src-tauri/src/updater.rs）：
 * 读当前 versionCode、查「安装未知应用」授权、打开授权设置页、用 FileProvider 调起系统安装器。
 * 下载与校验都在 Rust 里做；这里只碰系统 API。
 */
@TauriPlugin
class UpdaterPlugin(private val activity: Activity) : Plugin(activity) {
    private fun canInstall(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

    @Command
    fun getInfo(invoke: Invoke) {
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
        else @Suppress("DEPRECATION") info.versionCode.toLong()
        val ret = JSObject()
        ret.put("versionCode", code)
        ret.put("versionName", info.versionName ?: "")
        ret.put("canInstall", canInstall())
        invoke.resolve(ret)
    }

    @Command
    fun openInstallSettings(invoke: Invoke) {
        try {
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("settings: " + (e.message ?: "unknown"))
        }
    }

    @Command
    fun install(invoke: Invoke) {
        val args = invoke.parseArgs(InstallArgs::class.java)
        val ret = JSObject()
        try {
            val file = File(args.path).canonicalFile
            // 只装应用缓存目录（内部或外部缓存）里的 .apk，防止被指向别处
            val roots = listOfNotNull(activity.cacheDir, activity.externalCacheDir).map { it.canonicalPath + File.separator }
            if (roots.none { file.path.startsWith(it) } || !file.name.endsWith(".apk") || !file.isFile) {
                Log.e("HGUpdater", "bad path: " + file.path + " roots=" + roots.joinToString())
                invoke.reject("bad path")
                return
            }
            if (!canInstall()) {
                ret.put("status", "need_permission")
                invoke.resolve(ret)
                return
            }
            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW)
            intent.setDataAndType(uri, "application/vnd.android.package-archive")
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            ret.put("status", "started")
            invoke.resolve(ret)
        } catch (e: Exception) {
            Log.e("HGUpdater", "install failed", e)
            invoke.reject("install: " + (e.message ?: "unknown"))
        }
    }

    /* ───────── 崩溃报告（Rust 侧见 src-tauri/src/crash_report.rs） ─────────
     * 系统会记下本应用最近几次进程是怎么没的（崩溃 / 原生崩溃 / 无响应 / 内存不足被杀…），API 30+ 可读。
     * 这里把「上次上报之后」新出现的、值得看的记录交给 Rust，连同 WebView 渲染进程崩溃记录、Java 层崩溃堆栈、设备信息。 */
    private val diagPrefs get() = activity.getSharedPreferences("hghubx_diag", Context.MODE_PRIVATE)

    private fun reasonName(r: Int): String = when (r) {
        1 -> "EXIT_SELF"; 2 -> "SIGNALED"; 3 -> "LOW_MEMORY"; 4 -> "CRASH"; 5 -> "CRASH_NATIVE"; 6 -> "ANR"
        7 -> "INITIALIZATION_FAILURE"; 8 -> "PERMISSION_CHANGE"; 9 -> "EXCESSIVE_RESOURCE_USAGE"; 10 -> "USER_REQUESTED"
        11 -> "USER_STOPPED"; 12 -> "DEPENDENCY_DIED"; 13 -> "OTHER"; 14 -> "FREEZER"; 15 -> "PACKAGE_STATE_CHANGE"; 16 -> "PACKAGE_UPDATED"
        else -> "REASON_$r"
    }

    @Command
    fun exitInfo(invoke: Invoke) {
        val ret = JSObject()
        val acked = diagPrefs.getLong("acked", 0L)
        var newest = acked
        val exits = JSArray()
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                for (e in am.getHistoricalProcessExitReasons(activity.packageName, 0, 16)) {
                    if (e.timestamp <= acked) continue
                    if (e.timestamp > newest) newest = e.timestamp
                    // 前台 / 可见时没的，或者本身就是崩溃类，才值得看；后台被系统回收是正常的
                    val crashy = e.reason in setOf(4, 5, 6, 7, 12)
                    val visible = e.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
                    if (!crashy && !(visible && e.reason in setOf(2, 3, 9, 13))) continue
                    val o = JSObject()
                    o.put("ts", e.timestamp)
                    o.put("reason", e.reason)
                    o.put("reasonName", reasonName(e.reason))
                    o.put("description", e.description ?: "")
                    o.put("importance", e.importance)
                    o.put("status", e.status)
                    o.put("pssKb", e.pss)
                    o.put("rssKb", e.rss)
                    o.put("process", e.processName ?: "")
                    if (e.reason == ApplicationExitInfo.REASON_ANR) {
                        try {
                            e.traceInputStream?.use { input ->
                                val buf = ByteArray(96 * 1024)
                                val n = input.read(buf)
                                if (n > 0) o.put("trace", String(buf, 0, n))
                            }
                        } catch (_: Exception) { }
                    }
                    exits.put(o)
                }
            }
        } catch (e: Exception) {
            ret.put("exitInfoError", e.toString())
        }
        ret.put("exits", exits)
        ret.put("newest", newest)
        // WebView 渲染进程没了（RustWebViewClient.onRenderProcessGone 记的）
        val rg = activity.getSharedPreferences("hghubx_render_gone", Context.MODE_PRIVATE)
        val rgAt = rg.getLong("at", 0L)
        if (rgAt > diagPrefs.getLong("ackedRender", 0L)) {
            val o = JSObject()
            o.put("at", rgAt)
            o.put("crashed", rg.getBoolean("crashed", false))
            o.put("webview", rg.getString("webview", "") ?: "")
            o.put("count", rg.getInt("count", 0))
            ret.put("renderGone", o)
        }
        // Java / Kotlin 层未捕获异常（MainActivity 里装的处理器写的）
        val jf = File(activity.filesDir, "java-crash.txt")
        if (jf.isFile) ret.put("javaCrash", jf.readText().take(32 * 1024))
        // 设备信息
        val dev = JSObject()
        dev.put("model", Build.MANUFACTURER + " " + Build.MODEL)
        dev.put("android", Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")")
        dev.put("webview", if (Build.VERSION.SDK_INT >= 26) WebView.getCurrentWebViewPackage()?.let { it.packageName + " " + it.versionName } ?: "" else "")
        try {
            val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val mi = ActivityManager.MemoryInfo()
            am.getMemoryInfo(mi)
            dev.put("totalMemMb", mi.totalMem / 1048576)
            dev.put("availMemMb", mi.availMem / 1048576)
            dev.put("lowMemory", mi.lowMemory)
            dev.put("memoryClassMb", am.memoryClass)
            dev.put("largeMemoryClassMb", am.largeMemoryClass)
        } catch (_: Exception) { }
        ret.put("device", dev)
        invoke.resolve(ret)
    }

    /** 上报成功后调用：之后不再重复上报这些记录 */
    @Command
    fun ackExitInfo(invoke: Invoke) {
        val args = invoke.parseArgs(AckArgs::class.java)
        diagPrefs.edit()
            .putLong("acked", maxOf(args.newest, diagPrefs.getLong("acked", 0L)))
            .putLong("ackedRender", System.currentTimeMillis())
            .commit()
        File(activity.filesDir, "java-crash.txt").delete()
        invoke.resolve()
    }
}
