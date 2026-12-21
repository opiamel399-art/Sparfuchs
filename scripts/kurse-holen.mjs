// Holt einmal am Tag echte Kurse für alle Werte aus data/werte.json
// und schreibt sie nach data/daten.js (die App liest diese Datei).
//
// Quelle: Yahoo Finance (kostenlos, kein API-Schlüssel nötig).
// Zusätzlich holt es Kennzahlen (KGV, Marktwert, Wachstum, Ausschüttungsquote) und
// vergibt danach die Schilder „Dividende“ und „Wachstum“ nach festen Regeln (siehe REGELN).
// Kurse werden in Euro umgerechnet, wenn ein Wert nur in Dollar, Pfund usw. gehandelt wird.
// Fällt die Abfrage für einen Wert aus, bleibt sein letzter bekannter Kurs stehen.
//
// Aufruf:  node scripts/kurse-holen.mjs            (holt Kurse)
//          node scripts/kurse-holen.mjs --offline  (nur daten.js neu bauen, ohne Internet)

import { readFile, writeFile } from "node:fs/promises";

const WERTE = new URL("../data/werte.json", import.meta.url);
const DATEN = new URL("../data/daten.js", import.meta.url);
const PRAEFIX = "window.SPARFUCHS = ";
const OFFLINE = process.argv.includes("--offline");
const UA = { "User-Agent": "Mozilla/5.0 (compatible; Sparfuchs/1.0)", Accept: "application/json" };

// Börsen, deren Euro-Kurs wir bevorzugen (Yahoo-Kürzel der Börse), in dieser Reihenfolge.
const EURO_BOERSEN = ["GER", "MIL", "MCE", "PAR", "AMS", "HEL", "BRU", "LIS", "VIE", "FRA", "STU", "MUN", "BER", "DUS", "HAM", "EBS"];
const MAX_ALTER_TAGE = 10; // ältere Kurse gelten als veraltet

// Feste Regeln für die Schilder. Aristokraten und Wachstums-ETFs bleiben von Hand in data/werte.json.
export const REGELN = {
  dividendeAb: 3,        // „Dividende“: Dividendenrendite der letzten 12 Monate mindestens 3 %
  umsatzWachstumAb: 15,  // „Wachstum“ (nur Aktien): Umsatz mindestens 15 % über dem Vorjahresquartal
  // „Burggraben-Hinweis“ (nur Aktien): dauerhaft hohe Margen und Kapitalrendite deuten auf einen Vorsprung hin.
  // Das ist nur eine Annäherung, kein echter Beweis für einen Burggraben.
  burggrabenMargeAb: 20, // operative Marge mindestens 20 %
  burggrabenRenditeAb: 15, // Eigenkapitalrendite mindestens 15 %
};

const pause = ms => new Promise(r => setTimeout(r, ms));

// Für die Kennzahlen verlangt Yahoo ein Cookie und einen „Crumb“ (wie ein Browser).
let sitzung = null;
async function yahooSitzung() {
  if (sitzung !== null) return sitzung;
  sitzung = false;
  try {
    const r1 = await fetch("https://fc.yahoo.com/", { headers: UA, redirect: "manual" });
    const cookie = r1.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    const r2 = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", { headers: { ...UA, Cookie: cookie } });
    const crumb = (await r2.text()).trim();
    if (r2.ok && crumb && !crumb.includes("<") && crumb.length < 50) sitzung = { cookie, crumb };
    else console.log(`Kein Crumb von Yahoo (HTTP ${r2.status}), Kennzahlen fehlen heute.`);
  } catch (e) { console.log("Yahoo-Sitzung fehlgeschlagen:", e.message); }
  return sitzung;
}

