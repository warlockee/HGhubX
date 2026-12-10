package com.hghubx.app

import android.app.Activity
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
}
