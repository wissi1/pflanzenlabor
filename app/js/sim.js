// Simulierter Feather: gleiche Befehle und Antworten wie die Firmware,
// damit sich Bewässerung und Bauteile ohne Gerät ausprobieren lassen.
// Die Zeit läuft hier schneller: 1 Minute Einwirkzeit dauert 1 Sekunde, beim
// Giessen pumpt die Pumpe viermal so schnell, und der Boden trocknet in Minuten statt Tagen.

const NAMEN = ['Granatapfel', 'Ficus', 'Portulacaria', 'Kaffee', 'Anzucht'];
const TROCKEN = 2150, GEGOSSEN = 1800;   // Kokostopf aus dem Giesstest (Messwerte.md)

export class SimFeather extends EventTarget {
  constructor() {
    super();
    this.start = Date.now();
    this.cfg = {
      live: 0, leck: 1, tank: 1, von: 0, bis: 24, leckmv: 300,
      topf: NAMEN.map((name, i) => ({
        name, sensor: i < 3 ? 1 : 0, pumpe: i < 2 ? 1 : 0, auto: 0,
        schwelle: [30, 35, 20, 40, 45][i], ziel: [80, 80, 60, 85, 80][i],
        trocken: i === 0 ? TROCKEN : 2267, nass: i === 0 ? GEGOSSEN : 0,
        ml: 40, mls: i === 0 ? 78 : 0, einwirken: 20, maxtag: 300,
      })),
    };
    this.wasser = [60, 20, 150, 120, 120];       // ml im Topf
    this.amSensor = [...this.wasser];            // was der Sensor davon merkt (verzögert)
    this.gang = [0, 1, 2, 3].map(() => ({ art: 0, schluck: 0, start: 0, naechst: 0 }));
    this.heute = [0, 0, 0, 0];
    this.letzt = [0, 0, 0, 0, 0];
    this.unter = [0, 0, 0, 0];
    this.lauf = null;                            // { nr, rueck, grund, ende, start, vorher }
    this.log = [];
    this.sperre = ''; this.warnung = '';
    this.leckNass = false; this.tankWasser = true;
    this.letzterTakt = Date.now();
    this.timer = setInterval(() => this.takt(), 1000);
  }

  beenden() { clearInterval(this.timer); }
  emit(o) { this.dispatchEvent(new CustomEvent('lab', { detail: o })); }
  mv(i) {
    const voll = Math.min(1, this.amSensor[i] / 300);
    return Math.round(TROCKEN - (TROCKEN - GEGOSSEN) * voll + (Math.random() - 0.5) * 4);
  }
  proz(i) {
    const t = this.cfg.topf[i], mv = this.mv(i);
    if (t.trocken <= t.nass + 100) return -1;
    return Math.max(0, Math.min(100, Math.floor(((t.trocken - mv) * 100) / (t.trocken - t.nass))));
  }

  status() {
    const jetzt = Date.now();
    return {
      typ: 'status', fw: 'Simulation', laufzeit: Math.round((jetzt - this.start) / 1000), zeit: Math.round(jetzt / 1000),
      rtc: 1, rtcOk: 1, sht: 1, t: 2180, h: 5300,
      live: this.cfg.live, sperre: this.sperre, warte: this.cfg.live && this.sperre ? `gesperrt: ${this.sperre}` : '',
      warnung: this.warnung, fenster: 1,
      boden: this.cfg.topf.map((t, i) => {
        const da = i < 3;                          // an A3 und A4 steckt in der Simulation nichts
        const g = this.gang[i];
        return {
          mv: da ? this.mv(i) : 200 + Math.round(Math.random() * 300),
          p: t.sensor && da ? this.proz(i) : -1, sig: !t.sensor ? 0 : da ? 1 : 2, offen: da ? 0 : 1, letzt: this.letzt[i],
          ...(i < 4 ? { gang: g.art, schluck: g.schluck, naechst: g.art ? Math.max(0, Math.round((g.naechst - jetzt) / 1000) * 60) : 0, heute: Math.round(this.heute[i]) } : {}),
        };
      }),
      leck: { an: this.cfg.leck, mv: this.leckNass ? 580 : 0, nass: this.leckNass ? 1 : 0 },
      tank: { an: this.cfg.tank, wasser: this.tankWasser ? 1 : 0 },
      pumpe: this.lauf
        ? { nr: this.lauf.nr, rueck: this.lauf.rueck ? 1 : 0, rest: Math.max(0, Math.ceil((this.lauf.ende - jetzt) / 1000)), grund: this.lauf.grund, pwm: 1 }
        : { nr: 0, rueck: 0, rest: 0, grund: 0, pwm: 1 },
    };
  }