async function holeJson(url, versuche = 3, extraHeader = {}) {
  for (let v = 1; v <= versuche; v++) {
    try {
      const res = await fetch(url, { headers: { ...UA, ...extraHeader } });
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

const chartCache = new Map();
async function chart(symbol) {
  if (chartCache.has(symbol)) return chartCache.get(symbol);
  const j = await holeJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d&events=div`);
  const r = j?.chart?.result?.[0];
  const m = r?.meta;
  const out = m && m.regularMarketPrice > 0 ? {
    symbol,
    kurs: m.regularMarketPrice,
    waehrung: m.currency,
    zeit: (m.regularMarketTime || 0) * 1000,
    boerse: m.fullExchangeName || m.exchangeName || "",
    dividenden: Object.values(r.events?.dividends || {}),
  } : null;
  chartCache.set(symbol, out);
  await pause(250);
  return out;
}

const roh = o => (o && typeof o.raw === "number" && isFinite(o.raw) ? o.raw : null);
const prozent = x => (x === null ? null : Math.round(x * 1000) / 10);

async function kennzahlen(symbol) {
  const s = await yahooSitzung();
  if (!s) return null;
  const j = await holeJson(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=summaryDetail,financialData,price&crumb=${encodeURIComponent(s.crumb)}`, 2, { Cookie: s.cookie });
  const r = j?.quoteSummary?.result?.[0];
  await pause(250);
  if (!r) return null;
  const sd = r.summaryDetail || {}, fd = r.financialData || {}, pr = r.price || {};
  const kgv = roh(sd.trailingPE);
  const vol = roh(sd.averageVolume), px = roh(pr.regularMarketPrice);
  const handelEur = vol && px ? await inEuro(vol * px, pr.currency) : null;
  const ekr = roh(fd.returnOnEquity);
  let marktwert = roh(pr.marketCap);
  if (marktwert) marktwert = await inEuro(marktwert, pr.currency === "GBp" ? "GBP" : pr.currency); // Marktwert steht in Pfund, nicht Pence
  return {
    kgv: kgv && kgv > 0 && kgv < 1000 ? Math.round(kgv * 10) / 10 : null,
    marktwertMrd: marktwert ? Math.round(marktwert / 1e8) / 10 : null,
    umsatzWachstum: prozent(roh(fd.revenueGrowth)),
    gewinnWachstum: prozent(roh(fd.earningsGrowth)),
    ausschuettung: prozent(roh(sd.payoutRatio)),
    marge: prozent(roh(fd.operatingMargins)),
    eigenkapitalRendite: ekr !== null && Math.abs(ekr) < 5 ? prozent(ekr) : null, // > 500 % ist meist ein Datenfehler
    handelMioProTag: handelEur ? Math.round(handelEur / 1e5) / 10 : null,
  };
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

  // 3. Kennzahlen (nur Aktien), von der Heimatbörse.
  let kz = null;
  if (w.art === "A") {
    try { kz = await kennzahlen(treffer[0]?.symbol || preis.symbol); }
    catch (e) { console.log(`  Kennzahlen ${w.name}: ${e.message}`); }
  }

  return {
    kennzahlen: kz,
    kurs: Math.round(kursEur * (kursEur < 10 ? 1000 : 100)) / (kursEur < 10 ? 1000 : 100),
    datum: new Date(preis.zeit).toISOString().slice(0, 10),
    symbol: preis.symbol,
    boerse: preis.boerse,
    originalWaehrung: preis.waehrung,
    dividendeEcht: div > 0 ? div : null,
  };
}

// Schilder vergeben: „ari“ und ETF-„wachs“ kommen von Hand aus werte.json, der Rest nach REGELN.
function mitSorten(x) {
  const hand = x.sorten.filter(s => s === "ari" || (s === "wachs" && x.art === "E"));
  const div = x.dividendeEcht ?? x.dividende ?? 0;
  const s = new Set(hand);
  if (div >= REGELN.dividendeAb) s.add("div");
  if (x.art === "A" && (x.kennzahlen?.umsatzWachstum ?? -Infinity) >= REGELN.umsatzWachstumAb) s.add("wachs");
  const k = x.kennzahlen || {};
  if (x.art === "A" && (k.marge ?? -Infinity) >= REGELN.burggrabenMargeAb && (k.eigenkapitalRendite ?? -Infinity) >= REGELN.burggrabenRenditeAb) s.add("moat");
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
  const basis = { ...w, kurs: vorher.kurs ?? null, datum: vorher.datum ?? null, symbol: vorher.symbol ?? null, boerse: vorher.boerse ?? null, dividendeEcht: vorher.dividendeEcht ?? null, kennzahlen: vorher.kennzahlen ?? null };
  if (OFFLINE) { neu.push(mitSorten(basis)); continue; }
  try {
    const k = await holeWert(w);
    if (!k.kennzahlen) k.kennzahlen = basis.kennzahlen; // gestern bekannte Kennzahlen behalten
    neu.push(mitSorten({ ...w, ...k }));
    ok++;
    const z = k.kennzahlen || {};
    console.log(`✓ ${w.name.padEnd(40)} ${String(k.kurs).padStart(9)} €  ${k.symbol} (${k.boerse}, ${k.originalWaehrung})  Div ${k.dividendeEcht ?? "-"} %  KGV ${z.kgv ?? "-"}  Mrd ${z.marktwertMrd ?? "-"}  Umsatz ${z.umsatzWachstum ?? "-"} %  Gewinn ${z.gewinnWachstum ?? "-"} %  Aussch. ${z.ausschuettung ?? "-"} %  Marge ${z.marge ?? "-"} %  EKR ${z.eigenkapitalRendite ?? "-"} %  Handel ${z.handelMioProTag ?? "-"} Mio/Tag`);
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
