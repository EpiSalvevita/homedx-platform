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
    // Private LAN targets only: RFC1918 IPv4 (octets 0-255), or names under fritz.box.
    // Note: .box is a public TLD, so a *.fritz.box name is only resolved inside the LAN when
    // the FritzBox is the DNS resolver; elsewhere it could resolve to a public host. Prefer the IP.
    val octet = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)"
    val privateIp = Regex("^(10\\.$octet|172\\.(1[6-9]|2\\d|3[01])|192\\.168)\\.$octet\\.$octet$")
    val fritzName = Regex("^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)*\\.fritz\\.box$")
    val bad = hdxLanCleartextHosts.filterNot { privateIp.matches(it) || fritzName.matches(it) }
    require(bad.isEmpty()) {
        "HDX_LAN_CLEARTEXT_HOSTS allows only RFC1918 IPv4 or *.fritz.box hosts, got: ${bad.joinToString()}"
    }
    // Generated from the base config so both stay in sync: the LAN hosts are inserted into the
    // base file's single cleartext <domain-config>. The build fails if that file's structure
    // changes so that the insertion point is no longer unambiguous.
    val baseNsc = file("src/main/res/xml/network_security_config.xml").readText()
    val cleartextOpen = "<domain-config cleartextTrafficPermitted=\"true\">"
    val domainClose = "</domain-config>"
    require(
        Regex.escape(cleartextOpen).toRegex().findAll(baseNsc).count() == 1 &&
            Regex.escape(domainClose).toRegex().findAll(baseNsc).count() == 1 &&
            baseNsc.indexOf(cleartextOpen) < baseNsc.indexOf(domainClose)
    ) {
        "HDX_LAN_CLEARTEXT_HOSTS: src/main/res/xml/network_security_config.xml must contain exactly one " +
            "$cleartextOpen ... $domainClose block; update the generator in android/app/build.gradle.kts."
    }
    val nscResDir = layout.buildDirectory.dir("generated/hdx_nsc/res").get().asFile
    val nscFile = File(nscResDir, "xml/network_security_config.xml")
    nscFile.parentFile.mkdirs()
    val lanDomains = hdxLanCleartextHosts.joinToString("") {
        "    <domain includeSubdomains=\"false\">$it</domain>\n    "
    }
    nscFile.writeText(
        baseNsc
            .replaceFirst("<network-security-config>", "<!-- GENERATED from src/main/res/xml/network_security_config.xml + HDX_LAN_CLEARTEXT_HOSTS (android/app/build.gradle.kts). Do not edit. -->\n<network-security-config>")
            .replace(domainClose, "$lanDomains$domainClose")
    )
    // Make these builds identifiable (Settings > Apps, crash reports): e.g. 1.1.1-landemo.
    android.defaultConfig.versionNameSuffix = "-landemo"
    // Never in an app bundle (AAB = Play Store upload): fail the build.
    val bundleTask = Regex("^(.*:)?bundle(Debug|Profile|Release)?$")
    require(gradle.startParameter.taskNames.none { bundleTask.matches(it) }) {
        "HDX_LAN_CLEARTEXT_HOSTS must not be set for app bundle (AAB) builds; unset it."
    }
    tasks.matching { Regex("^bundle(Debug|Profile|Release)$").matches(it.name) }.configureEach {
        doFirst {
            throw GradleException("HDX_LAN_CLEARTEXT_HOSTS must not be set for app bundle (AAB) builds; unset it.")
        }
    }
    // Build-type source sets override src/main resources, so no duplicate-resource clash.
    listOf("debug", "profile", "release").forEach { android.sourceSets.getByName(it).res.srcDir(nscResDir) }
    logger.warn("HDX: WARNING — not a store build (versionName suffix -landemo). Cleartext allowed for LAN hosts: ${hdxLanCleartextHosts.joinToString()}")
}

flutter {
    source = "../.."
}
