import { Labor, bluetoothVerfuegbar } from './ble.js';
import * as store from './store.js';
import { LineChart } from './chart.js';
import { demoSamples } from './demo.js';
import * as labor from './lab.js';
import { SimFeather } from './sim.js';

const $ = (s) => document.querySelector(s);
const H = 3600e3;
const RANGES = { '6h': 6 * H, '24h': 24 * H, '7d': 7 * 24 * H, '30d': 30 * 24 * H, all: Infinity };
const INTERVAL_MS = 300e3;

const state = {
  range: localStorage.getItem('range') || '24h',
  offset: 0,
  demo: false,
  samples: [],
  live: null,
  syncing: false,
  boot: null,
  seq: 0,
  bodenAnsicht: localStorage.getItem('boden-ansicht') || 'jetzt',   // 'jetzt' oder ein Zeitraum
  bodenJetzt: null,
  toepfe: [],   // Name und Eichung pro Topf, auch ohne Verbindung bekannt
};

const lab = new Labor();

// ---------------- Diagramme ----------------
let hoverT = null;
const onHover = (t) => { hoverT = t; chartT.setHover(t); chartH.setHover(t); };
const chartT = new LineChart($('#chart-t'), {
  colorVar: '--temp', unit: '°', decimals: 1, minSpan: 3, band: [18, 26], empty: [18, 26], onHover,
});
const chartH = new LineChart($('#chart-h'), {
  colorVar: '--hum', unit: '%', decimals: 0, minSpan: 10, band: [40, 65], warn: 65, warnLabel: '65 %', empty: [30, 80], onHover,
});

// ---------------- Bodenfeuchte ----------------
// Gespeichert sind mV und %. Die Kurve rechnet aus mV mit der aktuellen Eichung,
// damit sie nach einer neuen Eichung keinen Sprung macht.
const bodenCharts = new Map();
function bodenProzent(x) {
  const e = state.toepfe[x.nr - 1];
  if (!e || e.trocken - e.nass < 100) return x.p < 0 ? null : x.p;
  return Math.max(0, Math.min(100, ((e.trocken - x.mv) / (e.trocken - e.nass)) * 100));
}

// Ansicht «Aktuell»: wo der Wert zwischen den Grenzen trocken und nass liegt.
// Die Skala geht auf beiden Seiten über die Grenzen hinaus.
const RAND = 12;
function bodenJetztZeigen(e) {
  const frisch = Date.now() - e.t < 30e3;
  $('#boden-jetzt').replaceChildren(...e.topf.map((x) => {
    const el = document.createElement('div');
    const c = state.toepfe[x.nr - 1], p = bodenProzent(x);
    el.innerHTML = `<header><h3></h3><span class="legend"></span></header>
      <div class="pot-main"><div class="big"><span></span><small>%</small></div><div class="pot-right"></div></div>`;
    el.querySelector('h3').textContent = c?.name || x.name;
    el.querySelector('.legend').textContent = `${x.mv} mV, ${new Date(e.t).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' })}`;
    el.querySelector('.big span').textContent = p == null ? '–' : Math.round(p);
    const rechts = el.querySelector('.pot-right');
    if (!c || c.trocken - c.nass < 100) { rechts.innerHTML = '<p class="sub">Noch nicht geeicht (Seite Bauteile)</p>'; return el; }
    const roh = ((c.trocken - x.mv) / (c.trocken - c.nass)) * 100;
    const ort = (v) => Math.max(0, Math.min(100, RAND + (v * (100 - 2 * RAND)) / 100));
    rechts.innerHTML = `<div class="meter"><i style="width:${ort(roh)}%"></i><b style="left:${ort(0)}%"></b><b style="left:${ort(100)}%"></b></div>
      <div class="grenzen"><span>0 % trocken<br>${c.trocken} mV</span><span>100 % nass<br>${c.nass} mV</span></div>`;
    if (x.mv < c.nass - 5) {
      const h = document.createElement('p');
      h.className = 'hint';
      h.textContent = `Nasser als die Grenze für 100 %. `;
      if (frisch) {
        const b = Object.assign(document.createElement('button'), { className: 'link', textContent: `${x.mv} mV als 100 % übernehmen` });
        b.addEventListener('click', () => labor.nassGrenze(x.nr, x.mv));
        h.append(b);
      }
      rechts.append(h);
    }
    return el;
  }));
}

