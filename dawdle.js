{
/* Dawdle
   The idea: with T seconds left, a pace of v m/s can still cover v*T metres.
   So the barrier for that pace sits v*T metres short of the destination and closes in at speed v.
   While you are in front of it, that pace still gets you there on time.
   Driving uses expected seconds instead of metres, so fast and slow roads count properly. */

const $ = id => document.getElementById(id);
const FRAMED = window.top !== window.self;           // inside a preview frame there is no GPS or network
const COLORS = ['#157f48', '#f7b718', '#d62f3c', '#46307a'];
const INKS = ['#fff', '#2a1e00', '#fff', '#fff'];
const WIDE = matchMedia('(min-width:860px)');

const MODES = {
  walk: {label: 'Walk', icon: 'footprints', costing: 'pedestrian', by: 'dist', step: .5, paces: [['Dawdle', 3], ['Walk', 5], ['Run', 9]],
    say: ['You can dawdle', 'Walk, don’t dawdle', 'Run', 'Too late, even running'],
    next: ['until you need to walk', 'until you need to run', 'until you’ll be late']},
  bike: {label: 'Bike', icon: 'bike', costing: 'bicycle', by: 'dist', step: 1, paces: [['Cruise', 12], ['Steady', 18], ['Fast', 25]],
    say: ['You can cruise', 'Keep a steady pace', 'Ride fast', 'Too late, even riding fast'],
    next: ['until you need a steady pace', 'until you need to ride fast', 'until you’ll be late']},
  drive: {label: 'Drive', icon: 'car', costing: 'auto', by: 'time', step: 5, paces: [['Heavy traffic', 50], ['Some traffic', 75], ['Clear roads', 100]],
    say: ['Fine, even in heavy traffic', 'Fine, unless traffic is heavy', 'Only if the roads stay clear', 'Too late, even on clear roads'],
    next: ['until heavy traffic would make you late', 'until some traffic would make you late', 'until you’ll be late']},
  bus: {label: 'Bus', icon: 'bus', costing: 'bus', by: 'dist', step: 1, paces: [['Slow bus', 10], ['Usual bus', 18], ['Quick bus', 28]],
    say: ['Fine, even on a slow bus', 'Fine on a usual bus', 'Only on a quick bus', 'Too late, even on a quick bus'],
    next: ['until a slow bus would make you late', 'until a usual bus would make you late', 'until you’ll be late']}
};

/* ---------- saved settings ---------- */
const KEY = 'stay-ahead-1';                          // the app's first name; kept so saved settings still load
let S = {mode: 'walk', early: 0, paces: {}, dest: null, time: '', trip: null, sound: false};
try {
  const old = JSON.parse(localStorage.getItem(KEY) || '{}');
  if ('buffer' in old) { if (old.buffer !== 2 && !('early' in old)) old.early = old.buffer; delete old.buffer; }   // 2 used to be set for everyone without saying so
  S = {...S, ...old};
} catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };
const paceValues = m => S.paces[m] || MODES[m].paces.map(p => p[1]);

