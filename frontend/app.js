"use strict";

let DATA = null;
let MAP = null;
let JOURNEY_LAYER = null;

function esc(s) {
  const d = document.createElement("div");
  d.textContent = s == null ? "" : String(s);
  return d.innerHTML;
}

async function fetchRounds(golfId, password) {
  const res = await fetch("/api/rounds", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ golfId, password }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(body.detail || "Något gick fel");
    err.status = res.status;  // 401 tells the boot flow to drop saved creds
    throw err;
  }
  return res.json();
}

// "+3" / "−1" / "par" — brutto measured against the course's par.
function toParText(r) {
  if (r.toPar == null) return null;
  if (r.toPar === 0) return "par";
  return r.toPar > 0 ? `+${r.toPar}` : `−${Math.abs(r.toPar)}`;
}

// HCP only moves on registered rounds; down is the good direction.
function hcpText(r) {
  if (r.hcpAfter == null) return null;
  const after = String(r.hcpAfter).replace(".", ",");
  if (r.hcpDelta == null) return `HCP ${after}`;
  if (r.hcpDelta === 0) return `HCP ${after} (oförändrad)`;
  const size = String(Math.abs(r.hcpDelta)).replace(".", ",");
  return r.hcpDelta < 0
    ? `HCP ${after} (↓ ${size} — sänkt!)`
    : `HCP ${after} (↑ ${size})`;
}

function scoreBits(r) {
  const bits = [];
  if (r.points != null) bits.push(`${r.points} poäng`);
  if (r.brutto != null) {
    const tp = toParText(r);
    bits.push(tp ? `${r.brutto} slag (${tp})` : `${r.brutto} slag`);
  }
  if (r.holes && r.holes !== 18) bits.push(`${r.holes} hål`);
  return bits;
}

function roundLine(r) {
  const bits = [esc(r.date), ...scoreBits(r).map(esc)];
  const hcp = hcpText(r);
  if (hcp) bits.push(esc(hcp));
  let line = bits.join(" · ");
  if (r.isBest) line += ' <strong>★ bäst här</strong>';
  if (r.partners.length) {
    line += `<br><small>med ${r.partners.map((p) => esc(p.name)).join(", ")}</small>`;
  }
  return `<li>${line}</li>`;
}

function roundsListHtml(rounds) {
  const shown = rounds.slice(0, 10);
  const more = rounds.length - shown.length;
  return `<ul class="rounds">${shown.map(roundLine).join("")}</ul>` +
    (more > 0 ? `<small>… och ${more} till</small>` : "");
}

function renderMap(data) {
  // Wide renderer padding keeps the growing line from being clipped at the
  // viewport edge as the camera flies.
  const map = L.map("map", { renderer: L.svg({ padding: 1 }) })
    .setView([62.4, 16.3], 5);
  MAP = map;
  window.MAP = map;  // exposed for automated smoke tests
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    keepBuffer: 4,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const placed = data.courses.filter((c) => c.coords);
  for (const c of placed) {
    L.circleMarker(c.coords, {
      radius: 6 + Math.min(12, (c.rounds.length - 1) * 2),
      color: "#4a5630", weight: 2, fillColor: "#5c6b3c", fillOpacity: 0.6,
    }).addTo(map)
      .bindTooltip(`${esc(c.courseName)} · ${c.rounds.length} ronder`)
      .on("click", () => {
        if (J) clearTimeout(J.timer);  // a click takes over from the playback
        showJourneyCard(courseStop(c));
      });
  }
  if (placed.length) {
    map.fitBounds(L.latLngBounds(placed.map((c) => c.coords)).pad(0.2));
  }
}

// All rounds with coordinates in play order (full timestamp), consecutive
// same-course stops merged into one with a visit count.
function journeyWaypoints(data) {
  const visits = [];
  for (const c of data.courses) {
    if (!c.coords) continue;
    for (const r of c.rounds) {
      if (!r.date) continue;
      visits.push({
        when: r.time || r.date, date: r.date, coords: c.coords,
        name: c.courseName, club: c.clubName, round: r,
        partners: r.partners.map((p) => p.name),
      });
    }
  }
  visits.sort((a, b) => a.when.localeCompare(b.when));
  const stops = [];
  for (const v of visits) {
    const prev = stops[stops.length - 1];
    if (prev && prev.coords[0] === v.coords[0] && prev.coords[1] === v.coords[1]) {
      prev.visits += 1;
      prev.date = v.date;   // the streak's latest round is the one shown
      prev.round = v.round;
      prev.rounds.unshift(v.round);  // newest first, as elsewhere
      for (const name of v.partners) {
        if (!prev.partners.includes(name)) prev.partners.push(name);
      }
      continue;
    }
    stops.push({ ...v, visits: 1, partners: [...v.partners], rounds: [v.round] });
  }
  return stops;
}

// Destination marker: an ellipse that pops into place, like the ink dots the
// film's line halts on. Grows past its final size, then settles.
function growStopDot(stop, done) {
  const dot = L.circleMarker(stop.coords, {
    radius: 0, color: "#7b241c", fillColor: "#a4331f", fillOpacity: 1, weight: 2,
  }).bindTooltip(`${esc(stop.name)} · ${esc(stop.date)}`).addTo(JOURNEY_LAYER);
  const FINAL = 11;
  const MS = 600;
  let t0 = null;
  function frame(ts) {
    if (t0 === null) t0 = ts;
    const f = Math.min(1, (ts - t0) / MS);
    // overshoot then settle
    const e = 1 + 2.2 * (1 - f) * Math.sin(f * Math.PI);
    dot.setRadius(FINAL * f * e);
    if (f < 1) return requestAnimationFrame(frame);
    dot.setRadius(FINAL);
    done();
  }
  requestAnimationFrame(frame);
}

// Aerial photo of the course, centred on its coordinates via Esri's export
// endpoint (keyless; attribution shown on the card).
function aerialUrl(lat, lon) {
  const dLat = 0.008;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].join(",");
  return "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery" +
    `/MapServer/export?bbox=${bbox}&bboxSR=4326&imageSR=3857` +
    "&size=720,450&format=jpg&f=image";
}

// Everything a stop needs — its aerial photo and the map tiles under it — is
// fetched before the journey starts, so the camera never lands on a blank
// frame. Each resolves (never rejects) once loaded or failed.
const PRELOADED = new Map();

function preloadImage(url) {
  if (PRELOADED.has(url)) return PRELOADED.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(url);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  PRELOADED.set(url, p);
  return p;
}

function tileCoords(lat, lon, z) {
  const n = 2 ** z;
  const latR = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(
      ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n),
    n,
  };
}

function tileUrl(z, x, y) {
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
}

// The block of tiles around a point at one zoom level.
function tilesAround(lat, lon, z, ring, out) {
  const { x, y, n } = tileCoords(lat, lon, z);
  for (let dx = -ring; dx <= ring; dx++) {
    for (let dy = -ring; dy <= ring; dy++) {
      const ty = y + dy;
      if (ty < 0 || ty >= n) continue;
      out.add(tileUrl(z, ((x + dx) % n + n) % n, ty));
    }
  }
}

const EASE = (f) => (f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2);

// Tiles the leg touches: the wide framing view that holds both ends, plus a
// close block at the destination. Leaflet keeps prior tiles visible (scaled)
// through a flyTo, so only these two resting views need to be warm.
function legTileUrls(a, b, wide) {
  const urls = new Set();
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  tilesAround(mid[0], mid[1], wide, 2, urls);
  tilesAround(b[0], b[1], STOP_ZOOM, 2, urls);
  return [...urls];
}

function stopTileUrls(stop) {
  const urls = new Set();
  tilesAround(stop.coords[0], stop.coords[1], STOP_ZOOM, 2, urls);
  return [...urls];
}

