// Bewässerung und Bauteile: zeigt, was am Feather hängt, testet es und
// schaltet den Livebetrieb. "quelle" ist der echte Feather (ble.js) oder
// die Simulation (sim.js): beide kennen befehl(text), stopp() und das Ereignis "lab".

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const name = (t) => t.name.replace(/_/g, ' ');
const BODEN_PIN = ['A0', 'A1', 'A2', 'A3', 'A4'];
const PUMPEN_PIN = ['D5', 'D6', 'D9', 'D10'];
const I2C = {
  0x68: 'Uhr DS3231', 0x57: 'Speicher der Uhr (AT24C32)', 0x44: 'Klimasensor SHT (Feather)', 0x77: 'Luftdruck BMP280 (Feather)',
  0x39: 'Licht und Gesten APDS9960 (Feather)', 0x6a: 'Beschleunigung LSM6DS (Feather)', 0x1c: 'Magnetfeld LIS3MDL (Feather)',
};

const L = {
  quelle: null,     // Labor (Bluetooth) oder SimFeather
  sim: false,
  status: null,
  cfg: null,
  log: [],
  offen: new Set(), // Töpfe, deren Einstellungen aufgeklappt sind
  restBis: 0,       // wann die laufende Pumpe fertig ist (ms)
  letzterTest: null, // { nr, sek } für die Pumpleistung
  statusAt: 0,
  bodenAt: 0,       // wann die Bodenwerte zuletzt gespeichert wurden, 0 = in dieser Verbindung noch nie
};

// Bodenwerte zum Speichern: bei jedem Verbinden sofort, danach alle 5 Minuten.
// Ereignisse an app.js: 'jetzt' bei jedem Status, 'werte' zum Speichern, 'toepfe' mit Name und Eichung. Die Simulation wird nie gespeichert.
const BODEN_ALLE_MS = 300e3;
export const boden = new EventTarget();

function bodenMelden() {
  const s = L.status, c = L.cfg;
  if (!L.quelle || L.sim || !s || !c) return;
  const topf = [];
  c.topf.forEach((t, i) => {
    const b = s.boden[i];
    if (t.sensor && b.sig === 1) topf.push({ nr: i + 1, name: name(t), mv: b.mv, p: b.p });
  });
  if (!topf.length) return;
  const detail = { t: Date.now(), topf };
  boden.dispatchEvent(new CustomEvent('jetzt', { detail }));
  if (detail.t - L.bodenAt < BODEN_ALLE_MS) return;
  L.bodenAt = detail.t;
  boden.dispatchEvent(new CustomEvent('werte', { detail }));
}

// Der Boden ist nasser als die bisherige Grenze: diesen Wert als 100 % speichern.
export const nassGrenze = (nr, mv) => senden(`topf ${nr} nass=${mv}`, `100 % ist jetzt ${mv} mV`);

// ---------------- Meldungen ----------------
let toastTimer;
function melden(text, fehler = false) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.textContent = text; t.dataset.art = fehler ? 'fehler' : 'ok'; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, fehler ? 6000 : 2500);
}

async function senden(text, okText) {
  if (!L.quelle) { melden('Nicht verbunden', true); return null; }
  try {
    const r = await L.quelle.befehl(text);
    if (r.typ === 'cfg') setCfg(r);
    if (r.typ === 'status') setStatus(r);
    if (okText) melden(okText);
    return r;
  } catch (e) {
    melden(e.message, true);
    return null;
  }
}

// ---------------- Zeit ----------------
const zeitKurz = (unix) => {
  if (!unix || unix < 2) return unix === 1 ? 'Zeit unbekannt' : 'noch nie';
  const d = new Date(unix * 1000), heute = new Date();
  const tag = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((tag(heute) - tag(d)) / 864e5);
  const uhr = d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `heute ${uhr}`;
  if (diff === 1) return `gestern ${uhr}`;
  return `${d.toLocaleDateString('de-CH', { weekday: 'short', day: '2-digit', month: '2-digit' })} ${uhr}`;
};