let bodenLauf = 0;
async function renderBoden() {
  const lauf = ++bodenLauf;
  const jetzt = state.bodenAnsicht === 'jetzt';
  $('#boden-jetzt').hidden = !jetzt;
  $('#boden-charts').hidden = jetzt;
  if (jetzt) {
    const e = state.bodenJetzt || await store.bodenLetzter();
    if (lauf !== bodenLauf) return;
    $('#boden-leer').hidden = !!e;
    bodenJetztZeigen(e || { t: 0, topf: [] });
    return;
  }
  const now = Date.now(), span = RANGES[state.bodenAnsicht];
  const alle = await store.bodenRange(span === Infinity ? 0 : now - span);
  if (lauf !== bodenLauf) return;   // inzwischen wurde umgeschaltet
  const kurven = new Map();
  for (const e of alle) {
    for (const x of e.topf) {
      if (!kurven.has(x.nr)) kurven.set(x.nr, { name: x.name, pts: [] });
      const k = kurven.get(x.nr);
      k.name = state.toepfe[x.nr - 1]?.name || x.name;
      k.pts.push({ t: e.t, v: bodenProzent(x), mv: x.mv });
    }
  }
  $('#boden-leer').hidden = kurven.size > 0;
  for (const [nr, c] of bodenCharts) if (!kurven.has(nr)) { c.el.remove(); bodenCharts.delete(nr); }
  const from = span === Infinity ? Math.min(alle[0]?.t ?? now, now - H) : now - span;
  for (const nr of [...kurven.keys()].sort()) {
    let c = bodenCharts.get(nr);
    if (!c) {
      const el = document.createElement('div');
      el.innerHTML = '<header><h3></h3><span class="legend"></span></header><canvas class="chart"></canvas>';
      c = { el };
      bodenCharts.set(nr, c);
    }
    $('#boden-charts').append(c.el);   // hält die Reihenfolge nach Topfnummer
    c.chart ??= new LineChart(c.el.querySelector('canvas'), {
      colorVar: '--hum', unit: '%', decimals: 0, fest: [0, 100], empty: [0, 100],
      onHover: (t) => { for (const o of bodenCharts.values()) o.chart.setHover(t); },
    });
    const k = kurven.get(nr), last = k.pts.at(-1);
    c.el.querySelector('h3').textContent = k.name;
    c.el.querySelector('.legend').textContent = `${last.mv} mV am ${new Date(last.t).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' })}`;
    // Boden trocknet langsam: Punkte auch über Tage ohne Verbindung verbinden
    c.chart.set(k.pts, from, now, Infinity);
  }
}

labor.boden.addEventListener('toepfe', async (e) => {
  state.toepfe = e.detail;
  await store.setMeta('toepfe', e.detail);
  renderBoden();
});
labor.boden.addEventListener('jetzt', (e) => {
  state.bodenJetzt = e.detail;
  if (state.bodenAnsicht === 'jetzt') renderBoden();
});
for (const b of document.querySelectorAll('#boden-ranges button')) {
  b.classList.toggle('on', b.dataset.boden === state.bodenAnsicht);
  b.addEventListener('click', () => {
    state.bodenAnsicht = b.dataset.boden;
    try { localStorage.setItem('boden-ansicht', state.bodenAnsicht); } catch {}
    for (const x of document.querySelectorAll('#boden-ranges button')) x.classList.toggle('on', x === b);
    renderBoden();
  });
}
labor.boden.addEventListener('werte', async (e) => {
  try {
    await store.addBoden(e.detail);
    renderBoden(); renderCount();
  } catch (err) { syncNote(`Bodenwerte nicht gespeichert: ${err.message}`); }
});