// OSM's tile policy forbids bulk downloading: fetch a few at a time, and only
// what the next leg needs, while the card is being read.
const PRELOAD_CONCURRENCY = 6;

async function preloadAll(urls, onProgress) {
  let done = 0;
  let next = 0;
  async function worker() {
    while (next < urls.length) {
      await preloadImage(urls[next++]);
      if (onProgress) onProgress(++done, urls.length);
    }
  }
  await Promise.all(Array.from({ length: PRELOAD_CONCURRENCY }, worker));
}

// A clicked marker gets the same card the journey shows, built from that
// course's most recent round.
function courseStop(course) {
  const latest = course.rounds[0];  // rounds are newest-first
  const partners = [];
  for (const r of course.rounds) {
    for (const p of r.partners) {
      if (!partners.includes(p.name)) partners.push(p.name);
    }
  }
  return {
    coords: course.coords, name: course.courseName, club: course.clubName,
    date: latest.date, visits: course.rounds.length, round: latest, partners,
    rounds: course.rounds,
  };
}

function showJourneyCard(stop) {
  const card = document.getElementById("journey-card");
  const r = stop.round;
  card.hidden = true;  // retrigger the entry animation
  document.getElementById("journey-img").src = aerialUrl(stop.coords[0], stop.coords[1]);
  document.getElementById("journey-card-date").textContent =
    stop.visits > 1 ? `${stop.date} · ${stop.visits} ronder här` : stop.date;
  document.getElementById("journey-card-name").textContent = stop.club;
  document.getElementById("journey-card-sub").textContent = stop.name;

  const score = document.getElementById("journey-card-score");
  const bits = scoreBits(r);
  score.textContent = bits.length ? bits.join(" · ") : "Inget resultat registrerat";
  score.classList.toggle("best", !!r.isBest);
  if (r.isBest && bits.length) score.textContent += "  ★ bäst här";

  const hcp = document.getElementById("journey-card-hcp");
  const hcpLine = hcpText(r);
  hcp.hidden = !hcpLine;
  hcp.textContent = hcpLine || "";
  hcp.classList.toggle("lowered", r.hcpDelta != null && r.hcpDelta < 0);

  const partners = document.getElementById("journey-card-partners");
  partners.textContent = stop.partners.length
    ? `Spelade med ${stop.partners.join(", ")}`
    : "Spelade ensam";

  const all = document.getElementById("journey-card-rounds");
  const rounds = stop.rounds || [stop.round];
  all.hidden = rounds.length < 2;
  if (rounds.length >= 2) {
    all.innerHTML = `<summary>Alla ${rounds.length} ronder här</summary>` +
      roundsListHtml(rounds);
  }
  renderCardPhotos(stop);
  void card.offsetWidth;
  card.hidden = false;
}

function hideJourneyCard() {
  document.getElementById("journey-card").hidden = true;
}

// Indiana Jones map travel: the red line itself grows across the aged chart —
// nothing rides it. It halts on a dot that pops into place, the newsreel holds
// on an aerial still of the course, then the line pushes on. The line draws
// while the camera flies: no zoom for a neighbouring course, and only as much
// pull-back as a longer leg demands.
const STOP_MS = 5000;
const STOP_ZOOM = 12;
const MIN_JOURNEY_ZOOM = 7;  // tile-preload framing floor

// Camera pacing: a short hop gets a gentle pan, a big zoom travels slowly —
// rushing a deep zoom is what makes it feel jerky.
function flyMs(zoomDelta) {
  return Math.min(2600, 900 + 400 * Math.abs(zoomDelta));
}

const AUTOPLAY_KEY = "golfmap.autoplay";

function autoplayOn() {
  return document.getElementById("autoplay").checked;
}

// The journey is a state machine so it can be stepped by hand, not just played:
// `at` is the stop currently on screen, `busy` guards against overlapping legs.
let J = null;

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function line() { return J.line; }

// The zoom that frames both ends of a leg: a neighbouring course needs no
// pull-back at all (stay at stop zoom, just pan), a cross-country leg zooms
// out as far as it must — but never past MIN_JOURNEY_ZOOM.
function legWideZoom(a, b) {
  const fit = MAP.getBoundsZoom(L.latLngBounds([a, b]).pad(0.15));
  return Math.max(MIN_JOURNEY_ZOOM, Math.min(STOP_ZOOM, fit));
}

// A Leaflet flyTo/flyToBounds wrapped as a promise. Leaflet animates pan and
// zoom together on the GPU and keeps existing tiles visible (scaled) until the
// new ones load — smooth, and no blank frames. Resolves on moveend, with a
// guard in case the move is a no-op (which fires no event).
function flyTo(center, zoom, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      MAP.off("moveend", finish);
      resolve();
    };
    MAP.once("moveend", finish);
    MAP.flyTo(center, zoom, { duration: ms / 1000, easeLinearity: 0.25 });
    setTimeout(finish, ms + 700);
  });
}

function pathEl() {
  return J && J.line ? J.line._path : null;
}

// Reveal the newest leg while the camera is moving. Editing the polyline's
// coordinates mid-flyTo makes it blink (the SVG pane is transformed while
// being edited), so the full geometry is set up front and only the stroke's
// dash offset animates. The renderer is re-projected every frame — without
// that, the path keeps its parked projection and the leg sits outside the
// renderer's clip box for most of the flight, i.e. an invisible line.
// segFrac survives re-projection because zoom scales all lengths uniformly.
function revealLine(prevLen, ms) {
  const el = pathEl();
  if (!el || !el.getTotalLength) {
    return new Promise((r) => setTimeout(r, ms));
  }
  const segFrac = 1 - prevLen / Math.max(el.getTotalLength(), 1);
  return new Promise((resolve) => {
    let t0 = null;
    function frame(ts) {
      if (t0 === null) t0 = ts;
      const f = Math.min(1, (ts - t0) / ms);
      if (!J || !pathEl()) return resolve();  // journey torn down mid-flight
      const renderer = J.line._renderer;
      if (renderer && renderer._reset) renderer._reset();
      const p = pathEl();
      const total = p.getTotalLength();
      p.style.strokeDasharray = String(total);
      p.style.strokeDashoffset = String(total * segFrac * (1 - EASE(f)));
      if (f < 1) return requestAnimationFrame(frame);
      p.style.strokeDasharray = "";
      p.style.strokeDashoffset = "";
      resolve();
    }
    requestAnimationFrame(frame);
  });
}

// One leg: a single continuous flight to the destination, the red line
// drawing through it. Leaflet's flyTo arc zooms out exactly as much as the
// distance demands — a neighbouring course gets no zoom at all, a distant
// one a proper pull-back — so no staged midpoint hop (which dipped the
// camera far below the framing zoom, twice).
async function travel(i) {
  const a = J.stops[i].coords;
  const b = J.stops[i + 1].coords;
  const el = pathEl();
  const prevLen = el && el.getTotalLength ? el.getTotalLength() : 0;
  J.path.push(b);
  line().setLatLngs(J.path);
  let ms = Math.min(3200, 1000 + 350 * Math.log2(1 + distKm(a, b)));
  // A leg that skips a whole off-season earns a film time card — held a
  // beat longer so the seasons visibly turn before the next tee shot.
  const season = seasonTitle(Date.parse(J.stops[i].when),
                             Date.parse(J.stops[i + 1].when));
  if (season) {
    ms = Math.max(ms, 2800);
    showSeasonTitle(season, ms);
  }
  ledgerAt(i + 1, ms);  // the playhead travels with the camera, not after it
  await Promise.all([
    flyTo(b, STOP_ZOOM, ms),
    revealLine(prevLen, ms),
  ]);
}