// ---------------- Zustand übernehmen ----------------
function setStatus(s) {
  L.status = s; L.statusAt = Date.now();
  L.restBis = s.pumpe.nr ? Date.now() + s.pumpe.rest * 1000 : 0;
  aktualisieren();
  bodenMelden();
}

function setCfg(c) {
  L.cfg = c;
  if (L.quelle && !L.sim) {
    boden.dispatchEvent(new CustomEvent('toepfe', {
      detail: c.topf.map((t) => ({ name: name(t), trocken: t.trocken, nass: t.nass })),
    }));
  }
  aufbauen();
  aktualisieren();
}

async function logLaden() {
  if (!L.quelle) return;
  try { L.log = (await L.quelle.befehl('log')).e || []; } catch { return; }
  logZeigen();
}

// ---------------- Sichtbarkeit der Bereiche ----------------
function bereiche(art) {   // 'keins' | 'alt' | 'da'
  for (const e of $$('.lab-none')) e.hidden = art !== 'keins';
  for (const e of $$('.lab-alt')) e.hidden = art !== 'alt';
  for (const e of $$('.lab-da')) e.hidden = art !== 'da';
  for (const e of $$('.sim-note')) e.hidden = !(art === 'da' && L.sim);
  if (art !== 'da') { $('#pump-bar').hidden = true; $('#lab-warn').hidden = true; }
}

