# Kinpin

Your people, pinned. A family location app: a live map of your circle, alerts when people arrive or leave places, speed and low-battery alerts, curfews, check-ins, an SOS button and crash detection.

- **Android:** the Kinpin app (APK) shares location in the background and shows alerts as notifications.
- **iPhone:** the web app at https://madwad5446.github.io/kinpin/ (Add to Home Screen). It shows the map and gets push alerts. To share location with the screen off, iPhones also use the free OwnTracks app, which sends location only to Kinpin.

## Install on Android

1. On the phone, open this repo's **Releases** and download the newest `Kinpin.apk`.
2. Open it and allow your browser to install apps if Android asks.
3. Open Kinpin, start or join a circle, then go to **Circle → This phone** and tap **Fix** on anything without a ✅:
   - Location: **Allow all the time**
   - Notifications: **Allow**
   - Battery saver exception: **Allow** (otherwise Android may stop Kinpin)
   - Crash countdown screen: **Allow** (Android 14+)

Every push to `main` that changes `android/` builds a new APK (GitHub Actions). The app screens load from GitHub Pages, so web changes reach Android phones without a new APK.

## Install on iPhone

1. Open https://madwad5446.github.io/kinpin/ in Safari (or scan an invite QR code).
2. Tap Share ⬆️ → **Add to Home Screen**, then open Kinpin from the Home Screen.
3. Join with the invite code, then **Circle → Alert notifications → Turn on**.
4. For sharing with the screen off: **Circle → Share with the screen off**, install OwnTracks, tap **Connect it to Kinpin**, and allow location **Always**. OwnTracks updates after moving about a third of a mile (Significant mode), or often in Move mode.

## One-time server setup

1. **Database:** Kinpin shares the Homeroll Supabase project but keeps everything in its own `kinpin` schema. In Supabase, open **SQL Editor → New query**, paste in `supabase/setup.sql`, and press **Run**. Then add `kinpin` under **Project Settings → Data API → Exposed schemas**.
2. **Anonymous sign-ins:** check that **Authentication → Sign In / Providers → Allow anonymous sign-ins** is on.
3. **Curfews:** if the SQL run printed a notice about pg_cron, turn on **pg_cron** under **Database → Extensions** and run `setup.sql` again.
4. **iPhone push:** deploy `supabase/functions/kinpin-notify/index.ts` as an Edge Function named `kinpin-notify`, with **Verify JWT** turned off. Turn on **pg_net** under **Database → Extensions** if it is not on.
5. **iPhone background sharing:** deploy `supabase/functions/kinpin-owntracks/index.ts` as an Edge Function named `kinpin-owntracks`, with **Verify JWT** turned off.
6. **GitHub Pages:** **Settings → Pages → Deploy from a branch → main / docs**.

## How it works

- **Circles:** you can be in several circles (families). Each circle only sees its own members, locations, trails, places and alerts. Pausing is per circle.
- **Head of Household:** whoever starts a circle is its Head. A circle can have co-heads. Heads see everyone and control everything, and can give each member any of these permissions: invite people, remove members, places and curfews, circle settings, who sees who, and see trails. Heads can also lock pausing for a member (for example, a child).
- **Who sees who:** a Head (or anyone given that permission) can hide one member's location from another. A hidden person's location, trail and alerts don't reach that viewer. SOS and crash alerts always go to everyone, and Heads always see everyone.
- **Invites:** single-use 6-digit codes (member or Head of Household) that last 7 days. New members start with no extra permissions. No passwords: each phone remembers who it is.
- **Sharing:** each phone gets a private device key. Android reports about every 15–20 seconds when moving (every 8 seconds when driving) and checks in every 5 minutes when still. Spots taken while offline are sent later.
- **Places:** anyone can add places. Arriving and leaving alerts go to everyone else in the circle.
- **Speed:** an alert when someone goes over the circle's limit (80 mph unless an admin changes it), at most once every 20 minutes.
- **Curfews:** admins set "be at this place by this time" on chosen days. Checked every 5 minutes; if the person is not inside the place, everyone gets an alert.
- **SOS:** press and hold the SOS button for 2 seconds. Everyone gets an urgent alert with your location.
- **Check-in:** the ✅ button tells everyone where you are.
- **Crash detection (Android):** while driving, a hard impact followed by the car stopping starts a 30 second "Are you OK?" countdown with an alarm. If nobody taps **I'm OK**, the circle gets a crash alert with your location. Test it from **Circle → This phone → Test the countdown**. Phones can only estimate a crash, so it can miss crashes and can be set off by a hard drop.
- **Pause:** anyone can pause their location in a circle at any time; others see "Location paused".
- **Trail:** tap a person to see their trail for today or the last 7 days. Older history is deleted.

## Files

- `docs/`: the web app (map and all screens), used by both iPhone and the Android app
- `android/`: the Android app: WebView screen, background location service, alerts and crash countdown
- `supabase/setup.sql`: tables, security rules, alert logic and the curfew schedule
- `supabase/functions/kinpin-notify/`: sends alerts as push notifications to iPhones
- `supabase/functions/kinpin-owntracks/`: takes background location from the OwnTracks iPhone app
