# 应用内更新插件由 Rust 通过 JNI 按类名加载、参数类由反射解析，R8 不能改名或裁掉
-keepattributes *Annotation*,Signature
-keep class com.hghubx.app.UpdaterPlugin { *; }
-keep class com.hghubx.app.InstallArgs { *; }