// ---------------- Aufbau (wenn sich Einstellungen ändern) ----------------
function aufbauen() {
  const c = L.cfg;
  if (!c) return;

  // Töpfe mit Sensor oder Pumpe bekommen eine Karte
  const karten = [], rest = [];
  c.topf.forEach((t, i) => {
    if (!t.sensor && !t.pumpe) { rest.push(name(t)); return; }
    const kannAuto = i < 4 && t.sensor && t.pumpe && t.mls > 0;
    const warum = i === 4 ? 'Dieser Platz hat keine Pumpe.'
      : !t.pumpe ? 'Keine Pumpe eingetragen (Seite Bauteile).'
      : !t.sensor ? 'Kein Bodensensor eingetragen (Seite Bauteile).'
      : !t.mls ? 'Zuerst die Pumpleistung messen (Seite Bauteile, Pumpe testen).' : '';
    karten.push(`
      <article class="card pad pot" data-i="${i}">
        <header><h3>${esc(name(t))}</h3><span class="chip" data-f="chip"></span></header>
        <div class="pot-main">
          <div class="big"><span data-f="p">–</span><small>%</small></div>
          <div class="pot-right">
            <div class="meter"><i data-f="bar"></i><b style="left:${t.schwelle}%" title="Giessen unter ${t.schwelle} %"></b>${t.ziel != null ? `<b class="ziel" style="left:${t.ziel}%" title="Ziel ${t.ziel} %"></b>` : ''}</div>
            <p class="sub" data-f="sub">–</p>
          </div>
        </div>
        ${t.sensor && t.nass < 300 ? `<p class="hint">Sensor in Luft und Wasser geeicht: Frisch gegossene Erde zeigt so nur etwa 20 %.
          Auf der Seite Bauteile im Topf eichen.</p>` : ''}
        <div class="row">
          ${t.pumpe ? `<button class="btn" data-act="schluck" ${t.mls ? '' : 'disabled'}>Ein Schluck${t.mls ? ` (${t.ml} ml)` : ''}</button>` : ''}
          ${t.pumpe && t.sensor ? `<button class="btn" data-act="ziel" data-f="ziel-btn" ${t.mls ? '' : 'disabled'}>Bis zum Ziel giessen</button>` : ''}
          <button class="btn" data-act="edit">${L.offen.has(i) ? 'Schliessen' : 'Einstellen'}</button>
        </div>
        <form class="pot-form form" ${L.offen.has(i) ? '' : 'hidden'}>
          <label class="check"><input type="checkbox" name="auto" ${t.auto ? 'checked' : ''} ${kannAuto ? '' : 'disabled'}> Im Livebetrieb automatisch giessen</label>
          ${warum ? `<p class="muted">${warum}</p>` : ''}
          <p class="muted">Unter der Schwelle beginnt ein Giessgang: ein Schluck, einwirken lassen, nachmessen,
            bis das Ziel erreicht ist oder die Tagesmenge aufgebraucht. 0 % = trocken, 100 % = frisch gegossen.</p>
          <label>Giessen unter <input type="number" name="schwelle" min="0" max="95" value="${t.schwelle}"> %</label>
          <label>bis <input type="number" name="ziel" min="5" max="100" value="${t.ziel}"> %</label>
          <label>Schluck <input type="number" name="ml" min="1" max="200" value="${t.ml}"> ml</label>
          <label>Einwirken <input type="number" name="einwirken" min="2" max="240" value="${t.einwirken}"> min</label>
          <label>Höchstens <input type="number" name="maxtag" min="10" max="2550" step="10" value="${t.maxtag}"> ml pro Tag</label>
          <label>Name <input type="text" name="name" maxlength="15" value="${esc(name(t))}" class="wide"></label>
          <p class="muted">${t.mls ? `Pumpe schafft ${(t.mls / 100).toFixed(2)} ml pro Sekunde: ${t.ml} ml dauern ${Math.round((t.ml * 100) / t.mls)} s. Höchstens 60 s pro Schluck, also höchstens ${Math.floor(0.6 * t.mls)} ml.` : ''}</p>
          <div class="row"><button class="btn primary" type="submit">Speichern</button></div>
        </form>
      </article>`);
  });
  $('#toepfe').innerHTML = karten.join('') || '<p class="muted">Noch kein Topf eingerichtet. Auf der Seite Bauteile Sensor und Pumpe einschalten.</p>';
  $('#toepfe-rest').textContent = rest.length ? `Nicht eingerichtet: ${rest.join(', ')}. Einschalten auf der Seite Bauteile.` : '';

  // Bauteile-Liste
  const zeile = (id, titel, pin, schalter) => `
    <li data-id="${id}">
      <i class="dot" data-f="dot"></i>
      <div class="part-text"><b>${esc(titel)}</b>${pin ? ` <span class="pin">${pin}</span>` : ''}<br><span class="muted" data-f="text">–</span></div>
      ${schalter ? `<label class="switch small" title="angeschlossen"><input type="checkbox" data-sw="${schalter}"><i></i></label>` : ''}
    </li>`;
  $('#parts').innerHTML = [
    zeile('sht', 'Klimasensor', 'eingebaut'),
    zeile('rtc', 'Uhr DS3231', 'SDA/SCL'),
    ...c.topf.map((t, i) => zeile(`b${i}`, `Bodensensor ${i + 1}: ${name(t)}`, BODEN_PIN[i], `topf ${i + 1} sensor`)),
    zeile('leck', 'Lecksensor', 'A5', 'set leck'),
    zeile('tank', 'Tanksensor', 'D2', 'set tank'),
    ...c.topf.slice(0, 4).map((t, i) => zeile(`p${i}`, `Pumpe ${i + 1}: ${name(t)}`, PUMPEN_PIN[i], `topf ${i + 1} pumpe`)),
  ].join('');

  // Auswahl für Pumpentest und Eichung (Auswahl behalten)
  const behalte = (sel, html) => { const v = sel.value; sel.innerHTML = html; if ([...sel.options].some((o) => o.value === v)) sel.value = v; };
  behalte($('#pt-nr'), c.topf.slice(0, 4).map((t, i) => (t.pumpe ? `<option value="${i + 1}">${i + 1}: ${esc(name(t))}</option>` : '')).join('')
    || '<option value="">keine eingeschaltet</option>');
  behalte($('#ei-nr'), c.topf.map((t, i) => `<option value="${i + 1}">${i + 1}: ${esc(name(t))}</option>`).join(''));

  if (document.activeElement !== $('#gf-von')) $('#gf-von').value = c.von;
  if (document.activeElement !== $('#gf-bis')) $('#gf-bis').value = c.bis;
}

