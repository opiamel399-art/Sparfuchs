// Technik-Score (0–100 Punkte) nach dem „Radar“-Schema, berechnet nur aus Tageskursen.
//
//   Trend (30)        Schlusskurs über EMA20, SMA50 und EMA200: je 10 Punkte
//   Momentum (20)     Kurs höher als vor 3, 5, 10 und 20 Handelstagen: je 5 Punkte
//   Volumen (20)      Handel der letzten 5 Tage im Vergleich zum 50-Tage-Schnitt,
//                     zählt nur, wenn der Kurs in diesen 5 Tagen gestiegen ist
//   Trendwende (15)   MACD kreuzt in den letzten 10 Tagen über seine Signallinie: 8 Punkte,
//                     Kurs kreuzt in den letzten 10 Tagen von unten über die SMA50: 7 Punkte
//   52 Wochen (15)    Lage des Kurses zwischen 52-Wochen-Tief (0 %) und -Hoch (100 %)
//
// Dazu Infos ohne Punkte: RSI14, ATR14 in % vom Kurs, Relative Stärke (3 Monate) zum MSCI-World-ETF.
// Alles ist reine Statistik der Vergangenheit und keine Kauf- oder Verkaufsempfehlung.

const sma = (a, n, i) => { if (i < n - 1) return null; let s = 0; for (let k = i - n + 1; k <= i; k++) s += a[k]; return s / n; };

function ema(a, n) {
  const out = new Array(a.length).fill(null);
  if (a.length < n) return out;
  const f = 2 / (n + 1);
  let e = sma(a, n, n - 1);
  out[n - 1] = e;
  for (let i = n; i < a.length; i++) { e = a[i] * f + e * (1 - f); out[i] = e; }
  return out;
}

function rsi(c, n = 14) {
  if (c.length <= n) return null;
  let g = 0, v = 0;
  for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; d > 0 ? (g += d) : (v -= d); }
  g /= n; v /= n;
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    v = (v * (n - 1) + Math.max(-d, 0)) / n;
  }
  return v === 0 ? 100 : 100 - 100 / (1 + g / v);
}

function atr(h, l, c, n = 14) {
  if (c.length <= n) return null;
  const tr = [];
  for (let i = 1; i < c.length; i++) tr.push(Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
  let a = tr.slice(0, n).reduce((s, x) => s + x, 0) / n;
  for (let i = n; i < tr.length; i++) a = (a * (n - 1) + tr[i]) / n;
  return a;
}

const r1 = x => Math.round(x * 10) / 10;

// Rendite über n Handelstage in %
export function rendite(c, n) {
  const i = c.length - 1;
  return i - n >= 0 && c[i - n] > 0 ? (c[i] / c[i - n] - 1) * 100 : null;
}

// t = { close: [], high: [], low: [], volume: [] } in zeitlicher Reihenfolge, ohne Lücken
export function technikScore(t, welt3M = null) {
  const c = t.close, n = c.length, i = n - 1;
  if (n < 60) return null; // zu wenig Kursverlauf
  const kurs = c[i];
  const e20 = ema(c, 20), e200 = ema(c, 200);
  const s50 = c.map((_, k) => sma(c, 50, k));

  // Trend
  const trend = [e20[i], s50[i], e200[i]].reduce((p, x) => p + (x !== null && kurs > x ? 10 : 0), 0);

  // Momentum
  const momentum = [3, 5, 10, 20].reduce((p, d) => p + ((rendite(c, d) ?? 0) > 0 ? 5 : 0), 0);

  // Volumen
  const v = t.volume;
  const v5 = sma(v, 5, i), v50 = sma(v, 50, i);
  const vq = v5 && v50 ? v5 / v50 : null;
  let volumen = 0;
  if (vq !== null && (rendite(c, 5) ?? 0) > 0) volumen = vq >= 1.5 ? 20 : vq >= 1.2 ? 15 : vq >= 1.0 ? 10 : vq >= 0.8 ? 5 : 0;

  // Trendwende
  const e12 = ema(c, 12), e26 = ema(c, 26);
  const macd = c.map((_, k) => (e12[k] !== null && e26[k] !== null ? e12[k] - e26[k] : null));
  const ab = macd.findIndex(x => x !== null);
  const sig = new Array(n).fill(null);
  if (ab >= 0) ema(macd.slice(ab), 9).forEach((x, k) => (sig[ab + k] = x));
  let wende = 0;
  for (let k = Math.max(1, i - 9); k <= i; k++) {
    if (sig[k - 1] !== null && macd[k - 1] <= sig[k - 1] && macd[k] > sig[k]) { wende += 8; break; }
  }
  for (let k = Math.max(1, i - 9); k <= i; k++) {
    if (s50[k - 1] !== null && c[k - 1] <= s50[k - 1] && c[k] > s50[k] && kurs > s50[i]) { wende += 7; break; }
  }

  // 52 Wochen
  const j = c.slice(-252), hoch = Math.max(...t.high.slice(-252)), tief = Math.min(...t.low.slice(-252));
  const lage = hoch > tief ? Math.min(1, Math.max(0, (kurs - tief) / (hoch - tief))) : 0.5;
  const spanne = lage >= 0.8 ? 15 : lage >= 0.6 ? 10 : lage >= 0.4 ? 5 : 0;

  const a = atr(t.high, t.low, c);
  const r3 = rendite(c, 63);
  return {
    punkte: trend + momentum + volumen + wende + spanne,
    teile: { trend, momentum, volumen, wende, spanne },
    lage52: Math.round(lage * 100),
    rsi14: n > 15 ? r1(rsi(c)) : null,
    atrProzent: a ? r1((a / kurs) * 100) : null,
    relStaerke3M: r3 !== null && welt3M !== null ? r1(r3 - welt3M) : null,
    tage: j.length,
  };
}