function csvSpeichern(lines, art) {
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `pflanzenlabor-${art}-${new Date().toISOString().slice(0, 10)}.csv`,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$('#boden-export').addEventListener('click', async () => {
  const lines = ['Zeit;Sensor;Topf;mV;Feuchte %'];
  for (const e of await store.bodenRange(0)) {
    for (const x of e.topf) {
      lines.push(`${new Date(e.t).toLocaleString('sv-SE')};${x.nr};${x.name.replace(/;/g, ',')};${x.mv};${x.p < 0 ? '' : x.p}`);
    }
  }
  csvSpeichern(lines, 'boden');
});

// ---------------- Daten laden und zeigen ----------------
async function reload() {
  const span = RANGES[state.range];
  const now = Date.now();
  if (state.demo) {
    state.samples = demoSamples();
  } else {
    state.samples = await store.range(span === Infinity ? 0 : now - span - INTERVAL_MS);
  }
  render();
  renderBoden();
}

function series(key) {
  const add = key === 'temp' ? state.offset : 0;
  const pts = state.samples.map((s) => ({ t: s.t, v: s[key] == null ? null : s[key] + add }));
  // aktuellen Live-Wert anhängen, damit die Kurve bis jetzt reicht
  const l = state.live;
  if (l && l[key] != null && !state.demo && Date.now() - l.at < 15 * 60e3) {
    const last = pts.at(-1);
    if (!last || l.at - last.t > 30e3) pts.push({ t: l.at, v: l[key] + add });
  }
  return pts;
}

function render() {
  const now = Date.now();
  const temp = series('temp'), hum = series('hum');
  let from;
  if (state.range === 'all') {
    const first = [...temp, ...hum].find((p) => p.v != null);
    from = first ? first.t : now - 24 * H;
    if (now - from < H) from = now - H;
  } else {
    from = now - RANGES[state.range];
  }
  const to = state.demo && state.samples.length ? Math.max(now, state.samples.at(-1).t) : now;
  chartT.set(temp, from, to, INTERVAL_MS * 2.5);
  chartH.set(hum, from, to, INTERVAL_MS * 2.5);
  renderTiles(temp, hum);
}

const fmt = (v, d = 1) => (v == null ? '–' : v.toFixed(d));

function minMax(pts, since) {
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) if (p.t >= since && p.v != null) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
  return lo === Infinity ? null : [lo, hi];
}

function renderTiles(temp, hum) {
  const now = Date.now();
  const lastT = [...temp].reverse().find((p) => p.v != null);
  const lastH = [...hum].reverse().find((p) => p.v != null);
  $('#t-now').textContent = fmt(lastT?.v);
  $('#h-now').textContent = fmt(lastH?.v, 0);

  const since = (state.demo ? Math.max(now, state.samples.at(-1)?.t || now) : now) - 24 * H;
  const mt = minMax(temp, since), mh = minMax(hum, since);
  $('#t-range').textContent = mt ? `24 h: ${fmt(mt[0])} bis ${fmt(mt[1])} °C` : '24 h: –';
  $('#h-range').textContent = mh ? `24 h: ${fmt(mh[0], 0)} bis ${fmt(mh[1], 0)} %` : '24 h: –';

  const latest = lastT || lastH;
  if (!latest) $('#stamp').textContent = 'Noch keine Messung';
  else {
    const age = Math.round((now - latest.t) / 60e3);
    const src = state.live && !state.demo && latest.t === state.live.at ? 'live vom Feather' : 'aus dem Verlauf';
    $('#stamp').textContent = age <= 1 ? `Gerade eben, ${src}` : age < 120 ? `Vor ${age} Minuten, ${src}` : `Letzter Wert vom ${new Date(latest.t).toLocaleString('de-CH')}`;
  }

  // Schimmelrisiko: über 75 % sofort, über 65 % wenn es 3 Stunden anhält
  const risk = $('#risk');
  if (!lastH) {
    risk.dataset.level = 'none'; $('#risk-text').textContent = '–';
  } else if (lastH.v > 75) {
    risk.dataset.level = 'bad'; $('#risk-text').textContent = 'Hoch: lüften';
  } else {
    const end = lastH.t;
    const win = hum.filter((p) => p.t > end - 3 * H && p.v != null);
    const covered = win.length && end - win[0].t >= 2.75 * H;
    if (covered && win.every((p) => p.v > 65)) {
      risk.dataset.level = 'warn'; $('#risk-text').textContent = 'Erhöht: seit 3 h über 65 %';
    } else if (lastH.v < 35) {
      risk.dataset.level = 'ok'; $('#risk-text').textContent = 'Keins, aber eher trocken';
    } else {
      risk.dataset.level = 'ok'; $('#risk-text').textContent = 'Niedrig';
    }
  }
}