// ---------------- Werte nachführen (bei jedem Status) ----------------
function setzen(wurzel, feld, text) { const e = wurzel.querySelector(`[data-f="${feld}"]`); if (e && e.textContent !== text) e.textContent = text; return e; }

function aktualisieren() {
  const s = L.status, c = L.cfg;
  if (!s || !c) return;

  // Livebetrieb
  const autos = c.topf.filter((t, i) => i < 4 && t.auto && t.sensor && t.pumpe && t.mls).map(name);
  $('#live-sw').checked = !!s.live;
  $('#live-text').textContent = !s.live ? 'Aus. Gegossen wird nur, wenn du es auslöst.'
    : s.sperre ? `Ein, aber gesperrt: ${s.sperre}.`
    : s.warte ? `Ein, wartet: ${s.warte}.`
    : !autos.length ? 'Ein, aber bei keinem Topf ist die Automatik eingeschaltet.'
    : `Ein. Giesst ${autos.join(', ')} zwischen ${c.von} und ${c.bis} Uhr: Fällt ein Topf unter seine Schwelle, giesst er in Schlucken bis zum Ziel.`;

  // Warnung oder Sperre
  const meldung = [s.sperre && `Livebetrieb gesperrt: ${s.sperre}.`, s.warnung && `${s.warnung.replace(/_/g, ' ')}.`].filter(Boolean).join(' ');
  $('#lab-warn').hidden = !meldung;
  $('#lab-warn-text').textContent = meldung;

  // Töpfe
  for (const k of $$('#toepfe .pot')) {
    const i = Number(k.dataset.i), t = c.topf[i], b = s.boden[i];
    const chip = k.querySelector('[data-f="chip"]');
    const laeuft = s.pumpe.nr === i + 1;
    const [art, text] = laeuft ? ['run', 'Pumpe läuft']
      : b.gang ? ['run', `Giessgang, ${b.schluck}. Schluck`]
      : t.sensor && b.sig === 2 ? ['warn', 'Sensor: kein Signal']
      : t.auto && s.live && s.sperre ? ['warn', 'Automatik gesperrt']
      : t.auto && s.live ? ['ok', 'Automatik aktiv']
      : t.auto ? ['off', 'Automatik (Livebetrieb aus)'] : ['off', 'von Hand'];
    chip.dataset.art = art; chip.textContent = text;
    const hat = t.sensor && b.sig === 1 && b.p >= 0;
    setzen(k, 'p', hat ? String(b.p) : '–');
    const bar = k.querySelector('[data-f="bar"]');
    bar.style.width = `${hat ? b.p : 0}%`;
    bar.dataset.art = hat && b.p < t.schwelle ? 'tief' : 'ok';
    const teile = [];
    if (t.sensor) teile.push(b.sig === 2 ? 'Stecker an ' + BODEN_PIN[i] + ' prüfen' : `${b.mv} mV`);
    else teile.push('ohne Bodensensor');
    if (t.pumpe) {
      if (b.gang && !laeuft && b.naechst > 0) teile.push(`nächster Schluck in ${Math.ceil(b.naechst / 60)} min`);
      teile.push(`giesst unter ${t.schwelle} % bis ${t.ziel} %`, `heute ${b.heute ?? 0} von ${t.maxtag} ml`, `zuletzt ${zeitKurz(b.letzt)}`);
    } else teile.push('ohne Pumpe');
    setzen(k, 'sub', teile.join(' · '));
    const zb = k.querySelector('[data-f="ziel-btn"]');
    if (zb) zb.textContent = b.gang ? 'Giessgang beenden' : 'Bis zum Ziel giessen';
  }

  // Tank und Leck
  const tank = $('#tank-tile'), leck = $('#leck-tile');
  if (!s.tank.an) { tank.dataset.level = 'none'; $('#tank-text').textContent = 'nicht angeschlossen'; $('#tank-sub').textContent = 'Einschalten auf der Seite Bauteile'; }
  else if (s.tank.wasser) { tank.dataset.level = 'ok'; $('#tank-text').textContent = 'Wasser da'; $('#tank-sub').textContent = 'Sensor ist eingetaucht'; }
  else { tank.dataset.level = 'bad'; $('#tank-text').textContent = 'Leer: nachfüllen'; $('#tank-sub').textContent = 'Im Livebetrieb wird nicht gegossen'; }
  if (!s.leck.an) { leck.dataset.level = 'none'; $('#leck-text').textContent = 'nicht angeschlossen'; $('#leck-sub').textContent = 'Ohne Lecksensor kein Schutz vor Überlaufen'; }
  else if (s.leck.nass) { leck.dataset.level = 'bad'; $('#leck-text').textContent = 'Nass!'; $('#leck-sub').textContent = `${s.leck.mv} mV. Pumpen sind gesperrt.`; }
  else { leck.dataset.level = 'ok'; $('#leck-text').textContent = 'Trocken'; $('#leck-sub').textContent = `${s.leck.mv} mV, nass ab ${c.leckmv} mV`; }

  // Bauteile
  const teil = (id, art, text, an) => {
    const li = $(`#parts [data-id="${id}"]`);
    if (!li) return;
    li.querySelector('[data-f="dot"]').dataset.art = art;
    setzen(li, 'text', text);
    const sw = li.querySelector('input[data-sw]');
    if (sw && an != null && document.activeElement !== sw) sw.checked = !!an;
  };
  teil('sht', s.sht ? 'ok' : 'bad', s.sht ? `${(s.t / 100).toFixed(1)} °C, ${(s.h / 100).toFixed(0)} % Luftfeuchte` : 'antwortet nicht');
  const abw = s.zeit ? Math.round(s.zeit - L.statusAt / 1000) : null;
  teil('rtc', !s.rtc ? 'bad' : s.rtcOk ? 'ok' : 'warn',
    !s.rtc ? 'nicht gefunden: SDA, SCL und 3,3 V prüfen'
      : !s.rtcOk ? 'gefunden, aber nicht gestellt (Knopfzelle eingesetzt?)'
      : `${new Date(s.zeit * 1000).toLocaleString('de-CH')}${Math.abs(abw) > 2 ? `, weicht ${Math.abs(abw)} s ab` : ''}`);
  $('#uhr-text').textContent = s.zeit ? `Uhr im Feather: ${new Date(s.zeit * 1000).toLocaleString('de-CH')}${s.rtc ? '' : ' (ohne Uhrmodul, nur bis zum Neustart)'}` : 'Uhr im Feather: nicht gestellt';
  s.boden.forEach((b, i) => {
    const t = c.topf[i];
    if (!t.sensor) teil(`b${i}`, 'off', b.offen ? 'nicht verwendet' : `nicht verwendet, aber am Eingang liegt ein Signal (${b.mv} mV)`, 0);
    else if (b.sig === 2) teil(`b${i}`, 'warn', 'kein Signal: Stecker prüfen', 1);
    else teil(`b${i}`, t.nass < 300 ? 'warn' : 'ok', `${b.mv} mV = ${b.p < 0 ? '?' : b.p} % (trocken ${t.trocken}, gegossen ${t.nass} mV${t.nass < 300 ? ', in Luft/Wasser geeicht' : ''})`, 1);
  });
  teil('leck', !s.leck.an ? 'off' : s.leck.nass ? 'bad' : 'ok', !s.leck.an ? 'nicht verwendet' : `${s.leck.mv} mV, ${s.leck.nass ? 'NASS' : 'trocken'}`, s.leck.an);
  teil('tank', !s.tank.an ? 'off' : s.tank.wasser ? 'ok' : 'warn', !s.tank.an ? 'nicht verwendet' : s.tank.wasser ? 'Wasser da' : 'kein Wasser am Sensor', s.tank.an);
  c.topf.slice(0, 4).forEach((t, i) => {
    const laeuft = s.pumpe.nr === i + 1;
    teil(`p${i}`, !t.pumpe ? 'off' : laeuft ? 'run' : t.mls ? 'ok' : 'warn',
      !t.pumpe ? 'nicht verwendet' : laeuft ? `läuft ${s.pumpe.rueck ? 'rückwärts' : 'vorwärts'}`
        : t.mls ? `${(t.mls / 100).toFixed(2)} ml pro Sekunde` : 'eingetragen, Leistung noch nicht gemessen', t.pumpe);
  });
  if (!s.pumpe.pwm) melden('Pumpen-PWM fehlt: Firmware prüfen', true);

  // Eichung: aktueller Wert des gewählten Sensors
  const ei = Number($('#ei-nr').value) - 1;
  if (s.boden[ei]) {
    $('#ei-mv').textContent = s.boden[ei].mv;
    const t = c.topf[ei];
    $('#ei-info').textContent = `gespeichert: trocken ${t.trocken} mV, frisch gegossen ${t.nass} mV`;
    if (document.activeElement !== $('#ei-tmv')) $('#ei-tmv').value = t.trocken;
    if (document.activeElement !== $('#ei-nmv')) $('#ei-nmv').value = t.nass;
  }
  $('#fw-info').textContent = `Firmware ${s.fw}, läuft seit ${dauer(s.laufzeit)}`;
  pumpenBalken();
}