// Warm the next leg's tiles and the next stop's aerial while the card is read.
// Already-fetched URLs resolve instantly (preloadImage memoises).
function warmNextLeg(i) {
  if (!J || i >= J.stops.length - 1) return Promise.resolve();
  const a = J.stops[i].coords;
  const b = J.stops[i + 1].coords;
  return preloadAll([
    aerialUrl(b[0], b[1]),
    ...legTileUrls(a, b, legWideZoom(a, b)),
  ]);
}

function markStop(i) {
  if (J.dots.has(i)) return Promise.resolve();
  return new Promise((resolve) => {
    J.dots.set(i, true);
    growStopDot(J.stops[i], resolve);
  });
}

function settleAt(i) {
  J.at = i;
  showJourneyCard(J.stops[i]);
  updateTransport();
  ledgerAt(i);
  warmNextLeg(i);
  clearTimeout(J.timer);
  if (autoplayOn() && i < J.stops.length - 1) {
    J.timer = setTimeout(() => { hideJourneyCard(); next(); }, STOP_MS);
  }
}

async function next() {
  if (!J || J.busy || J.at >= J.stops.length - 1) return;
  J.busy = true;
  clearTimeout(J.timer);
  hideJourneyCard();
  updateTransport();
  // Stepping by hand skips the card's dwell time, so the leg may still be
  // loading. Give it a moment rather than flying over blank tiles.
  await Promise.race([
    warmNextLeg(J.at),
    new Promise((r) => setTimeout(r, 1000)),
  ]);
  if (!J) return;  // refreshed data tore the map down while we waited
  await travel(J.at);
  if (!J) return;
  await markStop(J.at + 1);
  J.busy = false;
  settleAt(J.at + 1);
}

// Stepping backwards redraws the line instantly — rewinding an animation
// backwards would read as the journey un-happening.
function jumpTo(i) {
  if (!J || J.busy) return;
  clearTimeout(J.timer);
  J.path = J.stops.slice(0, i + 1).map((s) => s.coords);
  line().setLatLngs(J.path);
  for (let k = 0; k <= i; k++) {
    if (!J.dots.has(k)) { J.dots.set(k, true); growStopDot(J.stops[k], () => {}); }
  }
  MAP.setView(J.stops[i].coords, STOP_ZOOM, { animate: false });
  settleAt(i);
}

function updateTransport() {
  const last = J.stops.length - 1;
  const dis = (id, off) => { document.getElementById(id).disabled = off; };
  dis("j-first", J.busy || J.at === 0);
  dis("j-prev", J.busy || J.at === 0);
  dis("j-next", J.busy || J.at === last);
  dis("j-last", J.busy || J.at === last);
  document.getElementById("j-counter").textContent = `${J.at + 1} / ${last + 1}`;
}

async function playJourney() {
  const stops = journeyWaypoints(DATA);
  if (stops.length < 2 || !MAP) return;
  const btn = document.getElementById("journey");
  btn.disabled = true;
  const label = btn.dataset.label || btn.textContent;
  btn.dataset.label = label;
  // Only the first stop is waited on; every later leg is warmed in the
  // background while its predecessor's card is on screen.
  await preloadAll(
    [aerialUrl(stops[0].coords[0], stops[0].coords[1]), ...stopTileUrls(stops[0])],
    (done, total) => {
      btn.textContent = `Laddar kartan… ${Math.round((done / total) * 100)}%`;
    });
  btn.textContent = label;
  btn.disabled = false;

  if (JOURNEY_LAYER) JOURNEY_LAYER.remove();
  JOURNEY_LAYER = L.layerGroup().addTo(MAP);
  clearTimeout(J && J.timer);

  J = {
    stops, at: 0, busy: false, dots: new Map(), timer: null,
    path: [stops[0].coords],
    line: L.polyline([stops[0].coords], {
      color: "#a4331f", weight: 4, opacity: 0.95, lineCap: "round",
    }).addTo(JOURNEY_LAYER),
  };
  document.getElementById("transport").hidden = false;

  if (reducedMotion()) {
    jumpTo(stops.length - 1);
    MAP.fitBounds(L.latLngBounds(stops.map((s) => s.coords)).pad(0.2));
    return;
  }

  await flyTo(stops[0].coords, STOP_ZOOM, flyMs(MAP.getZoom() - STOP_ZOOM));
  await markStop(0);
  settleAt(0);
}

// =========================================================================
// The ledger: rounds timeline + HCP step line across the top of the map.
// One shared time axis, two lanes. Idle: full career at a glance. During
// playback: the HCP ink is only written up to the playhead.
// =========================================================================

const INK = { red: "#a4331f", darkRed: "#7b241c", olive: "#5c6b3c",
              oliveEdge: "#4a5630", faded: "#7a6547", brass: "#8c6d2f" };

// A pause longer than this between rounds counts as an off-season: the
// ledger compresses it, and the journey marks it with a season intertitle.
const SEASON_GAP_MS = 75 * 86400000;

const SV_NUM = ["", "en", "två", "tre", "fyra", "fem",
                "sex", "sju", "åtta", "nio", "tio"];

// The film-style time card for a long pause: which seasons slipped by
// between two stops, or null if the gap is too short to mention.
function seasonTitle(tA, tB) {
  if (!(tB - tA > SEASON_GAP_MS)) return null;
  const winters = new Date(tB).getFullYear() - new Date(tA).getFullYear();
  if (winters <= 0) {
    const months = Math.max(2, Math.round((tB - tA) / 2629800000));
    return { text: `${months} månader senare …`, winter: false };
  }
  if (winters === 1) {
    const y = new Date(tA).getFullYear();
    const y2 = String((y + 1) % 100).padStart(2, "0");
    return { text: `Vintern ${y}–${y2} …`, winter: true };
  }
  const n = winters <= 10 ? SV_NUM[winters] : String(winters);
  return { text: `${n[0].toUpperCase()}${n.slice(1)} vintrar senare …`,
           winter: true };
}

let SEASON_TIMER = null;

// Fade the intertitle in over the travelling camera and pull it before
// landing; winter cards get a flurry of drifting snowflakes.
function showSeasonTitle(season, ms) {
  const box = document.getElementById("season-title");
  const text = document.getElementById("season-text");
  if (!box || !text) return;
  text.textContent = season.text;
  box.querySelectorAll(".snowflake").forEach((f) => f.remove());
  if (season.winter && !reducedMotion()) {
    for (let i = 0; i < 10; i++) {
      const f = document.createElement("span");
      f.className = "snowflake";
      f.textContent = "❄";
      f.style.left = `${6 + Math.random() * 88}%`;
      f.style.animationDelay = `${Math.random() * 1.2}s`;
      f.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
      f.style.fontSize = `${0.7 + Math.random() * 0.9}rem`;
      box.appendChild(f);
    }
  }
  box.hidden = false;
  requestAnimationFrame(() => box.classList.add("show"));
  clearTimeout(SEASON_TIMER);
  SEASON_TIMER = setTimeout(() => {
    box.classList.remove("show");
    setTimeout(() => { box.hidden = true; }, 650);
  }, Math.max(ms - 400, 1200));
}

let LEDGER = null;
let LEDGER_ANIM = null;

// Every round that moved the handicap, in play order — same source the
// aggregate uses for deltas.
function hcpSeries() {
  const pts = [];
  for (const c of DATA.courses) {
    for (const r of c.rounds) {
      if (r.hcpAfter != null && (r.time || r.date)) {
        pts.push({ t: Date.parse(r.time || r.date), v: r.hcpAfter });
      }
    }
  }
  pts.sort((a, b) => a.t - b.t);
  return pts;
}

