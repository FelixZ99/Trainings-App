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

// Dauer zum Vorlesen: 90 → "1 Minute 30 Sekunden"
export function speakDur(s) {
  const m = Math.floor(s / 60), sec = s % 60;
  const parts = [];
  if (m) parts.push(m === 1 ? '1 Minute' : `${m} Minuten`);
  if (sec) parts.push(`${sec} Sekunden`);
  return parts.join(' ') || '0 Sekunden';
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
// Natürlich klingende Stimmen zuerst (Premium/Erweitert muss man am iPhone einmal laden).
const GOOD = /premium|enhanced|erweitert|neural|natural/i;
const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|grandma|grandpa|oma|opa|eddy|flo|reed|rocko|sandy|shelley/i;

export class Speaker {
  constructor() {
    this.voice = null;
    this.preferredURI = null;
    this.enabled = 'speechSynthesis' in window;
    if (this.enabled) {
      this.choose();
      speechSynthesis.addEventListener?.('voiceschanged', () => this.choose());
    }
  }
  // Alle deutschen Stimmen, die besten zuerst
  germanVoices() {
    if (!this.enabled) return [];
    const score = v => (GOOD.test(v.name) ? 0 : 10) + (v.lang === 'de-DE' ? 0 : 1) + (NOVELTY.test(v.name) ? 50 : 0);
    const seen = new Set();
    return speechSynthesis.getVoices().filter(v => v.lang?.toLowerCase().startsWith('de'))
      .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name))
      .filter(v => { const k = `${v.name}|${v.lang}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  choose() {
    const voices = this.germanVoices();
    this.voice = voices.find(v => v.voiceURI === this.preferredURI) || voices[0] || null;
  }
  setPreferred(uri) { this.preferredURI = uri || null; this.choose(); }
  // Wie sich die Ansagen gegenüber Musik und Stumm-Modus verhalten (Safari „Audio Session“).
  // transient = Musik leiser · transient-solo = Musik kurz anhalten · playback = auch bei Stumm · auto = Standard
  static get audioSessionSupported() { return 'audioSession' in navigator; }
  setAudioMode(mode) { this.audioMode = mode || 'transient'; this.applyAudioMode(); }
  applyAudioMode() {
    try { if (navigator.audioSession && navigator.audioSession.type !== this.audioMode) navigator.audioSession.type = this.audioMode; } catch { /* nicht unterstützt */ }
  }
  // Gemessene Werte: Anlaufzeit der Stimme und Sprechdauer je Text (werden auf dem Gerät gespeichert)
  loadStats() {
    if (this.stats) return;
    try { this.stats = JSON.parse(localStorage.getItem('speechStats')) || null; } catch { this.stats = null; }
    if (!this.stats || typeof this.stats.latency !== 'number') this.stats = { latency: 300, dur: {} };
  }
  saveStats() { try { localStorage.setItem('speechStats', JSON.stringify(this.stats)); } catch { /* egal */ } }
  // Erwartete Anlaufzeit in ms (Zeit von speak() bis der Ton beginnt)
  get latency() { this.loadStats(); return this.stats.latency; }
  // Erwartete Sprechdauer eines Textes in ms
  estimate(text) {
    this.loadStats();
    return this.stats.dur[text] ?? Math.max(350, text.length * 70);
  }
  say(text, { interrupt = true } = {}) {
    if (!this.enabled) return;
    this.loadStats();
    if (interrupt) speechSynthesis.cancel();
    const idle = !speechSynthesis.speaking && !speechSynthesis.pending;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = this.voice?.lang || 'de-DE';
    if (this.voice) u.voice = this.voice;
    u.rate = 1.0;
    const t0 = performance.now();
    let started = 0;
    u.onstart = () => {
      started = performance.now();
      const lat = started - t0;
      if (idle && !interrupt && lat >= 0 && lat < 2000) this.stats.latency = Math.round(0.7 * this.stats.latency + 0.3 * lat);
    };
    u.onend = () => {
      if (!started) return;
      const d = performance.now() - started;
      if (d > 50 && d < 10000) {
        const old = this.stats.dur[text];
        this.stats.dur[text] = Math.round(old ? 0.6 * old + 0.4 * d : d);
        this.saveStats();
      }
    };
    this.applyAudioMode();
    speechSynthesis.speak(u);
  }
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
