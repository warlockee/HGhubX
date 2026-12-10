package com.hghubx.app

import android.os.Build
import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Java / Kotlin 层未捕获的异常：先把堆栈写进 files/java-crash.txt（下次打开时随崩溃报告上传），再交给系统原来的处理
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    val crashFile = java.io.File(filesDir, "java-crash.txt")
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        val sw = java.io.StringWriter()
        error.printStackTrace(java.io.PrintWriter(sw))
        crashFile.writeText("time=" + System.currentTimeMillis() + " thread=" + thread.name + "\n" + sw.toString().take(30000))
      } catch (_: Throwable) { }
      previous?.uncaughtException(thread, error)
    }
    super.onCreate(savedInstanceState)
    // 内容画到系统栏下面（edge-to-edge）时，adjustResize 不会再缩放窗口：软键盘会盖住输入框下面的按钮。
    // 这里监听键盘（IME）占用的高度，把内容整体抬起来。API 30 以下仍由 adjustResize 处理，别重复。
    if (Build.VERSION.SDK_INT >= 30) {
      val content = findViewById<View>(android.R.id.content)
      ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
        v.setPadding(0, 0, 0, ime.bottom)
        insets
      }
    }
  }
}
