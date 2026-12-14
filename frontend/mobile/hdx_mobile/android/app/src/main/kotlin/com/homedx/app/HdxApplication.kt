package com.homedx.app

import android.annotation.SuppressLint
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
 * covers all call sites. [ReceiverExportPolicy] is the single source of
 * truth for the flag decision, including the API level gate: it only returns
 * NOT_EXPORTED on API 34+, so RECEIVER_NOT_EXPORTED (API 33) is never used
 * on a release that lacks it.
 */
class HdxApplication : Application() {

    @SuppressLint("InlinedApi")
    override fun registerReceiver(receiver: BroadcastReceiver?, filter: IntentFilter?): Intent? {
        if (needsNotExported(filter)) {
            return super.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        }
        return super.registerReceiver(receiver, filter)
    }

    @SuppressLint("InlinedApi")
    override fun registerReceiver(
        receiver: BroadcastReceiver?,
        filter: IntentFilter?,
        broadcastPermission: String?,
        scheduler: Handler?,
    ): Intent? {
        if (needsNotExported(filter)) {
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
