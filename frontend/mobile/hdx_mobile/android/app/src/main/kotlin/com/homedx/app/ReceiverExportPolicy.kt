package com.homedx.app

/**
 * Decides how a dynamic `registerReceiver(receiver, filter)` call without
 * export flags is forwarded on Android 14+ (API 34).
 *
 * Why this exists: apps targeting API 34+ must pass `RECEIVER_EXPORTED` or
 * `RECEIVER_NOT_EXPORTED` when they register a dynamic receiver for a
 * non-system broadcast, otherwise the platform throws a SecurityException.
 * The FTDI D2xx driver bundled in the Cube SDK AAR (`libs/d2xx.jar`,
 * `com.ftdi.j2xx.D2xxManager`) calls the two-argument overload on
 * `context.getApplicationContext()` for the USB permission action
 * `com.ftdi.j2xx`. `CubeViewModel` builds the D2xxManager eagerly, so the
 * app would crash when `CubeBridge` is created. We cannot change vendor code,
 * so [HdxApplication] intercepts the call and adds the flag decided here.
 *
 * Pure Kotlin (no Android types) so it can be unit tested on the JVM.
 */
object ReceiverExportPolicy {
    /** Build.VERSION_CODES.UPSIDE_DOWN_CAKE: first release that enforces the flag. */
    const val ENFORCED_FROM_SDK = 34

    /** Permission-result action of the FTDI D2xx driver (D2xxManager.ACTION_USB_PERMISSION). */
    const val FTDI_USB_PERMISSION_ACTION = "com.ftdi.j2xx"

    /**
     * Protected broadcasts sent only by the system, used by receivers in our
     * native stack (FTDI D2xx USB plug events, BLESSED BLE library). The
     * platform does not require a flag for filters that contain only these,
     * so such registrations are passed through unchanged.
     */
    val SYSTEM_ONLY_ACTIONS: Set<String> = setOf(
        "android.hardware.usb.action.USB_DEVICE_ATTACHED",
        "android.hardware.usb.action.USB_DEVICE_DETACHED",
        "android.bluetooth.adapter.action.STATE_CHANGED",
        "android.bluetooth.device.action.BOND_STATE_CHANGED",
        "android.bluetooth.device.action.PAIRING_REQUEST",
    )

    enum class Decision {
        /** Call the original two-argument overload (behaviour unchanged). */
        PASS_THROUGH,

        /**
         * Register with RECEIVER_NOT_EXPORTED: only the system and our own UID
         * can deliver. The FTDI permission broadcast is sent through a
         * PendingIntent the app itself created (D2xxManager.updateContext), so
         * it is sent as our UID and still arrives. System broadcasts are always
         * delivered to non-exported receivers too.
         */
        NOT_EXPORTED,
    }

    /**
     * RECEIVER_EXPORTED is never chosen: no receiver in the Cube/BLE stack
     * expects broadcasts from other apps, and exporting would let any app
     * spoof a USB permission result. A future receiver that really needs
     * broadcasts from other apps must call the three-argument overload with
     * an explicit flag (that overload is not intercepted).
     */
    fun decide(sdkInt: Int, actions: Collection<String>): Decision {
        // Single source of truth for the SDK gate: callers pass Build.VERSION.SDK_INT
        // and do not check the version themselves.
        if (sdkInt < ENFORCED_FROM_SDK) return Decision.PASS_THROUGH
        // Empty or null filter: we cannot prove it only receives system broadcasts,
        // so fail closed to NOT_EXPORTED (never exported).
        if (actions.isEmpty()) return Decision.NOT_EXPORTED
        if (actions.all { it in SYSTEM_ONLY_ACTIONS }) return Decision.PASS_THROUGH
        return Decision.NOT_EXPORTED
    }
}
