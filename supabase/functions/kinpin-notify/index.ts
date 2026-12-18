// Kinpin notify (deploy as kinpin-notify): sends each new alert as a push notification to everyone else in the circle.
// Called by the database (alerts_notify trigger) with a shared secret, and by the app for its push key.
// Deploy with JWT verification OFF. Push signing keys are made on first use and kept in app_secrets.
import { createClient } from "npm:@supabase/supabase-js@2";
import * as webpush from "jsr:@negrel/webpush@0.5.0";

const APP_URL = "https://madwad5446.github.io/kinpin/";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-kinpin-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

function serverKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const o = JSON.parse(raw);
      const v = o && typeof o === "object" ? (o.default ?? Object.values(o)[0]) : null;
      if (typeof v === "string") return v;
    } catch (_) { /* fall through */ }
  }
  throw new Error("No server key available to the function");
}

const db = createClient(Deno.env.get("SUPABASE_URL")!, serverKey(), {
  db: { schema: "kinpin" },
  auth: { persistSession: false, autoRefreshToken: false },
});

let server: webpush.ApplicationServer | null = null;
let publicKey = "";

async function setup() {
  if (server) return;
  const { data, error } = await db.from("app_secrets").select("value").eq("name", "vapid").maybeSingle();
  if (error) throw error;
  let exported = data?.value;
  if (!exported) {
    const fresh = await webpush.generateVapidKeys({ extractable: true });
    exported = await webpush.exportVapidKeys(fresh);
    const ins = await db.from("app_secrets").insert({ name: "vapid", value: exported });
    if (ins.error) {
      const again = await db.from("app_secrets").select("value").eq("name", "vapid").single();
      if (again.error) throw again.error;
      exported = again.data.value;
    }
  }
  const keys = await webpush.importVapidKeys(exported, { extractable: true });
  publicKey = await webpush.exportApplicationServerKey(keys);
  server = await webpush.ApplicationServer.new({ contactInformation: APP_URL, vapidKeys: keys });
}

const TITLES: Record<string, string> = {
  sos: "SOS", crash: "Possible crash", speed: "Speed alert", curfew: "Curfew",
  arrive: "Arrived", leave: "Left", checkin: "Check-in", ok: "All OK", battery: "Low battery",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    await setup();
    if (body.action === "publicKey") return json({ publicKey });

    // From the database trigger only
    const { data: sec } = await db.from("app_secrets").select("value").eq("name", "notify").maybeSingle();
    const secret = sec?.value?.secret;
    if (!secret || req.headers.get("x-kinpin-secret") !== secret) return json({ error: "Not allowed" }, 403);

    const alertId = Number(body.alert_id);
    const { data: alert } = await db.from("alerts").select("*").eq("id", alertId).maybeSingle();
    if (!alert) return json({ error: "No alert" }, 404);

    let subjectUser: string | null = null;
    if (alert.member_id) {
      const { data: m } = await db.from("members").select("user_id").eq("id", alert.member_id).maybeSingle();
      subjectUser = m?.user_id ?? null;
    }
    const urgent = alert.kind === "sos" || alert.kind === "crash";
    const { data: mems } = await db.from("members").select("id,user_id,role").eq("circle_id", alert.circle_id);
    // People hidden from seeing this person do not get their alerts (SOS and crash still go to everyone).
    let hiddenFor = new Set<string>();
    if (alert.member_id && !urgent) {
      const { data: hid } = await db.from("hidden_from").select("viewer_id").eq("target_id", alert.member_id);
      hiddenFor = new Set((hid || []).map((h) => h.viewer_id));
    }
    const users = (mems || [])
      .filter((m) => m.user_id && m.user_id !== subjectUser && (m.role === "head" || !hiddenFor.has(m.id)))
      .map((m) => m.user_id);
    const { data: circle } = await db.from("circles").select("name").eq("id", alert.circle_id).maybeSingle();
    if (!users.length) return json({ sent: 0 });
    const { data: subs } = await db.from("push_subscriptions").select("*").in("user_id", users);
    if (!subs?.length) return json({ sent: 0 });

    const payload = JSON.stringify({
      title: `Kinpin · ${TITLES[alert.kind] || "Alert"}`,
      body: circle?.name ? `${alert.message} · ${circle.name}` : alert.message,
      url: APP_URL + "#alerts",
      tag: urgent ? `urgent-${alert.id}` : `${alert.kind}-${alert.member_id}`,
      urgent,
    });

    let sent = 0;
    for (const s of subs) {
      try {
        await server!.subscribe({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } } as any)
          .pushTextMessage(payload, { ttl: 3600, urgency: urgent ? webpush.Urgency.High : webpush.Urgency.Normal } as any);
        sent++;
      } catch (e) {
        if (e instanceof webpush.PushMessageError && e.isGone()) {
          await db.from("push_subscriptions").delete().eq("id", s.id);
        } else {
          console.error("push failed", String(e));
        }
      }
    }
    return json({ sent });
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
