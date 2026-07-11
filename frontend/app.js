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
    throw new Error(body.detail || "Något gick fel");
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
  const FINAL = 6;
  const MS = 420;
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
  void card.offsetWidth;
  card.hidden = false;
}

function hideJourneyCard() {
  document.getElementById("journey-card").hidden = true;
}

// Indiana Jones map travel: the red line itself grows across the aged chart —
// nothing rides it. It halts on a dot that pops into place, the newsreel holds
// on an aerial still of the course, then the line pushes on. The camera pulls
// back to show the leg, then descends onto the destination.
const STOP_MS = 5000;
const STOP_ZOOM = 12;
const MIN_JOURNEY_ZOOM = 6;
const FLY_OUT_MS = 1300;   // zoom back to frame the leg
const DRAW_MS = 1600;      // line grows across the static wide view
const FLY_IN_MS = 1400;    // descend onto the destination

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

// The zoom that frames both ends of a leg, capped so a short hop still reads as
// a pull-back and a long one doesn't shrink the country to a dot.
function legWideZoom(a, b) {
  const fit = MAP.getBoundsZoom(L.latLngBounds([a, b]).pad(0.4));
  return Math.max(MIN_JOURNEY_ZOOM, Math.min(STOP_ZOOM - 1, fit));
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

// Grow the line from a to b while the camera is still. Coordinates only change
// here, never during a flyTo, so the SVG overlay is never transformed mid-edit
// and the line can't blink out.
function growLine(a, b, ms) {
  return new Promise((resolve) => {
    let t0 = null;
    function frame(ts) {
      if (t0 === null) t0 = ts;
      const f = Math.min(1, (ts - t0) / ms);
      const e = EASE(f);
      line().setLatLngs(
        [...J.path, [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e]]);
      if (f < 1) return requestAnimationFrame(frame);
      J.path.push(b);
      line().setLatLngs(J.path);
      resolve();
    }
    requestAnimationFrame(frame);
  });
}

// One leg: pull back to frame it, draw the line across the still map, descend
// onto the destination. Zoom in → travel wide → zoom in gives the newsreel
// pulse the brief asks for.
async function travel(i) {
  const a = J.stops[i].coords;
  const b = J.stops[i + 1].coords;
  const wide = legWideZoom(a, b);
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  await flyTo(mid, wide, FLY_OUT_MS);
  await growLine(a, b, DRAW_MS);
  await flyTo(b, STOP_ZOOM, FLY_IN_MS);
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
  await travel(J.at);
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

  await flyTo(stops[0].coords, STOP_ZOOM, FLY_IN_MS);
  await markStop(0);
  settleAt(0);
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
  // The card opens from a marker click too, so its close button is always live.
  document.getElementById("journey-card-close")
    .addEventListener("click", () => {
      if (J) clearTimeout(J.timer);
      hideJourneyCard();
    });

  const journeyBtn = document.getElementById("journey");
  if (journeyWaypoints(data).length >= 2) {
    journeyBtn.hidden = false;
    document.getElementById("autoplay-row").hidden = false;
    journeyBtn.addEventListener("click", playJourney);
    wireTransport();
  }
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

document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("login-btn");
  const status = document.getElementById("login-status");
  btn.disabled = true;
  status.textContent = "Hämtar dina ronder… detta kan ta upp till en minut.";
  try {
    DATA = await fetchRounds(
      document.getElementById("golfid").value.trim(),
      document.getElementById("password").value);
    document.getElementById("password").value = "";
    document.getElementById("login-view").hidden = true;
    document.getElementById("map-view").hidden = false;
    renderMap(DATA);
    renderPanel(DATA);
  } catch (err) {
    status.textContent = err.message;
    btn.disabled = false;
  }
});
