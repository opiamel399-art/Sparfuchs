// Holt einmal am Tag echte Kurse für alle Werte aus data/werte.json
// und schreibt sie nach data/daten.js (die App liest diese Datei).
//
// Quelle: Yahoo Finance (kostenlos, kein API-Schlüssel nötig).
// Zusätzlich berechnet es das Handelsvolumen, holt Kennzahlen für US-Aktien von FMP
// und vergibt die Schilder nach festen Regeln (siehe REGELN).
// Kurse werden in Euro umgerechnet, wenn ein Wert nur in Dollar, Pfund usw. gehandelt wird.
// Fällt die Abfrage für einen Wert aus, bleibt sein letzter bekannter Kurs stehen.
//
// Aufruf:  node scripts/kurse-holen.mjs            (holt Kurse)
//          node scripts/kurse-holen.mjs --offline  (nur daten.js neu bauen, ohne Internet)

import { readFile, writeFile } from "node:fs/promises";
import { technikScore, rendite as renditeN } from "./technik.mjs";

const WERTE = new URL("../data/werte.json", import.meta.url);
const DATEN = new URL("../data/daten.js", import.meta.url);
const PRAEFIX = "window.SPARFUCHS = ";
const OFFLINE = process.argv.includes("--offline");
const UA = { "User-Agent": "Mozilla/5.0 (compatible; Sparfuchs/1.0)", Accept: "application/json" };

// Börsen, deren Euro-Kurs wir bevorzugen (Yahoo-Kürzel der Börse), in dieser Reihenfolge.
const EURO_BOERSEN = ["GER", "MIL", "MCE", "PAR", "AMS", "HEL", "BRU", "LIS", "VIE", "FRA", "STU", "MUN", "BER", "DUS", "HAM", "EBS"];
const WELT_ETF = "EUNL.DE"; // iShares Core MSCI World in Euro, Vergleich für die Relative Stärke
const MAX_ALTER_TAGE = 10; // ältere Kurse gelten als veraltet

// Feste Regeln für die Schilder. „Aristokraten“ und „Wachstum“ bleiben von Hand in data/werte.json.
export const REGELN = {
  dividendeAb: 3,          // „Dividende“: Dividendenrendite der letzten 12 Monate mindestens 3 %
  umsatzWachstumAb: 15,    // „Wachstum“ (Aktien mit Kennzahlen): Umsatz im letzten Geschäftsjahr mindestens 15 % gestiegen
  burggrabenMargeAb: 20,   // „Burggraben-Hinweis“: operative Marge mindestens 20 % ...
  burggrabenRenditeAb: 15, // ... und Eigenkapitalrendite mindestens 15 %. Nur eine Annäherung, kein Beweis.
};

// Kennzahlen kommen von Financial Modeling Prep (FMP). Der Gratis-Tarif liefert nur US-Firmen.
// Der Schlüssel steht als GitHub-Secret FMP_API_KEY bereit, nie im Code.
const FMP_KEY = (process.env.FMP_API_KEY || "").trim(); // Leerzeichen beim Einfügen sind ein häufiger Fehler

const pause = ms => new Promise(r => setTimeout(r, ms));

async function holeJson(url, versuche = 3) {
  for (let v = 1; v <= versuche; v++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
      if (v === versuche) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (v === versuche) throw e;
    }
    await pause(1500 * v);
  }
}

async function suche(isin) {
  const j = await holeJson(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(isin)}&quotesCount=20&newsCount=0&listsCount=0`);
  return (j?.quotes || []).filter(q => q.symbol && ["EQUITY", "ETF", "MUTUALFUND"].includes(q.quoteType));
}

// Tageskurse ohne Lücken (Yahoo liefert an manchen Tagen null)
function reihe(q) {
  const t = { close: [], high: [], low: [], volume: [] };
  (q.close || []).forEach((c, i) => {
    if (!(c > 0)) return;
    t.close.push(c);
    t.high.push(q.high?.[i] > 0 ? q.high[i] : c);
    t.low.push(q.low?.[i] > 0 ? q.low[i] : c);
    t.volume.push(q.volume?.[i] || 0);
  });
  return t;
}

const chartCache = new Map();
async function chart(symbol) {
  if (chartCache.has(symbol)) return chartCache.get(symbol);
  const j = await holeJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=2y&interval=1d&events=div`);
  const r = j?.chart?.result?.[0];
  const m = r?.meta;
  const out = m && m.regularMarketPrice > 0 ? {
    symbol,
    kurs: m.regularMarketPrice,
    waehrung: m.currency,
    zeit: (m.regularMarketTime || 0) * 1000,
    boerse: m.fullExchangeName || m.exchangeName || "",
    dividenden: Object.values(r.events?.dividends || {}),
    umsaetze: (r.indicators?.quote?.[0]?.volume || []).map((v, i) => v * (r.indicators.quote[0].close?.[i] || 0)).filter(x => x > 0),
    reihe: reihe(r.indicators?.quote?.[0] || {}),
  } : null;
  chartCache.set(symbol, out);
  await pause(250);
  return out;
}

