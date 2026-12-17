package com.madwad.kinpin

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager

/** Turns sharing back on after the phone restarts or Kinpin updates. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prefs = Prefs(context)
        val fine = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (prefs.tracking && prefs.configured && fine) {
            try { TrackService.start(context) } catch (e: Exception) { }
        }
    }
}