const dauer = (sek) => (sek < 120 ? `${sek} s` : sek < 7200 ? `${Math.round(sek / 60)} min` : sek < 172800 ? `${Math.round(sek / 3600)} h` : `${Math.round(sek / 86400)} Tagen`);

function pumpenBalken() {
  const s = L.status;
  const an = !!(s && s.pumpe.nr && L.quelle);
  $('#pump-bar').hidden = !an;
  if (!an) return;
  const rest = Math.max(0, Math.ceil((L.restBis - Date.now()) / 1000));
  const t = L.cfg?.topf[s.pumpe.nr - 1];
  const art = s.pumpe.grund === 1 ? 'automatisch' : s.pumpe.grund === 2 ? 'von Hand' : 'Test';
  $('#pump-text').textContent = `Pumpe ${s.pumpe.nr}${t ? ` (${name(t)})` : ''} läuft${s.pumpe.rueck ? ' rückwärts' : ''}, ${art}: noch ${rest} s`;
}
setInterval(pumpenBalken, 250);

function logZeigen() {
  const c = L.cfg;
  const GRUND = { 1: 'automatisch', 2: 'von Hand' };
  const ABBRUCH = { 1: 'gestoppt', 2: 'wegen Leck gestoppt' };
  $('#log').innerHTML = L.log.length ? L.log.map(([zeit, topf, grund, vorher, abbruch, ms100, ml]) => `
    <li><b>${zeitKurz(zeit)}</b> ${esc(c ? name(c.topf[topf - 1]) : `Topf ${topf}`)}:
      ${ml ? `${ml} ml` : ''} in ${(ms100 / 10).toFixed(0)} s, ${GRUND[grund] || ''}${vorher >= 0 ? `, vorher ${vorher} %` : ''}${abbruch ? `, <span class="bad">${ABBRUCH[abbruch]}</span>` : ''}</li>`).join('')
    : '<li class="muted">Noch nicht gegossen.</li>';
}

