// Kinpin web app: the map and screens for both the Android app (inside its WebView) and iPhone (Home Screen web app).
'use strict';

const sb = supabase.createClient(KINPIN.url, KINPIN.key, { db: { schema: 'kinpin' }, auth: { persistSession: true, autoRefreshToken: true } });
const NATIVE = window.KinpinAndroid || null;
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const ANDROID_WEB = !window.KinpinAndroid && /Android/i.test(navigator.userAgent);
const APK_URL = 'https://github.com/madwad5446/kinpin/releases/latest/download/Kinpin.apk';
const STANDALONE = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const COLORS = ['#F2545B', '#2E86AB', '#2A9D8F', '#FCA311', '#7B2CBF', '#E76F51', '#3A86FF', '#06A77D', '#D81159', '#5C6B73'];
const PLACE_ICONS = ['🏠', '🏢', '🏫', '🏋️', '⛪', '🛒', '👵', '⚾', '🌲', '📍'];
const ALERT_ICONS = { arrive: '🏁', leave: '🚪', speed: '💨', crash: '🚨', sos: '🆘', checkin: '✅', ok: '👍', curfew: '⏰', battery: '🪫' };
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const MS_TO_MPH = 2.23694;

const S = {
  uid: null, circles: [], mine: [], cid: null, circle: null, me: null,
  members: [], positions: {}, places: [], curfews: [], alerts: [], inside: [], hidden: [],
  tab: 'map', channel: null, markers: {}, placeLayers: [], trail: null, focus: null,
  lastFix: null, lastSent: 0, lastSentFix: null, watchId: null, sharePerm: null,
};

// ---------- small helpers ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = n => (String(n || '?').trim()[0] || '?').toUpperCase();
const ls = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
             set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } } };
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms);
}
function errMsg(e) { return (e && (e.message || e.error_description)) || String(e); }
function ago(ts) {
  if (!ts) return '';
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return 'Now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' hr ago';
  return Math.floor(s / 86400) + ' d ago';
}
function when(ts) {
  const d = new Date(ts), now = new Date();
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return t;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday ' + t;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + t;
}
function distM(a, b, c, d) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const miles = m => (m / 1609.34 < 10 ? (m / 1609.34).toFixed(1) : Math.round(m / 1609.34)) + ' mi';
function fmtTime(t) { // "22:00:00" -> "10:00 PM"
  const [h, m] = t.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function openUrl(u) { if (NATIVE && NATIVE.openUrl) NATIVE.openUrl(u); else window.open(u, '_blank'); }

// ---------- sheet ----------
function openSheet(html, mount) {
  $('#sheet').innerHTML = '<div class="grab"><i></i></div>' + html;
  $('#sheet').classList.remove('hidden'); $('#scrim').classList.remove('hidden');
  $('#sheet').scrollTop = 0;
  if (mount) mount($('#sheet'));
}
function closeSheet() { $('#sheet').classList.add('hidden'); $('#scrim').classList.add('hidden'); $('#sheet').innerHTML = ''; }
$('#scrim').onclick = closeSheet;
function colorPicker(el, current, onPick) {
  el.innerHTML = COLORS.map(c => `<button style="background:${c}" data-c="${c}" class="${c === current ? 'on' : ''}"></button>`).join('');
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    el.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); onPick(b.dataset.c);
  };
}

// ---------- map ----------
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([44.26, -88.4], 11);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '© OpenStreetMap',
}).addTo(map);

function memberById(id) { return S.members.find(m => m.id === id); }
const isHead = () => S.me?.role === 'head';
const perm = p => !!S.me && (S.me.role === 'head' || !!S.me['can_' + p]);
const PERMS = [
  ['invite', '✉️', 'Invite people', 'Make member join codes'],
  ['remove', '🚪', 'Remove members', 'Take people out of the circle'],
  ['places', '📍', 'Places and curfews', 'Add or change places and curfews'],
  ['settings', '⚙️', 'Circle settings', 'Circle name and speed alert'],
  ['visibility', '👁️', 'Who sees who', 'Hide people\'s locations from others'],
  ['history', '🧭', 'See trails', 'View other people\'s location history'],
];
function hiddenFromMe(m) {
  return !!S.me && !isHead() && m.id !== S.me.id && S.hidden.some(h => h.viewer_id === S.me.id && h.target_id === m.id);
}
function canTrail(m) {
  return !!S.me && (m.id === S.me.id || isHead() || (S.me.can_history && !hiddenFromMe(m)));
}
function placeById(id) { return S.places.find(p => p.id === id); }
function isStale(p) { return !p || Date.now() - new Date(p.updated_at).getTime() > 30 * 60000; }

function pinIcon(m, p) {
  const bat = p && p.battery != null
    ? `<div class="pin-bat ${p.battery < 20 && !p.charging ? 'low' : ''}">${p.charging ? '⚡' : ''}${p.battery}%</div>` : '';
  return L.divIcon({
    className: '', iconSize: [46, 46], iconAnchor: [5, 52],
    html: `<div class="pin-wrap"><div class="pin ${isStale(p) ? 'stale' : ''}" style="background:${esc(m.color)}"><span>${esc(initial(m.name))}</span></div>${bat}</div>`,
  });
}
function drawMarkers() {
  const seen = new Set();
  for (const m of S.members) {
    const p = S.positions[m.id];
    if (!p) continue;
    seen.add(m.id);
    let mk = S.markers[m.id];
    if (!mk) {
      mk = S.markers[m.id] = L.marker([p.lat, p.lng], { icon: pinIcon(m, p), zIndexOffset: 500 }).addTo(map);
      mk.on('click', () => personSheet(m.id));
    } else {
      mk.setLatLng([p.lat, p.lng]); mk.setIcon(pinIcon(m, p));
    }
  }
  for (const id of Object.keys(S.markers)) if (!seen.has(id)) { map.removeLayer(S.markers[id]); delete S.markers[id]; }
}
function drawPlaces() {
  S.placeLayers.forEach(l => map.removeLayer(l)); S.placeLayers = [];
  for (const p of S.places) {
    S.placeLayers.push(L.circle([p.lat, p.lng], { radius: p.radius_m, color: '#14213D', weight: 1.5, fillOpacity: .08 }).addTo(map));
    S.placeLayers.push(L.marker([p.lat, p.lng], {
      interactive: false, zIndexOffset: -100,
      icon: L.divIcon({ className: '', iconSize: null, html: `<div class="place-label">${esc(p.icon)} ${esc(p.name)}</div>` }),
    }).addTo(map));
  }
}
function fitAll() {
  const pts = Object.values(S.positions).map(p => [p.lat, p.lng]);
  if (!pts.length) { S.places.length && map.setView([S.places[0].lat, S.places[0].lng], 13); return; }
  const sheet = $('#people').classList.contains('hidden') ? 0 : $('#people').offsetHeight;
  map.fitBounds(pts, { paddingTopLeft: [50, 90], paddingBottomRight: [80, sheet + 50], maxZoom: 15 });
}
function setSheetHeight() {
  const h = $('#people').classList.contains('hidden') ? 0 : $('#people').offsetHeight;
  document.documentElement.style.setProperty('--sheet-h', h + 'px');
  map.invalidateSize();
}

// ---------- status of a person ----------
function statusOf(m) {
  if (m.paused) return { txt: 'Location paused', cls: '' };
  const p = S.positions[m.id];
  if (!p && hiddenFromMe(m)) return { txt: 'Location not shared with you', cls: '' };
  if (!p) return { txt: 'No location yet', cls: '' };
  const age = Date.now() - new Date(p.updated_at).getTime();
  const tail = ' · ' + ago(p.updated_at);
  if (p.speed != null && p.speed > 4.5 && age < 3 * 60000) {
    return { txt: `Driving · ${Math.round(p.speed * MS_TO_MPH)} mph${tail}`, cls: 'drive' };
  }
  const at = p.place_id && placeById(p.place_id);
  if (at) return { txt: `At ${at.name}${tail}`, cls: '' };
  let best = null;
  for (const pl of S.places) {
    const d = distM(p.lat, p.lng, pl.lat, pl.lng);
    if (!best || d < best.d) best = { d, pl };
  }
  if (best && best.d < 16000) return { txt: `${miles(best.d)} from ${best.pl.name}${tail}`, cls: '' };
  return { txt: 'Away' + tail, cls: '' };
}
function batteryHtml(p) {
  if (!p || p.battery == null) return '';
  return `<div class="bat ${p.battery < 20 && !p.charging ? 'low' : ''}">${p.charging ? '⚡' : '🔋'} ${p.battery}%</div>`;
}

// ---------- people list ----------
function renderPeople() {
  const list = [...S.members].sort((a, b) => (a.id === S.me?.id ? -1 : b.id === S.me?.id ? 1 : a.name.localeCompare(b.name)));
  $('#peopleList').innerHTML = list.map(m => {
    const st = statusOf(m);
    return `<button class="person" data-id="${m.id}">
      <div class="av" style="background:${esc(m.color)}">${esc(initial(m.name))}</div>
      <div class="info"><div class="nm">${esc(m.name)}${m.id === S.me?.id ? '<span class="tag">You</span>' : ''}</div>
      <div class="st ${st.cls}">${esc(st.txt)}</div></div>${batteryHtml(S.positions[m.id])}</button>`;
  }).join('') || '<div class="empty">Nobody here yet</div>';
  setSheetHeight();
}
$('#peopleList').onclick = e => {
  const b = e.target.closest('.person'); if (!b) return;
  const p = S.positions[b.dataset.id];
  if (p) map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15));
  personSheet(b.dataset.id);
};
$('#peopleGrab').onclick = () => {
  const l = $('#peopleList'); l.style.maxHeight = l.style.maxHeight ? '' : '72px'; setSheetHeight();
};

