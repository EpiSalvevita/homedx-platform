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

// NAS / remote-demo builds: allow cleartext HTTP to the listed LAN hosts (opt-in, any build type).
// Set HDX_LAN_CLEARTEXT_HOSTS=192.168.178.88[,salvenas.fritz.box] (deploy/nas/build-artifacts.sh does this).
// Unset (store/normal builds): src/main/res/xml/network_security_config.xml applies unchanged.
val hdxLanCleartextHosts = (System.getenv("HDX_LAN_CLEARTEXT_HOSTS") ?: "")
    .split(",").map { it.trim() }.filter { it.isNotEmpty() }
if (hdxLanCleartextHosts.isNotEmpty()) {
    // Private LAN targets only: RFC1918 IPv4 or *.fritz.box. Never a public host.
    val privateIp = Regex("^(10\\.\\d{1,3}|192\\.168|172\\.(1[6-9]|2\\d|3[01]))(\\.\\d{1,3}){2}$")
    val fritzName = Regex("^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)*\\.fritz\\.box$")
    val bad = hdxLanCleartextHosts.filterNot { privateIp.matches(it) || fritzName.matches(it) }
    require(bad.isEmpty()) {
        "HDX_LAN_CLEARTEXT_HOSTS allows only RFC1918 IPv4 or *.fritz.box hosts, got: ${bad.joinToString()}"
    }
    val nscResDir = layout.buildDirectory.dir("generated/hdx_nsc/res").get().asFile
    val nscFile = File(nscResDir, "xml/network_security_config.xml")
    nscFile.parentFile.mkdirs()
    val lanDomains = hdxLanCleartextHosts.joinToString("\n") {
        "        <domain includeSubdomains=\"false\">$it</domain>"
    }
    nscFile.writeText(
        """<?xml version="1.0" encoding="utf-8"?>
<!-- GENERATED from HDX_LAN_CLEARTEXT_HOSTS (android/app/build.gradle.kts). Do not edit. -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="true">localhost</domain>
        <domain includeSubdomains="true">10.0.2.2</domain>
        <domain includeSubdomains="true">127.0.0.1</domain>
$lanDomains
    </domain-config>
</network-security-config>
"""
    )
    // Build-type source sets override src/main resources, so no duplicate-resource clash.
    listOf("debug", "profile", "release").forEach { android.sourceSets.getByName(it).res.srcDir(nscResDir) }
    logger.warn("HDX: WARNING — not a store build. Cleartext allowed for LAN hosts: ${hdxLanCleartextHosts.joinToString()}")
}

flutter {
    source = "../.."
}
