plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}
android {
    namespace = "com.retailpos.owner"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.retailpos.owner"
        minSdk = 24
        targetSdk = 35
        versionCode = (System.getenv("APP_VERSION_CODE") ?: "1").toIntOrNull() ?: 1
        versionName = (System.getenv("APP_VERSION_NAME") ?: "1.0.2").ifBlank { "1.0.2" }
        val webClientId = (System.getenv("GOOGLE_CLIENT_ID") ?: "").trim()
        if (!file("google-services.json").exists()) {
            resValue("string", "default_web_client_id", webClientId)
        }
    }
    val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
    val ksFile = if (!ksPath.isNullOrBlank()) file(ksPath) else null
    if (ksFile != null && ksFile.exists()) {
        signingConfigs {
            create("release") {
                storeFile = ksFile
                storePassword = System.getenv("ANDROID_KEYSTORE_PASS") ?: ""
                keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: ""
                keyPassword = System.getenv("ANDROID_KEY_PASS") ?: ""
            }
        }
    }
    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
            if (ksFile != null && ksFile.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.android.gms:play-services-auth:21.3.0")
}