function personSheet(id) {
  const m = memberById(id); if (!m) return;
  const p = S.positions[id], st = statusOf(m);
  const dirUrl = p ? (IOS ? `https://maps.apple.com/?daddr=${p.lat},${p.lng}` : `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`) : '';
  openSheet(`
    <div style="display:flex;gap:12px;align-items:center;margin-bottom:10px">
      <div class="av" style="background:${esc(m.color)};width:54px;height:54px;font-size:22px">${esc(initial(m.name))}</div>
      <div><h3>${esc(m.name)}</h3><div style="color:var(--soft)">${esc(st.txt)}</div></div></div>
    ${p ? `<div class="card">
      <div class="row"><div class="ico">🕒</div><div class="grow">Updated<div class="sub">${esc(when(p.updated_at))}</div></div></div>
      ${p.battery != null ? `<div class="row"><div class="ico">${p.charging ? '⚡' : '🔋'}</div><div class="grow">Battery<div class="sub">${p.battery}%${p.charging ? ', charging' : ''}</div></div></div>` : ''}
      ${p.speed != null ? `<div class="row"><div class="ico">💨</div><div class="grow">Speed<div class="sub">${Math.round(p.speed * MS_TO_MPH)} mph</div></div></div>` : ''}
      ${p.accuracy != null ? `<div class="row"><div class="ico">🎯</div><div class="grow">Accuracy<div class="sub">within ${Math.round(p.accuracy * 3.281)} ft</div></div></div>` : ''}
    </div>
    ${canTrail(m) ? `<h2 style="margin-left:2px">Trail</h2>
    <div class="btns" style="margin-top:0"><button class="btn ghost" data-trail="1">Today</button><button class="btn ghost" data-trail="7">7 days</button>
    ${S.trail ? '<button class="btn ghost" data-trail="0">Hide</button>' : ''}</div>
    <div class="btns"><button class="btn coral" id="replayBtn">▶ Replay their day</button></div>` : ''}
    <div class="btns"><button class="btn" id="dirBtn">Directions</button></div>` : '<div class="empty">No location shared yet.</div>'}
  `, el => {
    el.querySelectorAll('[data-trail]').forEach(b => b.onclick = () => { closeSheet(); showTrail(id, +b.dataset.trail); });
    const d = el.querySelector('#dirBtn'); if (d) d.onclick = () => openUrl(dirUrl);
    const rb = el.querySelector('#replayBtn'); if (rb) rb.onclick = () => { closeSheet(); startReplay(id); };
  });
}

// ---------- replay a day ----------
// Plays someone's trail for one day as an animation, with a clock. Long still periods
// (at home, at work) are squeezed so the drives take up most of the playback.
const REPLAY_GAP_CAP = 4 * 60000;        // a still stretch plays back as at most 4 minutes
const REPLAY_SPEEDS = [1, 5, 15];        // minutes of the day per second of playback
let R = null;

async function startReplay(id, dayOffset = 0) {
  const m = memberById(id); if (!m) return;
  if (R) stopReplay(false);
  setTab('map');
  ['#people', '#fab', '#top', '#tabs'].forEach(s => $(s).classList.add('hidden'));
  if (S.trail) { map.removeLayer(S.trail); S.trail = null; }
  R = { id, m, day: dayOffset, speed: +(ls.get('kinpin.replaySpeed') || 5), playing: false, v: 0, follow: true, layers: [] };

  const days = [...Array(7)].map((_, i) => {
    const d = new Date(); d.setDate(d.getDate() - i);
    return i === 0 ? 'Today' : i === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' });
  });
  const bar = $('#playBar');
  bar.innerHTML = `
    <div style="display:flex;gap:6px;overflow-x:auto;padding-bottom:8px">${days.map((d, i) =>
      `<button class="chip ${i === dayOffset ? 'on' : ''}" data-day="${i}">${d}</button>`).join('')}</div>
    <div style="display:flex;align-items:center;gap:12px">
      <button id="rpPlay" class="playbtn" aria-label="Play">▶</button>
      <input type="range" id="rpSlider" min="0" max="1000" value="0" style="flex:1">
    </div>
    <div style="display:flex;align-items:center;gap:6px;margin-top:10px">
      ${REPLAY_SPEEDS.map((x, i) => `<button class="chip ${x === R.speed ? 'on' : ''}" data-speed="${x}" title="${x} minutes per second">${['🐢 ', '', '🐇 '][i]}${x}×</button>`).join('')}
      <span style="flex:1"></span>
      <button class="chip on" id="rpFollow" title="Follow">🎯</button>
      <button class="chip" id="rpClose">Done</button>
    </div>`;
  bar.classList.remove('hidden');
  $('#playClock').classList.remove('hidden');
  const fit = () => { $('#map').style.bottom = Math.max(0, innerHeight - bar.getBoundingClientRect().top + 12) + 'px'; map.invalidateSize({ animate: false }); };
  fit(); R.onResize = fit; addEventListener('resize', fit);

  bar.querySelectorAll('[data-day]').forEach(b => b.onclick = () => startReplay(id, +b.dataset.day));
  bar.querySelectorAll('[data-speed]').forEach(b => b.onclick = () => {
    R.speed = +b.dataset.speed; ls.set('kinpin.replaySpeed', R.speed);
    bar.querySelectorAll('[data-speed]').forEach(x => x.classList.toggle('on', x === b));
  });
  $('#rpFollow').onclick = () => { R.follow = !R.follow; $('#rpFollow').classList.toggle('on', R.follow); if (R.follow) drawReplay(true); };
  $('#rpClose').onclick = () => stopReplay(true);
  $('#rpPlay').onclick = () => replayPlay(!R.playing);
  const sl = $('#rpSlider');
  sl.oninput = () => { replayPlay(false); R.v = sl.value / 1000 * R.total; drawReplay(); };
  R.onDrag = () => { if (R && R.playing && R.follow) { R.follow = false; $('#rpFollow').classList.remove('on'); } };
  map.on('dragstart', R.onDrag);

  // load the day
  const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - dayOffset);
  const to = new Date(from); to.setDate(to.getDate() + 1);
  $('#playClock').innerHTML = `<div class="t">…</div><div class="s">${esc(m.name)} · loading</div>`;
  const { data, error } = await sb.from('history').select('lat,lng,speed,recorded_at').eq('member_id', id)
    .gte('recorded_at', from.toISOString()).lt('recorded_at', to.toISOString()).order('recorded_at').limit(10000);
  if (!R || R.id !== id || R.day !== dayOffset) return;
  if (error) { toast(errMsg(error)); return; }
  if (!data.length) {
    $('#playClock').innerHTML = `<div class="t">—</div><div class="s">${esc(m.name)} · no trail for ${esc(days[dayOffset].toLowerCase())}</div>`;
    $('#rpPlay').disabled = true; sl.disabled = true;
    return;
  }
  R.pts = data.map(r => ({ lat: r.lat, lng: r.lng, t: new Date(r.recorded_at).getTime(), speed: r.speed }));
  R.vt = [0];
  for (let i = 1; i < R.pts.length; i++) R.vt.push(R.vt[i - 1] + Math.min(R.pts[i].t - R.pts[i - 1].t, REPLAY_GAP_CAP));
  R.total = Math.max(1, R.vt[R.vt.length - 1]);
  const ll = R.pts.map(p => [p.lat, p.lng]);
  R.layers.push(L.polyline(ll, { color: m.color, weight: 4, opacity: .25 }).addTo(map));
  R.done = L.polyline([], { color: m.color, weight: 5, opacity: .95 }).addTo(map);
  R.layers.push(R.done);
  R.marker = L.marker(ll[0], { icon: pinIcon(m, { updated_at: new Date().toISOString() }), zIndexOffset: 2000 }).addTo(map);
  R.layers.push(R.marker);
  map.fitBounds(ll, { padding: [40, 40], maxZoom: 16 });
  // hide the live pins while replaying
  Object.values(S.markers).forEach(mk => mk.setOpacity(0.25));
  drawReplay();
  replayPlay(true);
}

function replayPlay(on) {
  if (!R || !R.pts) return;
  if (on && R.v >= R.total) R.v = 0;
  R.playing = on;
  $('#rpPlay').textContent = on ? '❚❚' : '▶';
  cancelAnimationFrame(R.raf);
  if (!on) return;
  let last = performance.now();
  const step = now => {
    if (!R || !R.playing) return;
    R.v = Math.min(R.total, R.v + (now - last) * R.speed * 60);   // speed = minutes of day per second
    last = now;
    drawReplay();
    if (R.v >= R.total) { replayPlay(false); return; }
    R.raf = requestAnimationFrame(step);
  };
  R.raf = requestAnimationFrame(step);
}

