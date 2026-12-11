import java.util.Properties

// 正式签名：用与现役应用同一套密钥（~/.hghubx，不在仓库里）。没有密钥时退回调试签名。
val hgKeyDir = File(System.getProperty("user.home"), ".hghubx")
val hgKeyProps = Properties().apply {
    val f = File(hgKeyDir, "keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "com.hghubx.app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // 与现役 Tauri 版同一个包名 + 同一套签名：能直接覆盖安装，登录状态由 legacyState 迁移
        applicationId = "com.hghubx.app"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (hgKeyProps.isNotEmpty()) {
            create("hg") {
                storeFile = File(hgKeyDir, "release.keystore")
                storePassword = hgKeyProps.getProperty("storePassword")
                keyAlias = hgKeyProps.getProperty("keyAlias")
                keyPassword = hgKeyProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("hg") ?: signingConfigs.getByName("debug")
        }
    }
}

// 只打 arm64 时（发版脚本用 --target-platform android-arm64），把插件自带的其他架构小库也去掉。
// 要是留着，支持这些架构的设备会按它们来装，却找不到对应的 libflutter.so，一打开就闪退（1.4.0 的问题）
if (project.findProperty("target-platform") == "android-arm64") {
    android.packaging.jniLibs.excludes += listOf("lib/armeabi-v7a/**", "lib/x86_64/**", "lib/x86/**")
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
}
