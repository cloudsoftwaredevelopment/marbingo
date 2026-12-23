import java.util.Properties

plugins { id("com.android.application") }

// Mamarbz (the Office app): opens the back office (https://mamarbz.com) full screen as a Trusted Web Activity.
// The Play upload key and its password live outside the repo. Without this file the bundle is left unsigned.
val signingFile = file(System.getenv("OFFICE_SIGNING_PROPS") ?: "/home/marbbuild/keystores/marbingo-office-upload.properties")

android {
    namespace = "ph.marbingo.office"
    compileSdk = 36

    defaultConfig {
        applicationId = "ph.marbingo.office" // permanent once uploaded to Google Play
        minSdk = 26
        targetSdk = 36
        versionCode = 3 // raise for every Play upload
        versionName = "1.0.2"
    }

    val upload = if (signingFile.canRead()) {
        val p = Properties().apply { signingFile.inputStream().use { load(it) } }
        signingConfigs.create("upload") {
            storeFile = file(p.getProperty("storeFile"))
            storePassword = p.getProperty("storePassword")
            keyAlias = p.getProperty("keyAlias")
            keyPassword = p.getProperty("keyPassword")
        }
    } else null

    buildTypes {
        release {
            isMinifyEnabled = false // tiny app; keeps the build simple to reason about without a test device
            signingConfig = upload
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
