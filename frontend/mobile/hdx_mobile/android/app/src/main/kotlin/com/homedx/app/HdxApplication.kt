package com.homedx.app

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.util.Log

/**
 * Application class that makes the Cube SDK's FTDI D2xx driver work on
 * targetSdk 34+ without modifying vendor code.
 *
 * Every `registerReceiver` call in the vendor AARs goes through
 * `context.getApplicationContext()`, which returns this instance whatever
 * Context the SDK was given, so overriding the flag-less overloads here
 * covers all call sites. See [ReceiverExportPolicy] for the flag decision.
 */
class HdxApplication : Application() {

    override fun registerReceiver(receiver: BroadcastReceiver?, filter: IntentFilter?): Intent? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            needsNotExported(filter)
        ) {
            return super.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        }
        return super.registerReceiver(receiver, filter)
    }

    override fun registerReceiver(
        receiver: BroadcastReceiver?,
        filter: IntentFilter?,
        broadcastPermission: String?,
        scheduler: Handler?,
    ): Intent? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            needsNotExported(filter)
        ) {
            return super.registerReceiver(
                receiver,
                filter,
                broadcastPermission,
                scheduler,
                Context.RECEIVER_NOT_EXPORTED,
            )
        }
        return super.registerReceiver(receiver, filter, broadcastPermission, scheduler)
    }

    private fun needsNotExported(filter: IntentFilter?): Boolean {
        val actions = filter?.let { f -> (0 until f.countActions()).map { f.getAction(it) } }.orEmpty()
        val decision = ReceiverExportPolicy.decide(Build.VERSION.SDK_INT, actions)
        if (decision == ReceiverExportPolicy.Decision.NOT_EXPORTED) {
            // Action names only (no payloads): safe to log.
            Log.i(TAG, "registerReceiver without flags -> RECEIVER_NOT_EXPORTED actions=$actions")
            return true
        }
        return false
    }

    private companion object {
        const val TAG = "HDX_CUBE"
    }
}
