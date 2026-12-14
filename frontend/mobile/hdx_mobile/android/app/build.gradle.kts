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
}

android {
    namespace = "com.homedx.app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_11.toString()
    }

    // CubeBridge gates PHI-bearing logcat output on BuildConfig.BUILD_TYPE ==
    // "debug" (not BuildConfig.DEBUG, which is also true in Flutter profile
    // builds because the Flutter Gradle plugin creates profile with
    // initWith(debug)). AGP 8 no longer generates BuildConfig by default.
    buildFeatures {
        buildConfig = true
    }

    // Cube SDK config blobs must be readable via AssetManager.open(); keep them uncompressed.
    androidResources {
        noCompress += listOf("bin", "dat", "config", "cfg")
    }

    defaultConfig {
        applicationId = "com.homedx.app"
        minSdk = maxOf(flutter.minSdkVersion, 26)
        // Cube SDK's FTDI driver uses registerReceiver() without RECEIVER_EXPORTED flag,
        // which crashes on targetSdk 34+. Pin to 33 until the vendor updates the SDK.
        targetSdk = 33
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
