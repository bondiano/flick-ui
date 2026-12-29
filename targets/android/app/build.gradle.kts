plugins {
    id("com.android.application") version "8.10.1"
    id("org.jetbrains.kotlin.android") version "2.1.21"
    id("org.jetbrains.kotlin.plugin.compose") version "2.1.21"
}

val staged = rootProject.file("../../.flick/native/android/apps")
val screen = rootProject.file(
    providers.environmentVariable("FLICK_ANDROID_SCREEN_DIR").getOrElse("../../.flick/native/current/android")
)
android {
    namespace = "dev.flick.ui"
    compileSdk = 35
    buildToolsVersion = "35.0.0"
    ndkVersion = "27.3.13750724"

    defaultConfig {
        applicationId = "dev.flick.ui"
        minSdk = 24
        System.getenv("FLICK_ANDROID_ABI")?.let { ndk.abiFilters += it }
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    flavorDimensions += "model"
    productFlavors {
        create("prototype") {
            dimension = "model"
            applicationIdSuffix = ".prototype"
        }
        create("generatedFake") {
            dimension = "model"
            applicationIdSuffix = ".fake"
        }
        create("nativeCore") { dimension = "model" }
    }
    sourceSets {
        getByName("main") { java.srcDir("../common") }
        getByName("prototype") { java.srcDir("../fake") }
        getByName("generatedFake") { java.srcDirs("../fake", screen) }
        getByName("nativeCore") {
            java.srcDirs("../nativecore", screen)
            jniLibs.srcDir(staged.resolve("libs"))
            assets.srcDir(staged.resolve("assets"))
        }
    }
    packaging { jniLibs.keepDebugSymbols += "**/libflick_ui_jni.so" }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.foundation:foundation:1.8.2")
    implementation("androidx.compose.material3:material3:1.3.2")
}
