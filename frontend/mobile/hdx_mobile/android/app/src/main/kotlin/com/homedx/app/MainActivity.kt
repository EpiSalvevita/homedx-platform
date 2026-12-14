package com.homedx.app

import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterFragmentActivity() {
    private var cubeBridge: CubeBridge? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        cubeTrace("MainActivity configureFlutterEngine — registering CubeBridge")
        cubeBridge = CubeBridge(application, flutterEngine)
    }

    override fun onDestroy() {
        cubeTrace("MainActivity onDestroy — disposing CubeBridge")
        cubeBridge?.dispose()
        cubeBridge = null
        super.onDestroy()
    }
}
