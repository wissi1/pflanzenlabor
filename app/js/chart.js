// Kleines Liniendiagramm auf Canvas, ohne externe Bibliothek (läuft offline).

const MIN = 60e3, H = 60 * MIN, D = 24 * H;
const TIME_STEPS = [10 * MIN, 30 * MIN, H, 2 * H, 3 * H, 6 * H, 12 * H, D, 2 * D, 7 * D, 14 * D];
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const pad2 = (n) => String(n).padStart(2, '0');

function niceStep(span, target) {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
}

function timeLabel(t, step) {
  const d = new Date(t);
  if (step >= D) return `${WD[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
  if (d.getHours() === 0 && d.getMinutes() === 0) return `${WD[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export class LineChart {
  constructor(canvas, opts) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.o = { decimals: 1, minSpan: 2, ...opts };
    this.data = [];
    this.from = 0; this.to = 1;
    this.hover = null;
    new ResizeObserver(() => this.draw()).observe(canvas);
    const move = (e) => {
      const r = canvas.getBoundingClientRect();
      this.o.onHover?.(this.timeAt(e.clientX - r.left));
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerdown', move);
    canvas.addEventListener('pointerleave', () => this.o.onHover?.(null));
  }

  set(data, from, to, gapMs) {
    this.data = data; this.from = from; this.to = to; this.gap = gapMs;
    this.draw();
  }

  setHover(t) { this.hover = t; this.draw(); }

  get L() { return 44; } get R() { return 12; } get T() { return 12; } get B() { return 26; }

  timeAt(x) {
    const w = this.c.clientWidth - this.L - this.R;
    const f = (x - this.L) / w;
    if (f < 0 || f > 1) return null;
    return this.from + f * (this.to - this.from);
  }

  nearest(t) {
    let best = null, bd = Infinity;
    for (const p of this.data) {
      if (p.v == null) continue;
      const d = Math.abs(p.t - t);
      if (d < bd) { bd = d; best = p; }
    }
    return bd < (this.gap || Infinity) ? best : null;
  }

  draw() {
    const { c, ctx, o } = this;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, Hh = c.clientHeight;
    if (!W || !Hh) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(Hh * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(Hh * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, Hh);

    const col = { line: css(o.colorVar), grid: css('--grid'), text: css('--muted'), band: css('--band'), warn: css('--warn'), ink: css('--ink'), surface: css('--surface') };
    const L = this.L, R = this.R, T = this.T, B = this.B;
    const pw = W - L - R, ph = Hh - T - B;
    const { from, to } = this;

    // sichtbare Werte und Wertebereich
    const vis = this.data.filter((p) => p.t >= from && p.t <= to && p.v != null);
    let lo = Infinity, hi = -Infinity;
    for (const p of vis) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
    if (!vis.length) { lo = o.empty[0]; hi = o.empty[1]; }
    if (o.warn != null && hi > o.warn - 4 && hi < o.warn + 10) hi = Math.max(hi, o.warn);
    if (hi - lo < o.minSpan) { const m = (hi + lo) / 2; lo = m - o.minSpan / 2; hi = m + o.minSpan / 2; }
    if (o.fest) [lo, hi] = o.fest;   // feste Achse, z. B. 0 bis 100 %
    const step = niceStep(hi - lo, Math.max(2, Math.floor(ph / 40)));
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;

    const X = (t) => L + ((t - from) / (to - from)) * pw;
    const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * ph;

    // Wohlfühlbereich
    if (o.band) {
      const y1 = Y(Math.min(hi, o.band[1])), y2 = Y(Math.max(lo, o.band[0]));
      if (y2 > y1) { ctx.fillStyle = col.band; ctx.fillRect(L, y1, pw, y2 - y1); }
    }

    // Gitter und Achsen
    ctx.font = '11px system-ui, sans-serif';
    ctx.lineWidth = 1;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let v = lo; v <= hi + step / 2; v += step) {
      const y = Math.round(Y(v)) + 0.5;
      ctx.strokeStyle = col.grid; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke();
      ctx.fillStyle = col.text;
      ctx.fillText(`${+v.toFixed(step < 1 ? 1 : 0)}${o.unit}`, L - 6, y);
    }
    const tStep = TIME_STEPS.find((s) => (pw / ((to - from) / s)) >= 70) || TIME_STEPS.at(-1);
    const tz = new Date(from).getTimezoneOffset() * MIN;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let t = Math.ceil((from - tz) / tStep) * tStep + tz; t <= to; t += tStep) {
      const x = Math.round(X(t)) + 0.5;
      ctx.strokeStyle = col.grid; ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, T + ph); ctx.stroke();
      ctx.fillStyle = col.text; ctx.fillText(timeLabel(t, tStep), x, T + ph + 7);
    }

    // Warnlinie
    if (o.warn != null && o.warn > lo && o.warn < hi) {
      const y = Math.round(Y(o.warn)) + 0.5;
      ctx.setLineDash([4, 4]); ctx.strokeStyle = col.warn;
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = col.warn; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
      ctx.fillText(o.warnLabel || '', L + pw - 4, y - 2);
    }

    if (!vis.length) {
      ctx.fillStyle = col.text; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('Noch keine Messwerte in diesem Zeitraum', L + pw / 2, T + ph / 2);
      return;
    }

    // bei vielen Werten pro Pixelspalte mitteln
    let pts = vis;
    if (vis.length > pw) {
      const buckets = new Map();
      for (const p of vis) {
        const b = Math.floor(X(p.t));
        const e = buckets.get(b) || { t: 0, v: 0, n: 0 };
        e.t += p.t; e.v += p.v; e.n++; buckets.set(b, e);
      }
      pts = [...buckets.values()].map((e) => ({ t: e.t / e.n, v: e.v / e.n }));
    }
    const gap = Math.max(this.gap || 0, ((to - from) / pw) * 3);

    // Fläche und Linie, mit Lücken wo Daten fehlen
    const segs = [];
    let cur = [];
    for (let i = 0; i < pts.length; i++) {
      if (i && pts[i].t - pts[i - 1].t > gap) { segs.push(cur); cur = []; }
      cur.push(pts[i]);
    }
    segs.push(cur);

    ctx.save();
    ctx.beginPath(); ctx.rect(L, T, pw, ph); ctx.clip();
    for (const s of segs) {
      if (s.length === 1) {
        ctx.fillStyle = col.line; ctx.beginPath(); ctx.arc(X(s[0].t), Y(s[0].v), 2, 0, 7); ctx.fill();
        continue;
      }
      ctx.beginPath();
      s.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.v)) : ctx.moveTo(X(p.t), Y(p.v))));
      ctx.lineTo(X(s.at(-1).t), T + ph); ctx.lineTo(X(s[0].t), T + ph); ctx.closePath();
      ctx.globalAlpha = 0.12; ctx.fillStyle = col.line; ctx.fill(); ctx.globalAlpha = 1;
      ctx.beginPath();
      s.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.v)) : ctx.moveTo(X(p.t), Y(p.v))));
      ctx.strokeStyle = col.line; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();
    }
    ctx.restore();

    // Fadenkreuz
    const hp = this.hover != null ? this.nearest(this.hover) : null;
    if (hp) {
      const x = X(hp.t), y = Y(hp.v);
      ctx.strokeStyle = col.text; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, T); ctx.lineTo(Math.round(x) + 0.5, T + ph); ctx.stroke();
      ctx.fillStyle = col.surface; ctx.strokeStyle = col.line; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 4, 0, 7); ctx.fill(); ctx.stroke();
      const d = new Date(hp.t);
      const label = `${hp.v.toFixed(o.decimals)}${o.unit}  ·  ${WD[d.getDay()]} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
      ctx.font = '600 12px system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 14;
      const bx = Math.min(Math.max(x - tw / 2, L), L + pw - tw);
      const by = y - 34 < T ? y + 10 : y - 34;
      ctx.fillStyle = col.ink; ctx.beginPath(); ctx.roundRect(bx, by, tw, 24, 6); ctx.fill();
      ctx.fillStyle = col.surface; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 7, by + 12);
    }
  }
}
