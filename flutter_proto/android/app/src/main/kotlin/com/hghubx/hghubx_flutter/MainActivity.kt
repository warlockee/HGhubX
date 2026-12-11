package com.hghubx.hghubx_flutter

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

/** 应用内更新的原生部分：报版本号、交给系统安装器。下载和校验在 Dart 里做（lib/update.dart）。 */
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(engine: FlutterEngine) {
        super.configureFlutterEngine(engine)
        MethodChannel(engine.dartExecutor.binaryMessenger, "hghubx/update").setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "getInfo" -> {
                        val pi = packageManager.getPackageInfo(packageName, 0)
                        @Suppress("DEPRECATION")
                        val code = if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong()
                        val dir = File(cacheDir, "updates").apply { mkdirs() }
                        result.success(mapOf(
                            "versionCode" to code,
                            "versionName" to (pi.versionName ?: ""),
                            "dir" to dir.absolutePath,
                            "canInstall" to (Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls()),
                        ))
                    }
                    "install" -> {
                        // 只装我们自己下载到 cache/updates 里的 apk
                        val dir = File(cacheDir, "updates").canonicalFile
                        val f = File(call.argument<String>("path")!!).canonicalFile
                        if (f.parentFile != dir || !f.name.endsWith(".apk") || !f.exists()) {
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
                    else -> result.notImplemented()
                }
            } catch (e: Exception) {
                result.error("native", e.toString(), null)
            }
        }
    }
}
