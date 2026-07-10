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

function popupHtml(c) {
  const shown = c.rounds.slice(0, 10);
  const more = c.rounds.length - shown.length;
  return `<strong>${esc(c.courseName)}</strong><br>
    ${esc(c.clubName)} · ${c.rounds.length} ${c.rounds.length === 1 ? "rond" : "ronder"}
    <ul class="rounds">${shown.map(roundLine).join("")}</ul>
    ${more > 0 ? `<small>… och ${more} till</small>` : ""}`;
}

function renderMap(data) {
  // zoomSnap:0 lets the journey camera hold fractional zoom levels; the wide
  // renderer padding keeps the drawn line from being clipped while it moves.
  const map = L.map("map", { zoomSnap: 0, renderer: L.svg({ padding: 1 }) })
    .setView([62.4, 16.3], 5);
  MAP = map;
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    keepBuffer: 6,  // hold tiles the journey camera is about to sweep back over
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const placed = data.courses.filter((c) => c.coords);
  for (const c of placed) {
    L.circleMarker(c.coords, {
      radius: 6 + Math.min(12, (c.rounds.length - 1) * 2),
      color: "#4a5630", weight: 2, fillColor: "#5c6b3c", fillOpacity: 0.6,
    }).addTo(map).bindPopup(popupHtml(c), { maxWidth: 320 });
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
      for (const name of v.partners) {
        if (!prev.partners.includes(name)) prev.partners.push(name);
      }
      continue;
    }
    stops.push({ ...v, visits: 1, partners: [...v.partners] });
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

// The 5×5 tile block the camera will sit on at each stop, plus one zoom level
// out for the pull-back through the leg.
function stopTileUrls(stop) {
  const urls = [];
  for (const z of [STOP_ZOOM, STOP_ZOOM - 1]) {
    const { x, y, n } = tileCoords(stop.coords[0], stop.coords[1], z);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const tx = ((x + dx) % n + n) % n;
        const ty = y + dy;
        if (ty < 0 || ty >= n) continue;
        urls.push(`https://tile.openstreetmap.org/${z}/${tx}/${ty}.png`);
      }
    }
  }
  return urls;
}

function preloadJourney(stops) {
  const urls = stops.flatMap((s) => [
    aerialUrl(s.coords[0], s.coords[1]),
    ...stopTileUrls(s),
  ]);
  return Promise.all(urls.map(preloadImage));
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
  // Min Golf stores only your own score, so a winner can't be worked out.
  partners.textContent = stop.partners.length
    ? `Spelade med ${stop.partners.join(", ")} — Min Golf sparar bara ditt resultat`
    : "Spelade ensam";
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

async function playJourney() {
  const stops = journeyWaypoints(DATA);
  if (stops.length < 2 || !MAP) return;
  const btn = document.getElementById("journey");
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = "Laddar kartan…";
  await preloadJourney(stops);
  btn.textContent = label;
  if (JOURNEY_LAYER) JOURNEY_LAYER.remove();
  JOURNEY_LAYER = L.layerGroup().addTo(MAP);

  const path = [stops[0].coords];
  const line = L.polyline(path, {
    color: "#a4331f", weight: 4, opacity: 0.95, lineCap: "round",
  }).addTo(JOURNEY_LAYER);

  const finish = () => {
    L.popup({ closeButton: false, autoPan: false })
      .setLatLng(stops[stops.length - 1].coords)
      .setContent("Här är du nu ⛳")
      .openOn(MAP);
    btn.disabled = false;
  };

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (const s of stops) {
      if (s !== stops[0]) path.push(s.coords);
      L.circleMarker(s.coords, {
        radius: 6, color: "#7b241c", fillColor: "#a4331f", fillOpacity: 1, weight: 2,
      }).bindTooltip(`${esc(s.name)} · ${esc(s.date)}`).addTo(JOURNEY_LAYER);
    }
    line.setLatLngs(path);
    MAP.fitBounds(L.latLngBounds(stops.map((s) => s.coords)).pad(0.2));
    finish();
    return;
  }

  const segMs = Math.max(900, Math.min(2400, 16000 / (stops.length - 1)));

  // The camera is driven frame by frame rather than with flyTo: Leaflet's own
  // zoom animation transforms the overlay, so a line redrawn mid-flight lands
  // in a pixel space that isn't on screen yet and blinks out. Stepping the
  // view ourselves (animate:false) keeps line and camera in the same frame.
  function drawSegment(i, done) {
    const a = stops[i].coords;
    const b = stops[i + 1].coords;
    // How far back we must pull to hold both ends of this leg in view.
    const wide = Math.min(
      STOP_ZOOM, MAP.getBoundsZoom(L.latLngBounds([a, b]).pad(0.35)));
    let t0 = null;
    function frame(ts) {
      if (t0 === null) t0 = ts;
      const f = Math.min(1, (ts - t0) / segMs);
      const e = f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2;
      const tip = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
      // Pull out through the middle of the leg, descend again on approach.
      MAP.setView(tip, STOP_ZOOM + (wide - STOP_ZOOM) * Math.sin(Math.PI * f),
                  { animate: false });
      line.setLatLngs([...path, tip]);
      if (f < 1) return requestAnimationFrame(frame);
      path.push(b);
      line.setLatLngs(path);
      MAP.setView(b, STOP_ZOOM, { animate: false });
      done();
    }
    requestAnimationFrame(frame);
  }

  function arrive(i, done) {
    growStopDot(stops[i], () => {
      showJourneyCard(stops[i]);
      setTimeout(() => { hideJourneyCard(); done(); }, STOP_MS);
    });
  }

  function leg(i) {
    if (i >= stops.length - 1) return finish();
    drawSegment(i, () => arrive(i + 1, () => leg(i + 1)));
  }

  MAP.setView(stops[0].coords, STOP_ZOOM, { animate: false });
  arrive(0, () => leg(0));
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
  const journeyBtn = document.getElementById("journey");
  if (journeyWaypoints(data).length >= 2) {
    journeyBtn.hidden = false;
    journeyBtn.addEventListener("click", playJourney);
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
