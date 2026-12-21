# Sparfuchs 🧦€

Aktien und ETFs für kleines Geld finden: Höchstbetrag pro Stück eingeben (z. B. 10 €) und passende Werte sehen.

## Funktionen

- Suche nach Aktien und ETFs bis zu einem Höchstbetrag pro Stück
- Filter: Dividende, Dividenden-Aristokraten, Wachstum (mögliche Tenbagger)
- ISIN pro Wert, antippen kopiert sie
- Watchlist mit Löschen (wird im Browser gespeichert)
- Hinweis „Keine Anlageberatung“

- Echte Kurse in Euro, einmal am Tag automatisch geholt

## Wie die Kurse kommen

- `data/werte.json` ist die Liste der Aktien und ETFs (Name, ISIN, Sorte, Kurztext). Hier neue Werte eintragen.
- Die GitHub Action `.github/workflows/kurse.yml` läuft Montag bis Freitag abends. Sie startet `scripts/kurse-holen.mjs`, holt die Kurse kostenlos und ohne API-Schlüssel von Yahoo Finance, rechnet sie in Euro um und speichert sie in `data/daten.js`.
- Klappt ein Wert nicht, bleibt sein letzter Kurs stehen. Findet Yahoo einen Wert falsch, kann man in `data/werte.json` ein festes Yahoo-Kürzel eintragen, z. B. `"yahoo": "VOD.L"`.
- Von Hand starten: auf GitHub unter **Actions → Kurse holen → Run workflow**.

## Starten

`index.html` im Browser öffnen (es gibt keinen Build-Schritt), oder über GitHub Pages im Internet.

---

**Keine Anlageberatung.** Sparfuchs ist eine Such- und Lernhilfe, keine Empfehlung zum Kauf.
