# Anforderungen – Trainings-App

## Technik
- Reine Web-App (HTML, CSS, JavaScript), ohne Build-Schritt, damit sie direkt über GitHub Pages läuft
- PWA: manifest + Service Worker, damit sie über „Zum Home-Bildschirm“ im Vollbild startet
- Zielgerät iPhone 17 (402 × 874 pt), nur Hochformat, Safe Areas (Dynamic Island, Home-Indikator), Tippflächen mind. 44 pt, Hell- und Dunkelmodus (später geändert: immer helles Design)
- Oberfläche auf Deutsch, schlicht, nicht überladen
- Daten lokal im Browser (IndexedDB). Im Datenmodell für Läufe/Intervalle schon ein Feld für Herzfrequenz vorsehen (vorerst leer)
- Am Ende auf main committen und erklären, wie GitHub Pages eingeschaltet und die App aufs iPhone geholt wird

## Etappe 1 (umgesetzt)
1. Wochenplan (wiederholt sich jede Woche), Wochen- und Tagesansicht, Status geplant/erledigt/verpasst, Einheiten verschiebbar. Doppeltage zeigen zwei Blöcke, einzeln abhakbar:
   Mo Upper Body | Di Easy Run + Legs easy | Mi Upper Body | Do Intervalle, danach Legs hard | Fr Upper Body | Sa Ruhetag | So Long Run
2. Krafttraining, rein manuell: pro Satz Wiederholungen + Gewicht in kg (pro Hantel, Feld optional = Körpergewicht). Gewicht pro Satz einzeln. Letzte Werte vorausgefüllt. Kein Timer, keine Grafik.
   - Upper Body (Startwerte Wdh × kg): DB Press 12×9, 12×10, 12×11,5 | DB Pull 12×10, 12×11,5, 12×12,5 | Supersatz Lateral Raise + Reverse Butterfly je 3 Sätze 12/10/10 × 4 kg | Front Raise 3 × 12×4
   - Legs easy: Squats, Side Leg Raises
   - Legs hard: Squats, Side Leg Raises, Split Squats (2 Hanteln, Gewicht pro Hantel)
   - Übungen sollen sich später bearbeiten lassen.
3. Backup: Export aller Daten als Datei und Import
4. **Trainings umbenennen** (Erweiterung): Jedes Krafttraining (z. B. „Upper Body“, „Legs easy“) lässt sich über ein Stift-Symbol neben dem Namen frei umbenennen. Der neue Name gilt überall: Wochenplan, Tagesansicht, Verlauf.
5. **Übungen im Training entfernen und hinzufügen** (Erweiterung):
   - In der Ansicht eines Trainings kann eine ganze Übung über ein Papierkorb-Symbol entfernt werden.
   - Über „Übung hinzufügen“ lässt sich eine Übung anlegen: Name eingeben, Anzahl Sätze wählen, dann wie gewohnt Wiederholungen und Gewicht eintragen.
   - Bei jeder dieser Änderungen fragt die App: „Nur heute“ (gilt nur für diese Einheit, Vorlage bleibt) oder „Dauerhaft für dieses Training“ (Vorlage wird geändert, gilt ab dann an allen Tagen mit diesem Training).
   - Bereits gespeicherte, vergangene Einheiten bleiben unverändert.

## Etappen 2 + 3 (umgesetzt, zusammen gebaut)
2. **Laufen:** GPS-Aufzeichnung (Distanz, Zeit, Pace), Display bleibt an (Wake Lock), RPE 1–10 nach jeder Einheit
3. **Intervall-Trainer:** Regler für Belastung 15 s–5 min, Pause 30 s–5 min (15-s-Schritte), Wiederholungen 1–12, Ein-/Auslaufen 0–20 min, Gesamtdauer anzeigen. Sprachansagen über Kopfhörer (Phasenwechsel, „noch 30 Sekunden“, „letztes Intervall“). Stufen: 6–8×1/2 min, 6×2/2 min, 4×4/3 min. Nach 3 Einheiten auf einer Stufe mit RPE ≤ 7 Pop-up „Steigern?“ Ja/Noch nicht; RPE 9–10 setzt den Zähler zurück
   - Umsetzung der Stufen: Stufe 1 = 6 × 1/2 min, Stufe 2 = 8 × 1/2 min, Stufe 3 = 6 × 2/2 min, Stufe 4 = 4 × 4/3 min (Belastung/Pause). Nur Einheiten mit genau den Stufen-Werten zählen für die Steigerung. RPE 8 zählt weder hoch noch setzt zurück.
   - Ansagen mit deutscher Stimme (ohne Signalton), Stimme in „Mehr“ wählbar (Premium/Erweitert bevorzugt)
   - Countdown am Phasenende: „Intervallstart in 5, 4, 3, 2, 1, los“, „Pause in 5 … 1, stopp“, im letzten Intervall „Fertig in 5 … 1, stopp“
   - Zu Beginn von Belastung und Pause keine weitere Ansage (nur „Letztes Intervall“ beim letzten)

## Spätere Etappe (noch nicht gebaut)
4. **Auswertung** (nur Laufen + Gesamt): Pace lockerer Läufe über Zeit, Bestzeiten 1/5/10 km, Pace pro Intervall, Wochenumfang, Plan-Erfüllung in %, Belastung (Dauer × RPE)
