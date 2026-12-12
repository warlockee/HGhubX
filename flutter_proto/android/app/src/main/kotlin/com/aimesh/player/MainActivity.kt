package com.aimesh.player

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.view.OrientationEventListener
import androidx.core.content.FileProvider
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

/**
 * 原生能力，都走一个通道 "hazel/native"（Dart 侧见 lib/native.dart）：
 * - 应用内更新：报版本号、交给系统安装器（下载和校验在 Dart 里做）
 * - 崩溃上报：系统记录的退出原因（ApplicationExitInfo）+ Java 层崩溃堆栈 + 设备信息；SharedPreferences 名字沿用旧版，
 *   从 1.3.x 覆盖升级后不会把已经报过的记录再报一遍
 * - 横竖屏、震动
 */
class MainActivity : FlutterActivity() {
    private val diagPrefs get() = getSharedPreferences("hazel_diag", Context.MODE_PRIVATE)
    private var channel: MethodChannel? = null

    /**
     * 手机实际拿成横的还是竖的（界面本身锁定方向，所以要自己看传感器）。只在变化时通知 Dart，带回差，
     * 并且尊重系统的「自动旋转」开关。
     */
    private var physical = "portrait"
    private val orientationListener by lazy {
        object : OrientationEventListener(this) {
            override fun onOrientationChanged(deg: Int) {
                if (deg == ORIENTATION_UNKNOWN) return
                val autoRotate = try { Settings.System.getInt(contentResolver, Settings.System.ACCELEROMETER_ROTATION) == 1 } catch (_: Exception) { true }
                if (!autoRotate) return
                val next = when {
                    deg in 60..120 || deg in 240..300 -> "landscape"
                    deg <= 25 || deg >= 335 -> "portrait"
                    else -> physical
                }
                if (next != physical) {
                    physical = next
                    channel?.invokeMethod("physical", next)
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (orientationListener.canDetectOrientation()) orientationListener.enable()
    }

    override fun onPause() {
        orientationListener.disable()
        super.onPause()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Java / Kotlin 层未捕获的异常：先把堆栈写进 files/java-crash.txt（下次打开时随崩溃报告上传），再交给系统原来的处理
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        val crashFile = File(filesDir, "java-crash.txt")
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                val sw = java.io.StringWriter()
                error.printStackTrace(java.io.PrintWriter(sw))
                crashFile.writeText("time=" + System.currentTimeMillis() + " thread=" + thread.name + "\n" + sw.toString().take(30000))
            } catch (_: Throwable) { }
            previous?.uncaughtException(thread, error)
        }
        super.onCreate(savedInstanceState)
    }

    override fun configureFlutterEngine(engine: FlutterEngine) {
        super.configureFlutterEngine(engine)
        val ch = MethodChannel(engine.dartExecutor.binaryMessenger, "hazel/native")
        channel = ch
        ch.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "getInfo" -> {
                        val pi = packageManager.getPackageInfo(packageName, 0)
                        @Suppress("DEPRECATION")
                        val code = if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong()
                        result.success(mapOf(
                            "versionCode" to code,
                            "versionName" to (pi.versionName ?: ""),
                            "updateDir" to updateDir().absolutePath,
                            "canInstall" to (Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls()),
                            "model" to (Build.MANUFACTURER + " " + Build.MODEL),
                            "android" to (Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")"),
                        ))
                    }
                    "install" -> {
                        // 只装我们自己下载到 cache/updates 里的 apk
                        val f = File(call.argument<String>("path")!!).canonicalFile
                        if (f.parentFile != updateDir().canonicalFile || !f.name.endsWith(".apk") || !f.exists()) {
                            result.error("bad_path", "安装包路径不对", null); return@setMethodCallHandler
                        }
                        val uri = FileProvider.getUriForFile(this, "$packageName.updates", f)
                        startActivity(Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(uri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                        })
                        result.success(true)
                    }
                    "openInstallSettings" -> {
                        startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
                        result.success(true)
                    }
                    "exitInfo" -> result.success(exitInfo())
                    "ackExitInfo" -> {
                        val newest = (call.argument<Number>("newest") ?: 0).toLong()
                        diagPrefs.edit()
                            .putLong("acked", maxOf(newest, diagPrefs.getLong("acked", 0L)))
                            .putLong("ackedRender", System.currentTimeMillis())
                            .commit()
                        File(filesDir, "java-crash.txt").delete()
                        result.success(true)
                    }
                    "orientation" -> {
                        requestedOrientation = when (call.argument<String>("mode")) {
                            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                            else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                        }
                        result.success(true)
                    }
                    "vibrate" -> {
                        @Suppress("DEPRECATION")
                        val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator?
                        val ms = (call.argument<Number>("ms") ?: 20).toLong()
                        if (Build.VERSION.SDK_INT >= 26) v?.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
                        else @Suppress("DEPRECATION") v?.vibrate(ms)
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            } catch (e: Exception) {
                result.error("native", e.toString(), null)
            }
        }
    }

