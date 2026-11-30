// Erfundene Messwerte für 7 Tage, nur zum Ausprobieren der Ansicht.

let cache = null;

export function demoSamples() {
  if (cache) return cache;
  const step = 300e3;
  const end = Math.floor(Date.now() / step) * step;
  const start = end - 7 * 24 * 3600e3;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const out = [];
  let drift = 0;
  for (let t = start, i = 0; t <= end; t += step, i++) {
    const d = new Date(t);
    const h = d.getHours() + d.getMinutes() / 60;
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const lightOn = weekend ? h >= 9 && h < 21 : h >= 7 && h < 21;
    drift += rnd() * 0.04;
    drift *= 0.98;
    const temp = 20.6 + 1.2 * Math.sin(((h - 10) / 24) * 2 * Math.PI) + (lightOn ? 0.7 : 0) + drift + rnd() * 0.15;
    // morgens nach dem Duschen feuchter, nachts etwas feuchter durch Atmen
    const shower = !weekend && h > 7 && h < 9 ? 12 * Math.exp(-((h - 7.6) ** 2) * 6) : 0;
    const night = h >= 23 || h < 7 ? 4 : 0;
    const hum = 52 - 5 * Math.sin(((h - 10) / 24) * 2 * Math.PI) + shower + night + drift * 8 + rnd() * 1.2;
    // eine kleine Messlücke (Feather war aus)
    if (i > 900 && i < 920) continue;
    out.push({ t, temp, hum });
  }
  cache = out;
  return out;
}
