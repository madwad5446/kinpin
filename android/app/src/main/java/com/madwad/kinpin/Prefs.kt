package com.madwad.kinpin

import android.content.Context
import android.content.SharedPreferences

/** Small settings store shared by the app screen and the background service. */
class Prefs(context: Context) {
    private val p: SharedPreferences = context.getSharedPreferences("kinpin", Context.MODE_PRIVATE)

    var url: String
        get() = p.getString("url", "") ?: ""
        set(v) = p.edit().putString("url", v).apply()
    var apiKey: String
        get() = p.getString("apiKey", "") ?: ""
        set(v) = p.edit().putString("apiKey", v).apply()
    var deviceKey: String
        get() = p.getString("deviceKey", "") ?: ""
        set(v) = p.edit().putString("deviceKey", v).apply()
    var tracking: Boolean
        get() = p.getBoolean("tracking", false)
        set(v) = p.edit().putBoolean("tracking", v).apply()
    var crashDetection: Boolean
        get() = p.getBoolean("crash", true)
        set(v) = p.edit().putBoolean("crash", v).apply()
    var lastAlertId: Long
        get() = p.getLong("lastAlertId", 0L)
        set(v) = p.edit().putLong("lastAlertId", v).apply()

    var crashLog: String
        get() = p.getString("crashLog", "") ?: ""
        set(v) = p.edit().putString("crashLog", v).apply()

    var lastLat: Double
        get() = java.lang.Double.longBitsToDouble(p.getLong("lastLat", 0L))
        set(v) = p.edit().putLong("lastLat", java.lang.Double.doubleToRawLongBits(v)).apply()
    var lastLng: Double
        get() = java.lang.Double.longBitsToDouble(p.getLong("lastLng", 0L))
        set(v) = p.edit().putLong("lastLng", java.lang.Double.doubleToRawLongBits(v)).apply()
    var lastAt: Long
        get() = p.getLong("lastAt", 0L)
        set(v) = p.edit().putLong("lastAt", v).apply()

    val configured: Boolean get() = url.isNotEmpty() && apiKey.isNotEmpty() && deviceKey.isNotEmpty()
}