/* ---------- formatting ---------- */
const clock = ms => new Date(ms).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
const bare = ms => clock(ms).replace(/\s*[ap]\.?m\.?$/i, '');      // no am/pm, for tight spots
const dur = sec => {
  const s = Math.max(0, Math.floor(sec)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};
const dist = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${m < 1e4 ? (m / 1000).toFixed(2) : Math.round(m / 1000).toLocaleString()} km`;
const kmh = v => `${(+v).toFixed(1).replace(/\.0$/, '')} km/h`;

/* ---------- geometry ---------- */
const RAD = Math.PI / 180;
function metres(a, b) {
  const h = Math.sin((b[0] - a[0]) * RAD / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin((b[1] - a[1]) * RAD / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/* pts: [[lat,lng]], secs: optional expected seconds for each step between points */
function makeRoute(pts, secs) {
  const d = [0], c = [0];
  for (let i = 1; i < pts.length; i++) {
    const m = metres(pts[i - 1], pts[i]);
    d.push(d[i - 1] + m);
    c.push(c[i - 1] + (secs ? secs[i - 1] : m));
  }
  return {pts, d, c, len: d[d.length - 1], cost: c[c.length - 1], timed: !!secs};
}
function lerpTable(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  const n = xs.length - 1;
  if (x >= xs[n]) return ys[n];
  let lo = 0, hi = n;
  while (hi - lo > 1) { const k = (lo + hi) >> 1; if (xs[k] <= x) lo = k; else hi = k; }
  return ys[lo] + (ys[hi] - ys[lo]) * (x - xs[lo]) / ((xs[hi] - xs[lo]) || 1);
}
function pointAt(r, s) {
  s = Math.min(r.len, Math.max(0, s));
  let lo = 0, hi = r.pts.length - 1;
  while (hi - lo > 1) { const k = (lo + hi) >> 1; if (r.d[k] <= s) lo = k; else hi = k; }
  const a = r.pts[lo], b = r.pts[hi], f = (s - r.d[lo]) / ((r.d[hi] - r.d[lo]) || 1);
  const bearing = Math.atan2((b[1] - a[1]) * Math.cos(a[0] * RAD), b[0] - a[0]) / RAD;
  return {ll: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], bearing, i: lo};
}
function slice(r, from, to) {
  if (to - from < .5) return [];
  const a = pointAt(r, from), b = pointAt(r, to);
  return [a.ll, ...r.pts.slice(a.i + 1, b.i + 1), b.ll];
}
/* nearest place on the route, preferring somewhere near where you were last */
function snap(r, p, last) {
  let best = {score: Infinity};
  const kx = Math.cos(p[0] * RAD) * RAD * 6371000, ky = RAD * 6371000;
  for (let i = 1; i < r.pts.length; i++) {
    const a = r.pts[i - 1], b = r.pts[i];
    const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
    const dx = bx - ax, dy = by - ay, q = dx * dx + dy * dy;
    const f = q ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / q)) : 0;
    const off = Math.hypot(ax + dx * f, ay + dy * f), s = r.d[i - 1] + (r.d[i] - r.d[i - 1]) * f;
    const score = off + (last == null ? 0 : Math.abs(s - last) * .03);
    if (score < best.score) best = {score, off, s};
  }
  return best;
}
function decode(str, unit) {
  const out = []; let i = 0, a = 0, b = 0;
  const next = () => { let r = 0, sh = 0, c; do { c = str.charCodeAt(i++) - 63; r |= (c & 31) << sh; sh += 5; } while (c >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { a += next(); b += next(); out.push([a / unit, b / unit]); }
  return out;
}

/* ---------- the core sum ---------- */
function standing(route, s, off, mode, values, T) {
  const usual = Math.max(4, route.len / (route.cost || 1));          // m/s, only used for driving
  const remain = route.cost - lerpTable(route.d, route.c, s) + off / (route.timed ? usual : 1);
  return values.map(v => {
    const rate = MODES[mode].by === 'time' ? v / 100 : v / 3.6;
    const reach = rate * Math.max(0, T);
    return {need: remain / rate, slack: T - remain / rate, reach, remain,
      at: reach >= route.cost ? null : lerpTable(route.c, route.d, route.cost - reach)};
  });
}
const zoneOf = st => { const i = st.findIndex(x => x.slack >= 0); return i < 0 ? st.length : i; };

/* ---------- services ---------- */
async function getJSON(url, ms = 12000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, {signal: ctl.signal}); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
let noPhoton = false;
async function search(q, deep) {
  let list;
  try {
    if (noPhoton) throw new Error('skip');
    const near = here ? `&lat=${here.ll[0].toFixed(3)}&lon=${here.ll[1].toFixed(3)}` : '';
    const j = await getJSON(`https://photon.komoot.io/api/?limit=10&q=${encodeURIComponent(q)}${near}`, 6000);
    list = j.features.map(f => {
      const p = f.properties, street = [p.housenumber, p.street].filter(Boolean).join(' ');
      return {name: p.name || street || p.city || 'Unnamed place', kind: p.osm_value, area: [p.name && street, p.district, p.city, p.state, p.country],
        ll: [f.geometry.coordinates[1], f.geometry.coordinates[0]]};
    });
  } catch (e) {
    noPhoton = true;
    if (!deep) throw e;                                                // the backup, Nominatim, forbids search-as-you-type
    const box = here ? `&viewbox=${here.ll[1] - .4},${here.ll[0] + .3},${here.ll[1] + .4},${here.ll[0] - .3}` : '';
    const j = await getJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=10&q=${encodeURIComponent(q)}${box}`);
    list = j.map(p => {
      const a = p.address || {}, name = p.name || p.display_name.split(', ')[0];
      return {name, kind: p.type, area: [a.road, a.suburb, a.city || a.town || a.village, a.state, a.country], ll: [+p.lat, +p.lon]};
    });
  }
  return tidy(list, q);
}
/* nearby places first, then names you actually typed, then stations ahead of the bus stops outside them */
function tidy(list, q) {
  const typed = q.toLowerCase(), out = [];
  for (const h of list) {
    h.away = here ? metres(here.ll, h.ll) : null;
    const n = h.name.toLowerCase();
    h.score = (h.away > 1e5 ? 10 : 0) + (typed.includes(n) || n.includes(typed) ? 0 : 2) + (h.kind === 'bus_stop' ? 1 : 0);
  }
  for (const h of list.sort((a, b) => a.score - b.score)) {
    if (out.some(o => o.name === h.name && metres(o.ll, h.ll) < 250)) continue;
    const area = h.area.filter((x, i, a) => x && x !== h.name && a.indexOf(x) === i);
    if (h.away != null && h.away < 1e5) area.pop();                    // the country only matters when it might not be yours
    out.push({name: h.name, ll: h.ll, sub: [h.away == null ? '' : dist(h.away) + ' away', area.join(', ')].filter(Boolean).join(' · ')});
  }
  return out.slice(0, 5);
}
async function findRoute(from, to, mode) {
  const m = MODES[mode];
  try {
    const q = {locations: [from, to].map(p => ({lat: p[0], lon: p[1]})), costing: m.costing, units: 'kilometers', directions_type: 'maneuvers'};
    const url = 'https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(q));
    const j = await getJSON(url).catch(e => /HTTP 4(?!29)/.test(e.message) ? Promise.reject(e) : new Promise(r => setTimeout(r, 1200)).then(() => getJSON(url)));   // one more go if it was only busy
    const leg = j.trip.legs[0];
    const pts = decode(leg.shape, 1e6);
    if (pts.length < 2) pts.push(to);
    let secs = null;
    if (m.by === 'time') {
      secs = new Array(pts.length - 1).fill(0);
      for (const x of leg.maneuvers) {
        let L = 0; const a = x.begin_shape_index, b = Math.min(x.end_shape_index, pts.length - 1);
        for (let i = a; i < b; i++) L += metres(pts[i], pts[i + 1]);
        for (let i = a; i < b; i++) secs[i] = x.time * metres(pts[i], pts[i + 1]) / (L || 1);
      }
    }
    return makeRoute(pts, secs);
  } catch (e) {
    if (mode !== 'drive') throw e;                                     // this backup only knows car routes
    const j = await getJSON(`https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=polyline6&annotations=duration`);
    const r = j.routes[0], pts = decode(r.geometry, 1e6), n = r.legs[0].annotation.duration;
    let L = 0; for (let i = 1; i < pts.length; i++) L += metres(pts[i - 1], pts[i]);
    return makeRoute(pts, pts.slice(1).map((p, i) => n.length === pts.length - 1 ? n[i] : r.duration * metres(pts[i], p) / (L || 1)));
  }
}

/* ---------- map ---------- */
let here = null, trip = null, auto = true, whole = true;
const map = L.map('map', {zoomControl: false, zoomSnap: 0, renderer: L.svg({padding: .6})}).setView(FRAMED ? window.DEMO_ROUTE.pts[0] : S.dest ? S.dest.ll : [20, 0], FRAMED || S.dest ? 14 : 2);
if (FRAMED) map.setMinZoom(13);                      // the preview only carries a small patch of map
map.attributionControl.setPrefix(false);
const CREDIT = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
/* Map tiles are toned down once, as they load. A CSS filter would be recalculated on every frame of a zoom. */
const isDark = () => (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light')) === 'dark';
function tone(g) {
  try {
    const im = g.getImageData(0, 0, 256, 256), d = im.data, dark = isDark(), keep = dark ? .2 : .28, gain = dark ? .8 : .93, lift = dark ? 14 : 19;
    for (let i = 0; i < d.length; i += 4) {
      const l = .2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2], base = dark ? 255 - l : l;
      for (let k = 0; k < 3; k++) d[i + k] = (base + (d[i + k] - l) * keep) * gain + lift;
    }
    g.putImageData(im, 0, 0);
  } catch (e) {}                                       // can't read the pixels: leave the tile as it came
}
/* in the preview: a saved patch of London, one picture per zoom, [first column, first row, columns, rows] */
const SHEETS = {14: [8184, 5446, 5, 4], 15: [16370, 10894, 6, 4], 16: [32744, 21789, 5, 6]};
const Tiles = L.GridLayer.extend({
  createTile({x, y, z}, done) {
    const el = document.createElement('canvas'), img = el.img = new Image(); let sx = 0, sy = 0;
    el.width = el.height = 256; el.dataset.c = `${z}/${x}/${y}`;
    img.crossOrigin = 'anonymous';
    img.onload = () => { const g = el.getContext('2d', {willReadFrequently: true}); g.drawImage(img, sx, sy, 256, 256, 0, 0, 256, 256); tone(g); el.img = null; done(null, el); };
    img.onerror = () => {                              // refused with pixel access? show it in its own colours
      if (img.crossOrigin == null) return done(new Error('no tile'), el);
      const url = img.src; img.removeAttribute('crossorigin'); img.src = url;
    };
    if (FRAMED) {
      const [x0, y0, w, h] = SHEETS[z]; sx = (x - x0) * 256; sy = (y - y0) * 256;
      if (x >= x0 && y >= y0 && x < x0 + w && y < y0 + h) img.src = `demo-map-${z}.png`; else setTimeout(done, 0, null, el);
    } else img.src = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    return el;
  }
});
const tiles = new Tiles({maxZoom: 19, minNativeZoom: FRAMED ? 14 : 0, maxNativeZoom: FRAMED ? 16 : 19, updateWhenZooming: false, keepBuffer: 3, attribution: CREDIT}).addTo(map);
tiles.on('tileunload', e => { if (e.tile.img) { e.tile.img.onload = e.tile.img.onerror = null; e.tile.img.src = 'data:,'; } });   // stop loading tiles that left the screen
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', () => tiles.redraw());
new MutationObserver(() => tiles.redraw()).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
/* While the map is zooming, Leaflet scales the route together with the streets. Redrawing it then would knock the two apart. */
let zooming = false;
map.on('zoomstart', () => { zooming = true; });
map.on('zoomend moveend', () => { if (!zooming) return; zooming = false; if (trip && trip.st) drawMap(); });
const icon = (html, z) => ({icon: L.divIcon({className: '', html, iconSize: [0, 0]}), zIndexOffset: z, interactive: false, keyboard: false});
const pin = L.marker([0, 0], {icon: L.divIcon({className: '', html: '<div class="pin"></div>', iconSize: [28, 28], iconAnchor: [14, 33]}), interactive: false, zIndexOffset: 400});
const me = L.marker([0, 0], {icon: L.divIcon({className: '', html: '<div class="dot"></div>', iconSize: [24, 24], iconAnchor: [12, 12]}), interactive: false, zIndexOffset: 900});
const halo = L.circle([0, 0], {radius: 1, stroke: false, fillColor: '#1a73e8', fillOpacity: .14, interactive: false});
const casing = L.polyline([], {color: '#fff', weight: 11, interactive: false}).addTo(map);
const zones = COLORS.map(c => L.polyline([], {color: c, weight: 7, interactive: false, lineCap: 'butt'}).addTo(map));
let walls = [];
let touched = false;
const byHand = () => { touched = true; if (trip) { auto = false; showView(); } };   // stop re-framing once the map is moved or zoomed by hand
map.on('dragstart', byHand);
$('map').addEventListener('wheel', byHand, {passive: true});
$('map').addEventListener('dblclick', byHand);
$('map').addEventListener('touchstart', e => { if (e.touches.length > 1) byHand(); }, {passive: true, capture: true});
map.on('click', e => { if (!trip) setDest({name: 'Dropped pin', sub: '', ll: [e.latlng.lat, e.latlng.lng]}, true); });
new ResizeObserver(() => { map.invalidateSize(); if (trip) frame(true); }).observe($('mapbox'));

function showView() {
  $('view').hidden = !trip;
  $('viewtext').textContent = !auto ? 'Re-centre' : whole ? 'Follow me' : 'Whole route';
  $('viewicon').setAttribute('href', auto && !whole ? '#i-route' : '#i-locate-fixed');
}
$('view').onclick = () => { if (!auto) auto = true; else whole = !whole; showView(); frame(true); };
/* the panel: tap or swipe the handle, swipe the big card, or use the button on the map */
function peek(on) {
  $('sheet').classList.toggle('peek', on); $('sheet').scrollTop = 0;
  $('grab').setAttribute('aria-expanded', !on);
  $('growicon').setAttribute('href', on ? '#i-minimize-2' : '#i-maximize-2'); $('grow').setAttribute('aria-label', on ? 'Smaller map' : 'Bigger map');
}
const peeking = () => $('sheet').classList.contains('peek');
$('grow').onclick = () => peek(!peeking());
let swiped = false;
for (const el of [$('grab'), $('hero')]) {
  let y0 = null, h0 = 0;
  el.addEventListener('pointerdown', e => { if (WIDE.matches) return; y0 = e.clientY; h0 = $('sheet').offsetHeight; swiped = false; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => { if (y0 == null) return; const dy = e.clientY - y0; if (Math.abs(dy) > 6) swiped = true; if (swiped) $('sheet').style.height = Math.max(90, h0 - dy) + 'px'; });
  const end = e => { if (y0 == null) return; const dy = e.clientY - y0; y0 = null; $('sheet').style.height = ''; if (e.type === 'pointerup' && Math.abs(dy) > 24) peek(dy > 0); };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
}
$('grab').onclick = () => { if (!swiped) peek(!peeking()); swiped = false; };
function look(ll, z, opt) {                            // centre a point in the part of the map the panel leaves clear
  map.setView(map.unproject(map.project(ll, z).subtract(WIDE.matches ? [204, 0] : [0, 20]), z), z, opt);
}
function frame(jump) {
  if (!trip || !trip.route || !auto || zooming) return;
  const pos = trip.ll, opt = {animate: !jump};
  if (whole) {
    const pts = [pos, ...slice(trip.route, trip.s, trip.route.len)];
    for (const w of trip.st || []) if (w.at != null && w.at < trip.s && trip.s - w.at < 400) pts.push(pointAt(trip.route, w.at).ll);
    const pad = WIDE.matches ? {paddingTopLeft: [456, 96], paddingBottomRight: [64, 64]} : {paddingTopLeft: [36, 104], paddingBottomRight: [36, map.getSize().y > 330 ? 96 : 44]};
    const b = L.latLngBounds(pts), [l, t] = pad.paddingTopLeft, [rt, bt] = pad.paddingBottomRight, size = map.getSize();
    if (!jump) {                                       // leave the map still until something is near the edge or it could zoom in usefully
      const a = map.latLngToContainerPoint(b.getNorthWest()), z = map.latLngToContainerPoint(b.getSouthEast());
      const inside = a.x > l - 14 && a.y > t - 14 && z.x < size.x - rt + 14 && z.y < size.y - bt + 14;
      if (inside && Math.min(17, map.getBoundsZoom(b, false, L.point(l + rt, t + bt))) - map.getZoom() < .4) return;
    }
    map.fitBounds(b, {...pad, maxZoom: 17, ...opt});
  } else look(pos, 17, opt);
}

/* ---------- setup screen ---------- */
const fail = t => { $('err').textContent = t || ''; $('err').hidden = !t; if (t) peek(false); };
function setDest(d, keepView) {
  S.dest = d; save();
  $('dest').value = d.name; $('hits').hidden = true;
  pin.setLatLng(d.ll).addTo(map);
  if (!keepView) look(d.ll, 15);
}
let deb, seq = 0;
async function lookup(deep, keepError) {
  const q = $('dest').value.trim(), n = ++seq;
  if (q.length < 3) { $('hits').hidden = true; return; }
  try {
    const list = await search(q, deep);
    if (n !== seq) return;
    if (!keepError) fail();
    $('hits').replaceChildren(...(list.length ? list.map(h => {
      const li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('small');
      b.type = 'button'; b.textContent = h.name; s.textContent = h.sub; b.append(s); b.onclick = () => setDest(h); li.append(b); return li;
    }) : [Object.assign(document.createElement('li'), {textContent: 'No match. Try a fuller name, or tap the map.', className: 'none'})]));
    $('hits').hidden = false;
  } catch (e) {
    if (n !== seq) return;
    if (!deep && !FRAMED) {                                            // offer the backup search as a tap
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.textContent = `Search for “${q}”`; b.onclick = () => lookup(true); li.append(b);
      $('hits').replaceChildren(li); $('hits').hidden = false; return;
    }
    $('hits').hidden = true;
    fail(FRAMED ? 'This preview can’t search for places. Try the demo walk instead.' : 'Place search isn’t answering. Tap the map to set your destination instead.');
  }
}
$('dest').oninput = () => { S.dest = null; clearTimeout(deb); deb = setTimeout(lookup, 350); };
$('dest').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(deb); lookup(true); } };

const hhmm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
function deadlineFrom(v) {
  const [h, m] = v.split(':').map(Number), d = new Date();
  d.setHours(h, m, 0, 0);
  if (d <= Date.now()) d.setDate(d.getDate() + 1);
  return +d;
}
function showUntil() {
  const v = $('time').value; if (!v) { $('until').textContent = ''; return; }
  const t = deadlineFrom(v), mins = Math.ceil((t - Date.now()) / 60000);
  $('until').textContent = `${new Date(t).getDate() !== new Date().getDate() ? 'Tomorrow, in' : 'In'} ${mins < 60 ? mins + ' min' : Math.floor(mins / 60) + ' h ' + mins % 60 + ' min'}`;
}
$('time').oninput = () => { S.time = $('time').value; save(); showUntil(); };
document.querySelectorAll('[data-add]').forEach(b => {
  b.setAttribute('aria-label', `In ${b.dataset.add} minutes`);
  b.onclick = () => { $('time').value = hhmm(new Date(Date.now() + b.dataset.add * 60000)); $('time').oninput(); };
});
setInterval(() => { if (!trip) showUntil(); }, 10000);

const svg = n => `<svg class="i"><use href="#i-${n}"/></svg>`;
function drawSetup() {
  $('modes').replaceChildren(...Object.entries(MODES).map(([k, m]) => {
    const b = document.createElement('button'); b.type = 'button'; b.innerHTML = `${svg(m.icon)}${m.label}`;
    b.setAttribute('aria-pressed', k === S.mode); b.onclick = () => { S.mode = k; save(); drawSetup(); }; return b;
  }));
  const vals = paceValues(S.mode), m = MODES[S.mode];
  const row = (c, name, less, value, more) => `<div class="pace"><i class="d" style="--c:${c}"></i><span>${name}</span><button type="button" ${less}>${svg('minus')}</button><output>${value}</output><button type="button" ${more}>${svg('plus')}</button></div>`;
  $('paces').innerHTML = m.paces.map((p, i) => row(COLORS[i], p[0], `data-p="${i}" data-by="-1" aria-label="Slower ${p[0]}"`, m.by === 'time' ? vals[i] + '%' : kmh(vals[i]), `data-p="${i}" data-by="1" aria-label="Faster ${p[0]}"`)).join('')
    + row('var(--soft)', 'Arrive early by', 'data-buf="-1" aria-label="Less spare time"', S.early + ' min', 'data-buf="1" aria-label="More spare time"');
  $('pacenote').hidden = m.by !== 'time';
}
$('setup').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.p) {
    const i = +b.dataset.p, v = [...paceValues(S.mode)], step = MODES[S.mode].step, top = MODES[S.mode].by === 'time' ? 100 : 130;
    const lo = i ? v[i - 1] + step : step, hi = i < v.length - 1 ? v[i + 1] - step : top;
    v[i] = Math.min(hi, Math.max(lo, v[i] + step * b.dataset.by)); S.paces = {...S.paces, [S.mode]: v};
  } else if (b.dataset.buf) S.early = Math.min(30, Math.max(0, S.early + +b.dataset.buf));
  else if (b.id === 'reset') S.paces = {...S.paces, [S.mode]: undefined};
  else return;
  save(); drawSetup();
});

/* ---------- running a trip ---------- */
let watch = null, wake = null;
const GEO = {enableHighAccuracy: true, maximumAge: 2000, timeout: 20000};
const whyNoFix = e => FRAMED ? 'This preview can’t see your location. Try the demo walk instead.'
  : e && e.code === 1 ? 'Location is turned off for this page. Allow it in your browser’s site settings, then press Start again.'
  : 'Couldn’t get your location. Move somewhere with a clearer view of the sky and press Start again.';
const askFix = o => new Promise((ok, no) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(ok, no, o) : no());
const firstFix = () => askFix({...GEO, timeout: 12000}).catch(e => e && e.code !== 1 ? askFix({enableHighAccuracy: false, maximumAge: 60000, timeout: 10000}) : Promise.reject(e));   // indoors, settle for a rougher fix
function showMe() { if (here && !trip) me.setLatLng(here.ll).addTo(map); }
let asking = false;
async function locate() {                              // known early so search can put nearby places first
  if (FRAMED || here || asking) return;
  asking = true;
  try {
    const p = await firstFix(); if (trip) return;
    here = {ll: [p.coords.latitude, p.coords.longitude]}; showMe();
    if (!S.dest && !touched) look(here.ll, 15);
    if (!S.dest && $('dest').value.trim()) lookup(noPhoton);
  } catch (e) {} finally { asking = false; }
}
$('dest').addEventListener('focus', locate);
const TOO_FAR = {walk: 1e5, bike: 3e5, drive: 3e6, bus: 1e6};
async function keepAwake() { try { if (trip && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch (e) {} }
document.addEventListener('visibilitychange', keepAwake);

$('setup').onsubmit = async e => {
  e.preventDefault(); fail(); primeSound();
  if (!S.dest) { if ($('dest').value.trim()) await lookup(true); if ($('err').hidden) fail('Pick your destination from the list, or tap it on the map.'); return; }
  if (!$('time').value) { fail('Set the time you need to be there.'); return; }
  begin({dest: S.dest, deadline: deadlineFrom($('time').value), mode: S.mode});
};
async function begin(t) {
  const go = $('go'), was = go.textContent; go.disabled = true;
  try {
    go.textContent = 'Finding you…';
    let p; try { p = await firstFix(); } catch (e) { fail(whyNoFix(e)); return; }
    const ll = [p.coords.latitude, p.coords.longitude]; here = {ll};
    const far = metres(ll, t.dest.ll);
    if (far > TOO_FAR[t.mode]) { fail(`That ${t.dest.name} is ${dist(far)} away. Pick a nearer one from the list, or tap it on the map.`); S.trip = null; S.dest = null; save(); pin.remove(); showMe(); look(ll, 15); lookup(true, true); return; }
    go.textContent = 'Finding a route…';
    let route; try { route = await findRoute(ll, t.dest.ll, t.mode); }
    catch (e) { fail('Couldn’t get a route there. Check your signal, or pick a point nearer a road, then try again.'); return; }
    S.trip = t; save();
    open({...t, route, ll, acc: p.coords.accuracy, fixAt: Date.now(), now: () => Date.now(), lastRoute: Date.now()});
    watch = navigator.geolocation.watchPosition(onFix, () => {}, GEO);
  } finally { go.disabled = false; go.textContent = was; }
}
function open(t) {
  close();
  trip = {s: 0, off: 0, trail: [], misses: 0, zone: null, ...t};
  Object.assign(trip, (({s, off}) => ({s, off}))(snap(trip.route, trip.ll, 0)));
  $('setup').hidden = true; $('trip').hidden = false; $('top').hidden = false; $('hint').hidden = true; $('demobar').hidden = !t.demo;
  $('where').textContent = t.dest.name; $('aim').textContent = `${t.demo ? 'Demo at 10×, arrive' : 'Arrive'} by ${clock(t.deadline)}${S.early ? `, aiming for ${bare(t.deadline - S.early * 60000)}` : ''}`;
  $('sheet').scrollTop = 0; auto = true; whole = true; showView(); peek(false);
  pin.setLatLng(t.dest.ll).addTo(map); me.setLatLng(trip.ll).addTo(map); if (!t.demo) halo.addTo(map);
  walls = MODES[t.mode].paces.map((p, i) => L.marker([0, 0], icon(`<div class="wall" style="--c:${COLORS[i]}"><i></i><span><i class="d"></i>${p[0]}</span></div>`, 500 + i)));
  keepAwake(); tick(); frame(true); lastFrame = performance.now();
}
function close() {
  if (watch != null) navigator.geolocation.clearWatch(watch); watch = null;
  if (wake) wake.release().catch(() => {}); wake = null;
  trip = null; walls.forEach(w => w.remove()); walls = []; me.remove(); halo.remove(); casing.setLatLngs([]); zones.forEach(z => z.setLatLngs([]));
}
$('change').onclick = () => { S.trip = null; save(); close(); $('trip').hidden = true; $('top').hidden = true; $('setup').hidden = false; $('hint').hidden = FRAMED; peek(false); showView(); showUntil(); showMe(); };

function onFix(p) {
  if (!trip || trip.demo) return;
  const ll = [p.coords.latitude, p.coords.longitude], acc = p.coords.accuracy, now = Date.now();
  if (acc > 150 && now - trip.fixAt < 15000) return;                   // ignore a wild guess while a good fix is fresh
  here = {ll}; trip.ll = ll; trip.acc = acc; trip.fixAt = now; trip.gps = p.coords.speed;
  place(now);
  if (trip.off > Math.max(45, acc * 1.5)) trip.misses++; else trip.misses = 0;
  if (trip.misses >= 3 && now - trip.lastRoute > 20000) reroute();
}
function place(now) {
  const n = snap(trip.route, trip.ll, trip.s);
  trip.s = n.s; trip.off = n.off;
  trip.trail.push([now, n.s]); while (trip.trail.length > 2 && now - trip.trail[0][0] > 25000) trip.trail.shift();
}
async function reroute() {
  const t = trip; t.lastRoute = Date.now(); t.misses = 0; t.note = 'You’ve left the route. Finding a new one…';
  try {
    const r = await findRoute(t.ll, t.dest.ll, t.mode); if (trip !== t) return;
    /* keep the last stretch you covered, so barriers behind you still have a path to come along */
    const back = slice(t.route, Math.max(0, t.s - 1500), t.s), join = [...back, ...r.pts];
    const pace = r.timed ? r.cost / r.len : 0;
    const secs = r.timed ? join.slice(1).map((p, i) => i >= back.length ? r.c[i - back.length + 1] - r.c[i - back.length] : metres(join[i], p) * pace) : null;
    t.route = makeRoute(join, secs); t.trail = []; t.s = null; place(Date.now()); 
    const start = t.route.len - r.len; if (Math.abs(t.s - start) > 60) t.s = start;
    t.note = ''; frame();
  } catch (e) { t.note = 'You’ve left the route and a new one isn’t loading. Showing the old route.'; }
}
function mySpeed(now) {
  if (trip.demo) return trip.act / 3.6;
  if (trip.gps != null && trip.gps >= 0) return trip.gps;
  const a = trip.trail[0], b = trip.trail[trip.trail.length - 1];
  return a && b && b[0] - a[0] > 5000 ? Math.max(0, (b[1] - a[1]) / (b[0] - a[0]) * 1000) : null;
}

/* ---------- drawing a trip ---------- */
function drawMap() {
  const t = trip, r = t.route, st = t.st, n = st.length;
  me.setLatLng(t.ll); halo.setLatLng(t.ll).setRadius(Math.min(t.acc || 0, 200));
  casing.setLatLngs(r.pts);
  const at = st.map(x => x.at == null ? 0 : x.at);                      // barrier places, slowest is furthest along
  zones[0].setLatLngs(slice(r, at[0], r.len));
  for (let i = 1; i < n; i++) zones[i].setLatLngs(slice(r, at[i], at[i - 1]));
  zones[n].setLatLngs(slice(r, 0, at[n - 1]));
  walls.forEach((w, i) => {
    if (st[i].at == null || t.done) { w.remove(); return; }
    const p = pointAt(r, st[i].at); w.setLatLng(p.ll); if (!w._map) w.addTo(map);
    w.getElement().firstChild.style.setProperty('--r', p.bearing + 'deg');
  });
}
function tick() {
  if (!trip) return;
  const t = trip, r = t.route, m = MODES[t.mode], vals = paceValues(t.mode), now = t.now();
  const cushion = S.early * 60, T = (t.deadline - now) / 1000 - cushion;   // the barriers reach the destination when T hits 0
  const st = t.st = standing(r, t.s, t.off, t.mode, vals, T), n = st.length, last = st[n - 1];
  const togo = r.len - t.s + t.off;
  if (!t.done && togo < Math.max(25, Math.min(50, t.acc || 0))) { t.done = true; t.arrived = T; }
  else if (t.done && togo > 150) t.done = false;                       // walked on past it, or the first fix was wrong
  const zone = t.done ? 0 : zoneOf(st), tight = zone === n && last.slack + cushion >= 0;   // tight: past your early target, but still on time
  if (t.zone != null && zone !== t.zone && !t.done) alertZone(zone > t.zone);
  t.zone = zone;

  const shade = tight ? n - 1 : zone;
  $('hero').style.setProperty('--b', COLORS[shade]); $('hero').style.setProperty('--t', INKS[shade]);
  const said = t.done ? 'You made it' : tight ? 'You’re into your spare time' : m.say[zone];
  if ($('verdict').textContent !== said) $('verdict').textContent = said;   // only on change, so screen readers speak it once
  const by = clock(t.deadline), left = t.arrived + cushion;
  $('big').textContent = dur(Math.abs(t.done ? left : zone < n ? st[zone].slack : last.slack + cushion));
  $('detail').textContent = t.done ? `${left >= 0 ? 'before' : 'after'} ${by}`
    : zone < n ? (cushion && zone === n - 1 ? 'until you’re into your spare time' : m.next[zone])
    : tight ? 'until you’ll be late' : `behind, arriving at ${clock(now + last.need * 1000)} at best`;

  if (!zooming) drawMap();

  /* strip: the same race laid out straight, including barriers still behind your starting point */
  const rem = st[0].remain, span = Math.max(rem * 1.12, Math.min(last.reach * 1.04, rem * 1.9), 1);
  const x = v => Math.max(0, Math.min(100, 100 - v / span * 100));
  const e = st.map(q => x(q.reach)), parts = [[COLORS[n], e[n - 1]]];
  for (let i = n - 1; i > 0; i--) parts.push([COLORS[i], e[i - 1] - e[i]]);
  parts.push([COLORS[0], 100 - e[0]]);
  const mx = t.done ? 100 : x(rem);
  $('track').innerHTML = `<div class="bar">${parts.map(p => `<b style="width:${p[1]}%;background:${p[0]}"></b>`).join('')}</div>`
    + (t.done ? '' : st.map((q, i) => q.reach > span ? '' : `<div class="gate" style="left:${e[i]}%;--c:${COLORS[i]}"></div>`).join(''))
    + `<div class="me" style="left:${mx}%"></div>${t.done ? '' : `<span style="left:${Math.max(4, Math.min(mx, 66))}%">You</span>`}<span class="end">Destination</span>`;

  /* paces */
  $('who').hidden = !!t.done;
  $('who').innerHTML = st.map((q, i) => {
    const late = q.slack < 0, over = late && q.slack + cushion >= 0;
    return `<div class="who${late ? ' gone' : ''}" style="--c:${COLORS[i]};${i === zone ? `--on:${COLORS[i]}` : ''}"><h3><i class="d"></i>${m.paces[i][0]}</h3><strong>${dur(Math.abs(late && !over ? q.slack + cushion : q.slack))}</strong><small>${over ? 'over target' : late ? 'late' : 'to spare'}</small><small>Arrive ${bare(now + q.need * 1000)}</small></div>`;
  }).join('');

  $('togo').textContent = dist(togo); $('left').textContent = dur(T + cushion);
  const v = mySpeed(now); $('speed').textContent = v == null ? '–' : kmh(v * 3.6);
  const age = (Date.now() - t.fixAt) / 1000, notes = [];
  if (!t.demo && age > 15) notes.push(`Last location was ${dur(age)} ago.`);
  else if (!t.demo && t.acc > 60) notes.push(`Location is rough right now, within ${dist(t.acc)}.`);
  if (t.note) notes.push(t.note);
  $('note').textContent = notes.join(' '); $('note').hidden = !notes.length;
}
let lastFrame = 0;
setInterval(() => {
  if (!trip) return;
  const p = performance.now();
  if (trip.demo) trip.step();
  tick();
  if (p - lastFrame > 2500) { lastFrame = p; frame(); }
}, 250);

/* ---------- alert when a barrier passes you ---------- */
let audio = null;
function primeSound() { if (!S.sound) return; try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) {} }
function beep(f, at) { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = f; g.gain.setValueAtTime(.25, audio.currentTime + at); g.gain.exponentialRampToValueAtTime(.001, audio.currentTime + at + .3); o.connect(g).connect(audio.destination); o.start(audio.currentTime + at); o.stop(audio.currentTime + at + .32); }
function alertZone(worse) {
  try { navigator.vibrate && navigator.vibrate(worse ? [200, 100, 200] : 100); } catch (e) {}
  if (S.sound && audio) { beep(worse ? 660 : 520, 0); beep(worse ? 440 : 780, .22); }
}
const showSound = () => { $('soundicon').setAttribute('href', S.sound ? '#i-volume-2' : '#i-volume-x'); $('sound').setAttribute('aria-pressed', S.sound); };
$('sound').onclick = () => { S.sound = !S.sound; save(); showSound(); primeSound(); if (S.sound && audio) beep(660, 0); };

/* ---------- demo walk ---------- */
const FAST = 10;
function demo() {
  const D = window.DEMO_ROUTE, r = makeRoute(D.pts), t0 = Date.now(); let last = performance.now(), sim = 0;
  const vals = paceValues('walk'), T = r.len / (vals[0] / 3.6) + 75;
  const acts = [['Stopped', 0], ['Dawdling', vals[0]], ['Walking', vals[1]], ['Running', vals[2]]];
  open({demo: true, mode: 'walk', dest: {name: D.name, ll: r.pts[r.pts.length - 1]}, deadline: t0 + (T + S.early * 60) * 1000,
    route: r, ll: r.pts[0], acc: 5, fixAt: t0, act: vals[0], now: () => t0 + sim * 1000,
    step() {
      const p = performance.now(), dt = Math.min(1, (p - last) / 1000) * FAST; last = p;
      if (this.done) return;
      sim += dt; this.s = Math.min(r.len, this.s + this.act / 3.6 * dt); this.ll = pointAt(r, this.s).ll; this.off = 0;
    }});
  const draw = () => $('acts').replaceChildren(...acts.map(([n, v]) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = n; b.setAttribute('aria-pressed', trip.act === v);
    b.onclick = () => { trip.act = v; draw(); }; return b;
  }));
  draw();
}
$('demo').onclick = () => { primeSound(); demo(); };

/* ---------- start-up ---------- */
drawSetup(); showSound();
if (S.dest) setDest(S.dest);
$('time').value = S.time || hhmm(new Date(Date.now() + 20 * 60000)); showUntil();
if (FRAMED) demo();
else if (S.trip && S.trip.deadline > Date.now() - 10 * 60000) begin(S.trip);   // reopened mid-trip
else locate();
}