  stoppen(abbruch) {
    const l = this.lauf;
    if (!l) return;
    this.lauf = null;
    const ms = (Date.now() - l.start) * (l.schnell || 1);
    const t = this.cfg.topf[l.nr - 1];
    const ml = (t.mls * ms) / 100000;
    if (l.grund) {
      this.heute[l.nr - 1] += ml;
      this.log.unshift([Math.round(Date.now() / 1000), l.nr, l.grund, l.vorher, abbruch, Math.round(ms / 100), Math.round(ml)]);
    }
    this.log.length = Math.min(this.log.length, 40);
    this.emit(this.status());
  }

  starten(nr, ms, rueck, grund) {
    const t = this.cfg.topf[nr - 1];
    if (!t || nr > 4) return 'Pumpe 1 bis 4';
    if (!t.pumpe) return 'Pumpe ist nicht als angeschlossen eingetragen';
    if (!rueck && this.cfg.leck && this.leckNass) return 'Lecksensor meldet Wasser';
    if (this.lauf) this.stoppen(1);
    const jetzt = Date.now();
    this.lauf = { nr, rueck, grund, start: jetzt, ende: jetzt + Math.min(60000, ms) / (grund ? 4 : 1), schnell: grund ? 4 : 1, vorher: t.sensor ? this.proz(nr - 1) : -1 };
    if (grund) this.letzt[nr - 1] = Math.round(jetzt / 1000);
    this.emit(this.status());
    return null;
  }

  bereit(i) {
    const t = this.cfg.topf[i];
    if (i > 3 || !t.pumpe) return 'keine Pumpe eingetragen';
    if (!t.mls) return 'Pumpleistung noch nicht gemessen';
    if (!t.sensor || i > 2 || this.proz(i) < 0) return 'Bodensensor ohne Signal oder nicht geeicht';
    return null;
  }

  gangStarten(i, art) {
    const f = this.bereit(i);
    if (f) return f;
    const t = this.cfg.topf[i];
    if (this.proz(i) >= t.ziel) return 'Ziel ist schon erreicht';
    if (this.heute[i] + t.ml > t.maxtag) return 'Tagesmenge schon erreicht';
    Object.assign(this.gang[i], { art, schluck: 0, start: this.proz(i), naechst: 0 });
    this.emit(this.status());
    return null;
  }

  gangEnde(i) {
    if (!this.gang[i].art) return;
    Object.assign(this.gang[i], { art: 0, schluck: 0 });
    this.unter[i] = 0;
    this.emit(this.status());
  }

  takt() {
    const jetzt = Date.now(), dt = (jetzt - this.letzterTakt) / 1000;
    this.letzterTakt = jetzt;
    for (let i = 0; i < 5; i++) {
      this.wasser[i] = Math.max(0, this.wasser[i] - dt * 0.12);                // trocknet schnell (Simulation)
      if (this.lauf?.nr === i + 1 && !this.lauf.rueck) this.wasser[i] += dt * this.lauf.schnell * (this.cfg.topf[i].mls || 80) / 100;
      this.amSensor[i] += (this.wasser[i] - this.amSensor[i]) * Math.min(1, dt / 8);   // Sensor merkt es verzögert
    }
    if (this.lauf && jetzt >= this.lauf.ende) this.stoppen(0);

    const hindernis = this.sperre || (this.cfg.tank && !this.tankWasser);
    for (let i = 0; i < 4; i++) {
      const t = this.cfg.topf[i], g = this.gang[i], p = this.proz(i);
      this.unter[i] = !this.bereit(i) && p < t.schwelle ? this.unter[i] + 1 : 0;
      if (!g.art && this.cfg.live && t.auto && !hindernis && this.unter[i] >= 3 && this.heute[i] + t.ml <= t.maxtag) this.gangStarten(i, 1);
      if (!g.art) continue;
      if (this.bereit(i) || (g.art === 1 && (!this.cfg.live || !t.auto)) || p >= t.ziel) { this.gangEnde(i); continue; }
      if (hindernis || this.lauf || jetzt < g.naechst) continue;
      if (this.heute[i] + t.ml > t.maxtag) { this.gangEnde(i); continue; }
      if (g.schluck >= 3 && p <= g.start) {
        this.gangEnde(i); t.auto = 0;
        this.warnung = `${t.name}: Feuchte stieg nach 3 Schlucken nicht, Automatik aus. Schlauch und Sensor prüfen`;
        continue;
      }
      const ms = Math.min(60000, (t.ml * 100000) / t.mls);
      if (!this.starten(i + 1, ms, false, g.art)) { g.schluck++; g.naechst = jetzt + ms / 4 + t.einwirken * 1000; }
    }
    if (Math.round((jetzt - this.start) / 1000) % 3 === 0) this.emit(this.status());
  }

