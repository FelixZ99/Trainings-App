# Training – persönliche Trainings-App

Web-App (PWA) für das iPhone: Wochenplan, Krafttraining protokollieren, Backup.
Läuft ohne Build-Schritt direkt über GitHub Pages. Alle Daten bleiben lokal auf dem Gerät (IndexedDB).

- Anforderungen und geplante Etappen: [ANFORDERUNGEN.md](ANFORDERUNGEN.md)
- Dateien: `index.html`, `css/app.css`, `js/app.js` (Oberfläche), `js/db.js` (Datenbank), `js/seed.js` (Startplan, Übungen, Intervall-Stufen), `js/run-engine.js` (GPS, Sprachansagen, Intervall-Phasen), `sw.js` (Offline), `manifest.webmanifest`

## Nach Änderungen an der App
In `sw.js` die Versionsnummer in `const CACHE = 'training-vX';` hochzählen und in `js/app.js` `APP_VERSION`.
Die App lädt ihre Dateien bei jedem Start frisch (offline aus dem Speicher) und lädt sich nach einem Update einmal selbst neu.

## Ansagen
Die Sprachansagen liegen als Audio-Dateien in `audio/` (erzeugt mit Piper TTS, Stimme „Thorsten“, Lizenz CC0).
`audio/clips.json` enthält die Länge jeder Datei in Millisekunden für das zeitgenaue Timing.
