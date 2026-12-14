# Stripe React Native SDK references optional push-provisioning classes; R8 otherwise fails release minify.
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivity$g
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivityStarter$Args
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivityStarter$Error
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningActivityStarter
-dontwarn com.stripe.android.pushProvisioning.PushProvisioningEphemeralKeyProvider

# Firebase Messaging ships consumer R8 rules; keep the service entry points explicit so
# release builds still receive pushes. Only used when google-services.json is bundled.
-keep class com.google.firebase.messaging.FirebaseMessagingService { *; }
-keep class io.flutter.plugins.firebase.messaging.** { *; }
-dontwarn com.google.firebase.messaging.**