function drawReplay(recenter) {
  const { pts, vt } = R;
  let i = 0, lo = 0, hi = vt.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (vt[mid] <= R.v) { i = mid; lo = mid + 1; } else hi = mid - 1; }
  const a = pts[i], b = pts[Math.min(i + 1, pts.length - 1)];
  const span = vt[Math.min(i + 1, vt.length - 1)] - vt[i];
  const f = span > 0 ? Math.min(1, (R.v - vt[i]) / span) : 0;
  const pos = [a.lat + (b.lat - a.lat) * f, a.lng + (b.lng - a.lng) * f];
  const t = a.t + (b.t - a.t) * f;
  R.marker.setLatLng(pos);
  R.done.setLatLngs([...pts.slice(0, i + 1).map(p => [p.lat, p.lng]), pos]);
  $('#rpSlider').value = Math.round(R.v / R.total * 1000);

  // what they were doing
  let what = '';
  const dt = (b.t - a.t) / 1000, moved = distM(a.lat, a.lng, b.lat, b.lng);
  const mph = (a.speed != null ? a.speed : dt > 0 ? moved / dt : 0) * MS_TO_MPH;
  const at = S.places.find(p => distM(p.lat, p.lng, pos[0], pos[1]) <= p.radius_m);
  if (mph >= 10) what = `Driving · ${Math.round(mph)} mph`;
  else if (at) what = `At ${at.icon} ${at.name}`;
  else if (mph >= 2) what = 'Moving';
  else what = 'Stopped';
  $('#playClock').innerHTML = `<div class="t">${new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</div>
    <div class="s"><span style="color:${esc(R.m.color)}">●</span> ${esc(R.m.name)} · ${esc(what)}</div>`;

  if (R.follow && (recenter || !map.getBounds().pad(-0.2).contains(pos))) map.panTo(pos, { animate: false });
}

function stopReplay(backToPerson) {
  if (!R) return;
  const id = R.id;
  cancelAnimationFrame(R.raf);
  R.layers.forEach(l => map.removeLayer(l));
  removeEventListener('resize', R.onResize);
  map.off('dragstart', R.onDrag);
  R = null;
  Object.values(S.markers).forEach(mk => mk.setOpacity(1));
  $('#playBar').classList.add('hidden'); $('#playClock').classList.add('hidden');
  $('#map').style.bottom = '';
  $('#tabs').classList.remove('hidden');
  setTab('map');
  if (backToPerson) personSheet(id);
}

async function showTrail(id, days) {
  if (S.trail) { map.removeLayer(S.trail); S.trail = null; }
  if (!days) return;
  const since = new Date(); if (days === 1) since.setHours(0, 0, 0, 0); else since.setDate(since.getDate() - days);
  const { data, error } = await sb.from('history').select('lat,lng,recorded_at').eq('member_id', id)
    .gte('recorded_at', since.toISOString()).order('recorded_at').limit(5000);
  if (error) return toast(errMsg(error));
  if (!data.length) return toast('No trail for that time yet');
  const m = memberById(id), pts = data.map(r => [r.lat, r.lng]);
  S.trail = L.layerGroup([
    L.polyline(pts, { color: m?.color || '#14213D', weight: 4, opacity: .85 }),
    L.circleMarker(pts[0], { radius: 6, color: '#fff', weight: 2, fillColor: m?.color, fillOpacity: 1 })
      .bindTooltip('Start ' + when(data[0].recorded_at)),
  ]).addTo(map);
  map.fitBounds(pts, { padding: [50, 50] });
  toast(`${m?.name || ''}: ${data.length} points since ${days === 1 ? 'midnight' : days + ' days ago'}`);
}

// ---------- alerts ----------
const seenKey = () => 'kinpin.seen.' + S.cid;
function unseenCount() {
  const seen = +(ls.get(seenKey()) || 0);
  return S.alerts.filter(a => a.id > seen && memberById(a.member_id)?.id !== S.me?.id).length;
}
function renderBadge() {
  const n = unseenCount(), b = $('#alertBadge');
  b.textContent = n > 9 ? '9+' : n; b.classList.toggle('hidden', !n || S.tab === 'alerts');
}
function renderAlerts() {
  $('#alertList').innerHTML = S.alerts.length ? '<div class="card">' + S.alerts.map(a => `
    <button class="row alert-row ${a.kind === 'sos' || a.kind === 'crash' ? 'urgent' : ''}" data-id="${a.id}">
      <div class="ico ${a.kind}">${ALERT_ICONS[a.kind] || '🔔'}</div>
      <div class="grow"><b>${esc(a.message)}</b><div class="sub">${esc(when(a.created_at))}</div></div>
      ${a.lat != null ? '<span class="chev">›</span>' : ''}</button>`).join('') + '</div>'
    : '<div class="empty">No alerts yet. You will see arrivals, departures, speeding, check-ins, curfews and SOS here.</div>';
  if (S.tab === 'alerts' && S.alerts[0]) ls.set(seenKey(), S.alerts[0].id);
  renderBadge();
}
$('#alertList').onclick = e => {
  const b = e.target.closest('.row'); if (!b) return;
  const a = S.alerts.find(x => x.id === +b.dataset.id); if (!a || a.lat == null) return;
  setTab('map');
  const mk = L.circleMarker([a.lat, a.lng], { radius: 10, color: '#F2545B', weight: 3, fillOpacity: .3 }).addTo(map)
    .bindTooltip(a.message, { permanent: true, direction: 'top' });
  map.setView([a.lat, a.lng], 16);
  setTimeout(() => map.removeLayer(mk), 15000);
};
function showBanner(a) {
  const b = $('#banner');
  b.innerHTML = `<div class="grow">${esc(a.message)}</div><button class="btn small" style="background:#fff;color:var(--coral2)">Show</button><button style="font-size:20px">✕</button>`;
  b.classList.remove('hidden');
  const [show, x] = b.querySelectorAll('button');
  show.onclick = () => {
    b.classList.add('hidden'); setTab('map');
    if (a.lat != null) map.setView([a.lat, a.lng], 16);
    const m = memberById(a.member_id); if (m) personSheet(m.id);
  };
  x.onclick = () => b.classList.add('hidden');
}

// ---------- tabs ----------
function setTab(t) {
  S.tab = t;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  ['alerts', 'places', 'circle'].forEach(p => $('#pg-' + p).classList.toggle('hidden', p !== t));
  const onMap = t === 'map';
  ['#people', '#fab', '#top'].forEach(s => $(s).classList.toggle('hidden', !onMap));
  if (t === 'alerts') renderAlerts();
  if (t === 'places') renderPlaces();
  if (t === 'circle') renderCircle();
  if (onMap) setTimeout(setSheetHeight, 0);
  renderBadge();
}
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));

