package com.madwad.kinpin

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Calls the Kinpin database functions with this phone's device key. Never call on the main thread. */
class Api(private val prefs: Prefs) {

    class ApiException(val code: Int, message: String) : IOException(message)

    fun rpc(name: String, body: JSONObject): String {
        val conn = URL(prefs.url.trimEnd('/') + "/rest/v1/rpc/" + name).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15000
            conn.readTimeout = 20000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("Content-Profile", "kinpin")   // Kinpin's own database schema
            conn.setRequestProperty("Accept-Profile", "kinpin")
            conn.setRequestProperty("apikey", prefs.apiKey)
            // Old-style anon keys are JWTs and also go in Authorization; new publishable keys do not.
            if (prefs.apiKey.startsWith("eyJ")) conn.setRequestProperty("Authorization", "Bearer " + prefs.apiKey)
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            if (code !in 200..299) throw ApiException(code, text)
            return text
        } finally {
            conn.disconnect()
        }
    }

    fun report(fix: JSONObject): String {
        val b = JSONObject(fix.toString())
        b.put("p_key", prefs.deviceKey)
        return rpc("report_location", b)
    }

    fun raise(kind: String, lat: Double?, lng: Double?): String {
        val b = JSONObject()
        b.put("p_key", prefs.deviceKey)
        b.put("p_kind", kind)
        b.put("p_lat", lat ?: JSONObject.NULL)
        b.put("p_lng", lng ?: JSONObject.NULL)
        return rpc("raise_alert", b)
    }

    fun alerts(after: Long): JSONObject {
        val b = JSONObject()
        b.put("p_key", prefs.deviceKey)
        b.put("p_after", after)
        return JSONObject(rpc("device_alerts", b))
    }
}