function renderLedger() {
  const box = document.getElementById("ledger");
  const svg = document.getElementById("ledger-svg");
  const stops = journeyWaypoints(DATA);
  const hcps = hcpSeries();
  if (!stops.length) {
    box.hidden = true;
    LEDGER = null;
    return;
  }
  box.hidden = false;
  const W = box.clientWidth || 800;
  const H = box.clientHeight || 88;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const times = stops.map((s) => Date.parse(s.when)).concat(hcps.map((h) => h.t));
  const sorted = [...new Set(times)].sort((x, y) => x - y);

  // The time axis is piecewise: months with no golf (the Swedish winter,
  // mostly) collapse to a narrow break so the playing seasons get the width.
  // Each active span keeps a linear scale inside itself.
  const spans = [];
  let sa = sorted[0];
  let pv = sorted[0];
  for (const t of sorted) {
    if (t - pv > SEASON_GAP_MS) { spans.push({ a: sa, b: pv }); sa = t; }
    pv = t;
  }
  spans.push({ a: sa, b: pv });
  const PAD_END = 10 * 86400000;
  spans[0].a -= PAD_END;
  spans[spans.length - 1].b += PAD_END;

  const PADL = 46;
  const PADR = 54;
  const Wd = W - PADL - PADR;
  const nGaps = spans.length - 1;
  const GAP_W = nGaps ? Math.min(26, (Wd * 0.3) / nGaps) : 0;
  const MIN_SPAN = 20 * 86400000;  // a lone-round season still gets a slot
  const durs = spans.map((s) => Math.max(s.b - s.a, MIN_SPAN));
  const durSum = durs.reduce((x, y) => x + y, 0);
  let cx = PADL;
  spans.forEach((s, i) => {
    s.x = cx;
    s.w = (durs[i] / durSum) * (Wd - nGaps * GAP_W);
    cx += s.w + GAP_W;
  });
  const xEnd = PADL + Wd;
  const xOf = (t) => {
    if (t <= spans[0].a) return spans[0].x;
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      if (t <= s.b) return s.x + ((t - s.a) / Math.max(s.b - s.a, 1)) * s.w;
      const nxt = spans[i + 1];
      if (!nxt) break;
      if (t < nxt.a) return s.x + s.w + ((t - s.b) / (nxt.a - s.b)) * GAP_W;
    }
    return xEnd;
  };

  const DOT_Y = 22;
  const TOP = 38;
  const BOT = H - 20;
  let vmin = Infinity;
  let vmax = -Infinity;
  for (const h of hcps) {
    vmin = Math.min(vmin, h.v);
    vmax = Math.max(vmax, h.v);
  }
  if (!hcps.length) { vmin = 0; vmax = 1; }
  const vpad = (vmax - vmin) * 0.12 || 1;
  const yOf = (v) => BOT - ((v - (vmin - vpad)) / ((vmax - vmin) + 2 * vpad)) * (BOT - TOP);

  const parts = [];
  // Year hairlines — recessive. New Year's Day usually falls inside a
  // compressed off-season, so a tick landing in a gap snaps to the start
  // of the next playing season; where several years share a gap the
  // latest one wins (that's the year the season is played in).
  const yr0 = new Date(spans[0].a).getFullYear() + 1;
  const yr1 = new Date(spans[spans.length - 1].b).getFullYear();
  const tickAt = new Map();
  for (let yy = yr0; yy <= yr1; yy++) {
    const t = Date.parse(`${yy}-01-01`);
    let px = xOf(t);
    for (let i = 0; i < nGaps; i++) {
      if (t > spans[i].b && t < spans[i + 1].a) { px = spans[i + 1].x; break; }
    }
    tickAt.set(px, yy);
  }
  let lastTick = -Infinity;
  for (const [px, yy] of [...tickAt.entries()].sort((p, q) => p[0] - q[0])) {
    if (px - lastTick < 40) continue;
    lastTick = px;
    parts.push(`<line x1="${px}" y1="10" x2="${px}" y2="${H - 14}"
      stroke="${INK.brass}" stroke-opacity=".28"/>`);
    parts.push(`<text x="${px}" y="${H - 5}" text-anchor="middle"
      class="ledger-tick">${yy}</text>`);
  }
  parts.push(`<text x="10" y="${DOT_Y + 4}" class="ledger-tick">⛳</text>`);
  parts.push(`<text x="10" y="${(TOP + BOT) / 2 + 3}" class="ledger-tick">HCP</text>`);
  parts.push(`<line x1="${PADL - 8}" y1="${DOT_Y}" x2="${W - PADR + 8}" y2="${DOT_Y}"
    stroke="${INK.brass}" stroke-opacity=".45"/>`);
  // Break marks where the axis is compressed: a snowflake if the pause
  // spans a winter, an axis-break slash for a mid-season lull.
  for (let i = 0; i < nGaps; i++) {
    const gx = spans[i].x + spans[i].w + GAP_W / 2;
    const winter = new Date(spans[i + 1].a).getFullYear() >
                   new Date(spans[i].b).getFullYear();
    if (winter) {
      parts.push(`<text x="${gx}" y="${DOT_Y + 4}" text-anchor="middle"
        class="ledger-snow">❄</text>`);
    } else {
      parts.push(`<line class="ledger-gap" x1="${gx - 4}" y1="${DOT_Y + 5}"
        x2="${gx}" y2="${DOT_Y - 5}"/>`);
      parts.push(`<line class="ledger-gap" x1="${gx}" y1="${DOT_Y + 5}"
        x2="${gx + 4}" y2="${DOT_Y - 5}"/>`);
    }
  }

  if (hcps.length) {
    let d = `M ${xOf(hcps[0].t)} ${yOf(hcps[0].v)}`;
    for (let i = 1; i < hcps.length; i++) {
      d += ` H ${xOf(hcps[i].t)} V ${yOf(hcps[i].v)}`;
    }
    d += ` H ${xEnd}`;
    parts.push(`<clipPath id="hcp-clip">
      <rect id="hcp-clip-rect" x="0" y="0" width="${W}" height="${H}"/>
    </clipPath>`);
    parts.push(`<g clip-path="url(#hcp-clip)">
      <path d="${d}" fill="none" stroke="${INK.red}" stroke-width="2"
        stroke-linecap="round"/>
    </g>`);
    const first = hcps[0];
    const last = hcps[hcps.length - 1];
    parts.push(`<text x="${xOf(first.t) - 6}" y="${yOf(first.v) + 3}"
      text-anchor="end" class="ledger-hcp">${fmtHcp(first.v)}</text>`);
    parts.push(`<text x="${W - PADR + 12}" y="${yOf(last.v) + 3}"
      class="ledger-hcp">${fmtHcp(last.v)}</text>`);
  }

  // Dots go last so they sit above the hairlines; the needle above all.
  // Rounds days apart land on the same pixel at career scale — stack them
  // vertically so each stays visible and clickable.
  const LEVELS = [0, -8, 8, -14, 14];  // stays clear of the HCP lane below
  let lastX = -Infinity;
  let level = 0;
  stops.forEach((s, i) => {
    const px = xOf(Date.parse(s.when));
    level = px - lastX < 10 ? (level + 1) % LEVELS.length : 0;
    lastX = px;
    const hcpBit = s.round && s.round.hcpAfter != null
      ? ` · HCP ${fmtHcp(s.round.hcpAfter)}` : "";
    parts.push(`<circle class="ledger-dot" data-i="${i}"
      cx="${px}" cy="${DOT_Y + LEVELS[level]}" r="4.5"
      fill="${INK.olive}" stroke="${INK.oliveEdge}" stroke-width="1.5">
      <title>${esc(s.club)} · ${esc(s.date)}${hcpBit}</title>
    </circle>`);
  });
  parts.push(`<line id="ledger-needle" x1="0" y1="8" x2="0" y2="${H - 14}"
    stroke="${INK.darkRed}" stroke-width="1.5" opacity="0"/>`);
  // The label rides on an opaque parchment plate so a cluster of round
  // dots underneath can't make it unreadable.
  parts.push(`<g id="ledger-needle-tag" opacity="0">
    <rect id="ledger-tag-bg" x="6" y="6" width="60" height="15" rx="3"/>
    <text id="ledger-needle-hcp" class="ledger-hcp" x="11" y="17"></text>
  </g>`);
  svg.innerHTML = parts.join("");

  svg.querySelectorAll(".ledger-dot").forEach((dot) => {
    dot.addEventListener("click", () => {
      const i = +dot.dataset.i;
      if (J) {
        if (!J.busy) jumpTo(i);
        return;
      }
      const s = stops[i];
      MAP.setView(s.coords, STOP_ZOOM);
      showJourneyCard(s);
    });
  });

  LEDGER = { stops, xOf, W, hcps, pos: null, flip: false };
  if (J) ledgerAt(J.at, 0);
  else ledgerIdle();
}

