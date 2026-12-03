// Simulierter Feather: gleiche Befehle und Antworten wie die Firmware,
// damit sich Bewässerung und Bauteile ohne Gerät ausprobieren lassen.
// Die Zeit läuft hier schneller: Der Boden trocknet in Minuten statt Tagen.

const NAMEN = ['Granatapfel', 'Ficus', 'Portulacaria', 'Kaffee', 'Anzucht'];

export class SimFeather extends EventTarget {
  constructor() {
    super();
    this.start = Date.now();
    this.cfg = {
      live: 0, leck: 1, tank: 1, von: 0, bis: 24, leckmv: 300,
      topf: NAMEN.map((name, i) => ({
        name, sensor: i < 3 ? 1 : 0, pumpe: i < 2 ? 1 : 0, auto: 0,
        schwelle: [35, 35, 20, 40, 45][i], trocken: 2267, nass: 0, ml: 30, mls: i === 0 ? 85 : 0, pause: 24,
      })),
    };
    this.feuchte = [41, 28, 55, 50, 50];        // "echte" Feuchte in %
    this.letzt = [0, 0, 0, 0, 0];
    this.unter = [0, 0, 0, 0, 0];
    this.lauf = null;                            // { nr, rueck, grund, ende, start, vorher }
    this.log = [];
    this.sperre = ''; this.warnung = '';
    this.leckNass = false; this.tankWasser = true;
    this.timer = setInterval(() => this.takt(), 1000);
  }

  beenden() { clearInterval(this.timer); }
  emit(o) { this.dispatchEvent(new CustomEvent('lab', { detail: o })); }
  mv(i) { return Math.round(2267 - (this.feuchte[i] / 100) * 2267 + (Math.random() - 0.5) * 6); }
  proz(i) {
    const t = this.cfg.topf[i], mv = this.mv(i);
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
        return {
          mv: da ? this.mv(i) : 200 + Math.round(Math.random() * 300),
          p: t.sensor && da ? this.proz(i) : -1, sig: !t.sensor ? 0 : da ? 1 : 2, offen: da ? 0 : 1, letzt: this.letzt[i],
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
    const ms = Date.now() - l.start;
    const t = this.cfg.topf[l.nr - 1];
    if (l.grund) this.log.unshift([Math.round(Date.now() / 1000), l.nr, l.grund, l.vorher, abbruch, Math.round(ms / 100), Math.round((t.mls * ms) / 100000)]);
    this.log.length = Math.min(this.log.length, 40);
    this.emit(this.status());
  }

  starten(nr, ms, rueck, grund) {
    const t = this.cfg.topf[nr - 1];
    if (!t) return 'Pumpe 1 bis 4';
    if (!t.pumpe) return 'Pumpe ist nicht als angeschlossen eingetragen';
    if (!rueck && this.cfg.leck && this.leckNass) return 'Lecksensor meldet Wasser';
    if (this.lauf) this.stoppen(1);
    const jetzt = Date.now();
    this.lauf = { nr, rueck, grund, start: jetzt, ende: jetzt + Math.min(60000, ms), vorher: t.sensor ? this.proz(nr - 1) : -1 };
    if (grund) this.letzt[nr - 1] = Math.round(jetzt / 1000);
    this.emit(this.status());
    return null;
  }

  takt() {
    const jetzt = Date.now();
    for (let i = 0; i < 5; i++) this.feuchte[i] = Math.max(3, this.feuchte[i] - 0.04);   // trocknet langsam
    if (this.lauf) {
      const i = this.lauf.nr - 1;
      if (!this.lauf.rueck) this.feuchte[i] = Math.min(95, this.feuchte[i] + 0.9);        // Wasser kommt an
      if (jetzt >= this.lauf.ende) this.stoppen(0);
    } else if (this.cfg.live && !this.sperre && (!this.cfg.tank || this.tankWasser)) {
      for (let i = 0; i < 4; i++) {
        const t = this.cfg.topf[i];
        if (!t.auto || !t.sensor || !t.pumpe || !t.mls) continue;
        this.unter[i] = this.proz(i) < t.schwelle ? this.unter[i] + 1 : 0;
        if (this.unter[i] < 3) continue;
        if (this.letzt[i] && jetzt / 1000 - this.letzt[i] < 60) continue;                 // Pause hier: 1 Minute
        this.unter[i] = 0;
        this.starten(i + 1, (t.ml * 100000) / t.mls, false, 1);
        break;
      }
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
      case 'stopp': this.stoppen(1); return { ok: 1 };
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
        const t = this.cfg.topf[Number(rest[0]) - 1];
        if (!t || Number(rest[0]) > 4) fehler('Topf 1 bis 4');
        if (!t.mls) fehler('Pumpleistung noch nicht gemessen');
        if (this.cfg.tank && !this.tankWasser) fehler('Tank leer');
        const f = this.starten(Number(rest[0]), (t.ml * 100000) / t.mls, false, 2);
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
        const t = this.cfg.topf[nr - 1];
        if (!t) fehler('Format: topf 1 schwelle=35 ...');
        for (const [k, v] of paare()) {
          if (k === 'name') t.name = v;
          else if (nr === 5 && (k === 'pumpe' || k === 'auto') && Number(v)) fehler('Topf 5 hat keine Pumpe');
          else if (k in t) t[k] = Number(v);
          else fehler('unbekannter Wert');
        }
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

  async stopp() { this.stoppen(1); }
}
