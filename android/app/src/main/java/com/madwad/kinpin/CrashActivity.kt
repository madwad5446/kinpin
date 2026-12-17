package com.madwad.kinpin

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import kotlin.math.ceil

/** Full-screen "Are you OK?" countdown after a possible crash (or a test run from settings). */
class CrashActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private var test = false
    private var deadline = 0L
    private lateinit var count: TextView
    private lateinit var titleView: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        test = intent.getBooleanExtra("test", false)
        deadline = if (test) System.currentTimeMillis() + TrackService.COUNTDOWN_MS else TrackService.crashDeadline
        if (!test && deadline == 0L) { finish(); return }

        val dp = resources.displayMetrics.density
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#F2545B"))
            setPadding((28 * dp).toInt(), (40 * dp).toInt(), (28 * dp).toInt(), (40 * dp).toInt())
        }
        titleView = TextView(this).apply {
            text = if (test) "Test: Are you OK?" else "Are you OK?"
            setTextColor(Color.WHITE)
            textSize = 36f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        val sub = TextView(this).apply {
            text = if (test) "This is only a test. Nothing will be sent." else "It looks like you may have been in a crash.\nYour circle gets an alert with your location in"
            setTextColor(Color.WHITE)
            textSize = 18f
            gravity = Gravity.CENTER
            setPadding(0, (12 * dp).toInt(), 0, (12 * dp).toInt())
        }
        count = TextView(this).apply {
            text = "30"
            setTextColor(Color.WHITE)
            textSize = 96f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        val ok = bigButton("I'm OK", Color.WHITE, Color.parseColor("#14213D"), dp)
        val help = bigButton("Send help now", Color.parseColor("#14213D"), Color.WHITE, dp)
        ok.setOnClickListener {
            if (test) Toast.makeText(this, "Test finished. Nothing was sent.", Toast.LENGTH_SHORT).show()
            else startService(Intent(this, TrackService::class.java).setAction(TrackService.ACTION_CRASH_OK))
            finish()
        }
        help.setOnClickListener {
            if (test) Toast.makeText(this, "Test: your circle would get a crash alert now.", Toast.LENGTH_LONG).show()
            else startService(Intent(this, TrackService::class.java).setAction(TrackService.ACTION_CRASH_HELP))
            finish()
        }
        root.addView(titleView)
        root.addView(sub)
        root.addView(count)
        root.addView(ok)
        root.addView(help)
        setContentView(root)

        if (test) {
            val v = getSystemService(Vibrator::class.java)
            try { v?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 500, 250, 500), -1)) } catch (e: Exception) { }
        }
        handler.post(tick)
    }

    private fun bigButton(label: String, bg: Int, fg: Int, dp: Float): Button = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 22f
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(fg)
        background = GradientDrawable().apply { setColor(bg); cornerRadius = 18 * dp }
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (68 * dp).toInt()).apply {
            topMargin = (16 * dp).toInt()
        }
    }

    private val tick = object : Runnable {
        override fun run() {
            if (!test && TrackService.crashDeadline == 0L) { finish(); return }
            val left = deadline - System.currentTimeMillis()
            if (left <= 0) {
                if (test) {
                    count.text = "0"
                    titleView.text = "Test done"
                    Toast.makeText(this@CrashActivity, "Test: your circle would get a crash alert now.", Toast.LENGTH_LONG).show()
                    handler.postDelayed({ finish() }, 2500)
                } else {
                    finish()
                }
                return
            }
            count.text = ceil(left / 1000.0).toInt().toString()
            handler.postDelayed(this, 250)
        }
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
