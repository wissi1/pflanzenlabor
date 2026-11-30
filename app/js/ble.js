// Bluetooth-Verbindung zum Feather (Web Bluetooth, läuft in Chrome und Edge).
// Protokoll siehe firmware/PflanzenlaborKlima/PflanzenlaborKlima.ino

const BASE = (n) => `7e1a000${n}-8c3b-4f0e-9a2d-6b8c1f00a1b2`;
export const UUID = { svc: BASE(1), live: BASE(2), ctrl: BASE(3), data: BASE(4) };

const T_NONE = -32768;
const H_NONE = 0xffff;

const val = (t, h) => ({
  temp: t === T_NONE ? null : t / 100,
  hum: h === H_NONE ? null : h / 100,
});

// Samsung Internet hat navigator.bluetooth, öffnet aber nie ein Auswahlfenster
// (requestDevice hängt ohne Fehler). Darum dort wie "kein Bluetooth" behandeln.
export const bluetoothVerfuegbar = () =>
  'bluetooth' in navigator && !/SamsungBrowser/i.test(navigator.userAgent);

export class Labor extends EventTarget {
  constructor() {
    super();
    this.device = null;
    this.chr = {};
    this.transfer = null;   // laufende Verlaufsübertragung
    this.queue = Promise.resolve();
    this.wantConnected = false;
  }

  get connected() { return !!this.device?.gatt?.connected; }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // Zuvor erlaubtes Gerät ohne Auswahldialog wiederfinden (wenn der Browser das kann).
  async known() {
    if (!navigator.bluetooth?.getDevices) return null;
    try {
      const list = await navigator.bluetooth.getDevices();
      return list.find((d) => d.name?.startsWith('Pflanzenlabor')) || null;
    } catch { return null; }
  }

  async choose() {
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [UUID.svc] }, { namePrefix: 'Pflanzenlabor' }],
      optionalServices: [UUID.svc],
    });
    this.hook();
    return this.connect();
  }

  async reuse(device) {
    this.device = device;
    this.hook();
    return this.connect();
  }

  hook() {
    if (this.device.__hooked) return;
    this.device.__hooked = true;
    this.device.addEventListener('gattserverdisconnected', () => {
      this.failTransfer(new Error('Verbindung getrennt'));
      this.emit('status', 'getrennt');
      if (this.wantConnected) this.retry(1);
    });
  }

  async retry(n) {
    const wait = Math.min(30, 2 ** n) * 1000;
    this.emit('status', 'wiederverbinden');
    await new Promise((r) => setTimeout(r, wait));
    if (!this.wantConnected || this.connected) return;
    try { await this.connect(); } catch { this.retry(n + 1); }
  }

  async connect() {
    this.wantConnected = true;
    this.emit('status', 'verbinden');
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(UUID.svc);
    this.chr.live = await svc.getCharacteristic(UUID.live);
    this.chr.ctrl = await svc.getCharacteristic(UUID.ctrl);
    this.chr.data = await svc.getCharacteristic(UUID.data);

    this.chr.data.addEventListener('characteristicvaluechanged', (e) => this.onData(e.target.value));
    await this.chr.data.startNotifications();
    this.chr.live.addEventListener('characteristicvaluechanged', (e) => this.onLive(e.target.value));
    await this.chr.live.startNotifications();

    // Erst lesen, dann "verbunden" melden: Darauf startet der Abgleich mit
    // einem Schreibzugriff, und Android erlaubt nur einen GATT-Vorgang
    // gleichzeitig ("GATT operation already in progress").
    const erster = await this.chr.live.readValue();
    this.emit('status', 'verbunden');
    this.onLive(erster);
  }

  disconnect() {
    this.wantConnected = false;
    if (this.connected) this.device.gatt.disconnect();
  }

  onLive(dv) {
    if (dv.byteLength < 12) return;
    this.emit('live', {
      ...val(dv.getInt16(0, true), dv.getUint16(2, true)),
      uptime: dv.getUint32(4, true),
      nextSeq: dv.getUint32(8, true),
      at: Date.now(),
    });
  }

  onData(dv) {
    const type = dv.getUint8(0);
    const tr = this.transfer;
    if (!tr) return;
    if (type === 0x01) {
      tr.head = {
        version: dv.getUint8(1),
        interval: dv.getUint16(2, true),
        bootId: dv.getUint32(4, true),
        uptime: dv.getUint32(8, true),
        firstSeq: dv.getUint32(12, true),
        nextSeq: dv.getUint32(16, true),
        at: Date.now(),
      };
      if (tr.headOnly) this.finishTransfer();
    } else if (type === 0x02 && tr.head) {
      const n = dv.getUint8(1);
      const start = dv.getUint32(2, true);
      const { interval, uptime, at, bootId } = tr.head;
      for (let i = 0; i < n; i++) {
        const seq = start + i;
        const o = 6 + i * 4;
        const v = val(dv.getInt16(o, true), dv.getUint16(o + 2, true));
        // Wert Nummer seq wurde bei Laufzeit (seq+1)*interval gespeichert.
        const t = Math.round(at - (uptime - (seq + 1) * interval) * 1000);
        tr.samples.push({ k: `${bootId}:${seq}`, boot: bootId, seq, t, ...v });
      }
      this.emit('progress', { got: tr.samples.length, total: tr.head.nextSeq - Math.max(tr.from, tr.head.firstSeq) });
    } else if (type === 0x03) {
      this.finishTransfer();
    }
  }

  finishTransfer() {
    const tr = this.transfer;
    this.transfer = null;
    clearTimeout(tr.timer);
    tr.resolve({ head: tr.head, samples: tr.samples });
  }

  failTransfer(err) {
    const tr = this.transfer;
    if (!tr) return;
    this.transfer = null;
    clearTimeout(tr.timer);
    tr.reject(err);
  }

  // Anfragen nacheinander abarbeiten, nie zwei Übertragungen gleichzeitig.
  request(cmd, from = 0, headOnly = false) {
    // Zeitlimit wird bei jedem empfangenen Paket neu gestartet.
    const arm = () => {
      clearTimeout(this.transfer?.timer);
      if (this.transfer) this.transfer.timer = setTimeout(() => this.failTransfer(new Error('Zeitüberschreitung')), 15000);
    };
    const job = () => new Promise((resolve, reject) => {
      if (!this.connected) return reject(new Error('Nicht verbunden'));
      this.transfer = { resolve, reject, from, headOnly, head: null, samples: [] };
      arm();
      this.addEventListener('progress', arm);
      const msg = new Uint8Array(cmd === 0 ? 1 : 5);
      msg[0] = cmd;
      if (cmd === 1) new DataView(msg.buffer).setUint32(1, from, true);
      this.chr.ctrl.writeValueWithResponse(msg).catch((e) => this.failTransfer(e));
    }).finally(() => this.removeEventListener('progress', arm));
    const p = this.queue.then(job, job);
    this.queue = p.catch(() => {});
    return p;
  }

  info() { return this.request(0, 0, true); }
  history(from) { return this.request(1, from); }
}
