package com.madwad.kinpin

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject

/** The Kinpin screen: the web app in a WebView, plus a bridge so it can run background sharing. */
class MainActivity : Activity() {

    companion object {
        const val APP_URL = "https://madwad5446.github.io/kinpin/"
        const val RC_FINE = 1
        const val RC_BG = 2
        const val RC_NOTIF = 3
    }

    private lateinit var web: WebView
    private lateinit var prefs: Prefs

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        TrackService.createChannels(this)

        web = WebView(this)
        setContentView(web)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.setGeolocationEnabled(false)
        web.addJavascriptInterface(Bridge(), "KinpinAndroid")
        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url.toString()
                if (u.startsWith(APP_URL)) return false
                openExternal(u)
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    view.loadDataWithBaseURL(null, offlinePage(), "text/html", "utf-8", null)
                }
            }
        }
        load(intent)

        // Already sharing before? Make sure the background service is running.
        if (prefs.tracking && prefs.configured && hasFine()) {
            try { TrackService.start(this) } catch (e: Exception) { }
        }
    }

    private fun load(i: Intent?) {
        val hash = i?.getStringExtra("hash")
        web.loadUrl(APP_URL + if (hash != null) "#$hash" else "")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getStringExtra("hash") == "alerts") {
            web.evaluateJavascript("window.setTab && setTab('alerts')", null)
        }
    }

    override fun onResume() {
        super.onResume()
        notifyWeb()
    }

    @Deprecated("Back handling for all Android versions")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    private fun notifyWeb() {
        if (::web.isInitialized) web.evaluateJavascript("window.onKinpinNative && window.onKinpinNative()", null)
    }

    private fun offlinePage() = """
        <html><body style="font-family:sans-serif;background:#14213D;color:#fff;text-align:center;padding:80px 24px">
        <h2>No connection</h2><p>Kinpin needs the internet to show the map. Sharing keeps running in the background.</p>
        <button onclick="location.href='$APP_URL'" style="font-size:18px;padding:12px 24px;border-radius:12px;border:0;background:#F2545B;color:#fff">Try again</button>
        </body></html>""".trimIndent()

    private fun granted(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED
    private fun hasFine() = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)
    private fun hasBackground() = if (Build.VERSION.SDK_INT >= 29) granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION) else hasFine()

    private fun openExternal(u: String) {
        try {
            val i = if (u.startsWith("tel:")) Intent(Intent.ACTION_DIAL, Uri.parse(u)) else Intent(Intent.ACTION_VIEW, Uri.parse(u))
            startActivity(i)
        } catch (e: Exception) {
            Toast.makeText(this, "No app can open that", Toast.LENGTH_SHORT).show()
        }
    }

    private fun openAppSettings() {
        try {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        } catch (e: Exception) { }
    }

    private fun askFine() {
        requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), RC_FINE)
    }

    private fun askBackground() {
        if (!hasFine()) { askFine(); return }
        if (Build.VERSION.SDK_INT >= 29) {
            Toast.makeText(this, "Choose \"Allow all the time\"", Toast.LENGTH_LONG).show()
            requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), RC_BG)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        when (requestCode) {
            RC_FINE -> {
                if (hasFine()) {
                    if (prefs.tracking && prefs.configured) {
                        try { TrackService.start(this) } catch (e: Exception) { }
                    }
                    if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
                        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), RC_NOTIF)
                    } else if (!hasBackground()) {
                        askBackground()
                    }
                }
            }
            RC_NOTIF -> if (hasFine() && !hasBackground()) askBackground()
            RC_BG -> if (!hasBackground()) {
                Toast.makeText(this, "Tap Permissions → Location → Allow all the time", Toast.LENGTH_LONG).show()
                openAppSettings()
            }
        }
        web.postDelayed({ notifyWeb() }, 300)
    }

    /** Methods the web app can call as window.KinpinAndroid.*  */
    inner class Bridge {

        @JavascriptInterface
        fun startTracking(url: String, key: String, deviceKey: String) {
            prefs.url = url
            prefs.apiKey = key
            prefs.deviceKey = deviceKey
            prefs.tracking = true
            runOnUiThread {
                if (hasFine()) {
                    try { TrackService.start(this@MainActivity) } catch (e: Exception) { }
                } else {
                    askFine()
                }
            }
        }

        @JavascriptInterface
        fun stopTracking() {
            prefs.tracking = false
            runOnUiThread { stopService(Intent(this@MainActivity, TrackService::class.java)) }
        }

        @JavascriptInterface
        fun getStatus(): String {
            val nm = getSystemService(NotificationManager::class.java)
            val pm = getSystemService(PowerManager::class.java)
            val o = JSONObject()
            o.put("tracking", prefs.tracking && hasFine())
            o.put("running", TrackService.running)
            o.put("fine", hasFine())
            o.put("background", hasBackground())
            o.put("notifications", nm.areNotificationsEnabled())
            o.put("batteryOptimized", !pm.isIgnoringBatteryOptimizations(packageName))
            o.put("fullScreen", if (Build.VERSION.SDK_INT >= 34) nm.canUseFullScreenIntent() else true)
            o.put("crash", prefs.crashDetection)
            o.put("crashLog", prefs.crashLog)
            return o.toString()
        }

        @JavascriptInterface
        fun fix(what: String) {
            runOnUiThread {
                try {
                    when (what) {
                        "perm" -> askFine()
                        "bg" -> askBackground()
                        "notif" -> if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
                            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), RC_NOTIF)
                        } else {
                            startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
                        }
                        "battery" -> startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                        "fullscreen" -> if (Build.VERSION.SDK_INT >= 34) {
                            startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")))
                        }
                        else -> openAppSettings()
                    }
                } catch (e: Exception) {
                    openAppSettings()
                }
            }
        }

        @JavascriptInterface
        fun setCrashDetection(on: Boolean) {
            prefs.crashDetection = on
        }

        @JavascriptInterface
        fun testCrash() {
            runOnUiThread {
                startActivity(Intent(this@MainActivity, CrashActivity::class.java).putExtra("test", true))
            }
        }

        @JavascriptInterface
        fun getLastLocation(): String {
            if (prefs.lastAt == 0L) return ""
            val o = JSONObject()
            o.put("lat", prefs.lastLat)
            o.put("lng", prefs.lastLng)
            o.put("at", prefs.lastAt)
            return o.toString()
        }

        @JavascriptInterface
        fun sendNow() {
            runOnUiThread {
                if (prefs.tracking && hasFine()) {
                    try { TrackService.start(this@MainActivity, TrackService.ACTION_SEND_NOW) } catch (e: Exception) { }
                }
            }
        }

        @JavascriptInterface
        fun openUrl(u: String) {
            runOnUiThread { openExternal(u) }
        }

        @JavascriptInterface
        fun share(text: String) {
            runOnUiThread {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                startActivity(Intent.createChooser(send, "Share invite"))
            }
        }

        @JavascriptInterface
        fun version(): String = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: ""
        } catch (e: Exception) {
            ""
        }
    }
}