const zahlOderNull = v => (typeof v === "number" && isFinite(v) ? v : null);
const pro = v => (zahlOderNull(v) === null ? null : Math.round(v * 1000) / 10);
let fmpFehler = 0;

async function fmp(pfad, symbol) {
  const res = await fetch(`https://financialmodelingprep.com/stable/${pfad}?symbol=${encodeURIComponent(symbol)}&limit=1&apikey=${FMP_KEY}`, { headers: { Accept: "application/json" } });
  await pause(300);
  if (!res.ok) { if (fmpFehler++ < 3 || res.status === 402) console.log(`  FMP ${pfad} ${symbol}: HTTP ${res.status} ${(await res.text()).slice(0, 150)}`); return {}; }
  const j = await res.json();
  return (Array.isArray(j) ? j[0] : j) || {};
}

async function kennzahlenFmp(symbol) {
  const [ra, km, wa] = [await fmp("ratios-ttm", symbol), await fmp("key-metrics-ttm", symbol), await fmp("financial-growth", symbol)];
  const kgv = zahlOderNull(ra.priceToEarningsRatioTTM);
  const ekr = zahlOderNull(km.returnOnEquityTTM);
  const mw = zahlOderNull(km.marketCap);
  const z = {
    kgv: kgv && kgv > 0 && kgv < 1000 ? Math.round(kgv * 10) / 10 : null,
    marktwertMrd: mw ? Math.round((await inEuro(mw, "USD")) / 1e8) / 10 : null,
    umsatzWachstum: pro(wa.revenueGrowth),
    gewinnWachstum: pro(wa.netIncomeGrowth),
    ausschuettung: pro(ra.dividendPayoutRatioTTM),
    marge: pro(ra.operatingProfitMarginTTM),
    eigenkapitalRendite: ekr !== null && Math.abs(ekr) < 5 ? pro(ekr) : null,
    verschuldung: zahlOderNull(ra.debtToEquityRatioTTM) === null ? null : Math.round(ra.debtToEquityRatioTTM * 100) / 100,
  };
  // Negatives Eigenkapital (z. B. nach großen Aktienrückkäufen) macht EK-Rendite und Verschuldungsgrad sinnlos.
  if (z.verschuldung !== null && z.verschuldung < 0) { z.verschuldung = null; z.eigenkapitalRendite = null; }
  // Eine negative Ausschüttungsquote heißt: Verlust trotz Dividende. Als Zahl verwirrend, daher weglassen.
  if (z.ausschuettung !== null && z.ausschuettung < 0) z.ausschuettung = null;
  return Object.values(z).some(v => v !== null) ? z : {};
}

const frisch = c => c && Date.now() - c.zeit < MAX_ALTER_TAGE * 864e5;

// Wechselkurse: wie viel von Währung X bekommt man für 1 €?
const fx = { EUR: 1 };
async function inEuro(betrag, waehrung) {
  let w = waehrung, b = betrag;
  if (w === "GBp" || w === "GBX") { w = "GBP"; b = b / 100; }   // Pence → Pfund
  if (w === "ZAc") { w = "ZAR"; b = b / 100; }
  if (w === "ILA") { w = "ILS"; b = b / 100; }
  if (!(w in fx)) {
    const c = await chart(`EUR${w}=X`);
    fx[w] = c?.kurs || null;
  }
  return fx[w] ? b / fx[w] : null;
}

// Dividendenrendite der letzten 12 Monate in Prozent (Dividende und Kurs in derselben Währung).
function rendite(c) {
  const seit = Date.now() / 1000 - 365 * 864e2;
  const summe = c.dividenden.filter(d => d.date >= seit).reduce((s, d) => s + (d.amount || 0), 0);
  return summe > 0 ? Math.round((summe / c.kurs) * 1000) / 10 : 0;
}