    private fun updateDir() = File(cacheDir, "updates").apply { mkdirs() }

    private fun reasonName(r: Int): String = when (r) {
        1 -> "EXIT_SELF"; 2 -> "SIGNALED"; 3 -> "LOW_MEMORY"; 4 -> "CRASH"; 5 -> "CRASH_NATIVE"; 6 -> "ANR"
        7 -> "INITIALIZATION_FAILURE"; 8 -> "PERMISSION_CHANGE"; 9 -> "EXCESSIVE_RESOURCE_USAGE"; 10 -> "USER_REQUESTED"
        11 -> "USER_STOPPED"; 12 -> "DEPENDENCY_DIED"; 13 -> "OTHER"; 14 -> "FREEZER"; 15 -> "PACKAGE_STATE_CHANGE"; 16 -> "PACKAGE_UPDATED"
        else -> "REASON_$r"
    }

    /** 上次上报之后新出现的、值得看的进程退出记录 + Java 崩溃堆栈 + 设备信息（字段与旧版一致，服务端不用改） */
    private fun exitInfo(): Map<String, Any?> {
        val acked = diagPrefs.getLong("acked", 0L)
        var newest = acked
        val exits = mutableListOf<Map<String, Any?>>()
        var err: String? = null
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                for (e in am.getHistoricalProcessExitReasons(packageName, 0, 16)) {
                    if (e.timestamp <= acked) continue
                    if (e.timestamp > newest) newest = e.timestamp
                    // 前台 / 可见时没的，或者本身就是崩溃类，才值得看；后台被系统回收是正常的
                    val crashy = e.reason in setOf(4, 5, 6, 7, 12)
                    val visible = e.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
                    if (!crashy && !(visible && e.reason in setOf(2, 3, 9, 13))) continue
                    val o = mutableMapOf<String, Any?>(
                        "ts" to e.timestamp, "reason" to e.reason, "reasonName" to reasonName(e.reason),
                        "description" to (e.description ?: ""), "importance" to e.importance, "status" to e.status,
                        "pssKb" to e.pss, "rssKb" to e.rss, "process" to (e.processName ?: ""),
                    )
                    if (e.reason == ApplicationExitInfo.REASON_ANR || e.reason == ApplicationExitInfo.REASON_CRASH_NATIVE) {
                        try {
                            e.traceInputStream?.use { input ->
                                val buf = ByteArray(96 * 1024)
                                val n = input.read(buf)
                                if (n > 0) o["trace"] = if (e.reason == ApplicationExitInfo.REASON_ANR) String(buf, 0, n)
                                    else android.util.Base64.encodeToString(buf, 0, n, android.util.Base64.NO_WRAP)
                            }
                        } catch (_: Exception) { }
                    }
                    exits.add(o)
                }
            }
        } catch (e: Exception) {
            err = e.toString()
        }
        val jf = File(filesDir, "java-crash.txt")
        val dev = mutableMapOf<String, Any?>(
            "model" to (Build.MANUFACTURER + " " + Build.MODEL),
            "android" to (Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")"),
            "ui" to "flutter",
        )
        try {
            val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val mi = ActivityManager.MemoryInfo()
            am.getMemoryInfo(mi)
            dev["totalMemMb"] = mi.totalMem / 1048576
            dev["availMemMb"] = mi.availMem / 1048576
            dev["lowMemory"] = mi.lowMemory
            dev["memoryClassMb"] = am.memoryClass
            dev["largeMemoryClassMb"] = am.largeMemoryClass
        } catch (_: Exception) { }
        return mapOf(
            "exits" to exits, "newest" to newest, "exitInfoError" to err,
            "javaCrash" to (if (jf.isFile) jf.readText().take(32 * 1024) else null),
            "device" to dev,
        )
    }
}