  kfg() { return { typ: 'cfg', ...structuredClone(this.cfg) }; }

  // Gleiche Befehle wie die Firmware. Antwort als Objekt, Fehler als Ausnahme.
  async befehl(text) {
    await new Promise((r) => setTimeout(r, 60));
    const [wort, ...rest] = text.trim().split(/\s+/);
    const fehler = (m) => { throw new Error(m); };
    const paare = () => rest.filter((x) => x.includes('=')).map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]);
    switch (wort) {
      case 'status': case 'messen': return this.status();
      case 'cfg': return this.kfg();
      case 'log': return { typ: 'log', e: this.log.slice() };
      case 'scan': return { typ: 'scan', i2c: [28, 57, 68, 87, 104, 106, 119] };
      case 'stopp': this.stoppen(1); [0, 1, 2, 3].forEach((i) => this.gangEnde(i)); return { ok: 1 };
      case 'zeit': return { ok: 1 };
      case 'live': this.cfg.live = Number(rest[0]) ? 1 : 0; this.emit(this.status()); return { ok: 1 };
      case 'entsperren':
        if (this.leckNass) fehler('Lecksensor ist noch nass');
        this.sperre = ''; this.warnung = ''; this.emit(this.status()); return { ok: 1 };
      case 'pumpe': {
        const f = this.starten(Number(rest[0]), Math.max(1, Math.min(60, Number(rest[1]) || 0)) * 1000, rest[2] === 'rueck', 0);
        if (f) fehler(f);
        return { ok: 1 };
      }
      case 'giessen': {
        const nr = Number(rest[0]), t = this.cfg.topf[nr - 1];
        if (!t || nr > 4) fehler('Topf 1 bis 4');
        if (this.sperre) fehler(this.sperre);
        if (this.cfg.tank && !this.tankWasser) fehler('Tank leer');
        if (rest[1] === 'ziel') {
          const f = this.gangStarten(nr - 1, 2);
          if (f) fehler(f);
          return { ok: 1 };
        }
        if (!t.mls) fehler('Pumpleistung noch nicht gemessen');
        const f = this.starten(nr, (t.ml * 100000) / t.mls, false, 2);
        if (f) fehler(f);
        return { ok: 1 };
      }
      case 'eichen': {
        const i = Number(rest[0]) - 1;
        if (!this.cfg.topf[i] || !['trocken', 'nass'].includes(rest[1])) fehler('Format: eichen 1 trocken|nass');
        this.cfg.topf[i][rest[1]] = i < 3 ? this.mv(i) : 300;
        return this.kfg();
      }
      case 'topf': {
        const nr = Number(rest[0]);
        const alt = this.cfg.topf[nr - 1];
        if (!alt) fehler('Format: topf 1 schwelle=30 ...');
        const t = { ...alt };
        for (const [k, v] of paare()) {
          if (k === 'name') t.name = v;
          else if (nr === 5 && (k === 'pumpe' || k === 'auto') && Number(v)) fehler('Topf 5 hat keine Pumpe');
          else if (k in t) t[k] = Number(v);
          else fehler('unbekannter Wert');
        }
        if (nr <= 4 && t.ziel <= t.schwelle) fehler('Ziel muss über der Schwelle liegen');
        this.cfg.topf[nr - 1] = t;
        this.emit(this.status());
        return this.kfg();
      }
      case 'set': {
        const neu = { ...this.cfg };
        for (const [k, v] of paare()) {
          if (!['leck', 'tank', 'von', 'bis', 'leckmv'].includes(k)) fehler('unbekannter Wert');
          neu[k] = Number(v);
        }
        if (neu.von >= neu.bis) fehler('von muss vor bis liegen');
        Object.assign(this.cfg, neu);
        this.emit(this.status());
        return this.kfg();
      }
      default: return fehler('unbekannter Befehl');
    }
  }

  async stopp() { this.stoppen(1); [0, 1, 2, 3].forEach((i) => this.gangEnde(i)); }
}
