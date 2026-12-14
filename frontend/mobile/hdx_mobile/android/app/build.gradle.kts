import java.util.Properties

plugins {
    id("com.android.application")
    id("kotlin-android")
    id("dev.flutter.flutter-gradle-plugin")
}

// google-services.json is gitignored. Without it the build (and app) still work, push is off.
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

// Release signing (see docs/RELEASE_SIGNING.md).
// android/key.properties (gitignored) supplies storeFile, storePassword, keyAlias, keyPassword.
// Without it a release build FAILS, unless HDX_CI_DEBUG_SIGN=1 is set (CI / LAN preview only,
// debug-signed, NOT store-distributable).
val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}
val hasKeyProperties = keystorePropertiesFile.exists()
// HDX_PREVIEW_DEBUG_SIGN=1 (LAN preview script only) forces debug signing even when key.properties exists,
// so a preview APK can never carry the upload key.
val forceDebugSign = System.getenv("HDX_PREVIEW_DEBUG_SIGN") == "1"
val hasReleaseKeystore = hasKeyProperties && !forceDebugSign
val allowDebugSign = System.getenv("HDX_CI_DEBUG_SIGN") == "1" || forceDebugSign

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

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                val required = listOf("storeFile", "storePassword", "keyAlias", "keyPassword")
                val missing = required.filter { keystoreProperties.getProperty(it).isNullOrBlank() }
                if (missing.isNotEmpty()) {
                    throw GradleException("android/key.properties is missing: ${missing.joinToString()}")
                }
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = when {
                hasReleaseKeystore -> signingConfigs.getByName("release")
                allowDebugSign -> {
                    logger.error(
                        "\n!!! WARNING: release is signed with the DEBUG key (HDX_CI_DEBUG_SIGN / HDX_PREVIEW_DEBUG_SIGN). " +
                            "NOT for Play Store or production. !!!\n",
                    )
                    signingConfigs.getByName("debug")
                }
                else -> null
            }
            if (!hasReleaseKeystore && allowDebugSign) {
                versionNameSuffix = "-debugsigned"
            }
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

// Fail closed: never produce an unsigned or silently debug-signed release artifact.
gradle.taskGraph.whenReady {
    val mine = allTasks.filter { it.project == project && it.name.contains("Release") }
    // Any bundle-related release task (bundleRelease, packageReleaseBundle, signReleaseBundle, ...).
    val bundleRelease = mine.any { it.name.contains("bundle", ignoreCase = true) }
    val apkRelease = mine.any {
        it.name.endsWith("Release") && (it.name.startsWith("assemble") || it.name.startsWith("package"))
    }
    // An AAB goes to a store: never debug-signed, regardless of HDX_CI_DEBUG_SIGN.
    if (bundleRelease && !hasReleaseKeystore) {
        throw GradleException(
            "Refusing to build a release App Bundle (AAB) without a real upload key: " +
                "android/key.properties not found (or HDX_PREVIEW_DEBUG_SIGN is set). " +
                "HDX_CI_DEBUG_SIGN does not apply to bundles. See docs/RELEASE_SIGNING.md.",
        )
    }
    if (apkRelease && !hasReleaseKeystore && !allowDebugSign) {
        throw GradleException(
            "Release signing is not configured: android/key.properties not found. " +
                "Create an upload keystore and key.properties (see docs/RELEASE_SIGNING.md). " +
                "For non-store CI/preview builds only, set HDX_CI_DEBUG_SIGN=1 to sign with the debug key.",
        )
    }
}