async function renderCount() {
  const n = await store.count(), nb = await store.bodenCount();
  const last = await store.getMeta('lastSync');
  const txt = `${n.toLocaleString('de-CH')} Messwerte gespeichert` + (last ? `, zuletzt abgeglichen ${new Date(last).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' })}` : '');
  $('#count').textContent = state.demo ? 'Demo-Daten' : txt;
  $('#data-info').textContent = `${txt}. Bodenfeuchte: ${nb.toLocaleString('de-CH')}-mal gespeichert.`;
}

// ---------------- Abgleich mit dem Feather ----------------
function syncNote(text) {
  const n = $('#sync-note');
  n.hidden = !text; n.textContent = text || '';
}

async function sync(full = false) {
  if (state.syncing || !lab.connected) return;
  state.syncing = true;
  try {
    const { head } = await lab.info();
    const sameBoot = head.bootId === state.boot;
    const from = full || !sameBoot ? 0 : state.seq;
    if (from < head.nextSeq) {
      syncNote('Verlauf wird vom Feather geholt …');
      const res = await lab.history(from);
      await store.addSamples(res.samples);
      state.boot = res.head.bootId; state.seq = res.head.nextSeq;
    } else {
      state.boot = head.bootId; state.seq = head.nextSeq;
    }
    await store.setMeta('boot', state.boot);
    await store.setMeta('seq', state.seq);
    await store.setMeta('lastSync', Date.now());
    syncNote('');
    if (!state.demo) await reload();
    renderCount();
  } catch (e) {
    syncNote(`Abgleich fehlgeschlagen: ${e.message}. Neuer Versuch beim nächsten Messwert.`);
  } finally {
    state.syncing = false;
  }
}

lab.addEventListener('progress', (e) => {
  const { got, total } = e.detail;
  if (total > 0) syncNote(`Verlauf wird vom Feather geholt … ${Math.min(100, Math.round((got / total) * 100))} %`);
});

const STATUS = { verbunden: 'verbunden', verbinden: 'verbindet …', wiederverbinden: 'verbindet erneut …', getrennt: 'nicht verbunden' };
lab.addEventListener('status', (e) => {
  const s = e.detail;
  $('#status').dataset.state = s;
  $('#status').textContent = STATUS[s] || s;
  $('#connect').textContent = s === 'getrennt' ? 'Verbinden' : 'Trennen';
  if (s === 'verbinden' && $('#sync-note').textContent.startsWith('Bluetooth-Auswahl')) syncNote('');
  if (s === 'verbunden') {
    sync();
    // Bewässerung und Bauteile: nur mit der Labor-Firmware
    simBeenden();
    if (lab.hatLabor) labor.verbunden(lab); else labor.alteFirmware();
  }
  if (s === 'getrennt' && !labor.istSimulation()) labor.getrennt();
});

// Simulation: Bewässerung und Bauteile ohne Feather ausprobieren
let sim = null;
function simBeenden() {
  if (!sim) return;
  sim.beenden(); sim = null;
  labor.getrennt();
}
for (const b of document.querySelectorAll('.sim-on')) {
  b.addEventListener('click', () => {
    if (lab.connected) return;
    sim = new SimFeather();
    labor.verbunden(sim, true);
  });
}
for (const b of document.querySelectorAll('.sim-off')) b.addEventListener('click', simBeenden);

lab.addEventListener('live', (e) => {
  state.live = e.detail;
  if (!state.demo) render();
  // neuer 5-Minuten-Wert auf dem Feather: nachholen. Noch nie abgeglichen
  // (erster Versuch gescheitert): beim nächsten Live-Wert nochmals versuchen.
  if (state.boot == null || e.detail.nextSeq > state.seq) sync();
});

$('#connect').addEventListener('click', async () => {
  if (lab.wantConnected || lab.connected) { lab.disconnect(); return; }
  // Sichtbar machen, dass der Knopf reagiert hat. Bleibt der Text stehen und
  // es kommt kein Auswahlfenster, hängt der Browser in der Bluetooth-Anfrage.
  syncNote('Bluetooth-Auswahl wird geöffnet …');
  try { await lab.choose(); } catch (e) {
    // NotFoundError kommt auch, wenn das Auswahlfenster gar nicht aufgeht
    // (Bluetooth aus, Berechtigung fehlt/blockiert). Nur Abbrechen still lassen.
    const abgebrochen = e.name === 'NotFoundError' && /cancel/i.test(e.message);
    syncNote(abgebrochen ? '' : `Verbinden fehlgeschlagen: ${e.name}: ${e.message}`);
    $('#status').dataset.state = 'getrennt'; $('#status').textContent = STATUS.getrennt;
  }
});