async function holeWert(w) {
  const symbole = w.yahoo ? [w.yahoo] : [];
  let treffer = [];
  if (!w.yahoo) {
    treffer = await suche(w.isin);
    // Euro-Börsen zuerst, danach der Rest in der Reihenfolge von Yahoo.
    const rang = q => { const i = EURO_BOERSEN.indexOf(q.exchange); return i < 0 ? 99 : i; };
    symbole.push(...[...treffer].sort((a, b) => rang(a) - rang(b)).map(q => q.symbol));
  }
  if (!symbole.length) throw new Error("bei Yahoo nicht gefunden");

  // 1. Kurs: erster frischer Euro-Kurs, sonst erster frischer Kurs in anderer Währung.
  let preis = null, fremd = null;
  for (const s of symbole.slice(0, 8)) {
    const c = await chart(s);
    if (!frisch(c)) continue;
    if (c.waehrung === "EUR") { preis = c; break; }
    fremd ??= c;
  }
  preis ??= fremd;
  if (!preis) throw new Error("kein aktueller Kurs");
  const kursEur = await inEuro(preis.kurs, preis.waehrung);
  if (!kursEur) throw new Error(`kein Wechselkurs für ${preis.waehrung}`);

  // 2. Dividende: an der Heimatbörse (erster Yahoo-Treffer) sind die Daten am vollständigsten.
  let div = rendite(preis);
  if (!div && treffer[0] && treffer[0].symbol !== preis.symbol) {
    const heim = await chart(treffer[0].symbol);
    if (frisch(heim)) div = rendite(heim);
  }

  // 3. Handel pro Tag: Durchschnitt der letzten 60 Handelstage, an der Börse mit dem meisten Handel.
  let handel = null, liquide = preis;
  for (const c of [preis, treffer[0] && await chart(treffer[0].symbol)]) {
    if (!frisch(c) || c.umsaetze.length < 20) continue;
    const letzte = c.umsaetze.slice(-60);
    const eur = await inEuro(letzte.reduce((s, x) => s + x, 0) / letzte.length, c.waehrung);
    if (eur && (!handel || eur > handel)) { handel = eur; liquide = c; }
  }

  // Technik-Score an der Börse mit dem meisten Handel (dort sind Volumen und Kursverlauf am aussagekräftigsten).
  const welt = await chart(WELT_ETF);
  const welt3M = welt ? renditeN(welt.reihe.close, 63) : null;
  let technik = technikScore(liquide.reihe, welt3M);
  // Zu kurzer Kursverlauf? Dann die anderen Börsen probieren.
  for (const s of symbole.slice(0, 8)) {
    if (technik) break;
    const c = await chart(s);
    if (frisch(c)) technik = technikScore(c.reihe, welt3M);
  }

  // 4. Kennzahlen von FMP, nur für US-Aktien (Yahoo-Kürzel ohne Punkt = US-Börse).
  let kz = {};
  const us = treffer.find(q => !q.symbol.includes(".") && /^(NYQ|NMS|NGM|NCM|ASE|PCX|BTS)$/.test(q.exchange || ""));
  if (FMP_KEY && w.art === "A" && us) {
    try { kz = await kennzahlenFmp(us.symbol); } catch (e) { console.log(`  FMP ${w.name}: ${e.message}`); }
  }

  return {
    technik,
    kennzahlen: { ...kz, handelMioProTag: handel ? Math.round(handel / 1e5) / 10 : null },
    kurs: Math.round(kursEur * (kursEur < 10 ? 1000 : 100)) / (kursEur < 10 ? 1000 : 100),
    datum: new Date(preis.zeit).toISOString().slice(0, 10),
    symbol: preis.symbol,
    boerse: preis.boerse,
    originalWaehrung: preis.waehrung,
    dividendeEcht: div > 0 ? div : null,
  };
}