// ---------- places & curfews ----------
function renderPlaces() {
  const admin = perm('places');
  const insideCount = id => S.inside.filter(r => r.place_id === id && r.inside).length;
  let h = '<div class="card">' + (S.places.map(p => `
    <button class="row" data-place="${p.id}"><div class="ico">${esc(p.icon)}</div>
      <div class="grow">${esc(p.name)}<div class="sub">${Math.round(p.radius_m * 3.281)} ft circle${insideCount(p.id) ? ` · ${insideCount(p.id)} here now` : ''}</div></div><span class="chev">›</span></button>`).join('')
    || '<div class="empty">Add Home, Work and School to get arrive and leave alerts.</div>') + '</div>';
  if (admin) h += '<div class="btns"><button class="btn" id="addPlace">＋ Add a place</button></div>';
  h += '<h2>Curfews</h2><div class="card">' + (S.curfews.map(c => {
    const m = memberById(c.member_id), p = placeById(c.place_id);
    const days = c.days.length === 7 ? 'Every day' : c.days.map(d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ');
    return `<button class="row" data-curfew="${c.id}"><div class="ico">⏰</div>
      <div class="grow">${esc(m?.name)} at ${esc(p?.name)} by ${fmtTime(c.at_time)}<div class="sub">${days}${c.active ? '' : ' · off'}</div></div>${admin ? '<span class="chev">›</span>' : ''}</button>`;
  }).join('') || '<div class="empty">A curfew alerts everyone if someone is not at a place by a set time.</div>') + '</div>';
  if (admin) h += '<div class="btns"><button class="btn ghost" id="addCurfew">＋ Add a curfew</button></div>';
  else h += '<div class="note">Your Head of Household manages places and curfews.</div>';
  $('#placesBody').innerHTML = h;
  const ap = $('#addPlace'); if (ap) ap.onclick = () => pickPlace(null);
  const ac = $('#addCurfew'); if (ac) ac.onclick = () => curfewSheet(null);
  $('#placesBody').querySelectorAll('[data-place]').forEach(b => b.onclick = () => {
    const p = placeById(b.dataset.place);
    if (admin) placeSheet(p); else { setTab('map'); map.setView([p.lat, p.lng], 16); }
  });
  if (admin) $('#placesBody').querySelectorAll('[data-curfew]').forEach(b => b.onclick = () => curfewSheet(S.curfews.find(c => c.id === b.dataset.curfew)));
}

function placeSheet(p) {
  openSheet(`<h3>${esc(p.icon)} ${esc(p.name)}</h3>
    <div class="btns"><button class="btn" id="pEdit">Edit or move</button></div>
    <div class="btns"><button class="btn ghost" id="pShow">Show on map</button><button class="btn ghost" id="pDel" style="color:var(--coral2)">Delete</button></div>`,
  el => {
    el.querySelector('#pEdit').onclick = () => { closeSheet(); pickPlace(p); };
    el.querySelector('#pShow').onclick = () => { closeSheet(); setTab('map'); map.setView([p.lat, p.lng], 16); };
    el.querySelector('#pDel').onclick = async () => {
      if (!confirm(`Delete ${p.name}? Its curfews go too.`)) return;
      const { error } = await sb.from('places').delete().eq('id', p.id);
      if (error) return toast(errMsg(error));
      closeSheet(); await loadPlaces(); renderPlaces();
    };
  });
}

let pickCircle = null;
async function pickPlace(existing) {
  setTab('map');
  ['#people', '#fab', '#top'].forEach(s => $(s).classList.add('hidden'));
  $('#tabs').classList.add('hidden');
  let icon = existing?.icon || '🏠', radius = existing?.radius_m || 150;
  const bar = $('#pickBar');
  bar.innerHTML = `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
      <div style="font-weight:700;flex:1;font-size:15px">Drag the map to put the pin on the place</div>
      <button class="btn small ghost" id="pkMe">📍 Me</button></div>
    <input class="in" id="pkName" maxlength="40" placeholder="Name (Home, Work, School…)" value="${esc(existing?.name || '')}">
    <div class="icons" id="pkIcons" style="margin-top:8px;flex-wrap:nowrap;overflow-x:auto"></div>
    <div style="display:flex;align-items:center;gap:10px;margin-top:8px"><span style="font-size:14px;color:var(--soft);white-space:nowrap">Size <b id="pkR"></b></span>
      <input type="range" id="pkRad" min="50" max="1000" step="25" value="${radius}" style="flex:1"></div>
    <div class="btns" style="margin-top:10px"><button class="btn ghost" id="pkCancel">Cancel</button><button class="btn" id="pkSave">Save</button></div>`;
  bar.classList.remove('hidden');

  // Keep the map (and so the circle) above the panel, whatever the screen or keyboard size.
  let center = null;
  const fitAbove = () => {
    const keep = center || map.getCenter();
    $('#map').style.bottom = Math.max(0, innerHeight - bar.getBoundingClientRect().top + 12) + 'px';
    map.invalidateSize({ animate: false });
    map.setView(keep, map.getZoom(), { animate: false });
  };
  fitAbove();
  if (existing) map.setView([existing.lat, existing.lng], 16);
  else {
    const me = await myLocation();
    if (me) map.setView([me.lat, me.lng], 16);
  }
  pickCircle = L.circle(map.getCenter(), { radius, color: '#F2545B', weight: 3, fillColor: '#F2545B', fillOpacity: .2 }).addTo(map);
  const pin = L.marker(map.getCenter(), { interactive: false, zIndexOffset: 1000,
    icon: L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 40], html: '<div style="font-size:40px;line-height:40px">📍</div>' }) }).addTo(map);
  const move = () => { center = map.getCenter(); pickCircle.setLatLng(center); pin.setLatLng(center); };
  map.on('move', move);
  const onResize = () => fitAbove();
  addEventListener('resize', onResize);
  $('#pkMe').onclick = async () => { const me = await myLocation(); if (me) map.setView([me.lat, me.lng], 17); else toast('Your location is not available yet'); };
  const icons = $('#pkIcons');
  icons.innerHTML = PLACE_ICONS.map(i => `<button class="${i === icon ? 'on' : ''}">${i}</button>`).join('');
  icons.onclick = e => { const b = e.target.closest('button'); if (!b) return; icon = b.textContent; icons.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
  const showR = () => { $('#pkR').textContent = Math.round(radius * 3.281) + ' ft'; pickCircle.setRadius(radius); };
  $('#pkRad').oninput = e => { radius = +e.target.value; showR(); }; showR();
  const done = () => {
    map.off('move', move); removeEventListener('resize', onResize);
    map.removeLayer(pickCircle); map.removeLayer(pin); pickCircle = null;
    bar.classList.add('hidden'); $('#tabs').classList.remove('hidden');
    $('#map').style.bottom = ''; map.invalidateSize(); setTab('places');
  };
  $('#pkCancel').onclick = done;
  $('#pkSave').onclick = async () => {
    const name = $('#pkName').value.trim(); if (!name) return toast('Give the place a name');
    const c = map.getCenter();
    const row = { circle_id: S.cid, name, icon, lat: c.lat, lng: c.lng, radius_m: radius };
    const q = existing ? sb.from('places').update(row).eq('id', existing.id) : sb.from('places').insert(row);
    const { error } = await q;
    if (error) return toast(errMsg(error));
    await loadPlaces(); done(); toast(`${name} saved`);
  };
}