// ---------------- Bedienung ----------------
async function stopp() {
  if (!L.quelle) return;
  try { await L.quelle.stopp(); melden('Gestoppt'); } catch (e) { melden(`Stopp fehlgeschlagen: ${e.message}`, true); }
}

function bedienung() {
  $('#pump-stop').addEventListener('click', stopp);
  $('#pt-stop').addEventListener('click', stopp);

  $('#live-sw').addEventListener('change', async (e) => {
    const an = e.target.checked;
    if (an && !confirm('Livebetrieb einschalten?\n\nDer Feather giesst dann selbständig, auch wenn die App geschlossen ist. Schläuche in den Töpfen, Lecksensor am Boden?')) {
      e.target.checked = false; return;
    }
    if (!(await senden(`live ${an ? 1 : 0}`, an ? 'Livebetrieb ein' : 'Livebetrieb aus'))) e.target.checked = !an;
  });

  $('#entsperren').addEventListener('click', () => senden('entsperren', 'Freigegeben'));
  $('#log-neu').addEventListener('click', logLaden);

  // Topf-Karten
  $('#toepfe').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const i = Number(b.closest('.pot').dataset.i);
    if (b.dataset.act === 'edit') {
      L.offen.has(i) ? L.offen.delete(i) : L.offen.add(i);
      aufbauen(); aktualisieren();
    } else if (b.dataset.act === 'schluck') {
      await senden(`giessen ${i + 1}`, `Ein Schluck für ${name(L.cfg.topf[i])}`);
    } else if (b.dataset.act === 'ziel') {
      if (L.status?.boden[i]?.gang) await stopp();
      else await senden(`giessen ${i + 1} ziel`, `Giessgang für ${name(L.cfg.topf[i])} gestartet`);
    }
  });
  $('#toepfe').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, i = Number(f.closest('.pot').dataset.i);
    const el = f.elements;
    const nameNeu = el.name.value.trim().replace(/[\s"\\=]+/g, '_').slice(0, 15) || `Topf_${i + 1}`;
    // zwei kurze Befehle: eine Zeile darf höchstens 119 Zeichen lang sein
    if (Number(el.ziel.value) <= Number(el.schwelle.value)) { melden('Das Ziel muss über der Schwelle liegen', true); return; }
    const r = await senden(`topf ${i + 1} schwelle=${el.schwelle.value} ziel=${el.ziel.value} ml=${el.ml.value} einwirken=${el.einwirken.value} maxtag=${el.maxtag.value}${el.auto.disabled ? '' : ` auto=${el.auto.checked ? 1 : 0}`}`);
    if (!r) return;
    L.offen.delete(i);
    await senden(`topf ${i + 1} name=${nameNeu}`, 'Gespeichert');
  });

  // Bauteile: Schalter "angeschlossen"
  $('#parts').addEventListener('change', async (e) => {
    const sw = e.target.closest('input[data-sw]');
    if (!sw) return;
    const r = await senden(`${sw.dataset.sw}=${sw.checked ? 1 : 0}`);
    if (!r) sw.checked = !sw.checked;
    else senden('messen');
  });
  $('#messen').addEventListener('click', () => senden('messen', 'Gemessen'));

  // Pumpentest
  $('#pt-start').addEventListener('click', async () => {
    const nr = Number($('#pt-nr').value), sek = Math.max(1, Math.min(60, Number($('#pt-sek').value) || 0));
    if (!nr) { melden('Zuerst oben eine Pumpe einschalten', true); return; }
    const rueck = $('#pt-rueck').checked;
    if (!(await senden(`pumpe ${nr} ${sek}${rueck ? ' rueck' : ''}`))) return;
    L.letzterTest = rueck ? null : { nr, sek };
    $('#pt-mess').hidden = rueck;
    $('#pt-info').textContent = rueck ? 'Läuft rückwärts (Schlauch leeren).' : `Läuft ${sek} s. Danach die Menge im Messbecher ablesen.`;
  });
  $('#pt-speichern').addEventListener('click', async () => {
    const ml = Number($('#pt-ml').value), t = L.letzterTest;
    if (!t || !(ml > 0)) { melden('Zuerst Pumpe laufen lassen und die Menge eintragen', true); return; }
    const mls = Math.round((ml / t.sek) * 100);
    if (await senden(`topf ${t.nr} mls=${mls}`, `Pumpe ${t.nr}: ${(mls / 100).toFixed(2)} ml pro Sekunde gespeichert`)) {
      $('#pt-mess').hidden = true; $('#pt-ml').value = ''; $('#pt-info').textContent = '';
    }
  });

  // Eichung
  $('#ei-nr').addEventListener('change', aktualisieren);
  for (const was of ['trocken', 'nass']) {
    $(`#ei-${was}`).addEventListener('click', async () => {
      const nr = $('#ei-nr').value;
      const r = await senden(`eichen ${nr} ${was}`);
      if (r) melden(`${was === 'trocken' ? 'Trocken' : 'Frisch gegossen'}: ${r.topf[nr - 1][was]} mV gespeichert`);
    });
  }
  $('#ei-speichern').addEventListener('click', () => {
    const tr = Number($('#ei-tmv').value), na = Number($('#ei-nmv').value);
    if (!(tr - na >= 100)) { melden('Trocken muss mindestens 100 mV über «frisch gegossen» liegen', true); return; }
    senden(`topf ${$('#ei-nr').value} trocken=${tr} nass=${na}`, 'Eichung gespeichert');
  });

  // Giessfenster, Uhr, Diagnose
  $('#gf-speichern').addEventListener('click', () => senden(`set von=${$('#gf-von').value} bis=${$('#gf-bis').value}`, 'Giessfenster gespeichert'));
  $('#uhr-stellen').addEventListener('click', async () => {
    if (await senden(`zeit ${Math.round(Date.now() / 1000)}`, 'Uhr gestellt')) senden('status');
  });
  $('#scan').addEventListener('click', async () => {
    const r = await senden('scan');
    if (!r) return;
    $('#scan-list').innerHTML = r.i2c.map((a) => `<li><i class="dot" data-art="${I2C[a] ? 'ok' : 'off'}"></i><div class="part-text"><b>0x${a.toString(16).toUpperCase().padStart(2, '0')}</b> ${I2C[a] || 'unbekannt'}</div></li>`).join('')
      || '<li class="muted">keine gefunden</li>';
  });
}