function ledgerIdle() {
  if (!LEDGER) return;
  cancelAnimationFrame(LEDGER_ANIM);
  LEDGER.pos = null;
  const clip = document.getElementById("hcp-clip-rect");
  const needle = document.getElementById("ledger-needle");
  const tag = document.getElementById("ledger-needle-tag");
  if (clip) clip.setAttribute("width", LEDGER.W);
  if (needle) needle.setAttribute("opacity", "0");
  if (tag) tag.setAttribute("opacity", "0");
  document.querySelectorAll(".ledger-dot.current")
    .forEach((d) => d.classList.remove("current"));
}

// Slide the playhead to stop i, writing the HCP ink up to it. ms should
// match whatever camera move it accompanies, so both arrive together.
function ledgerAt(i, ms = 1400) {
  if (!LEDGER) return;
  const clip = document.getElementById("hcp-clip-rect");
  const needle = document.getElementById("ledger-needle");
  if (!needle) return;
  const px = LEDGER.xOf(Date.parse(LEDGER.stops[i].when));
  const from = LEDGER.pos == null ? px : LEDGER.pos;
  LEDGER.pos = px;
  document.querySelectorAll(".ledger-dot").forEach((d) =>
    d.classList.toggle("current", +d.dataset.i === i));

  // The label rides along showing the HCP of the stop being LEFT and flips
  // to the new value only on arrival — the handicap changes when you get
  // there. A stop with no registered result shows the HCP prevailing at
  // that date (looked up in the timeline, so jumping backwards is right
  // too). A zero-distance move commits instantly, which also makes the
  // post-landing settle a safety net if a travel animation was cut short.
  const label = document.getElementById("ledger-needle-hcp");
  const t = Date.parse(LEDGER.stops[i].when);
  let hcp = null;
  for (const h of LEDGER.hcps) {
    if (h.t <= t) hcp = h.v;
    else break;
  }
  const arrivedText = hcp != null ? `HCP ${fmtHcp(hcp)}` : "";
  if (from === px) ms = 0;
  const tag = document.getElementById("ledger-needle-tag");
  if (label) {
    label.textContent = LEDGER.labelNow || "";
    layoutNeedleTag(LEDGER.flip);
  }

  cancelAnimationFrame(LEDGER_ANIM);
  const start = performance.now();
  function frame(now) {
    const f = ms ? Math.min(1, (now - start) / ms) : 1;
    const cur = from + (px - from) * EASE(f);
    needle.setAttribute("transform", `translate(${cur},0)`);
    needle.setAttribute("opacity", "1");
    if (tag && label) {
      if (f >= 1) {
        label.textContent = arrivedText;
        LEDGER.labelNow = arrivedText;
        LEDGER.flip = px > LEDGER.W - 90;  // don't run off the right edge
        layoutNeedleTag(LEDGER.flip);
      }
      tag.setAttribute("transform", `translate(${cur},0)`);
      tag.setAttribute("opacity", label.textContent ? "1" : "0");
    }
    if (clip) clip.setAttribute("width", Math.max(0, cur));
    if (f < 1) LEDGER_ANIM = requestAnimationFrame(frame);
  }
  LEDGER_ANIM = requestAnimationFrame(frame);
}

// Fit the parchment plate to the label text; flipped, it hangs off the
// needle's left side instead of the right.
function layoutNeedleTag(flip) {
  const bg = document.getElementById("ledger-tag-bg");
  const label = document.getElementById("ledger-needle-hcp");
  if (!bg || !label) return;
  const tw = label.getComputedTextLength ? label.getComputedTextLength() : 48;
  const w = tw + 10;
  bg.setAttribute("width", w);
  bg.setAttribute("x", flip ? -(w + 6) : 6);
  label.setAttribute("x", flip ? -(w + 1) : 11);
}

function wireTransport() {
  const auto = document.getElementById("autoplay");
  auto.checked = localStorage.getItem(AUTOPLAY_KEY) !== "off";
  auto.addEventListener("change", () => {
    localStorage.setItem(AUTOPLAY_KEY, auto.checked ? "on" : "off");
    if (!J) return;
    clearTimeout(J.timer);
    if (auto.checked && !J.busy) settleAt(J.at);  // resume the countdown
  });
  document.getElementById("j-first").addEventListener("click", () => jumpTo(0));
  document.getElementById("j-prev").addEventListener("click", () => jumpTo(J.at - 1));
  document.getElementById("j-next").addEventListener("click", next);
  document.getElementById("j-last").addEventListener("click",
    () => jumpTo(J.stops.length - 1));
}

function renderPanel(data) {
  const s = data.stats;
  document.getElementById("player-name").textContent = data.profile.name;
  const years = Object.entries(s.roundsPerYear)
    .map(([y, n]) => `<tr><td>${esc(y)}</td><td>${n}</td></tr>`).join("");
  document.getElementById("stats").innerHTML = `
    <p class="big">${s.uniqueCourses} av ~${s.swedenCourseCount} banor i Sverige</p>
    <p>${s.totalRounds} ronder sedan ${s.historyStartYear ?? "–"} ·
       mest spelad: ${esc(s.mostVisited ?? "–")}</p>
    <p>HCP ${esc(data.profile.hcp || "–")}${
      data.profile.lowestHcp ? ` (lägst ${esc(data.profile.lowestHcp)})` : ""}</p>
    <details><summary>Ronder per år</summary>
      <table>${years}</table></details>`;
  document.getElementById("partners").innerHTML = data.partners.slice(0, 10)
    .map((p) => `<li>${esc(p.name)} — ${p.roundsTogether}</li>`).join("");
  if (data.unplaced.length) {
    document.getElementById("unplaced-wrap").hidden = false;
    document.getElementById("unplaced").innerHTML =
      data.unplaced.map((n) => `<li>${esc(n)}</li>`).join("");
  }
  const canPlay = journeyWaypoints(data).length >= 2;
  document.getElementById("journey").hidden = !canPlay;
  document.getElementById("autoplay-row").hidden = !canPlay;
}

// Static map-view controls are wired exactly once — the map itself may be
// torn down and re-rendered when refreshed rounds arrive.
function wireMapView() {
  // The card opens from a marker click too, so its close button is always live.
  document.getElementById("journey-card-close")
    .addEventListener("click", () => {
      if (J) clearTimeout(J.timer);
      hideJourneyCard();
    });
  document.getElementById("journey").addEventListener("click", playJourney);
  wireTransport();
  document.getElementById("download").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(DATA, null, 2)],
                          { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "golf-map-data.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });
}

// =========================================================================
// Landing hub: connect Golf-ID (remembered), import photos, begin the journey
// =========================================================================

