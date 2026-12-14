package com.homedx.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterFragmentActivity() {
    private var cubeBridge: CubeBridge? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        createNotificationChannel()
    }

    // Must match PUSH_ANDROID_CHANNEL_ID in the backend and the manifest default channel id.
    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            "homedx_default",
            getString(R.string.notification_channel_name),
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply { description = getString(R.string.notification_channel_description) }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        Log.i("HDX_CUBE", "MainActivity configureFlutterEngine — registering CubeBridge")
        cubeBridge = CubeBridge(application, flutterEngine)
    }

    override fun onDestroy() {
        Log.i("HDX_CUBE", "MainActivity onDestroy — disposing CubeBridge")
        cubeBridge?.dispose()
        cubeBridge = null
        super.onDestroy()
    }
}