// Schilder vergeben: „ari“ kommt von Hand aus werte.json. „wachs“ nach REGELN, wenn Kennzahlen da sind,
// sonst (ETFs, europäische Aktien) von Hand. „div“ und „moat“ nach REGELN.
function mitSorten(x) {
  const k = x.kennzahlen || {};
  const hatWachstum = typeof k.umsatzWachstum === "number";
  const hand = x.sorten.filter(s => s === "ari" || (s === "wachs" && !hatWachstum));
  const div = x.dividendeEcht ?? x.dividende ?? 0;
  const s = new Set(hand);
  if (div >= REGELN.dividendeAb) s.add("div");
  if (hatWachstum && k.umsatzWachstum >= REGELN.umsatzWachstumAb) s.add("wachs");
  if ((k.marge ?? -Infinity) >= REGELN.burggrabenMargeAb && (k.eigenkapitalRendite ?? -Infinity) >= REGELN.burggrabenRenditeAb) s.add("moat");
  return { ...x, sorten: ["div", "ari", "wachs", "moat"].filter(z => s.has(z)) };
}

async function alteDaten() {
  try {
    const t = await readFile(DATEN, "utf8");
    return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
  } catch { return { werte: [] }; }
}

const werte = JSON.parse(await readFile(WERTE, "utf8"));
const alt = new Map((await alteDaten()).werte.map(w => [w.isin, w]));
let ok = 0;
const fehler = [];
const neu = [];

for (const w of werte) {
  const vorher = alt.get(w.isin) || {};
  const basis = { ...w, kurs: vorher.kurs ?? null, datum: vorher.datum ?? null, symbol: vorher.symbol ?? null, boerse: vorher.boerse ?? null, dividendeEcht: vorher.dividendeEcht ?? null, kennzahlen: vorher.kennzahlen ?? null, technik: vorher.technik ?? null };
  if (OFFLINE) { neu.push(mitSorten(basis)); continue; }
  try {
    const k = await holeWert(w);
    if (!("kgv" in k.kennzahlen) && basis.kennzahlen) k.kennzahlen = { ...basis.kennzahlen, handelMioProTag: k.kennzahlen.handelMioProTag }; // Kennzahlen von gestern behalten
    neu.push(mitSorten({ ...w, ...k }));
    ok++;
    const z = k.kennzahlen || {};
    console.log(`✓ ${w.name.padEnd(40)} ${String(k.kurs).padStart(9)} €  ${k.symbol} (${k.boerse}, ${k.originalWaehrung})  Technik ${k.technik?.punkte ?? "-"} ${k.technik ? JSON.stringify(k.technik.teile).replace(/"/g, "") + ` RSI ${k.technik.rsi14} ATR ${k.technik.atrProzent} % RS ${k.technik.relStaerke3M}` : ""}  Div ${k.dividendeEcht ?? "-"} %  Handel ${z.handelMioProTag ?? "-"} Mio €/Tag${"kgv" in z ? `  KGV ${z.kgv ?? "-"}  Mrd ${z.marktwertMrd ?? "-"}  Umsatz ${z.umsatzWachstum ?? "-"} %  Gewinn ${z.gewinnWachstum ?? "-"} %  Aussch. ${z.ausschuettung ?? "-"} %  Marge ${z.marge ?? "-"} %  EKR ${z.eigenkapitalRendite ?? "-"} %  Schulden/EK ${z.verschuldung ?? "-"}` : ""}`);
  } catch (e) {
    neu.push(mitSorten(basis));
    fehler.push(`${w.name} (${w.isin}): ${e.message}`);
    console.log(`✗ ${w.name.padEnd(40)} ${e.message}`);
  }
}

const stand = OFFLINE ? (await alteDaten()).stand ?? null : (ok ? new Date().toISOString() : (await alteDaten()).stand ?? null);
const daten = { stand, quelle: "Yahoo Finance", regeln: REGELN, werte: neu };
await writeFile(DATEN, `// Automatisch erzeugt von scripts/kurse-holen.mjs. Bitte nicht von Hand ändern,\n// sondern data/werte.json bearbeiten.\n${PRAEFIX}${JSON.stringify(daten, null, 1)};\n`);

console.log(`\n${ok} von ${werte.length} Kursen geholt.`);
if (fehler.length) console.log("Nicht geklappt:\n- " + fehler.join("\n- "));
if (process.env.GITHUB_STEP_SUMMARY) {
  await writeFile(process.env.GITHUB_STEP_SUMMARY, `### Sparfuchs Kurse\n${ok} von ${werte.length} Kursen geholt.\n${fehler.map(f => `- ${f}`).join("\n")}\n`, { flag: "a" });
}
// Wenn weniger als die Hälfte klappt, stimmt etwas Grundsätzliches nicht: Fehler melden, nichts speichern.
if (!OFFLINE && ok < werte.length / 2) process.exit(1);
