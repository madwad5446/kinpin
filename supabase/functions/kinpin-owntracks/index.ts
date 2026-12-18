// Kinpin owntracks (deploy as kinpin-owntracks): receives background location from the free OwnTracks iPhone app (HTTP mode)
// and passes it to report_location, so iPhones share even with the screen off.
// OwnTracks URL: https://<project>.supabase.co/functions/v1/kinpin-owntracks?key=<device key>
// Deploy with JWT verification OFF. The device key in the URL is what identifies the phone.
import { createClient } from "npm:@supabase/supabase-js@2";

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

// OwnTracks expects a JSON array back (messages for the app). We have none to send.
const ok = () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Kinpin OwnTracks receiver", { status: 200 });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!/^[0-9a-f]{48}$/.test(key)) return new Response("Bad key", { status: 401 });

  let body: unknown;
  try { body = await req.json(); } catch (_) { return ok(); }
  const items = Array.isArray(body) ? body : [body];

  for (const m of items as Record<string, unknown>[]) {
    if (!m || m._type !== "location") continue;
    const lat = num(m.lat), lng = num(m.lon), tst = num(m.tst);
    if (lat === null || lng === null || tst === null) continue;
    const vel = num(m.vel);             // km/h, left out by OwnTracks when 0
    const bs = num(m.bs);               // 1 unplugged, 2 charging, 3 full
    const { error } = await db.rpc("report_location", {
      p_key: key,
      p_lat: lat,
      p_lng: lng,
      p_accuracy: num(m.acc),
      p_speed: vel === null ? null : vel / 3.6,
      p_heading: num(m.cog),
      p_battery: num(m.batt),
      p_charging: bs === 2 || bs === 3 ? true : bs === 1 ? false : null,
      p_at: new Date(tst * 1000).toISOString(),
    });
    if (error) {
      if (/Unknown device/.test(error.message)) return new Response("Unknown device", { status: 401 });
      if (/Bad location/.test(error.message)) continue;
      console.error("report_location failed", error.message);
      return new Response("Try again later", { status: 503 });   // OwnTracks queues and retries
    }
  }
  return ok();
});
