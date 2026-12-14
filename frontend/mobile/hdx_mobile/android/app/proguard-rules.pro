# Stripe React Native SDK references optional push-provisioning classes; R8 otherwise fails release minify.
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivity$g
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivityStarter$Args
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivityStarter$Error
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivityStarter
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningEphemeralKeyProvider

# Cube SDK (cubelib AAR ships an empty consumer proguard.txt) and its BLE dependency.
# Keep everything so R8 cannot strip/rename SDK classes used via Room, LiveData or reflection
# in release builds (a stripped class would drop a Cube result or crash mid-test).
-keep class de.chembio.cubelib.** { *; }
-keep class com.welie.blessed.** { *; }
# FTDI D2XX driver bundled in the AAR (libs/d2xx.jar), used by the SDK for USB Cubes.
-keep class com.ftdi.j2xx.** { *; }
-dontwarn com.ftdi.j2xx.**