const CREDS_KEY = "indianagolf.creds";
const DATA_KEY = "indianagolf.data";
// A full MinGolf sweep takes up to a minute, so rounds are served from a
// local cache and silently re-fetched in the background once a day.
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function readCache() {
  try {
    const c = JSON.parse(localStorage.getItem(DATA_KEY) || "null");
    return c && c.data ? c : null;
  } catch {
    return null;
  }
}

function writeCache(data) {
  try {
    localStorage.setItem(DATA_KEY,
      JSON.stringify({ at: new Date().toISOString(), data }));
  } catch { /* quota exceeded — live without the cache */ }
}

function ageText(iso) {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (mins < 1) return "nyss";
  if (mins < 60) return `för ${mins} min sedan`;
  const h = Math.round(mins / 60);
  if (h < 24) return `för ${h} tim sedan`;
  const d = Math.round(h / 24);
  return `för ${d} ${d === 1 ? "dag" : "dagar"} sedan`;
}

function showDataAge(iso) {
  document.getElementById("data-age").textContent =
    `Ronder uppdaterade ${ageText(iso)}.`;
}

// All rounds flattened for photo matching: key, calendar date, tee time,
// course coordinates. Rebuilt whenever DATA changes.
let ROUNDS = [];

function roundKey(club, r) {
  return `${club}|${r.time || r.date}`;
}

function buildRounds() {
  ROUNDS = [];
  for (const c of DATA.courses) {
    for (const r of c.rounds) {
      if (!r.date) continue;
      ROUNDS.push({ key: roundKey(c.clubName, r), date: r.date,
                    when: r.time || r.date, coords: c.coords });
    }
  }
}

function fmtHcp(v) {
  return String(v).replace(".", ",");
}

// The connected card's promised "last 5 rounds in a sentence or two".
function lastFiveSummary(data) {
  const rounds = [];
  for (const c of data.courses) {
    for (const r of c.rounds) {
      if (r.date) rounds.push({ ...r, club: c.clubName });
    }
  }
  rounds.sort((a, b) => (b.time || b.date).localeCompare(a.time || a.date));
  const five = rounds.slice(0, 5);
  if (!five.length) return "Inga spelade ronder hittades ännu.";

  const parts = [];
  // Unique clubs oldest-first, so the sentence travels the same direction
  // as the journey does.
  const clubs = [...new Set(five.slice().reverse().map((r) => r.club))];
  const listed = clubs.length < 3 ? clubs.join(" och ")
    : `${clubs.slice(0, -1).join(", ")} och ${clubs[clubs.length - 1]}`;
  if (five.length === 1) {
    parts.push(`Din senaste rond spelade du på ${five[0].club} den ${five[0].date}.`);
  } else if (clubs.length === 1) {
    parts.push(`Dina senaste ${five.length} ronder spelade du alla på ${clubs[0]}.`);
  } else if (clubs[0] !== clubs[clubs.length - 1]) {
    parts.push(`Dina senaste ${five.length} ronder tog dig över ${clubs.length} banor, ` +
      `från ${clubs[0]} till ${clubs[clubs.length - 1]}.`);
  } else {
    parts.push(`Dina senaste ${five.length} ronder spelade du på ${listed}.`);
  }
  const scored = five.filter((r) => r.brutto != null);
  const pointed = five.filter((r) => r.points != null);
  if (scored.length) {
    const best = scored.reduce((a, b) => ((b.toPar ?? 99) < (a.toPar ?? 99) ? b : a));
    const tp = toParText(best);
    parts.push(`Bäst gick det på ${best.club} den ${best.date} — ` +
      `${best.brutto} slag${tp ? ` (${tp})` : ""}.`);
  } else if (pointed.length) {
    const best = pointed.reduce((a, b) => (b.points > a.points ? b : a));
    parts.push(`Bäst gick det på ${best.club} den ${best.date} — ${best.points} poäng.`);
  }
  const hcps = five.filter((r) => r.hcpAfter != null);
  if (hcps.length >= 2 && hcps[0].hcpAfter !== hcps[hcps.length - 1].hcpAfter) {
    const now = hcps[0].hcpAfter;
    const then = hcps[hcps.length - 1].hcpAfter;
    const down = parseFloat(now) < parseFloat(then);
    parts.push(`Ditt HCP gick ${down ? "ner" : "upp"} från ${fmtHcp(then)} ` +
      `till ${fmtHcp(now)}${down ? " — bra jobbat!" : "."}`);
  } else if (hcps.length) {
    parts.push(`HCP just nu: ${fmtHcp(hcps[0].hcpAfter)}.`);
  }
  return parts.join(" ");
}

// --- Photo store: IndexedDB, keyed by round --------------------------------

let IDB = null;

function idb() {
  if (IDB) return IDB;
  // Ask the browser not to evict the photos under storage pressure —
  // best-effort, silently ignored where unsupported or denied.
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }
  IDB = new Promise((resolve, reject) => {
    const req = indexedDB.open("indianagolf", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("photos", { keyPath: "id", autoIncrement: true })
        .createIndex("round", "roundKey");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return IDB;
}

async function savePhoto(record, overwrite) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("photos", "readwrite");
    tx.objectStore("photos")[overwrite ? "put" : "add"](record);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

// How many photos are stashed, across how many rounds — counted via the key
// cursor so the blobs never leave disk.
async function photoStats() {
  const db = await idb();
  return new Promise((resolve) => {
    let photos = 0;
    const rounds = new Set();
    const req = db.transaction("photos").objectStore("photos")
      .index("round").openKeyCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve({ photos, rounds: rounds.size });
      photos++;
      rounds.add(c.key);
      c.continue();
    };
    req.onerror = () => resolve({ photos: 0, rounds: 0 });
  });
}

async function refreshPhotoCount() {
  const { photos, rounds } = await photoStats();
  const el = document.getElementById("photo-count");
  el.hidden = !photos;
  if (photos) {
    el.textContent = `🖼 ${photos} ${photos === 1 ? "foto" : "foton"} fästa på ` +
      `${rounds} ${rounds === 1 ? "rond" : "ronder"} hittills.`;
  }
}

async function deletePhoto(id) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("photos", "readwrite");
    tx.objectStore("photos").delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function photosForRounds(keys) {
  const db = await idb();
  const out = [];
  await Promise.all(keys.map((k) => new Promise((resolve) => {
    const req = db.transaction("photos").objectStore("photos").index("round").getAll(k);
    req.onsuccess = () => { out.push(...req.result); resolve(); };
    req.onerror = () => resolve();
  })));
  out.sort((a, b) => (a.takenAt || "").localeCompare(b.takenAt || ""));
  return out;
}

function isHeic(blob, name) {
  const t = (blob.type || "").toLowerCase();
  return t.includes("heic") || t.includes("heif") ||
    /\.hei[cf]$/i.test(name || blob.name || "");
}

// heic2any is 1.3 MB of wasm decoder — fetched only the first time a HEIC
// file actually turns up.
let HEIC_LOADER = null;

function loadHeic2any() {
  if (!HEIC_LOADER) {
    HEIC_LOADER = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "/vendor/heic2any.js";
      s.onload = resolve;
      s.onerror = () => reject(new Error("HEIC-stödet kunde inte laddas"));
      document.head.append(s);
    });
  }
  return HEIC_LOADER;
}

async function decodeHeic(blob) {
  await loadHeic2any();
  const out = await heic2any({ blob, toType: "image/jpeg", quality: 0.9 });
  return Array.isArray(out) ? out[0] : out;  // multi-image HEIC: first frame
}

// The wasm decoder ships an older libheif that chokes on newer iPhone files;
// the backend converts those with a current one. In-memory pass-through only.
async function decodeHeicServer(blob) {
  const res = await fetch("/api/convert-heic", { method: "POST", body: blob });
  if (!res.ok) throw new Error("serverkonvertering misslyckades");
  return res.blob();
}