// ---------------- Bedienung ----------------
for (const b of document.querySelectorAll('#view-klima .ranges button')) {
  b.classList.toggle('on', b.dataset.range === state.range);
  b.addEventListener('click', () => {
    state.range = b.dataset.range;
    try { localStorage.setItem('range', state.range); } catch {}
    for (const x of document.querySelectorAll('#view-klima .ranges button')) x.classList.toggle('on', x === b);
    reload();
  });
}

for (const t of document.querySelectorAll('.tabs button')) {
  t.addEventListener('click', () => {
    for (const x of document.querySelectorAll('.tabs button')) x.setAttribute('aria-selected', x === t);
    for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${t.dataset.view}`;
    if (t.dataset.view === 'klima') render();
  });
}

function setDemo(on) {
  state.demo = on;
  $('#demo-note').hidden = !on;
  $('#demo-on').hidden = on;
  reload(); renderCount();
}
$('#demo-on').addEventListener('click', () => setDemo(true));
$('#demo-off').addEventListener('click', () => setDemo(false));

$('#offset').addEventListener('change', async (e) => {
  state.offset = Number(e.target.value) || 0;
  await store.setMeta('offset', state.offset);
  render();
});

$('#export').addEventListener('click', async () => {
  const rows = state.demo ? state.samples : await store.range(0);
  const lines = ['Zeit;Temperatur °C;Luftfeuchte %'];
  for (const s of rows) {
    const t = new Date(s.t).toLocaleString('sv-SE'); // 2026-11-30 14:05:00
    const temp = s.temp == null ? '' : (s.temp + state.offset).toFixed(2);
    const hum = s.hum == null ? '' : s.hum.toFixed(1);
    lines.push(`${t};${temp};${hum}`);
  }
  csvSpeichern(lines, 'klima');
});

$('#resync').addEventListener('click', () => {
  if (!lab.connected) { alert('Zuerst mit dem Feather verbinden.'); return; }
  sync(true);
});

$('#wipe').addEventListener('click', async () => {
  if (!confirm('Alle auf diesem Gerät gespeicherten Messwerte löschen? Das Klima der letzten 14 Tage gibt der Feather beim nächsten Verbinden wieder. Die Bodenfeuchte ist danach weg.')) return;
  await store.clear();
  state.boot = null; state.seq = 0;
  await store.setMeta('offset', state.offset);
  await store.setMeta('toepfe', state.toepfe);
  state.bodenJetzt = null;
  reload(); renderCount();
});

// ---------------- Start ----------------
window.addEventListener('speicher-blockiert', () => syncNote('Die App ist noch in einem anderen Tab offen. Bitte dort schliessen, dann geht es hier weiter.'));

async function start() {
  state.toepfe = await store.getMeta('toepfe', []);
  state.offset = await store.getMeta('offset', 0);
  state.boot = await store.getMeta('boot', null);
  state.seq = await store.getMeta('seq', 0);
  $('#offset').value = state.offset;

  if (!bluetoothVerfuegbar()) {
    $('#no-bt').hidden = false;
    $('#connect').disabled = true;
  }
  await reload();
  renderCount();

  // Kurven laufen mit der Zeit mit
  setInterval(() => { if (!state.demo) render(); }, 60e3);

  // Bekanntes Gerät automatisch verbinden (wenn der Browser es erlaubt)
  if (bluetoothVerfuegbar()) {
    const dev = await lab.known();
    if (dev) lab.reuse(dev).catch(() => {
      $('#status').dataset.state = 'getrennt'; $('#status').textContent = STATUS.getrennt;
      lab.wantConnected = false;
    });
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // Version unter Einstellungen > Über: Name des Offline-Caches (VERSION in sw.js)
  try {
    const v = (await caches.keys()).find((k) => k.startsWith('labor-'));
    if (v) $('#version').textContent = v.replace('labor-', '');
  } catch {}
}
start();