// ---------------- Verbinden und Trennen ----------------
const beiLab = (e) => {
  const o = e.detail;
  if (o.typ !== 'status') return;
  const lief = L.status?.pumpe.nr;
  setStatus(o);
  if (lief && !o.pumpe.nr) logLaden();           // Pumpe fertig: Protokoll nachführen
};

// Der Feather (oder die Simulation) ist da: Einstellungen und Status holen.
export async function verbunden(quelle, sim = false) {
  getrennt();
  L.quelle = quelle; L.sim = sim; L.bodenAt = 0;
  quelle.addEventListener('lab', beiLab);
  try {
    setCfg(await quelle.befehl('cfg'));
    setStatus(await quelle.befehl('status'));
    bereiche('da');
    // Uhr stellen, wenn sie fehlt oder mehr als 3 s abweicht
    const s = L.status;
    if (!sim && (!s.zeit || Math.abs(s.zeit - Date.now() / 1000) > 3)) {
      await quelle.befehl(`zeit ${Math.round(Date.now() / 1000)}`).catch(() => {});
      setStatus(await quelle.befehl('status'));
    }
    await logLaden();
  } catch (e) {
    melden(`Labor-Daten nicht lesbar: ${e.message}`, true);
  }
}

// Verbunden, aber die Firmware kennt nur das Klima.
export function alteFirmware() { getrennt(); bereiche('alt'); }

export function getrennt() {
  if (L.quelle) L.quelle.removeEventListener('lab', beiLab);
  L.quelle = null; L.status = null; L.sim = false;
  bereiche('keins');
}

export const istSimulation = () => L.sim;

bedienung();
bereiche('keins');