// Full-size camera files would bloat IndexedDB; ≤1600px JPEG is plenty for
// the card and lightbox. HEIC is converted first — most browsers can't
// decode it natively. Undecodable files are stored as-is rather than lost.
async function shrinkToJpeg(file, name) {
  let src = file;
  if (isHeic(file, name)) {
    try {
      src = await decodeHeic(file);
    } catch {
      try {
        src = await decodeHeicServer(file);
      } catch { /* fall through — the bitmap path may still manage (Safari) */ }
    }
  }
  try {
    const bmp = await createImageBitmap(src, { imageOrientation: "from-image" });
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.82));
    return blob || src;
  } catch {
    return src;
  }
}

// Photos imported before HEIC support landed sit in IndexedDB as raw HEIC.
// Convert on first display and write the JPEG back, so it heals once.
async function displayableBlob(rec) {
  if (!isHeic(rec.blob, rec.name)) return rec.blob;
  const fixed = await shrinkToJpeg(rec.blob, rec.name);
  if (fixed !== rec.blob && !isHeic(fixed, "")) {
    rec.blob = fixed;
    await savePhoto(rec, true).catch(() => {});
  }
  return fixed;
}

// --- EXIF matching ----------------------------------------------------------

function localDay(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function distKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(s));
}

// A photo belongs to the round played the same calendar day. Several rounds
// that day: GPS distance to the course decides; without GPS, nearest tee time.
function matchRound(taken, gps) {
  const day = localDay(taken);
  const sameDay = ROUNDS.filter((r) => r.date === day);
  if (!sameDay.length) return null;
  if (sameDay.length === 1) return sameDay[0].key;
  if (gps) {
    const placed = sameDay.filter((r) => r.coords);
    if (placed.length) {
      return placed.reduce((a, b) =>
        (distKm(gps, a.coords) <= distKm(gps, b.coords) ? a : b)).key;
    }
  }
  return sameDay.reduce((a, b) =>
    (Math.abs(Date.parse(a.when) - taken) <= Math.abs(Date.parse(b.when) - taken)
      ? a : b)).key;
}

async function importPhotos(files) {
  const status = document.getElementById("import-status");
  if (!DATA) {
    status.textContent = "Anslut ditt Golf-ID först, så vet jag vilka ronder som finns.";
    return;
  }
  let matched = 0;
  let unmatched = 0;
  const roundsHit = new Set();
  for (let i = 0; i < files.length; i++) {
    status.textContent = `Läser foto ${i + 1} av ${files.length}…`;
    const f = files[i];
    let meta = null;
    try { meta = await exifr.parse(f); } catch { /* no EXIF — fall through */ }
    const taken = (meta && (meta.DateTimeOriginal || meta.CreateDate)) ||
      new Date(f.lastModified);
    const gps = meta && meta.latitude != null && meta.longitude != null
      ? [meta.latitude, meta.longitude] : null;
    const key = matchRound(taken, gps);
    if (!key) { unmatched++; continue; }
    await savePhoto({
      roundKey: key, blob: await shrinkToJpeg(f, f.name), name: f.name,
      takenAt: taken.toISOString(),
    });
    matched++;
    roundsHit.add(key);
  }
  status.textContent =
    `${matched} av ${files.length} foton fastnade på ${roundsHit.size} ` +
    `${roundsHit.size === 1 ? "rond" : "ronder"}.` +
    (unmatched ? ` ${unmatched} hade ingen rond samma datum och hoppades över.` : "");
  refreshPhotoCount();
  if (CURRENT_STOP) renderCardPhotos(CURRENT_STOP);
}

// --- Journey card photo strip -----------------------------------------------

let CURRENT_STOP = null;
let CARD_URLS = [];
let LB_I = 0;    // lightbox position

// The strip shows several prints at once; the arrows page it sideways and
// only appear when there is more than fits. Counter tracks the leftmost
// visible print.
function updateStripNav() {
  const stage = document.getElementById("ph-stage");
  const overflow = stage.scrollWidth > stage.clientWidth + 4;
  document.getElementById("ph-prev").hidden = !overflow;
  document.getElementById("ph-next").hidden = !overflow;
  const counter = document.getElementById("ph-counter");
  const wraps = [...stage.children];
  counter.hidden = !overflow || wraps.length < 2;
  if (counter.hidden) return;
  const first = wraps.findIndex((w) =>
    w.offsetLeft + w.offsetWidth - stage.scrollLeft > 40);
  counter.textContent = `${Math.max(first, 0) + 1} / ${wraps.length}`;
}

function scrollStrip(d) {
  if (J) clearTimeout(J.timer);  // browsing photos pauses the reel
  const stage = document.getElementById("ph-stage");
  stage.scrollBy({ left: d * stage.clientWidth * 0.8, behavior: "smooth" });
}

function showLightbox() {
  const n = CARD_URLS.length;
  if (!n) return;
  LB_I = ((LB_I % n) + n) % n;
  document.getElementById("lightbox-img").src = CARD_URLS[LB_I];
  const multi = n > 1;
  document.getElementById("lb-prev").hidden = !multi;
  document.getElementById("lb-next").hidden = !multi;
  const counter = document.getElementById("lb-counter");
  counter.hidden = !multi;
  counter.textContent = `${LB_I + 1} / ${n}`;
  document.getElementById("lightbox").hidden = false;
}

function closeLightbox() {
  document.getElementById("lightbox").hidden = true;
  // Land the strip on the photo just viewed.
  const w = document.getElementById("ph-stage").children[LB_I];
  if (w) w.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
}

function photoThumb(src, alt, index) {
  const img = document.createElement("img");
  img.className = "thumb";
  img.src = src;
  img.alt = alt || "Foto från ronden";
  img.addEventListener("click", () => {
    if (J) clearTimeout(J.timer);  // reading a photo pauses the reel
    LB_I = index;
    showLightbox();
  });
  return img;
}

async function renderCardPhotos(stop) {
  const newStop = CURRENT_STOP !== stop;
  CURRENT_STOP = stop;
  const box = document.getElementById("journey-photos");
  const stage = document.getElementById("ph-stage");
  const keys = (stop.rounds || [stop.round]).map((r) => roundKey(stop.club, r));
  const photos = await photosForRounds(keys);
  const blobs = await Promise.all(photos.map(displayableBlob));
  if (CURRENT_STOP !== stop) return;  // the reel moved on while we read
  CARD_URLS.forEach((u) => URL.revokeObjectURL(u));
  CARD_URLS = blobs.map((b) => URL.createObjectURL(b));
  stage.replaceChildren(...photos.map((p, i) => {
    const cell = document.createElement("span");
    cell.className = "thumb-wrap";
    cell.append(photoThumb(CARD_URLS[i], p.name, i));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "thumb-del";
    del.title = "Ta bort foto";
    del.setAttribute("aria-label", "Ta bort foto");
    del.textContent = "✕";
    // Deleting takes two clicks: the first arms the button ("Ta bort?"),
    // the second within 3 s actually deletes. A stray tap just reverts.
    let disarm = null;
    del.addEventListener("click", async () => {
      if (J) clearTimeout(J.timer);
      if (!del.classList.contains("armed")) {
        del.classList.add("armed");
        del.textContent = "Ta bort?";
        disarm = setTimeout(() => {
          del.classList.remove("armed");
          del.textContent = "✕";
        }, 3000);
        return;
      }
      clearTimeout(disarm);
      await deletePhoto(p.id);
      refreshPhotoCount();
      renderCardPhotos(stop);
    });
    cell.append(del);
    return cell;
  }));
  box.hidden = !photos.length;
  if (newStop) stage.scrollLeft = 0;
  // The strip's overflow isn't known until the prints have sizes.
  stage.querySelectorAll("img").forEach((img) =>
    img.addEventListener("load", updateStripNav, { once: true }));
  updateStripNav();
}

