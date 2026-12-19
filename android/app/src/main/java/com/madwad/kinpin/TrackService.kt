package com.madwad.kinpin

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Runs in the background while sharing is on: sends this phone's location to the circle,
 * shows alerts from the circle as notifications, and watches for crashes while driving.
 */
class TrackService : Service(), LocationListener, SensorEventListener {

    companion object {
        const val ACTION_START = "com.madwad.kinpin.START"
        const val ACTION_SEND_NOW = "com.madwad.kinpin.SEND_NOW"
        const val ACTION_CRASH_OK = "com.madwad.kinpin.CRASH_OK"
        const val ACTION_CRASH_HELP = "com.madwad.kinpin.CRASH_HELP"
        const val ACTION_SAY_OK = "com.madwad.kinpin.SAY_OK"

        const val CH_TRACK = "tracking"
        const val CH_ALERT = "alerts"
        const val CH_URGENT = "urgent"
        const val CH_CRASH = "crash"

        const val NOTE_TRACK = 1
        const val NOTE_CRASH = 2

        const val DRIVING_MS = 7f        // about 16 mph: counts as driving
        // Crash rules (all must be true): a hard, sustained jolt while going 25+ mph,
        // not a dropped phone, then the car stops within seconds and stays stopped.
        const val HIT_G = 3.0            // jolt above normal gravity, in g
        const val PEAK_G = 5.0           // the jolt must peak at least this hard
        const val HIT_SAMPLES = 4        // readings above HIT_G in one jolt (about 60+ ms, not a single spike)
        const val CRASH_MIN_MS = 11.2f   // 25 mph just before the jolt
        const val STOPPED_MS = 2.5f      // under about 5 mph counts as stopped
        const val STOP_WITHIN_MS = 8_000L
        const val COUNTDOWN_MS = 30_000L

        @Volatile var running = false
        @Volatile var crashDeadline = 0L

        fun start(ctx: Context, action: String = ACTION_START) {
            ctx.startForegroundService(Intent(ctx, TrackService::class.java).setAction(action))
        }

        fun createChannels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CH_TRACK, "Location sharing", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shows while Kinpin shares your location"
                setShowBadge(false)
            })
            nm.createNotificationChannel(NotificationChannel(CH_ALERT, "Circle alerts", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Arrivals, departures, speeding, check-ins and curfews"
            })
            nm.createNotificationChannel(NotificationChannel(CH_URGENT, "SOS and crash alerts", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "When someone in your circle needs help"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 600, 250, 600, 250, 600)
                setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
            })
            nm.createNotificationChannel(NotificationChannel(CH_CRASH, "Crash countdown", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Asks if you are OK after a possible crash"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 800, 300, 800, 300, 800, 300, 800)
                setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
            })
        }
    }

    private lateinit var prefs: Prefs
    private lateinit var api: Api
    private lateinit var lm: LocationManager
    private var sm: SensorManager? = null
    private val io = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private val queue = java.util.ArrayDeque<JSONObject>()   // only touched on the io thread

    private var listening = false
    private var driving = false
    private var sensorOn = false
    private var lastLoc: Location? = null
    private var lastSent: Location? = null
    private var lastSentAt = 0L
    private var lastFastAt = 0L
    private var impactAt = 0L
    private var impactLoc: Location? = null
    private var impactSpeed = 0f
    private var impactPeak = 0.0
    private var watching = false             // checking what happens after a jolt
    private val afterImpact = ArrayList<Location>()
    private var burstStart = 0L
    private var lastHigh = 0L
    private var burstCount = 0
    private var burstPeak = 0.0
    private var freefallStart = 0L
    private var lastFreefall = 0L
    private var crashPending = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        api = Api(prefs)
        lm = getSystemService(LocationManager::class.java)
        sm = getSystemService(SensorManager::class.java)
        createChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTE_TRACK, trackingNote(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(NOTE_TRACK, trackingNote())
            }
        } catch (e: Exception) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!prefs.tracking || !prefs.configured || !hasFine()) {
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        when (intent?.action) {
            ACTION_SEND_NOW -> requestSingle()
            ACTION_CRASH_OK -> cancelCrash()
            ACTION_CRASH_HELP -> sendCrash()
            ACTION_SAY_OK -> sayOk()
        }
        if (!listening) {
            startLocation()
            requestSingle()
            handler.removeCallbacks(heartbeat)
            handler.removeCallbacks(poll)
            handler.postDelayed(heartbeat, 5 * 60_000L)
            handler.postDelayed(poll, 3_000L)
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        stopLocation()
        setSensor(false)
        handler.removeCallbacksAndMessages(null)
        io.shutdown()
        super.onDestroy()
    }

    private fun hasFine() = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun openAppIntent(hash: String?, req: Int): PendingIntent {
        val i = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (hash != null) i.putExtra("hash", hash)
        return PendingIntent.getActivity(this, req, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun serviceIntent(action: String, req: Int): PendingIntent =
        PendingIntent.getForegroundService(this, req, Intent(this, TrackService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun trackingNote(): Notification =
        Notification.Builder(this, CH_TRACK)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Kinpin is sharing your location")
            .setContentText("Your circle can see where you are. Tap to open.")
            .setOngoing(true)
            .setContentIntent(openAppIntent(null, 0))
            .build()

    // ---------- location ----------

    private fun providers(): List<String> {
        val all = lm.allProviders
        if (Build.VERSION.SDK_INT >= 31 && all.contains(LocationManager.FUSED_PROVIDER)) return listOf(LocationManager.FUSED_PROVIDER)
        return listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter { all.contains(it) }
    }

    private fun startLocation() {
        stopLocation()
        // Right after a jolt, ask for a spot every second so we really know if the car stopped.
        val minTime = if (watching) 1_000L else if (driving) 5_000L else 20_000L
        val minDist = if (watching) 0f else if (driving) 10f else 20f
        try {
            for (p in providers()) lm.requestLocationUpdates(p, minTime, minDist, this, Looper.getMainLooper())
            listening = true
        } catch (e: SecurityException) {
            listening = false
        } catch (e: IllegalArgumentException) {
            listening = false
        }
    }

    private fun stopLocation() {
        try { lm.removeUpdates(this) } catch (e: Exception) { }
        listening = false
    }

    private fun lastKnown(): Location? {
        var best: Location? = null
        try {
            for (p in lm.allProviders) {
                val l = lm.getLastKnownLocation(p) ?: continue
                if (best == null || l.time > best.time) best = l
            }
        } catch (e: SecurityException) { }
        return best
    }

    private fun requestSingle() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                val p = providers().firstOrNull() ?: return
                lm.getCurrentLocation(p, null, mainExecutor) { loc ->
                    val l = loc ?: lastKnown()
                    if (l != null) {
                        lastLoc = l
                        send(l, true)
                    }
                }
            } else {
                lastKnown()?.let { send(it, true) }
            }
        } catch (e: SecurityException) { }
    }

    override fun onLocationChanged(loc: Location) {
        val now = System.currentTimeMillis()
        val prev = lastLoc
        lastLoc = loc
        prefs.lastLat = loc.latitude
        prefs.lastLng = loc.longitude
        prefs.lastAt = now

        var speed: Float? = if (loc.hasSpeed()) loc.speed else null
        if (speed == null && prev != null) {
            val dt = (loc.time - prev.time) / 1000f
            if (dt in 3f..120f) speed = prev.distanceTo(loc) / dt
        }
        if (watching && loc.time >= impactAt - 1_000L) afterImpact.add(loc)
        if (speed != null && speed > DRIVING_MS) lastFastAt = now
        val nowDriving = lastFastAt > 0 && now - lastFastAt < 3 * 60_000L
        if (nowDriving != driving && !watching) {
            driving = nowDriving
            startLocation()
            setSensor(driving && prefs.crashDetection)
        }
        send(loc, false)
    }

    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
    @Deprecated("Needed on older Android versions")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}

    private fun send(loc: Location, force: Boolean) {
        if (io.isShutdown) return
        val now = System.currentTimeMillis()
        val moved = lastSent?.distanceTo(loc) ?: Float.MAX_VALUE
        val gap = if (driving) 8_000L else 15_000L
        if (!force && now - lastSentAt < gap && moved < 50f) return
        lastSentAt = now
        lastSent = loc

        val bm = getSystemService(BatteryManager::class.java)
        val level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val fix = JSONObject()
        fix.put("p_lat", loc.latitude)
        fix.put("p_lng", loc.longitude)
        fix.put("p_accuracy", if (loc.hasAccuracy()) loc.accuracy.toDouble() else JSONObject.NULL)
        fix.put("p_speed", if (loc.hasSpeed()) loc.speed.toDouble() else JSONObject.NULL)
        fix.put("p_heading", if (loc.hasBearing()) loc.bearing.toDouble() else JSONObject.NULL)
        fix.put("p_battery", if (level in 0..100) level else JSONObject.NULL)
        fix.put("p_charging", bm.isCharging)
        // a forced send (heartbeat) counts as "still here now"
        val at = if (force && now - loc.time < 10 * 60_000L) now else loc.time
        fix.put("p_at", Instant.ofEpochMilli(at).toString())

        io.execute {
            queue.addLast(fix)
            while (queue.size > 300) queue.pollFirst()
            flush()
        }
    }

    /** Sends queued spots oldest first; stops at the first network failure and tries again later. */
    private fun flush() {
        while (true) {
            val next = queue.peekFirst() ?: return
            try {
                api.report(next)
                queue.pollFirst()
            } catch (e: Api.ApiException) {
                if (e.message?.contains("Unknown device") == true) { queue.clear(); return }
                if (e.code in 400..499) queue.pollFirst() else return
            } catch (e: Exception) {
                return
            }
        }
    }

    private val heartbeat = object : Runnable {
        override fun run() {
            if (System.currentTimeMillis() - lastSentAt > 4 * 60_000L) requestSingle()
            else io.execute { flush() }
            handler.postDelayed(this, 5 * 60_000L)
        }
    }

    // ---------- alerts from the circle ----------

    private val poll = object : Runnable {
        override fun run() {
            if (!io.isShutdown) io.execute { pollAlerts() }
            handler.postDelayed(this, 30_000L)
        }
    }

    private fun pollAlerts() {
        try {
            val after = prefs.lastAlertId
            val r = api.alerts(after)
            val arr = r.optJSONArray("alerts")
            if (arr != null) for (i in 0 until arr.length()) showAlert(arr.getJSONObject(i))
            prefs.lastAlertId = maxOf(after, r.optLong("last_id", after))
        } catch (e: Exception) { }
    }

    private fun showAlert(a: JSONObject) {
        val kind = a.optString("kind")
        val urgent = kind == "sos" || kind == "crash"
        val title = when (kind) {
            "sos" -> "SOS"
            "crash" -> "Possible crash"
            "speed" -> "Speed alert"
            "curfew" -> "Curfew"
            "arrive" -> "Arrived"
            "leave" -> "Left"
            "checkin" -> "Check-in"
            "ok" -> "All OK"
            "battery" -> "Low battery"
            else -> "Kinpin"
        }
        val msg = a.optString("message")
        val id = a.optLong("id")
        val n = Notification.Builder(this, if (urgent) CH_URGENT else CH_ALERT)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(msg)
            .setSubText(a.optString("circle"))
            .setStyle(Notification.BigTextStyle().bigText(msg))
            .setAutoCancel(true)
            .setCategory(if (urgent) Notification.CATEGORY_ALARM else Notification.CATEGORY_STATUS)
            .setContentIntent(openAppIntent("alerts", (1000 + id % 100000).toInt()))
            .build()
        getSystemService(NotificationManager::class.java).notify((1000 + id % 100000).toInt(), n)
    }

    // ---------- crash detection ----------

    private fun setSensor(on: Boolean) {
        val s = sm ?: return
        if (on && !sensorOn) {
            val acc = s.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return
            sensorOn = s.registerListener(this, acc, SensorManager.SENSOR_DELAY_GAME)
        } else if (!on && sensorOn) {
            s.unregisterListener(this)
            sensorOn = false
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onSensorChanged(e: SensorEvent) {
        if (e.sensor.type != Sensor.TYPE_ACCELEROMETER) return
        val x = e.values[0]; val y = e.values[1]; val z = e.values[2]
        val total = sqrt((x * x + y * y + z * z).toDouble()) / 9.81   // includes gravity (1 g at rest)
        val jolt = abs(total - 1.0)
        val now = System.currentTimeMillis()

        // A falling phone reads near 0 g; remember it so the landing is not taken for a crash.
        if (total < 0.35) {
            if (freefallStart == 0L) freefallStart = now
            if (now - freefallStart >= 100L) lastFreefall = now
        } else {
            freefallStart = 0L
        }

        if (jolt >= HIT_G) {
            if (burstStart == 0L || now - lastHigh > 100L) {
                burstStart = now; burstCount = 0; burstPeak = 0.0
            }
            burstCount++
            lastHigh = now
            if (jolt > burstPeak) burstPeak = jolt
            if (burstCount >= HIT_SAMPLES && burstPeak >= PEAK_G) {
                burstStart = 0L
                onImpact(burstPeak)
            }
        }
    }

    private fun speedOf(l: Location?): Float = if (l != null && l.hasSpeed()) l.speed else 0f

    private fun onImpact(peak: Double) {
        val now = System.currentTimeMillis()
        if (crashPending || watching || now - impactAt < 60_000L) return
        impactAt = now
        if (now - lastFreefall < 1_500L) { logCrash(peak, null, "ignored, phone was dropped"); return }
        val l = lastLoc
        if (l == null || now - l.time > 15_000L || speedOf(l) < CRASH_MIN_MS) {
            logCrash(peak, l, "ignored, under 25 mph"); return
        }
        impactLoc = l
        impactSpeed = speedOf(l)
        impactPeak = peak
        afterImpact.clear()
        watching = true
        startLocation()
        handler.removeCallbacks(impactCheck)
        handler.postDelayed(impactCheck, 15_000L)
    }

    /** 15 seconds after a hard jolt at speed: only a real, quick stop that lasts counts as a crash. */
    private val impactCheck = Runnable {
        watching = false
        startLocation()
        val fixes = ArrayList(afterImpact)
        afterImpact.clear()
        val start = impactLoc
        if (fixes.isEmpty() || start == null) {
            logCrash(impactPeak, start, "ignored, no GPS after the jolt")
            return@Runnable
        }
        val stoppedQuickly = fixes.any { it.time - impactAt <= STOP_WITHIN_MS && it.hasSpeed() && it.speed <= STOPPED_MS }
        val last = fixes.last()
        val stillStopped = last.hasSpeed() && last.speed <= STOPPED_MS && last.distanceTo(start) < 150f
        if (stoppedQuickly && stillStopped && prefs.crashDetection) {
            logCrash(impactPeak, start, "asked Are you OK?")
            startCrashCountdown()
        } else {
            logCrash(impactPeak, start, "ignored, kept driving")
        }
    }

    /** Keeps the last few crash checks so they can be seen under Circle > This phone. */
    private fun logCrash(peak: Double, at: Location?, result: String) {
        val t = java.text.SimpleDateFormat("MMM d h:mm a", java.util.Locale.US).format(java.util.Date())
        val mph = Math.round(speedOf(at) * 2.23694f)
        val line = "$t: %.1f g at $mph mph, $result".format(java.util.Locale.US, peak)
        prefs.crashLog = (listOf(line) + prefs.crashLog.split("\n").filter { it.isNotBlank() }).take(5).joinToString("\n")
    }

    private fun startCrashCountdown() {
        crashPending = true
        crashDeadline = System.currentTimeMillis() + COUNTDOWN_MS
        val full = PendingIntent.getActivity(this, 2,
            Intent(this, CrashActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(this, CH_CRASH)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Are you OK?")
            .setContentText("Possible crash. Your circle gets an alert in 30 seconds.")
            .setCategory(Notification.CATEGORY_ALARM)
            .setFullScreenIntent(full, true)
            .setContentIntent(full)
            .setUsesChronometer(true)
            .setChronometerCountDown(true)
            .setWhen(crashDeadline)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "I'm OK", serviceIntent(ACTION_CRASH_OK, 3)).build())
            .addAction(Notification.Action.Builder(null, "Send help now", serviceIntent(ACTION_CRASH_HELP, 4)).build())
            .build()
        getSystemService(NotificationManager::class.java).notify(NOTE_CRASH, n)
        handler.postDelayed(crashTimeout, COUNTDOWN_MS)
        try { startActivity(Intent(this, CrashActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
    }

    private val crashTimeout = Runnable { if (crashPending) sendCrash() }

    private fun cancelCrash() {
        crashPending = false
        crashDeadline = 0L
        handler.removeCallbacks(crashTimeout)
        getSystemService(NotificationManager::class.java).cancel(NOTE_CRASH)
    }

    private fun sendCrash() {
        if (!crashPending) return
        cancelCrash()
        val l = lastLoc
        io.execute { try { api.raise("crash", l?.latitude, l?.longitude) } catch (e: Exception) { } }
        val n = Notification.Builder(this, CH_ALERT)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Crash alert sent")
            .setContentText("Your circle was told you may need help.")
            .setContentIntent(openAppIntent(null, 5))
            .setAutoCancel(true)
            .addAction(Notification.Action.Builder(null, "I'm OK", serviceIntent(ACTION_SAY_OK, 6)).build())
            .build()
        getSystemService(NotificationManager::class.java).notify(NOTE_CRASH, n)
    }

    private fun sayOk() {
        val l = lastLoc
        io.execute { try { api.raise("ok", l?.latitude, l?.longitude) } catch (e: Exception) { } }
        getSystemService(NotificationManager::class.java).cancel(NOTE_CRASH)
    }
}
