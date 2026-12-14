plugins {
    id("com.android.application")
    id("kotlin-android")
    id("dev.flutter.flutter-gradle-plugin")
}

dependencies {
    implementation(fileTree(mapOf("dir" to "libs", "include" to listOf("*.aar", "*.jar"))))

    // Lifecycle (required by CubeViewModel)
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-livedata-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-common-java8:2.8.7")

    // Room runtime (CubeLib AAR includes compiled Room schemas)
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")

    // BLESSED BLE library (required by CubeLib)
    implementation("com.github.weliem:blessed-android-coroutines:0.5.0")

    // Material Components: Stripe PaymentSheet needs a Theme.MaterialComponents/AppCompat host theme.
    // Pinned explicitly; keep consistent with stripe_android (material:1.6.0).
    implementation("com.google.android.material:material:1.6.0")

    // Coroutines
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    // Plain JVM unit tests (src/test): ReceiverExportPolicyTest
    testImplementation("junit:junit:4.13.2")
}

android {
    namespace = "com.homedx.app"
    compileSdk = maxOf(flutter.compileSdkVersion, 36)
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_11.toString()
    }

    // Cube SDK config blobs must be readable via AssetManager.open(); keep them uncompressed.
    androidResources {
        noCompress += listOf("bin", "dat", "config", "cfg")
    }

    defaultConfig {
        applicationId = "com.homedx.app"
        minSdk = maxOf(flutter.minSdkVersion, 26)
        // Google Play: new apps and app updates must target API 36 since 2026-08-31.
        // The Cube SDK's FTDI D2xx driver calls registerReceiver() without an export flag,
        // which throws on targetSdk 34+; HdxApplication adds RECEIVER_NOT_EXPORTED for it
        // (see ReceiverExportPolicy). Hardware-test with a Cube before raising this further.
        targetSdk = 36
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("debug")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}

flutter {
    source = "../.."
}
