// Bausteine fürs Laufen: GPS, Sprachansagen, Display-an, Intervall-Phasen, Formatierung.

// ---------------------------------------------------------------- Formatierung
export function fmtDur(totalS) {
  const s = Math.max(0, Math.round(totalS));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

// Sekunden pro km → "5:29"
export function fmtPace(secPerKm) {
  if (!secPerKm || !Number.isFinite(secPerKm) || secPerKm > 3600) return '–:––';
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function paceOf(distanceM, durationS) {
  return distanceM > 20 && durationS > 0 ? durationS / (distanceM / 1000) : null;
}

export function fmtKm(m) {
  return ((m || 0) / 1000).toFixed(2).replace('.', ',');
}

// Dauer für Anzeige an Reglern: 90 → "1:30 min", 45 → "45 s"
export function fmtSlider(s) {
  if (s < 60) return `${s} s`;
  return s % 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min` : `${s / 60} min`;
}


// ---------------------------------------------------------------- Intervall-Phasen
// config: { warmupS, workS, restS, reps, cooldownS }
export function buildPhases(c) {
  const p = [];
  if (c.warmupS > 0) p.push({ type: 'warmup', label: 'Einlaufen', dur: c.warmupS });
  for (let i = 1; i <= c.reps; i++) {
    p.push({ type: 'work', label: `Belastung ${i}/${c.reps}`, dur: c.workS, rep: i });
    if (i < c.reps && c.restS > 0) p.push({ type: 'rest', label: `Pause ${i}/${c.reps - 1}`, dur: c.restS, rep: i });
  }
  if (c.cooldownS > 0) p.push({ type: 'cooldown', label: 'Auslaufen', dur: c.cooldownS });
  return p;
}

export function totalDuration(c) {
  return buildPhases(c).reduce((a, p) => a + p.dur, 0);
}

// ---------------------------------------------------------------- Entfernung
export function haversine(a, b) {
  const R = 6371000, toRad = x => x * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// ---------------------------------------------------------------- GPS
// Liefert gefilterte Positionen. onPoint(point, accepted) wird bei jedem Fix aufgerufen.
export class Gps {
  constructor() { this.watchId = null; this.accuracy = null; this.error = null; this.lastFixAt = 0; this.listeners = new Set(); }
  get active() { return this.watchId !== null; }
  start() {
    if (this.watchId !== null) return;
    if (!('geolocation' in navigator)) { this.error = 'Dieses Gerät bietet kein GPS an.'; return; }
    this.error = null;
    this.watchId = navigator.geolocation.watchPosition(
      pos => {
        this.error = null;
        this.accuracy = pos.coords.accuracy;
        this.lastFixAt = Date.now();
        const pt = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy, t: Date.now() };
        this.listeners.forEach(fn => fn(pt));
      },
      err => {
        this.error = err.code === 1
          ? 'Kein Zugriff auf den Standort. Bitte in den iPhone-Einstellungen erlauben.'
          : 'GPS-Signal wird gesucht …';
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  }
  stop() {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.accuracy = null;
  }
  // Text für die Statuszeile
  status() {
    if (this.error) return { ok: false, text: this.error };
    if (!this.accuracy || Date.now() - this.lastFixAt > 15000) return { ok: false, text: 'GPS wird gesucht …' };
    const a = Math.round(this.accuracy);
    if (a <= 15) return { ok: true, text: `GPS gut (± ${a} m)` };
    if (a <= 30) return { ok: true, text: `GPS mittel (± ${a} m)` };
    return { ok: false, text: `GPS schwach (± ${a} m)` };
  }
}

// ---------------------------------------------------------------- Sprachansagen
// ---------------------------------------------------------------- Ansagen (Audio-Dateien)
// Die Ansagen liegen als kurze Aufnahmen im Ordner audio/ (Stimme „Thorsten“, frei nutzbar).
// Audio-Dateien statt iPhone-Sprachausgabe, weil nur für sie die Einstellung
// „Bei Musik / Stumm-Modus“ (Safari Audio Session) greift.
const GAP_MS = 60; // kurze Pause zwischen zusammengesetzten Teilen

export class Announcer {
  constructor(base = 'audio/') {
    this.base = base;
    this.durations = {};
    this.queue = [];
    this.busy = false;
    this.audioMode = 'transient';
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.setAttribute('playsinline', '');
    try { this.lat = Number(localStorage.getItem('clipLatency')) || 120; } catch { this.lat = 120; }
    this.ready = fetch(base + 'clips.json').then(r => r.json()).then(d => { this.durations = d; }).catch(() => {});
    this.el.addEventListener('ended', () => this.next());
    this.el.addEventListener('error', () => this.next());
  }
  static get audioSessionSupported() { return 'audioSession' in navigator; }
  setAudioMode(mode) { this.audioMode = mode || 'transient'; this.applyAudioMode(); }
  applyAudioMode() {
    try { if (navigator.audioSession && navigator.audioSession.type !== this.audioMode) navigator.audioSession.type = this.audioMode; } catch { /* nicht unterstützt */ }
  }
  // Zeit von play() bis der Ton hörbar beginnt (wird laufend gemessen)
  get latency() { return this.lat; }
  // Dauer einer Ansage (eine Datei oder mehrere hintereinander) in ms
  estimate(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    return list.reduce((a, k) => a + (this.durations[k] ?? 600), 0) + GAP_MS * (list.length - 1);
  }
  say(keys, { interrupt = true } = {}) {
    const list = Array.isArray(keys) ? keys : [keys];
    if (interrupt) { this.queue = []; this.el.pause(); this.busy = false; }
    this.queue.push(...list);
    if (!this.busy) this.next(true);
  }
  stop() { this.queue = []; this.el.pause(); this.busy = false; }
  next(immediate = false) {
    const k = this.queue.shift();
    if (!k) { this.busy = false; return; }
    this.busy = true;
    const go = () => {
      this.applyAudioMode();
      this.el.src = `${this.base}${k}.m4a`;
      const t0 = performance.now();
      this.el.onplaying = () => {
        this.el.onplaying = null;
        const lat = performance.now() - t0;
        if (lat >= 0 && lat < 1500) {
          this.lat = Math.round(0.7 * this.lat + 0.3 * lat);
          try { localStorage.setItem('clipLatency', String(this.lat)); } catch { /* egal */ }
        }
      };
      const p = this.el.play();
      if (p) p.catch(() => this.next());
    };
    if (immediate) go(); else setTimeout(go, GAP_MS);
  }
}

// Dauer als Ansage-Teile: 75 s → ['m1', 'sec15']
export function durationKeys(s) {
  const m = Math.floor(s / 60), sec = s % 60;
  const keys = [];
  if (m) keys.push(`m${Math.min(m, 20)}`);
  if (sec) keys.push(`sec${sec}`);
  return keys;
}

// ---------------------------------------------------------------- Display bleibt an
export class ScreenLock {
  constructor() { this.lock = null; this.wanted = false; }
  async on() {
    this.wanted = true;
    try { if ('wakeLock' in navigator && !this.lock) { this.lock = await navigator.wakeLock.request('screen'); this.lock.addEventListener('release', () => { this.lock = null; }); } } catch { /* nicht unterstützt */ }
  }
  async off() {
    this.wanted = false;
    try { await this.lock?.release(); } catch { /* egal */ }
    this.lock = null;
  }
  // nach Rückkehr in die App erneut anfordern
  refresh() { if (this.wanted && !this.lock && document.visibilityState === 'visible') this.on(); }
}
