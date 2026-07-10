"use strict";

let DATA = null;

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

function roundLine(r) {
  const bits = [esc(r.date)];
  if (r.points != null) bits.push(`${esc(String(r.points))} p`);
  if (r.hcpResult) bits.push(`HCP-resultat ${esc(r.hcpResult)}`);
  let line = bits.join(" · ");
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
  const map = L.map("map").setView([62.4, 16.3], 5);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const placed = data.courses.filter((c) => c.coords);
  for (const c of placed) {
    L.circleMarker(c.coords, {
      radius: 6 + Math.min(12, (c.rounds.length - 1) * 2),
      color: "#1a7f37", weight: 2, fillColor: "#2ea44f", fillOpacity: 0.55,
    }).addTo(map).bindPopup(popupHtml(c), { maxWidth: 320 });
  }
  if (placed.length) {
    map.fitBounds(L.latLngBounds(placed.map((c) => c.coords)).pad(0.2));
  }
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
    <p>HCP ${esc(data.profile.hcp ?? "–")}
       (lägst ${esc(data.profile.lowestHcp ?? "–")})</p>
    <details><summary>Ronder per år</summary>
      <table>${years}</table></details>`;
  document.getElementById("partners").innerHTML = data.partners.slice(0, 10)
    .map((p) => `<li>${esc(p.name)} — ${p.roundsTogether}</li>`).join("");
  if (data.unplaced.length) {
    document.getElementById("unplaced-wrap").hidden = false;
    document.getElementById("unplaced").innerHTML =
      data.unplaced.map((n) => `<li>${esc(n)}</li>`).join("");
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