function curfewSheet(c) {
  if (!S.places.length) return toast('Add a place first');
  let days = c ? [...c.days] : [0, 1, 2, 3, 4, 5, 6];
  openSheet(`<h3>${c ? 'Edit curfew' : 'New curfew'}</h3>
    <label class="f">Who</label><select class="in" id="cfWho">${S.members.map(m => `<option value="${m.id}" ${c?.member_id === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
    <label class="f">Must be at</label><select class="in" id="cfWhere">${S.places.map(p => `<option value="${p.id}" ${c?.place_id === p.id ? 'selected' : ''}>${esc(p.icon)} ${esc(p.name)}</option>`).join('')}</select>
    <label class="f">By</label><input class="in" type="time" id="cfAt" value="${c ? c.at_time.slice(0, 5) : '22:00'}">
    <label class="f">Days</label><div class="days" id="cfDays"></div>
    ${c ? `<div class="row" style="padding:14px 2px"><div class="grow">Curfew on</div><button class="switch ${c.active ? 'on' : ''}" id="cfOn"></button></div>` : ''}
    <div class="btns">${c ? '<button class="btn ghost" id="cfDel" style="color:var(--coral2)">Delete</button>' : ''}<button class="btn" id="cfSave">Save</button></div>
    <div class="note">Kinpin checks at the curfew time. If they are not inside the place, everyone in the circle gets an alert.</div>`,
  el => {
    const dd = el.querySelector('#cfDays');
    const draw = () => dd.innerHTML = DAY_LETTERS.map((l, i) => `<button data-d="${i}" class="${days.includes(i) ? 'on' : ''}">${l}</button>`).join('');
    draw();
    dd.onclick = e => { const b = e.target.closest('button'); if (!b) return; const d = +b.dataset.d; days = days.includes(d) ? days.filter(x => x !== d) : [...days, d].sort(); draw(); };
    const on = el.querySelector('#cfOn'); if (on) on.onclick = () => on.classList.toggle('on');
    el.querySelector('#cfSave').onclick = async () => {
      if (!days.length) return toast('Pick at least one day');
      const row = { circle_id: S.cid, member_id: el.querySelector('#cfWho').value, place_id: el.querySelector('#cfWhere').value,
        at_time: el.querySelector('#cfAt').value + ':00', days, active: on ? on.classList.contains('on') : true, last_checked: null };
      const { error } = c ? await sb.from('curfews').update(row).eq('id', c.id) : await sb.from('curfews').insert(row);
      if (error) return toast(errMsg(error));
      closeSheet(); await loadCurfews(); renderPlaces();
    };
    const del = el.querySelector('#cfDel');
    if (del) del.onclick = async () => {
      const { error } = await sb.from('curfews').delete().eq('id', c.id);
      if (error) return toast(errMsg(error));
      closeSheet(); await loadCurfews(); renderPlaces();
    };
  });
}

// ---------- circle page ----------
function nativeStatus() {
  if (!NATIVE) return null;
  try { return JSON.parse(NATIVE.getStatus()); } catch (e) { return null; }
}
function shareWanted() { return ls.get('kinpin.share') !== 'off'; }

function renderCircle() {
  const head = isHead();
  const locked = S.me.pause_locked && !head;
  $('#circleTitle').textContent = S.circle?.name || 'Circle';
  let h = '';

  // me
  h += `<h2>You</h2><div class="card">
    <button class="row" id="meEdit"><div class="av" style="background:${esc(S.me.color)};width:36px;height:36px;font-size:15px">${esc(initial(S.me.name))}</div>
      <div class="grow">${esc(S.me.name)}<div class="sub">${head ? 'Head of Household' : 'Member'} · tap to change name or color</div></div><span class="chev">›</span></button>
    <div class="row"><div class="ico">⏸️</div><div class="grow">Pause my location<div class="sub">${locked ? 'Turned off by your Head of Household' : `Only for ${esc(S.circle.name)}. Your other circles are not affected.`}</div></div>
      <button class="switch ${S.me.paused ? 'on' : ''}" id="pauseSw" ${locked ? 'disabled style="opacity:.4"' : ''}></button></div></div>`;
  if (!head) {
    const mine = PERMS.filter(([k]) => S.me['can_' + k]).map(p => p[2]);
    h += `<div class="note">${mine.length ? 'You can: ' + esc(mine.join(', ')) + '.' : 'Your Head of Household manages this circle.'}</div>`;
  }

  // this phone
  h += '<h2>This phone</h2>';
  const ns = nativeStatus();
  if (ns) {
    const item = (ok, ico, label, sub, fix) => `<div class="row"><div class="ico">${ok ? '✅' : ico}</div><div class="grow">${label}<div class="sub">${sub}</div></div>${!ok && fix ? `<button class="btn small" data-fix="${fix}">Fix</button>` : ''}</div>`;
    h += `<div class="card">
      <div class="row"><div class="ico">📡</div><div class="grow">Share my location<div class="sub">${ns.tracking ? 'On, even when the app is closed' : 'Off'}</div></div>
        <button class="switch ${ns.tracking ? 'on' : ''}" id="shareSw"></button></div>
      ${item(ns.fine, '📍', 'Precise location', ns.fine ? 'Allowed' : 'Needed for the map', 'perm')}
      ${item(ns.background, '🌙', 'Location all the time', ns.background ? 'Allowed' : 'Pick "Allow all the time"', 'bg')}
      ${item(ns.notifications, '🔔', 'Notifications', ns.notifications ? 'Allowed' : 'Needed for alerts', 'notif')}
      ${item(!ns.batteryOptimized, '🔋', 'Battery saver exception', !ns.batteryOptimized ? 'Kinpin can run in the background' : 'Android may stop Kinpin', 'battery')}
      ${item(ns.fullScreen !== false, '🚨', 'Crash countdown screen', ns.fullScreen !== false ? 'Allowed' : 'Lets "Are you OK?" show over the lock screen', 'fullscreen')}
    </div>
    <div class="card" style="margin-top:12px">
      <div class="row"><div class="ico">🚗</div><div class="grow">Crash detection<div class="sub">A hard impact at 25+ mph followed by a sudden stop starts a 30 second "Are you OK?" countdown. No answer alerts your circle.</div></div>
        <button class="switch ${ns.crash ? 'on' : ''}" id="crashSw"></button></div>
      ${ns.crashLog ? `<div class="row" style="align-items:flex-start"><div class="ico">📋</div><div class="grow">Recent crash checks<div class="sub" style="white-space:pre-line">${esc(ns.crashLog)}</div></div></div>` : ''}
      <button class="row" id="crashTest"><div class="ico">🧪</div><div class="grow">Test the countdown<div class="sub">Nothing is sent to your circle</div></div><span class="chev">›</span></button>
    </div>`;
  } else {
    const perm = S.sharePerm;
    h += `<div class="card">
      <div class="row"><div class="ico">📡</div><div class="grow">Share my location<div class="sub">${IOS ? 'iPhone shares while Kinpin is open on screen' : 'Shares while Kinpin is open'}${perm === 'denied' ? ' · blocked in settings' : ''}</div></div>
        <button class="switch ${shareWanted() && S.watchId != null ? 'on' : ''}" id="webShareSw"></button></div>
      <div class="row"><div class="ico">🔔</div><div class="grow">Alert notifications<div class="sub" id="pushSub">${'PushManager' in window ? 'Tap to turn on' : (IOS && !STANDALONE ? 'Add Kinpin to your Home Screen first' : 'Not supported here')}</div></div>
        <button class="btn small" id="pushBtn" ${'PushManager' in window ? '' : 'disabled'}>Turn on</button></div>
    </div>
    ${ANDROID_WEB ? `<div class="note red"><b>This is the web version.</b> It only shares your location while it is open on screen. Install the Kinpin Android app to share in the background.
      <div class="btns"><a class="btn coral" href="${APK_URL}">Download the Android app</a></div>
      <div style="margin-top:10px">To keep your spot in this circle: tap <b>Invite someone → Head of Household code</b> here${S.me?.role === 'head' ? '' : ' (or ask a Head for a code)'}, then join with that code in the app using the same name. In the app, remove the old "${esc(S.me?.name || '')}" from Members.</div></div>` : ''}
    ${IOS ? `<div class="card" style="margin-top:12px">
      <button class="row" id="otBtn"><div class="ico">🌙</div><div class="grow">Share with the screen off<div class="sub">${ls.get('kinpin.ot') ? 'Set up with OwnTracks · tap to see steps again' : 'Free, one-time setup with the OwnTracks app'}</div></div><span class="chev">›</span></button></div>
      ${STANDALONE ? '' : '<div class="note">Tap Share ⬆️ then <b>Add to Home Screen</b>, and open Kinpin from there to get alert notifications.</div>'}` : ''}`;
  }

  // members
  h += '<h2>Members</h2><div class="card">' + S.members.map(m => `
    <button class="row" data-mem="${m.id}"><div class="av" style="background:${esc(m.color)};width:36px;height:36px;font-size:15px">${esc(initial(m.name))}</div>
    <div class="grow">${esc(m.name)}${m.role === 'head' ? '<span class="tag">Head</span>' : ''}${m.pause_locked ? '<span class="tag">🔒</span>' : ''}${m.paused ? '<span class="tag">Paused</span>' : ''}</div>
    ${canManage(m) ? '<span class="chev">›</span>' : ''}</button>`).join('') + '</div>';
  if (perm('invite')) h += '<div class="btns"><button class="btn" id="invBtn">＋ Invite someone</button></div>';

  // settings
  if (perm('settings')) h += `<h2>Circle settings</h2><div class="card">
    <button class="row" id="renameBtn"><div class="ico">✏️</div><div class="grow">Circle name<div class="sub">${esc(S.circle.name)}</div></div><span class="chev">›</span></button>
    <div class="row" style="flex-wrap:wrap"><div class="ico">💨</div><div class="grow">Speed alert over <b id="spdV">${S.circle.speed_limit_mph}</b> mph</div>
      <input type="range" id="spd" min="40" max="100" step="5" value="${S.circle.speed_limit_mph}" style="width:100%"></div>
    <div class="row"><div class="ico">🕒</div><div class="grow">Curfew time zone<div class="sub">${esc(S.circle.tz)}</div></div></div></div>`;

  // circles
  h += '<h2>Circles</h2><div class="card">' + S.circles.map(c => `
    <button class="row" data-cir="${c.id}"><div class="ico">${c.id === S.cid ? '✅' : '👪'}</div><div class="grow">${esc(c.name)}</div></button>`).join('') +
    `<button class="row" id="newCir"><div class="ico">＋</div><div class="grow">Start or join another circle</div></button></div>
    <div class="btns"><button class="btn ghost" id="leaveBtn" style="color:var(--coral2)">Leave ${esc(S.circle.name)}</button></div>
    <p style="text-align:center;color:var(--soft);font-size:13px;margin-top:20px">Kinpin${NATIVE && NATIVE.version ? ' ' + esc(NATIVE.version()) : ''}</p>`;
  $('#circleBody').innerHTML = h;
  wireCircle();
}

function wireCircle() {
  const B = $('#circleBody');
  $('#meEdit').onclick = meSheet;
  $('#pauseSw').onclick = async e => {
    if (S.me.pause_locked && !isHead()) return toast('Your Head of Household has turned off pausing for you');
    const v = !S.me.paused;
    const { error } = await sb.from('members').update({ paused: v }).eq('id', S.me.id);
    if (error) return toast(errMsg(error));
    S.me.paused = v; e.target.classList.toggle('on', v); toast(v ? 'Location paused for this circle' : 'Sharing again');
    if (!v) sendNow();
    refreshShareChip(); renderPeople();
  };
  B.querySelectorAll('[data-fix]').forEach(b => b.onclick = () => NATIVE.fix(b.dataset.fix));
  const ss = $('#shareSw');
  if (ss) ss.onclick = () => {
    const on = !ss.classList.contains('on');
    ls.set('kinpin.share', on ? 'on' : 'off');
    if (on) startNative(); else NATIVE.stopTracking();
    setTimeout(() => { renderCircle(); refreshShareChip(); }, 400);
  };
  const cs = $('#crashSw'); if (cs) cs.onclick = () => { NATIVE.setCrashDetection(!cs.classList.contains('on')); cs.classList.toggle('on'); };
  const ct = $('#crashTest'); if (ct) ct.onclick = () => NATIVE.testCrash();
  const ws = $('#webShareSw');
  if (ws) ws.onclick = () => {
    const on = !ws.classList.contains('on');
    ls.set('kinpin.share', on ? 'on' : 'off');
    if (on) startWebSharing(true); else stopWebSharing();
    ws.classList.toggle('on', on); refreshShareChip();
  };
  const pb = $('#pushBtn'); if (pb) pb.onclick = turnOnPush;
  const ot = $('#otBtn'); if (ot) ot.onclick = ownTracksSheet;
  if (!NATIVE && 'PushManager' in window) pushState();
  B.querySelectorAll('[data-mem]').forEach(b => b.onclick = () => { const m = memberById(b.dataset.mem); if (canManage(m)) memberSheet(m); });
  const inv = $('#invBtn'); if (inv) inv.onclick = inviteSheet;
  const rn = $('#renameBtn');
  if (rn) rn.onclick = async () => {
    const n = prompt('Circle name', S.circle.name); if (!n || !n.trim()) return;
    const { error } = await sb.from('circles').update({ name: n.trim().slice(0, 60) }).eq('id', S.cid);
    if (error) return toast(errMsg(error));
    await loadCircles(); S.circle = S.circles.find(c => c.id === S.cid); $('#circleName').textContent = S.circle.name; renderCircle();
  };
  const sp = $('#spd');
  if (sp) {
    sp.oninput = () => $('#spdV').textContent = sp.value;
    sp.onchange = async () => {
      const { error } = await sb.from('circles').update({ speed_limit_mph: +sp.value }).eq('id', S.cid);
      if (error) return toast(errMsg(error));
      S.circle.speed_limit_mph = +sp.value; toast('Speed alert set to ' + sp.value + ' mph');
    };
  }
  B.querySelectorAll('[data-cir]').forEach(b => b.onclick = () => { if (b.dataset.cir !== S.cid) { openCircle(b.dataset.cir); setTab('map'); } });
  $('#newCir').onclick = () => showWelcome(true);
  $('#leaveBtn').onclick = async () => {
    if (!confirm(`Leave ${S.circle.name}? You will stop sharing with them.`)) return;
    const { error } = await sb.rpc('leave_circle', { p_circle: S.cid });
    if (error) return toast(errMsg(error));
    ls.set('kinpin.circle', ''); location.reload();
  };
}

function meSheet() {
  let color = S.me.color;
  openSheet(`<h3>Your profile</h3><label class="f">Name</label><input class="in" id="meName" maxlength="40" value="${esc(S.me.name)}">
    <label class="f">Color</label><div class="colors" id="meColors"></div>
    <div class="btns"><button class="btn" id="meSave">Save</button></div>`, el => {
    colorPicker(el.querySelector('#meColors'), color, c => color = c);
    el.querySelector('#meSave').onclick = async () => {
      const name = el.querySelector('#meName').value.trim(); if (!name) return;
      const { error } = await sb.from('members').update({ name, color }).eq('id', S.me.id);
      if (error) return toast(errMsg(error));
      closeSheet(); await loadMembers(); renderAll(); renderCircle();
    };
  });
}

function canManage(m) {
  if (!m || !S.me || m.id === S.me.id) return isHead() && S.members.filter(x => x.role === 'head').length > 1 && m?.id === S.me?.id;
  return isHead() || perm('visibility') || (perm('remove') && m.role !== 'head');
}

function memberSheet(m) {
  const head = isHead(), self = m.id === S.me.id;
  const others = S.members.filter(x => x.id !== m.id);
  const hiddenFrom = v => S.hidden.some(h => h.viewer_id === v.id && h.target_id === m.id);
  const sw = (id, on, ico, label, sub, dis) => `<div class="row"><div class="ico">${ico}</div><div class="grow">${label}<div class="sub">${sub}</div></div>
    <button class="switch ${on ? 'on' : ''}" data-sw="${id}" ${dis ? 'disabled style="opacity:.4"' : ''}></button></div>`;
  let h = `<div style="display:flex;gap:12px;align-items:center;margin-bottom:6px">
    <div class="av" style="background:${esc(m.color)};width:50px;height:50px;font-size:20px">${esc(initial(m.name))}</div>
    <div><h3>${esc(m.name)}</h3><div style="color:var(--soft)">${m.role === 'head' ? 'Head of Household' : 'Member'}</div></div></div>`;
  if (head) {
    h += `<div class="card">${sw('role', m.role === 'head', '👑', 'Head of Household', 'Full control of this circle, sees everyone')}</div>`;
    if (m.role !== 'head') {
      h += '<h2>Permissions</h2><div class="card">' + PERMS.map(([k, ico, label, sub]) => sw('can_' + k, m['can_' + k], ico, label, sub)).join('') + '</div>';
      h += `<h2>Pausing</h2><div class="card">${sw('pause_locked', m.pause_locked, '🔒', 'Lock pausing', `${esc(m.name)} cannot pause their location`)}</div>`;
    }
  }
  if (perm('visibility') && !self) {
    h += `<h2>Who can see ${esc(m.name)}</h2><div class="card">` + others.map(v => v.role === 'head'
      ? sw('-', true, '👑', esc(v.name), 'Heads always see everyone', true)
      : sw('see:' + v.id, !hiddenFrom(v), `<span style="color:${esc(v.color)}">●</span>`, esc(v.name), hiddenFrom(v) ? 'Hidden: no location, trail or alerts' : 'Can see location and alerts')).join('') + '</div>';
    h += '<p style="color:var(--soft);font-size:13px;margin:8px 4px 0">SOS and crash alerts always go to everyone in the circle.</p>';
  }
  if (!self && perm('remove') && (m.role !== 'head' || head)) {
    h += '<div class="btns"><button class="btn ghost" id="mRemove" style="color:var(--coral2)">Remove from circle</button></div>';
  }
  openSheet(h, el => {
    el.querySelectorAll('[data-sw]').forEach(b => b.onclick = async () => {
      const key = b.dataset.sw; if (key === '-' || b.disabled) return;
      const on = !b.classList.contains('on');
      let error;
      if (key.startsWith('see:')) {
        const viewer = key.slice(4);
        ({ error } = on
          ? await sb.from('hidden_from').delete().eq('viewer_id', viewer).eq('target_id', m.id)
          : await sb.from('hidden_from').insert({ circle_id: S.cid, viewer_id: viewer, target_id: m.id }));
      } else {
        const patch = key === 'role' ? { role: on ? 'head' : 'member' } : { [key]: on };
        ({ error } = await sb.from('members').update(patch).eq('id', m.id));
      }
      if (error) return toast(errMsg(error));
      await Promise.all([loadMembers(), loadHidden()]);
      renderCircle(); renderAll();
      const fresh = memberById(m.id);
      if (fresh && canManage(fresh)) memberSheet(fresh); else closeSheet();
    });
    const rm = el.querySelector('#mRemove');
    if (rm) rm.onclick = async () => {
      if (!confirm(`Remove ${m.name}? They stop seeing everyone and their location is removed.`)) return;
      const { error } = await sb.from('members').delete().eq('id', m.id);
      if (error) return toast(errMsg(error));
      closeSheet(); await loadAll(); renderAll(); renderCircle();
    };
  });
}

function inviteSheet() {
  openSheet(`<h3>Invite someone</h3><p style="color:var(--soft)">Codes work once and last 7 days.</p>
    <div class="btns"><button class="btn" data-role="member">Member code</button>${isHead() ? '<button class="btn ghost" data-role="head">Head of Household code</button>' : ''}</div>
    <p style="color:var(--soft);font-size:13px;margin-top:8px">New members start with no extra permissions. Set them after they join.</p>
    <div id="invOut"></div>`, el => {
    el.querySelectorAll('[data-role]').forEach(b => b.onclick = async () => {
      const { data: code, error } = await sb.rpc('create_invite', { p_circle: S.cid, p_role: b.dataset.role });
      if (error) return toast(errMsg(error));
      const link = location.origin + location.pathname + '?join=' + code;
      const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
      const text = `Join "${S.circle.name}" on Kinpin. Android: install the Kinpin app and enter code ${code}. iPhone: open ${link}`;
      el.querySelector('#invOut').innerHTML = `<div class="code">${code}</div>
        <div id="qr">${qr.createImgTag(6, 8)}</div>
        <p style="text-align:center;color:var(--soft);font-size:14px;margin-top:8px">${b.dataset.role === 'head' ? 'Head of Household' : 'Member'} code. iPhone users can scan the QR code with the Camera app.</p>
        <div class="btns"><button class="btn" id="invShare">Share invite</button></div>`;
      el.querySelector('#invShare').onclick = () => shareText(text);
    });
  });
}
async function shareText(text) {
  if (NATIVE && NATIVE.share) return NATIVE.share(text);
  if (navigator.share) { try { await navigator.share({ text }); } catch (e) { /* cancelled */ } return; }
  try { await navigator.clipboard.writeText(text); toast('Invite copied'); } catch (e) { prompt('Copy this invite', text); }
}

// ---------- iPhone background sharing through the free OwnTracks app ----------
const OWNTRACKS_STORE = 'https://apps.apple.com/app/owntracks/id692424691';
function ownTracksUrl() { return KINPIN.url.replace(/\/+$/, '') + '/functions/v1/kinpin-owntracks?key=' + deviceKey(); }
function ownTracksConfigLink() {
  const cfg = {
    _type: 'configuration', mode: 3, url: ownTracksUrl(), auth: false,
    tid: (S.me?.name || 'KP').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'KP',
    monitoring: 1, locatorDisplacement: 100, locatorInterval: 300, extendedData: true,
  };
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(cfg))));
  return 'owntracks:///config?inline=' + encodeURIComponent(b64);
}
async function ownTracksSheet() {
  if (!(await ensureDevice())) return;
  openSheet(`<h3>🌙 Share with the screen off</h3>
    <p style="color:var(--soft)">iPhone does not let web apps use location in the background. The free OwnTracks app can, and it sends your location only to Kinpin. It has no ads and collects no data.</p>
    <div class="card" style="margin-top:12px">
      <button class="row" id="ot1"><div class="ico">1</div><div class="grow">Install OwnTracks<div class="sub">Free on the App Store</div></div><span class="chev">›</span></button>
      <button class="row" id="ot2"><div class="ico">2</div><div class="grow">Connect it to Kinpin<div class="sub">Opens OwnTracks and fills in your settings. Tap <b>OK</b> if it asks.</div></div><span class="chev">›</span></button>
      <div class="row"><div class="ico">3</div><div class="grow">Allow location "Always"<div class="sub">When OwnTracks asks, or in Settings → OwnTracks → Location → <b>Always</b>, with Precise Location on</div></div></div>
      <div class="row"><div class="ico">4</div><div class="grow">Leave OwnTracks alone<div class="sub">It updates Kinpin when you move about a third of a mile. For a detailed trail on a drive, tap the mode button in OwnTracks and pick <b>Move</b> (uses more battery).</div></div></div>
    </div>
    <h2>Set it up by hand instead</h2>
    <p style="color:var(--soft);font-size:14px">In OwnTracks: ⓘ → Settings → Mode <b>HTTP</b>, then paste this into URL. Keep it private: it lets a phone post as you.</p>
    <div class="btns"><button class="btn ghost" id="otCopy">Copy my OwnTracks URL</button></div>`, el => {
    el.querySelector('#ot1').onclick = () => openUrl(OWNTRACKS_STORE);
    el.querySelector('#ot2').onclick = () => { ls.set('kinpin.ot', '1'); location.href = ownTracksConfigLink(); };
    el.querySelector('#otCopy').onclick = async () => {
      ls.set('kinpin.ot', '1');
      try { await navigator.clipboard.writeText(ownTracksUrl()); toast('Copied. Paste it into OwnTracks → Settings → URL'); }
      catch (e) { prompt('Copy this into OwnTracks → Settings → URL', ownTracksUrl()); }
    };
  });
}

// ---------- push (iPhone / browsers) ----------
function b64ToBytes(b64) {
  const p = '='.repeat((4 - b64.length % 4) % 4), s = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
async function pushState() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    const el = $('#pushSub'), b = $('#pushBtn');
    if (sub && el) { el.textContent = 'On for this phone'; b.textContent = 'Test'; b.onclick = () => toast('Alerts will pop up like this one 👍'); }
  } catch (e) { /* ignore */ }
}
async function turnOnPush() {
  try {
    if (IOS && !STANDALONE) return toast('Add Kinpin to your Home Screen first, then open it from there');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return toast('Notifications are blocked in Settings');
    const reg = await navigator.serviceWorker.ready;
    const { data, error } = await sb.functions.invoke('kinpin-notify', { body: { action: 'publicKey' } });
    if (error || !data?.publicKey) return toast('Push is not set up on the server yet');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(data.publicKey) });
    const j = sub.toJSON();
    await sb.from('push_subscriptions').delete().eq('endpoint', j.endpoint);
    const ins = await sb.from('push_subscriptions').insert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
    if (ins.error) return toast(errMsg(ins.error));
    toast('Notifications on'); pushState();
  } catch (e) { toast(errMsg(e)); }
}

// ---------- sharing my location ----------
function deviceKey() { return ls.get('kinpin.key.' + S.uid); }
async function ensureDevice() {
  if (deviceKey()) return deviceKey();
  const { data, error } = await sb.rpc('register_device', { p_platform: NATIVE ? 'android' : IOS ? 'ios' : 'web' });
  if (error) { toast(errMsg(error)); return null; }
  ls.set('kinpin.key.' + S.uid, data);
  return data;
}
function startNative() {
  const k = deviceKey(); if (!k) return;
  NATIVE.startTracking(KINPIN.url, KINPIN.key, k);
}
async function startSharing() {
  if (!(await ensureDevice()) || !shareWanted()) { refreshShareChip(); return; }
  if (NATIVE) startNative(); else startWebSharing(false);
  refreshShareChip();
}
async function battery() {
  try { if (navigator.getBattery) { const b = await navigator.getBattery(); return { level: Math.round(b.level * 100), charging: b.charging }; } } catch (e) { /* ignore */ }
  return null;
}
async function reportWeb(pos, force) {
  const c = pos.coords, fix = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, speed: c.speed, heading: c.heading, at: pos.timestamp };
  S.lastFix = fix;
  const moved = S.lastSentFix ? distM(S.lastSentFix.lat, S.lastSentFix.lng, fix.lat, fix.lng) : 1e9;
  if (!force && Date.now() - S.lastSent < 25000 && moved < 30) return;
  S.lastSent = Date.now(); S.lastSentFix = fix;
  const b = await battery();
  const { error } = await sb.rpc('report_location', {
    p_key: deviceKey(), p_lat: fix.lat, p_lng: fix.lng, p_accuracy: fix.acc,
    p_speed: fix.speed == null || isNaN(fix.speed) ? null : fix.speed, p_heading: fix.heading == null || isNaN(fix.heading) ? null : fix.heading,
    p_battery: b ? b.level : null, p_charging: b ? b.charging : null, p_at: new Date(fix.at || Date.now()).toISOString(),
  });
  if (error && /Unknown device/.test(error.message)) { ls.set('kinpin.key.' + S.uid, ''); await ensureDevice(); }
  refreshShareChip();
}
function startWebSharing(fromTap) {
  if (!('geolocation' in navigator) || S.watchId != null) return;
  if (!fromTap && S.sharePerm !== 'granted' && ls.get('kinpin.askedGeo') !== '1') { showShareBanner(); return; }
  ls.set('kinpin.askedGeo', '1');
  S.watchId = navigator.geolocation.watchPosition(p => { S.sharePerm = 'granted'; reportWeb(p); }, err => {
    if (err.code === 1) { S.sharePerm = 'denied'; stopWebSharing(); toast('Location is blocked. Allow it in Settings → Safari (or your browser) → Location.', 5000); }
    refreshShareChip();
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
}
function stopWebSharing() { if (S.watchId != null) navigator.geolocation.clearWatch(S.watchId); S.watchId = null; refreshShareChip(); }
function showShareBanner() {
  const b = $('#banner');
  b.innerHTML = '<div class="grow">Share your location with your circle?</div><button class="btn small" style="background:#fff;color:var(--coral2)">Share</button>';
  b.classList.remove('hidden');
  b.querySelector('button').onclick = () => { b.classList.add('hidden'); ls.set('kinpin.share', 'on'); startWebSharing(true); };
}
function sendNow() {
  if (NATIVE) { try { NATIVE.sendNow(); } catch (e) { /* ignore */ } }
  else if (S.watchId != null) navigator.geolocation.getCurrentPosition(p => reportWeb(p, true), () => {}, { enableHighAccuracy: true, timeout: 15000 });
}
async function myLocation() {
  if (NATIVE) { try { const j = JSON.parse(NATIVE.getLastLocation() || 'null'); if (j) return j; } catch (e) { /* ignore */ } }
  if (S.lastFix && Date.now() - S.lastFix.at < 120000) return S.lastFix;
  const fresh = await new Promise(res => {
    if (!('geolocation' in navigator) || NATIVE) return res(null);
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude, at: Date.now() }), () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 });
  });
  if (fresh) return fresh;
  const mine = S.me && S.positions[S.me.id];
  return mine ? { lat: mine.lat, lng: mine.lng } : null;
}
function refreshShareChip() {
  const chip = $('#shareDot'), txt = $('#shareTxt');
  let cls = 'off', t = 'Not sharing';
  if (S.me?.paused) { cls = 'warn'; t = 'Paused'; }
  else if (NATIVE) {
    const ns = nativeStatus();
    if (ns && ns.tracking) { cls = ns.background && !ns.batteryOptimized ? 'on' : 'warn'; t = cls === 'on' ? 'Sharing' : 'Needs setup'; }
  } else if (S.watchId != null) { cls = ANDROID_WEB ? 'warn' : 'on'; t = 'Sharing while open'; }
  chip.className = cls; txt.textContent = t;
}
$('#shareDot').onclick = () => setTab('circle');
window.onKinpinNative = () => { refreshShareChip(); if (S.tab === 'circle') renderCircle(); };

// ---------- SOS & check-in ----------
async function sendAlert(kind) {
  const k = deviceKey(); if (!k) return toast('This phone is not set up yet');
  const loc = await myLocation();
  const { data, error } = await sb.rpc('raise_alert', { p_key: k, p_kind: kind, p_lat: loc?.lat ?? null, p_lng: loc?.lng ?? null });
  if (error) return toast(errMsg(error));
  sendNow();
  return data;
}
(() => {
  const b = $('#sosBtn'); let t = null;
  const cancel = () => { b.classList.remove('hold'); clearTimeout(t); };
  b.addEventListener('pointerdown', e => {
    e.preventDefault(); b.classList.add('hold');
    t = setTimeout(async () => {
      cancel(); if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      await sendAlert('sos');
      openSheet(`<h3>🆘 SOS sent</h3><p>Everyone in your circle got an alert with your location.</p>
        <div class="btns"><button class="btn" id="okBtn">I'm OK now</button></div>
        <div class="btns"><button class="btn coral" id="call911">Call 911</button></div>`, el => {
        el.querySelector('#okBtn').onclick = async () => { await sendAlert('ok'); closeSheet(); toast('Told everyone you are OK'); };
        el.querySelector('#call911').onclick = () => openUrl('tel:911');
      });
    }, 2000);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, cancel));
  b.addEventListener('click', e => { e.preventDefault(); if (!b.classList.contains('hold')) toast('Press and hold SOS for 2 seconds'); });
})();
$('#checkBtn').onclick = () => openSheet(`<h3>Check in</h3><p style="color:var(--soft)">Let everyone know where you are right now.</p>
  <div class="btns"><button class="btn" id="ciGo">Check in</button></div>`, el => {
  el.querySelector('#ciGo').onclick = async () => { await sendAlert('checkin'); closeSheet(); toast('Checked in'); };
});
$('#fitBtn').onclick = fitAll;
$('#circleBtn').onclick = () => {
  if (S.circles.length < 2) return setTab('circle');
  openSheet('<h3>Switch circle</h3><div class="card">' + S.circles.map(c => `<button class="row" data-c="${c.id}"><div class="ico">${c.id === S.cid ? '✅' : '👪'}</div><div class="grow">${esc(c.name)}</div></button>`).join('') + '</div>', el => {
    el.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { closeSheet(); openCircle(b.dataset.c); });
  });
};

// ---------- loading ----------
async function loadCircles() {
  const { data: mine } = await sb.from('members').select('*').eq('user_id', S.uid);
  S.mine = mine || [];
  const ids = S.mine.map(m => m.circle_id);
  if (!ids.length) { S.circles = []; return; }
  const { data } = await sb.from('circles').select('*').in('id', ids).order('created_at');
  S.circles = data || [];
}
async function loadMembers() {
  const { data } = await sb.from('members').select('*').eq('circle_id', S.cid).order('created_at');
  S.members = data || []; S.me = S.members.find(m => m.user_id === S.uid) || S.me;
}
async function loadPositions() {
  const { data } = await sb.from('positions').select('*').eq('circle_id', S.cid);
  S.positions = {}; (data || []).forEach(p => S.positions[p.member_id] = p);
}
async function loadPlaces() {
  const { data } = await sb.from('places').select('*').eq('circle_id', S.cid).order('created_at');
  S.places = data || []; drawPlaces();
  const ids = S.members.map(m => m.id);
  if (ids.length) { const r = await sb.from('member_places').select('*').in('member_id', ids); S.inside = r.data || []; }
}
async function loadCurfews() {
  const { data } = await sb.from('curfews').select('*').eq('circle_id', S.cid).order('at_time');
  S.curfews = data || [];
}
async function loadHidden() {
  const { data } = await sb.from('hidden_from').select('*').eq('circle_id', S.cid);
  S.hidden = data || [];
}
async function loadAlerts() {
  const { data } = await sb.from('alerts').select('*').eq('circle_id', S.cid).order('id', { ascending: false }).limit(100);
  S.alerts = data || [];
}
async function loadAll() {
  await loadMembers();
  await Promise.all([loadPositions(), loadPlaces(), loadCurfews(), loadAlerts(), loadHidden()]);
}
function renderAll() {
  drawMarkers(); renderPeople(); renderBadge(); refreshShareChip();
  if (S.tab === 'alerts') renderAlerts();
  if (S.tab === 'places') renderPlaces();
}

function subscribe() {
  if (S.channel) sb.removeChannel(S.channel);
  const f = `circle_id=eq.${S.cid}`;
  S.channel = sb.channel('circle-' + S.cid)
    .on('postgres_changes', { event: '*', schema: 'kinpin', table: 'positions', filter: f }, ({ new: p, eventType }) => {
      if (eventType === 'DELETE') return;
      S.positions[p.member_id] = p; drawMarkers(); renderPeople();
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'kinpin', table: 'alerts', filter: f }, ({ new: a }) => {
      if (S.alerts.some(x => x.id === a.id)) return;
      S.alerts.unshift(a);
      const mine = a.member_id === S.me?.id;
      if (!mine) {
        if (a.kind === 'sos' || a.kind === 'crash') { showBanner(a); if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 400]); }
        else toast((ALERT_ICONS[a.kind] || '🔔') + ' ' + a.message, 4000);
      }
      if (a.kind === 'arrive' || a.kind === 'leave') loadPlaces();
      renderAlerts();
    })
    .on('postgres_changes', { event: '*', schema: 'kinpin', table: 'members', filter: f }, async () => {
      await loadAll(); drawMarkers(); renderAll(); if (S.tab === 'circle') renderCircle();
    })
    .on('postgres_changes', { event: '*', schema: 'kinpin', table: 'places', filter: f }, async () => { await loadPlaces(); renderAll(); })
    .subscribe();
}

async function openCircle(cid) {
  S.cid = cid; S.circle = S.circles.find(c => c.id === cid); ls.set('kinpin.circle', cid);
  Object.values(S.markers).forEach(m => map.removeLayer(m)); S.markers = {};
  if (S.trail) { map.removeLayer(S.trail); S.trail = null; }
  $('#circleName').textContent = S.circle.name;
  await loadAll();
  ['#tabs', '#top', '#people', '#fab'].forEach(s => $(s).classList.remove('hidden'));
  $('#welcome').classList.add('hidden');
  renderAll(); setTimeout(() => { setSheetHeight(); fitAll(); }, 50);
  subscribe();
  startSharing();
}

// ---------- welcome: start or join ----------
function showWelcome(canClose, joinCode) {
  let color = COLORS[Math.floor(Math.random() * COLORS.length)];
  const w = $('#welcomeInner');
  w.innerHTML = `
    <img class="big" src="icons/pin.svg" alt="">
    <h1>Kinpin</h1><p class="tag2">Your people, pinned.</p>
    <div class="panel" id="joinPanel">
      <h3 style="margin-bottom:4px">Join a circle</h3>
      <label class="f">Invite code</label><input class="in" id="wCode" inputmode="numeric" maxlength="6" placeholder="6-digit code" value="${esc(joinCode || '')}">
      <div id="wJoinMore"></div>
      <div class="btns"><button class="btn" id="wCheck">Continue</button></div>
    </div>
    <div class="panel">
      <h3 style="margin-bottom:4px">Start a new circle</h3>
      <label class="f">Circle name</label><input class="in" id="wCircle" maxlength="60" placeholder="Mader Family">
      <label class="f">Your name</label><input class="in" id="wName" maxlength="40" placeholder="Paul">
      <label class="f">Your color</label><div class="colors" id="wColors"></div>
      <div class="btns"><button class="btn" id="wStart">Start circle</button></div>
    </div>
    ${canClose ? '<div class="btns"><button class="btn ghost" id="wBack">Back</button></div>' : ''}
    <p style="opacity:.6;font-size:13px;text-align:center;margin-top:16px">Everyone in a circle sees each other's location. Anyone can pause sharing at any time.</p>`;
  $('#welcome').classList.remove('hidden');
  colorPicker($('#wColors'), color, c => color = c);
  if (canClose) $('#wBack').onclick = () => $('#welcome').classList.add('hidden');
  $('#wStart').onclick = async () => {
    const cn = $('#wCircle').value.trim(), n = $('#wName').value.trim();
    if (!cn || !n) return toast('Enter a circle name and your name');
    const { data, error } = await sb.rpc('create_circle', { p_name: cn, p_member_name: n, p_color: color,
      p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago' });
    if (error) return toast(errMsg(error));
    await loadCircles(); await openCircle(data);
    setTimeout(() => { setTab('places'); toast('Add Home first, then invite your family from the Circle tab', 4500); }, 600);
  };
  $('#wCheck').onclick = async () => {
    const code = $('#wCode').value.trim();
    if (!/^\d{6}$/.test(code)) return toast('Codes are 6 digits');
    const { data, error } = await sb.rpc('preview_invite', { p_code: code });
    if (error) return toast(errMsg(error));
    let jc = COLORS[Math.floor(Math.random() * COLORS.length)];
    $('#wJoinMore').innerHTML = `<p style="margin-top:10px">Joining <b>${esc(data.circle_name)}</b>${data.role === 'head' ? ' as a Head of Household' : ''}</p>
      ${data.already_member ? '' : `<label class="f">Your name</label><input class="in" id="wJName" maxlength="40">
      <label class="f">Your color</label><div class="colors" id="wJColors"></div>`}`;
    if (!data.already_member) colorPicker($('#wJColors'), jc, c => jc = c);
    const btn = $('#wCheck'); btn.textContent = 'Join';
    btn.onclick = async () => {
      const name = data.already_member ? '' : $('#wJName').value.trim();
      if (!data.already_member && !name) return toast('Enter your name');
      const r = await sb.rpc('redeem_invite', { p_code: code, p_name: name, p_color: jc });
      if (r.error) return toast(errMsg(r.error));
      history.replaceState(null, '', location.pathname);
      await loadCircles(); await openCircle(r.data);
      toast(`Welcome to ${data.circle_name}!`);
    };
  };
}

// ---------- start ----------
async function boot() {
  if (!KINPIN.url || KINPIN.url.includes('YOUR_PROJECT')) {
    document.body.innerHTML = '<p style="padding:40px;font:18px sans-serif">Kinpin is not connected to its database yet. Fill in docs/config.js.</p>';
    return;
  }
  let { data: { session } } = await sb.auth.getSession();
  if (!session) {
    const r = await sb.auth.signInAnonymously();
    if (r.error) { document.body.innerHTML = `<p style="padding:40px;font:18px sans-serif">Could not sign in: ${esc(r.error.message)}</p>`; return; }
    session = r.data.session;
  }
  S.uid = session.user.id;
  if ('serviceWorker' in navigator && !NATIVE) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.permissions) {
    try { const p = await navigator.permissions.query({ name: 'geolocation' }); S.sharePerm = p.state; p.onchange = () => { S.sharePerm = p.state; }; } catch (e) { /* ignore */ }
  }
  await loadCircles();
  const join = new URLSearchParams(location.search).get('join');
  if (!S.circles.length || join) { showWelcome(S.circles.length > 0, join); if (!S.circles.length) return; }
  const want = ls.get('kinpin.circle');
  await openCircle(S.circles.some(c => c.id === want) ? want : S.circles[0].id);
  if (location.hash === '#alerts') setTab('alerts');
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !S.cid) return;
  await loadAll(); renderAll();
  if (!NATIVE && shareWanted() && S.watchId != null) sendNow();
  refreshShareChip();
});
setInterval(() => { if (S.cid && document.visibilityState === 'visible') { renderPeople(); refreshShareChip(); } }, 30000);
addEventListener('resize', () => { if (S.tab === 'map') setSheetHeight(); });
boot();