function wireCardPhotos() {
  const input = document.getElementById("photo-input");
  document.getElementById("journey-add-photos").addEventListener("click", () => {
    if (J) clearTimeout(J.timer);  // don't let autoplay yank the card away
    input.click();
  });
  input.addEventListener("change", async () => {
    if (!CURRENT_STOP || !input.files.length) return;
    const key = roundKey(CURRENT_STOP.club, CURRENT_STOP.round);
    for (const f of [...input.files]) {
      await savePhoto({
        roundKey: key, blob: await shrinkToJpeg(f, f.name), name: f.name,
        takenAt: new Date(f.lastModified).toISOString(),
      });
    }
    input.value = "";
    refreshPhotoCount();
    renderCardPhotos(CURRENT_STOP);
  });
  document.getElementById("ph-prev").addEventListener("click", () => scrollStrip(-1));
  document.getElementById("ph-next").addEventListener("click", () => scrollStrip(1));
  document.getElementById("ph-stage")
    .addEventListener("scroll", updateStripNav, { passive: true });

  document.getElementById("lightbox").addEventListener("click", closeLightbox);
  document.getElementById("lightbox-img")
    .addEventListener("click", (e) => e.stopPropagation());
  document.getElementById("lb-prev").addEventListener("click", (e) => {
    e.stopPropagation();
    LB_I--;
    showLightbox();
  });
  document.getElementById("lb-next").addEventListener("click", (e) => {
    e.stopPropagation();
    LB_I++;
    showLightbox();
  });
  document.addEventListener("keydown", (e) => {
    if (document.getElementById("lightbox").hidden) return;
    if (e.key === "ArrowRight") { LB_I++; showLightbox(); }
    else if (e.key === "ArrowLeft") { LB_I--; showLightbox(); }
    else if (e.key === "Escape") closeLightbox();
  });
}

// --- Landing flow -----------------------------------------------------------

function showGolfConnected() {
  document.getElementById("login-form").hidden = true;
  document.getElementById("golfid-connected").hidden = false;
  document.getElementById("connected-name").textContent = DATA.profile.name;
  document.getElementById("last5").textContent = lastFiveSummary(DATA);
  document.getElementById("begin-journey").hidden = false;
  document.getElementById("dropzone").classList.remove("disabled");
  document.getElementById("login-status").textContent = "";
}

// Fresh data invalidates the rendered map. If the user is looking at it,
// hold the update until they return to the landing rather than yanking the
// map away mid-journey.
let PENDING_DATA = null;

function teardownMap() {
  if (!MAP) return;
  if (J) clearTimeout(J.timer);
  J = null;
  JOURNEY_LAYER = null;
  MAP.remove();
  MAP = null;
  window.MAP = null;
  document.getElementById("transport").hidden = true;
  hideJourneyCard();
}

function applyData(fresh) {
  writeCache(fresh);
  if (!document.getElementById("map-view").hidden) {
    PENDING_DATA = fresh;
    return;
  }
  PENDING_DATA = null;
  DATA = fresh;
  buildRounds();
  teardownMap();
  showGolfConnected();
  showDataAge(new Date().toISOString());
}

async function connectGolf(golfId, password) {
  const fresh = await fetchRounds(golfId, password);
  localStorage.setItem(CREDS_KEY, JSON.stringify({ golfId, password }));
  applyData(fresh);
}

async function refreshRounds() {
  const creds = JSON.parse(localStorage.getItem(CREDS_KEY) || "null");
  const age = document.getElementById("data-age");
  if (!creds) {
    age.textContent = "Logga in igen för att kunna uppdatera.";
    return;
  }
  age.textContent = "Uppdaterar ronder… kan ta upp till en minut.";
  try {
    applyData(await fetchRounds(creds.golfId, creds.password));
  } catch (err) {
    age.textContent = `Kunde inte uppdatera: ${err.message}`;
  }
}

async function autoLogin(creds) {
  const status = document.getElementById("login-status");
  document.getElementById("golfid").value = creds.golfId;
  document.getElementById("login-btn").disabled = true;
  status.textContent = "Ansluter med sparat Golf-ID…";
  try {
    await connectGolf(creds.golfId, creds.password);
  } catch (err) {
    document.getElementById("login-btn").disabled = false;
    if (err.status === 401) {
      localStorage.removeItem(CREDS_KEY);
      status.textContent = "Ditt sparade lösenord fungerar inte längre — logga in igen.";
    } else {
      status.textContent = `${err.message} — försök igen.`;
    }
  }
}

function wireLanding() {
  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("login-btn");
    const status = document.getElementById("login-status");
    btn.disabled = true;
    status.textContent = "Hämtar dina ronder… detta kan ta upp till en minut.";
    try {
      await connectGolf(
        document.getElementById("golfid").value.trim(),
        document.getElementById("password").value);
      document.getElementById("password").value = "";
    } catch (err) {
      status.textContent = err.message;
      btn.disabled = false;
    }
  });

  // Switching player invalidates everything derived from DATA; a clean
  // reload is simpler and safer than unpicking the map and journey state.
  document.getElementById("golfid-disconnect").addEventListener("click", () => {
    localStorage.removeItem(CREDS_KEY);
    localStorage.removeItem(DATA_KEY);
    location.reload();
  });
  document.getElementById("refresh-rounds").addEventListener("click", refreshRounds);

  const dropzone = document.getElementById("dropzone");
  const input = document.getElementById("import-input");
  dropzone.classList.add("disabled");
  dropzone.addEventListener("click", () => { if (DATA) input.click(); });
  dropzone.addEventListener("keydown", (e) => {
    if (DATA && (e.key === "Enter" || e.key === " ")) input.click();
  });
  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (DATA) dropzone.classList.add("drag");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("drag");
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/")
      || /\.(heic|heif|jpe?g|png|webp)$/i.test(f.name));
    if (DATA && files.length) importPhotos(files);
  });
  input.addEventListener("change", () => {
    if (input.files.length) importPhotos([...input.files]);
    input.value = "";
  });

  document.getElementById("begin-journey").addEventListener("click", () => {
    document.getElementById("landing-view").hidden = true;
    document.getElementById("map-view").hidden = false;
    if (!MAP) {
      // First entry: the map must be laid out before Leaflet measures it.
      renderMap(DATA);
      renderPanel(DATA);
    } else {
      MAP.invalidateSize();
    }
    renderLedger();
  });
  window.addEventListener("resize", () => {
    if (MAP && DATA && !document.getElementById("map-view").hidden) {
      renderLedger();
    }
  });
  document.getElementById("back-landing").addEventListener("click", () => {
    if (J) clearTimeout(J.timer);
    document.getElementById("map-view").hidden = true;
    document.getElementById("landing-view").hidden = false;
    if (PENDING_DATA) applyData(PENDING_DATA);
  });

  wireCardPhotos();
  wireMapView();
}

wireLanding();
refreshPhotoCount();
const savedCreds = JSON.parse(localStorage.getItem(CREDS_KEY) || "null");
const cachedData = readCache();
if (cachedData) {
  // Instant boot from cache; a stale cache refreshes quietly in the background.
  DATA = cachedData.data;
  buildRounds();
  showGolfConnected();
  showDataAge(cachedData.at);
  if (savedCreds && Date.now() - Date.parse(cachedData.at) > CACHE_MAX_AGE_MS) {
    refreshRounds();
  }
} else if (savedCreds) {
  autoLogin(savedCreds);
}
