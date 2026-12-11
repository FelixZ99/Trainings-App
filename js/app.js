import * as db from './db.js';
import { SEED_EXERCISES, SEED_TEMPLATES, SEED_PLAN, INTERVAL_LEVELS, DEFAULT_INTERVAL_CONFIG } from './seed.js';
import { Gps, Announcer, ScreenLock, buildPhases, totalDuration, haversine, fmtDur, fmtPace, paceOf, fmtKm, fmtSlider, durationKeys } from './run-engine.js';

const APP_VERSION = '1.9';
const BACKUP_SCHEMA = 1;

// ---------------------------------------------------------------- Hilfen
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const WD_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const STATUS_LABEL = { geplant: 'Geplant', erledigt: 'Erledigt', verpasst: 'Verpasst' };

const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const todayISO = () => iso(new Date());
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const weekdayIdx = s => (parse(s).getDay() + 6) % 7; // 0 = Montag
const mondayOf = s => addDays(s, -weekdayIdx(s));
const fmtShort = s => { const d = parse(s); return `${WD[weekdayIdx(s)]}, ${d.getDate()}.${d.getMonth() + 1}.`; };
const fmtLong = s => { const d = parse(s); return `${d.getDate()}. ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };

function isoWeek(s) {
  const d = parse(s);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const jan4 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtNum = n => (n === null || n === undefined || n === '') ? '' : String(n).replace('.', ',');
function parseNum(v) {
  const t = String(v).trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
const clone = o => JSON.parse(JSON.stringify(o));
const uid = () => Math.random().toString(36).slice(2, 10);

function fmtSets(sets) {
  if (!sets || !sets.length) return '–';
  return sets.map(st => `${st.reps ?? '–'}×${st.weight === null || st.weight === undefined ? 'KG' : fmtNum(st.weight)}`).join(', ');
}

// ---------------------------------------------------------------- Zustand
const state = {
  tab: 'week',
  weekStart: mondayOf(todayISO()),
  day: todayISO(),
  workoutId: null,
  workout: null,       // Arbeitskopie der geöffneten Einheit
  plan: SEED_PLAN,
  startDate: '0000-00-00',
  exercises: new Map(),
  templates: new Map(),
};

const view = document.getElementById('view');
const sheet = document.getElementById('sheet');
const toastEl = document.getElementById('toast');

async function seedIfNeeded() {
  if (await db.getMeta('seeded')) return;
  await db.putMany('exercises', SEED_EXERCISES);
  await db.putMany('templates', SEED_TEMPLATES);
  await db.setMeta('plan', SEED_PLAN);
  await db.setMeta('startDate', todayISO());
  await db.setMeta('seeded', true);
}

async function loadBase() {
  state.plan = await db.getMeta('plan', SEED_PLAN);
  state.startDate = await db.getMeta('startDate', '0000-00-00');
  state.exercises = new Map((await db.getAll('exercises')).map(e => [e.id, e]));
  state.templates = new Map((await db.getAll('templates')).map(t => [t.id, t]));
}

// ---------------------------------------------------------------- Plan + Einträge
function blockTitle(b) {
  if (b.kind === 'strength') return state.templates.get(b.templateId)?.name ?? b.title ?? 'Krafttraining';
  return b.title ?? 'Lauf';
}

function effectiveStatus(rec, date) {
  if (rec?.status === 'erledigt') return 'erledigt';
  if (rec?.status === 'verpasst') return 'verpasst';
  // Vergangene, nicht erledigte Einheiten gelten als verpasst – aber erst ab dem ersten Start der App
  return date < todayISO() && date >= state.startDate ? 'verpasst' : 'geplant';
}

// Alle Einheiten, die im Zeitraum [from, to] stattfinden (inkl. verschobener).
async function loadEntries(from, to) {
  const recs = new Map();
  for (const r of await db.getRange('sessions', 'date', from, to)) recs.set(r.id, r);
  for (const r of await db.getRange('sessions', 'originalDate', from, to)) recs.set(r.id, r);

  const entries = [];
  const seen = new Set();
  const push = (originalDate, block, order, rec) => {
    const date = rec?.date ?? originalDate;
    seen.add(`${originalDate}|${block.key}`);
    if (date < from || date > to) return;
    entries.push({
      id: `${originalDate}|${block.key}`, originalDate, date, block, order, rec,
      title: blockTitle(block), status: effectiveStatus(rec, date),
    });
  };

  for (let d = from; d <= to; d = addDays(d, 1)) {
    (state.plan[weekdayIdx(d)] || []).forEach((b, i) => push(d, b, i, recs.get(`${d}|${b.key}`)));
  }
  // Einheiten, die aus einer anderen Woche hierher verschoben wurden
  for (const r of recs.values()) {
    if (seen.has(r.id)) continue;
    const planned = (state.plan[weekdayIdx(r.originalDate)] || []);
    const i = planned.findIndex(b => b.key === r.blockKey);
    const block = i >= 0 ? planned[i]
      : { key: r.blockKey, kind: r.kind, templateId: r.templateId, runType: r.runType, title: r.title };
    push(r.originalDate, block, i >= 0 ? i : 9, r);
  }
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.originalDate.localeCompare(b.originalDate) || a.order - b.order);
  return entries;
}

async function loadEntry(id) {
  const [originalDate, key] = [id.slice(0, 10), id.slice(11)];
  const rec = await db.get('sessions', id);
  const planned = state.plan[weekdayIdx(originalDate)] || [];
  const i = planned.findIndex(b => b.key === key);
  const block = i >= 0 ? planned[i]
    : rec ? { key, kind: rec.kind, templateId: rec.templateId, runType: rec.runType, title: rec.title } : null;
  if (!block) return null;
  const date = rec?.date ?? originalDate;
  return { id, originalDate, date, block, order: i, rec, title: blockTitle(block), status: effectiveStatus(rec, date) };
}

function newRecord(entry) {
  const b = entry.block;
  return {
    id: entry.id,
    originalDate: entry.originalDate,
    date: entry.date,
    blockKey: b.key,
    kind: b.kind,
    templateId: b.templateId ?? null,
    runType: b.runType ?? null,
    title: entry.title,
    status: 'geplant',
    updatedAt: null,
    completedAt: null,
    strength: null,
    // Laufdaten. Herzfrequenz-Felder sind vorgesehen, bleiben vorerst leer.
    run: b.kind === 'run' ? emptyRun() : null,
  };
}

function emptyRun() {
  return {
    distanceM: null, durationS: null, rpe: null,
    avgHeartRate: null, maxHeartRate: null,
    startedAt: null, endedAt: null,
    config: null,      // Intervall-Einstellungen { warmupS, workS, restS, reps, cooldownS }
    level: null,       // Index der Intervall-Stufe oder null (eigene Einstellung)
    progressCounted: false,
    track: [],         // [Breite, Länge, Sekunden seit Start]
    intervals: [],     // { index, type, label, rep, plannedS, durationS, distanceM, avgHeartRate, maxHeartRate }
  };
}

async function saveRecord(rec) {
  rec.updatedAt = new Date().toISOString();
  await db.put('sessions', rec);
}

async function setStatus(id, status) {
  const entry = await loadEntry(id);
  if (!entry) return;
  const rec = entry.rec ?? newRecord(entry);
  rec.status = status;
  rec.completedAt = status === 'erledigt' ? (rec.completedAt ?? new Date().toISOString()) : null;
  await saveRecord(rec);
}

async function moveEntry(id, newDate) {
  const entry = await loadEntry(id);
  if (!entry || !newDate) return;
  const rec = entry.rec ?? newRecord(entry);
  rec.date = newDate;
  // Wer eine verpasste Einheit in die Zukunft schiebt, will sie neu planen
  if (rec.status === 'verpasst' && newDate >= todayISO()) rec.status = 'geplant';
  await saveRecord(rec);
}

// ---------------------------------------------------------------- Rendering
function setTabbar() {
  document.querySelectorAll('#tabbar button').forEach(b => {
    const t = b.dataset.tab;
    const active = t === state.tab || (['workout', 'runprep', 'rundetail', 'recording'].includes(state.tab) && t === 'day');
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

async function render() {
  setTabbar();
  view.classList.remove('has-footer');
  document.querySelector('.footer-bar')?.remove();
  document.body.classList.toggle('recording', state.tab === 'recording');
  if (state.tab !== 'runprep') { clearInterval(prepTimer); prepTimer = null; }
  if (state.tab !== 'runprep' && state.tab !== 'recording' && !run && gps.active) gps.stop();
  if (state.tab === 'week') await renderWeek();
  else if (state.tab === 'day') await renderDay();
  else if (state.tab === 'workout') await renderWorkout();
  else if (state.tab === 'exercises') renderExercises();
  else if (state.tab === 'data') await renderData();
  else if (state.tab === 'runprep') renderRunPrep();
  else if (state.tab === 'recording') renderRecording();
  else if (state.tab === 'rundetail') await renderRunDetail();
}

const dot = status => `<span class="dot ${status}" aria-label="${STATUS_LABEL[status]}">${status === 'erledigt' ? '✓' : status === 'verpasst' ? '✕' : ''}</span>`;

async function renderWeek() {
  const from = state.weekStart, to = addDays(from, 6);
  const entries = await loadEntries(from, to);
  const today = todayISO();
  const isCurrent = from === mondayOf(today);
  const done = entries.filter(e => e.status === 'erledigt').length;
  const f = parse(from), t = parse(to);
  const range = f.getMonth() === t.getMonth()
    ? `${f.getDate()}.–${t.getDate()}. ${MONTHS[t.getMonth()]}`
    : `${f.getDate()}. ${MONTHS[f.getMonth()].slice(0, 3)} – ${t.getDate()}. ${MONTHS[t.getMonth()].slice(0, 3)}`;

  let rows = '';
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    const list = entries.filter(e => e.date === d);
    const blocks = list.length
      ? list.map(e => `<div class="chip">${dot(e.status)}<span class="t">${esc(e.title)}</span>${e.originalDate !== e.date ? `<span class="moved">↪ von ${WD[weekdayIdx(e.originalDate)]}</span>` : ''}</div>`).join('')
      : '<div class="rest">Ruhetag</div>';
    rows += `<li><button type="button" class="dayrow${d === today ? ' is-today' : ''}" data-action="open-day" data-date="${d}">
      <div class="dname"><b>${WD[i]}</b><span>${parse(d).getDate()}.${parse(d).getMonth() + 1}.</span></div>
      <div class="blocks">${blocks}</div><span class="chev" aria-hidden="true">›</span></button></li>`;
  }

  view.innerHTML = `
    <div class="head"><h1>Woche ${isoWeek(from)}</h1>${isCurrent ? '' : '<button class="btn today" data-action="week-today">Heute</button>'}</div>
    <div class="navrow">
      <button class="btn icon" data-action="week-prev" aria-label="Vorherige Woche">‹</button>
      <div class="label">${range}</div>
      <button class="btn icon" data-action="week-next" aria-label="Nächste Woche">›</button>
    </div>
    <p class="week-summary">${done} von ${entries.length} Einheiten erledigt</p>
    <ul class="daylist">${rows}</ul>`;
}

async function renderDay() {
  const d = state.day;
  const entries = await loadEntries(d, d);
  const isToday = d === todayISO();

  const cards = entries.length ? entries.map(e => {
    const b = e.block;
    let meta;
    if (b.kind === 'strength') {
      const n = e.rec?.strength?.exercises?.length ?? state.templates.get(b.templateId)?.items.length ?? 0;
      meta = `Krafttraining · ${n} Übungen`;
    } else {
      const r = e.rec?.run;
      meta = r?.durationS ? runSummary(r) : (b.runType === 'interval' ? 'Laufen · Intervall-Trainer' : 'Laufen · GPS-Aufzeichnung');
    }
    const moved = e.originalDate !== e.date ? `<div class="meta">↪ verschoben von ${fmtShort(e.originalDate)}</div>` : '';
    let primary;
    if (b.kind === 'strength') {
      primary = `<button class="btn primary" data-action="open-workout" data-id="${e.id}">${e.status === 'erledigt' ? 'Ansehen / ändern' : 'Training starten'}</button>`;
    } else {
      primary = e.status === 'erledigt'
        ? `<button class="btn soft" data-action="open-rundetail" data-id="${e.id}">Ansehen</button>`
        : `<button class="btn primary" data-action="open-runprep" data-id="${e.id}">${b.runType === 'interval' ? 'Starten' : 'Lauf starten'}</button>`;
    }
    return `<section class="card">
      <div class="card-top"><div><h2>${esc(e.title)}</h2><div class="meta">${meta}</div>${moved}</div>
      <span class="badge ${e.status}">${STATUS_LABEL[e.status]}</span></div>
      <div class="actions">${primary}
        <button class="btn" data-action="move" data-id="${e.id}">Verschieben</button>
        <button class="btn icon" data-action="more" data-id="${e.id}" aria-label="Status ändern">⋯</button>
      </div></section>`;
  }).join('') : `<section class="card"><h2>Ruhetag</h2><div class="meta">Erholung ist Teil des Trainings.</div></section>`;

  view.innerHTML = `
    <div class="head"><h1>${isToday ? 'Heute' : WD_LONG[weekdayIdx(d)]}</h1>${isToday ? '' : '<button class="btn today" data-action="day-today">Heute</button>'}</div>
    <div class="navrow">
      <button class="btn icon" data-action="day-prev" aria-label="Vorheriger Tag">‹</button>
      <div class="label">${isToday ? WD_LONG[weekdayIdx(d)] + ', ' : ''}${fmtLong(d)}</div>
      <button class="btn icon" data-action="day-next" aria-label="Nächster Tag">›</button>
    </div>
    ${cards}`;
}

// ---------------------------------------------------------------- Krafttraining
async function openWorkout(id) {
  const entry = await loadEntry(id);
  if (!entry) return;
  const rec = entry.rec ? clone(entry.rec) : newRecord(entry);
  if (!rec.strength) {
    const tpl = state.templates.get(entry.block.templateId);
    rec.strength = {
      exercises: (tpl?.items ?? []).map(it => {
        const ex = state.exercises.get(it.exerciseId);
        if (!ex) return null;
        return {
          exerciseId: ex.id, name: ex.name, hint: ex.hint ?? '',
          supersetWithNext: !!it.supersetWithNext,
          sets: clone(ex.lastSets?.length ? ex.lastSets : ex.defaultSets),
        };
      }).filter(Boolean),
    };
  }
  state.workoutId = id;
  state.workout = { entry, rec, dirty: false };
  state.tab = 'workout';
  await render();
  window.scrollTo(0, 0);
}

function setRowHTML(ei, si, st) {
  return `<div class="setrow">
    <span class="n">${si + 1}</span>
    <label class="field"><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" enterkeyhint="next"
      aria-label="Satz ${si + 1} Wiederholungen" data-ei="${ei}" data-si="${si}" data-f="reps" value="${esc(st.reps ?? '')}"><span class="unit">Wdh</span></label>
    <label class="field"><input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="next" placeholder="KG"
      aria-label="Satz ${si + 1} Gewicht in kg pro Hantel, leer für Körpergewicht" data-ei="${ei}" data-si="${si}" data-f="weight" value="${esc(fmtNum(st.weight))}"><span class="unit">kg</span></label>
    <button class="btn icon plain danger" data-action="del-set" data-ei="${ei}" data-si="${si}" aria-label="Satz ${si + 1} löschen">×</button>
  </div>`;
}

function exerciseHTML(ex, ei) {
  return `<div class="ex">
    <div class="ex-head"><h3>${esc(ex.name)}</h3>
      <button class="btn icon plain danger" data-action="ex-remove" data-ei="${ei}" aria-label="Übung ${esc(ex.name)} entfernen">🗑</button></div>
    <div class="hint">${ex.hint ? esc(ex.hint) + ' · ' : ''}kg pro Hantel · leer = Körpergewicht (KG)</div>
    <div class="sethead"><span>Satz</span><span>Wdh</span><span>Gewicht</span><span></span></div>
    ${ex.sets.map((st, si) => setRowHTML(ei, si, st)).join('')}
    <button class="btn plain addset" data-action="add-set" data-ei="${ei}">+ Satz</button>
  </div>`;
}

async function renderWorkout() {
  const w = state.workout;
  if (!w) { state.tab = 'day'; return render(); }
  const { entry, rec } = w;
  const exs = rec.strength.exercises;
  let html = '';
  for (let i = 0; i < exs.length; i++) {
    if (exs[i].supersetWithNext && i + 1 < exs.length) {
      let j = i;
      let group = '';
      while (j < exs.length) {
        group += exerciseHTML(exs[j], j);
        if (!exs[j].supersetWithNext || j + 1 >= exs.length) break;
        j++;
      }
      html += `<div class="superset"><div class="sslabel">Supersatz</div>${group}</div>`;
      i = j;
    } else {
      html += exerciseHTML(exs[i], i);
    }
  }
  const done = rec.status === 'erledigt';
  view.innerHTML = `
    <div class="head"><button class="btn plain icon" data-action="close-workout" aria-label="Zurück">‹</button>
      <h1 class="small">${esc(blockTitle(entry.block))}</h1>
      ${entry.block.templateId ? `<button class="btn icon plain" data-action="tpl-rename" data-tpl="${entry.block.templateId}" aria-label="Training umbenennen">✎</button>` : ''}
      <span class="badge ${entry.status}">${STATUS_LABEL[effectiveStatus(rec, rec.date)]}</span></div>
    <p class="sub">${fmtShort(rec.date)} · Eingaben werden automatisch gespeichert.</p>
    ${html || '<p class="info">Dieses Training hat noch keine Übungen.</p>'}
    <button class="btn block add-ex" data-action="ex-new">+ Übung hinzufügen</button>`;
  view.classList.add('has-footer');
  const bar = document.createElement('div');
  bar.className = 'footer-bar';
  bar.innerHTML = `<button class="btn primary" data-action="finish-workout">${done ? 'Änderungen speichern' : 'Training abschließen ✓'}</button>`;
  document.body.appendChild(bar);
}

let saveTimer = null;
function scheduleWorkoutSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveWorkoutDraft(), 400);
}
async function saveWorkoutDraft() {
  clearTimeout(saveTimer);
  const w = state.workout;
  if (!w || !w.dirty) return;
  w.dirty = false;
  await saveRecord(clone(w.rec));
}

async function finishWorkout() {
  const w = state.workout;
  if (!w) return;
  const rec = w.rec;
  // leere Sätze (ohne Wiederholungen) entfernen
  rec.strength.exercises.forEach(ex => { ex.sets = ex.sets.filter(s => s.reps !== null && s.reps !== ''); });
  rec.status = 'erledigt';
  rec.completedAt = rec.completedAt ?? new Date().toISOString();
  await saveRecord(clone(rec));

  // Letzte Werte merken (nur wenn dies die neueste Einheit ist)
  const changed = [];
  for (const ex of rec.strength.exercises) {
    const base = state.exercises.get(ex.exerciseId);
    if (!base || !ex.sets.length) continue;
    if (base.lastDate && base.lastDate > rec.date) continue;
    base.lastSets = clone(ex.sets);
    base.lastDate = rec.date;
    changed.push(base);
  }
  if (changed.length) await db.putMany('exercises', changed);

  state.workout = null;
  state.workoutId = null;
  state.tab = 'day';
  state.day = rec.date;
  toast('Training gespeichert ✓');
  await render();
}

// ---------------------------------------------------------------- Training anpassen
// Umbenennen: der Name steht nur in der Vorlage, Woche/Tag/Verlauf lesen ihn von dort.
function openRenameTemplate(tplId) {
  const t = state.templates.get(tplId);
  if (!t) return;
  openSheet(`<form class="sheet-inner">
    <h2>Training umbenennen</h2>
    <p class="sub">Der neue Name gilt überall: Wochenplan, Tagesansicht und Verlauf.</p>
    <label class="lbl" for="tpl-name">Name</label>
    <input id="tpl-name" class="text-input" value="${esc(t.name)}" autocomplete="off" maxlength="40" required>
    <div class="actions">
      <button type="button" class="btn" data-action="sheet-close">Abbrechen</button>
      <button type="submit" class="btn primary">Speichern</button>
    </div></form>`, {
    submit: async () => {
      const name = sheet.querySelector('#tpl-name').value.trim();
      if (!name) { toast('Bitte einen Namen eingeben'); return; }
      t.name = name;
      await db.put('templates', t);
      closeSheet(); toast('Umbenannt');
      if (state.tab === 'workout') keepScroll(renderWorkout); else await render();
    },
  });
}

// Frage „Nur heute“ / „Dauerhaft“. onPick(permanent) wird mit true/false aufgerufen.
function scopeButtonsHTML(tplName) {
  return `<button type="button" class="btn primary block" data-action="scope-today" style="margin-top:12px">Nur heute</button>
    <button type="button" class="btn block" data-action="scope-forever" style="margin-top:8px">Dauerhaft für „${esc(tplName)}“</button>
    <p class="info">Nur heute: gilt nur für diese Einheit. Dauerhaft: ab jetzt an allen Tagen mit diesem Training. Bereits gespeicherte Einheiten bleiben, wie sie sind.</p>
    <button type="button" class="btn plain block" data-action="sheet-close">Abbrechen</button>`;
}

function openRemoveExercise(ei) {
  const w = state.workout;
  const ex = w.rec.strength.exercises[ei];
  const tpl = state.templates.get(w.entry.block.templateId);
  const apply = async permanent => {
    const list = w.rec.strength.exercises;
    const removed = list.splice(ei, 1)[0];
    if (ei > 0 && list[ei - 1].supersetWithNext && !removed.supersetWithNext) list[ei - 1].supersetWithNext = false;
    w.dirty = true;
    await saveWorkoutDraft();
    if (permanent && tpl) {
      const ti = tpl.items.findIndex(it => it.exerciseId === removed.exerciseId);
      if (ti >= 0) {
        const r = tpl.items.splice(ti, 1)[0];
        if (ti > 0 && tpl.items[ti - 1].supersetWithNext && !r.supersetWithNext) tpl.items[ti - 1].supersetWithNext = false;
        await db.put('templates', tpl);
      }
    }
    closeSheet();
    toast(permanent ? `„${removed.name}“ dauerhaft entfernt` : `„${removed.name}“ für heute entfernt`);
    keepScroll(renderWorkout);
  };
  openSheet(`<div class="sheet-inner">
    <h2>„${esc(ex.name)}“ entfernen?</h2>
    <p class="sub">Die Übung wird mit allen Sätzen aus dem Training genommen.</p>
    ${tpl ? scopeButtonsHTML(tpl.name) : `<button type="button" class="btn primary block" data-action="scope-today">Entfernen</button>
      <button type="button" class="btn plain block" data-action="sheet-close">Abbrechen</button>`}
  </div>`, {
    'scope-today': () => apply(false),
    'scope-forever': () => apply(true),
  });
}

function openNewExercise() {
  const w = state.workout;
  const tpl = state.templates.get(w.entry.block.templateId);
  const known = [...state.exercises.values()].map(e => e.name).sort((a, b) => a.localeCompare(b, 'de'));
  let count = 3;
  const apply = async permanent => {
    const name = sheet.querySelector('#new-ex-name').value.trim();
    if (!name) { toast('Bitte einen Namen eingeben'); sheet.querySelector('#new-ex-name').focus(); return; }
    // Gleichnamige Übung wiederverwenden (dann werden ihre letzten Werte vorgeschlagen)
    let ex = [...state.exercises.values()].find(e => e.name.toLowerCase() === name.toLowerCase());
    if (!ex) {
      ex = { id: 'ex-' + uid(), name, hint: '', lastSets: null,
        defaultSets: Array.from({ length: count }, () => ({ reps: 10, weight: null })) };
      await db.put('exercises', ex);
      state.exercises.set(ex.id, ex);
    }
    const base = ex.lastSets?.length ? ex.lastSets : null;
    const sets = Array.from({ length: count }, (_, i) =>
      base ? clone(base[Math.min(i, base.length - 1)]) : { reps: null, weight: null });
    w.rec.strength.exercises.push({ exerciseId: ex.id, name: ex.name, hint: ex.hint ?? '', supersetWithNext: false, sets });
    w.dirty = true;
    await saveWorkoutDraft();
    if (permanent && tpl) {
      tpl.items.push({ exerciseId: ex.id, supersetWithNext: false });
      await db.put('templates', tpl);
    }
    closeSheet();
    toast(permanent ? `„${ex.name}“ dauerhaft hinzugefügt` : `„${ex.name}“ für heute hinzugefügt`);
    await keepScroll(renderWorkout);
    window.scrollTo(0, document.body.scrollHeight);
  };
  openSheet(`<form class="sheet-inner" onsubmit="return false">
    <h2>Übung hinzufügen</h2>
    <label class="lbl" for="new-ex-name">Name der Übung</label>
    <input id="new-ex-name" class="text-input" list="ex-names" autocomplete="off" maxlength="40" placeholder="z. B. Bizeps-Curls">
    <datalist id="ex-names">${known.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <label class="lbl">Anzahl Sätze</label>
    <div class="stepper">
      <button type="button" class="btn icon" data-action="cnt-minus" aria-label="Ein Satz weniger">−</button>
      <b id="cnt">${count}</b>
      <button type="button" class="btn icon" data-action="cnt-plus" aria-label="Ein Satz mehr">+</button>
    </div>
    ${tpl ? scopeButtonsHTML(tpl.name) : `<button type="button" class="btn primary block" data-action="scope-today">Hinzufügen</button>`}
  </form>`, {
    'cnt-minus': () => { count = Math.max(1, count - 1); sheet.querySelector('#cnt').textContent = count; },
    'cnt-plus': () => { count = Math.min(10, count + 1); sheet.querySelector('#cnt').textContent = count; },
    'scope-today': () => apply(false),
    'scope-forever': () => apply(true),
  });
}

// ---------------------------------------------------------------- Übungen
function renderExercises() {
  const cards = [...state.templates.values()].map(t => {
    const rows = t.items.map((it, i) => {
      const ex = state.exercises.get(it.exerciseId);
      if (!ex) return '';
      const ss = it.supersetWithNext && i < t.items.length - 1 ? ' · <span class="ss-tag">Supersatz ↓</span>' : '';
      return `<div class="tpl-ex">
        <div class="name"><b>${esc(ex.name)}</b><span>${ex.defaultSets.length} Sätze · Start ${esc(fmtSets(ex.defaultSets))}${ss}</span></div>
        <button class="btn icon" data-action="ex-up" data-tpl="${t.id}" data-i="${i}" aria-label="${esc(ex.name)} nach oben" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn icon" data-action="ex-down" data-tpl="${t.id}" data-i="${i}" aria-label="${esc(ex.name)} nach unten" ${i === t.items.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="btn icon" data-action="ex-edit" data-tpl="${t.id}" data-i="${i}" aria-label="${esc(ex.name)} bearbeiten">✎</button>
      </div>`;
    }).join('');
    return `<section class="card"><div class="ex-head"><h2>${esc(t.name)}</h2>
      <button class="btn icon plain" data-action="tpl-rename" data-tpl="${t.id}" aria-label="${esc(t.name)} umbenennen">✎</button></div>${rows || '<p class="info">Noch keine Übungen.</p>'}
      <button class="btn plain block" data-action="ex-add" data-tpl="${t.id}">+ Übung hinzufügen</button></section>`;
  }).join('');
  view.innerHTML = `<div class="head"><h1>Übungen</h1></div>
    <p class="sub">Startwerte gelten, bis du eine Übung zum ersten Mal einträgst. Danach werden deine letzten Werte vorausgefüllt.</p>
    ${cards}`;
}

async function moveTemplateItem(tplId, i, dir) {
  const t = state.templates.get(tplId);
  const j = i + dir;
  if (!t || j < 0 || j >= t.items.length) return;
  [t.items[i], t.items[j]] = [t.items[j], t.items[i]];
  await db.put('templates', t);
  renderExercises();
}

function setsEditorHTML(sets) {
  return sets.map((st, si) => `<div class="setrow">
    <span class="n">${si + 1}</span>
    <label class="field"><input type="text" inputmode="numeric" pattern="[0-9]*" data-esi="${si}" data-f="reps" value="${esc(st.reps ?? '')}" aria-label="Satz ${si + 1} Wiederholungen"><span class="unit">Wdh</span></label>
    <label class="field"><input type="text" inputmode="decimal" placeholder="KG" data-esi="${si}" data-f="weight" value="${esc(fmtNum(st.weight))}" aria-label="Satz ${si + 1} Gewicht"><span class="unit">kg</span></label>
    <button type="button" class="btn icon plain danger" data-action="ed-del-set" data-si="${si}" aria-label="Satz ${si + 1} löschen">×</button>
  </div>`).join('');
}

function readSetsEditor() {
  const rows = [];
  sheet.querySelectorAll('input[data-esi]').forEach(inp => {
    const si = +inp.dataset.esi;
    rows[si] = rows[si] || { reps: null, weight: null };
    const n = parseNum(inp.value);
    rows[si][inp.dataset.f] = inp.dataset.f === 'reps' && n !== null ? Math.round(n) : n;
  });
  return rows.filter(Boolean);
}

function openExerciseEditor(tplId, i) {
  const t = state.templates.get(tplId);
  const it = t.items[i];
  const ex = state.exercises.get(it.exerciseId);
  const usedIn = [...state.templates.values()].filter(x => x.items.some(y => y.exerciseId === ex.id)).map(x => x.name);
  let sets = clone(ex.defaultSets);

  const draw = () => {
    openSheet(`<form class="sheet-inner" data-form="exercise">
      <h2>Übung bearbeiten</h2>
      ${usedIn.length > 1 ? `<p class="sub">Name, Hinweis und Startwerte gelten für: ${esc(usedIn.join(', '))}</p>` : ''}
      <label class="lbl" for="ed-name">Name</label>
      <input id="ed-name" class="text-input" value="${esc(ex.name)}" autocomplete="off" required>
      <label class="lbl" for="ed-hint">Hinweis (optional)</label>
      <input id="ed-hint" class="text-input" value="${esc(ex.hint ?? '')}" autocomplete="off" placeholder="z. B. pro Seite">
      <label class="lbl">Startwerte (Wdh × kg pro Hantel, leer = Körpergewicht)</label>
      <div id="ed-sets">${setsEditorHTML(sets)}</div>
      <button type="button" class="btn plain block" data-action="ed-add-set">+ Satz</button>
      ${i < t.items.length - 1 ? `<label class="check"><input type="checkbox" id="ed-ss" ${it.supersetWithNext ? 'checked' : ''}> Als Supersatz mit der nächsten Übung</label>` : ''}
      ${ex.lastSets?.length ? `<p class="info">Zuletzt eingetragen: ${esc(fmtSets(ex.lastSets))}</p>
        <button type="button" class="btn plain block" data-action="ed-forget">Letzte Werte vergessen (wieder Startwerte nutzen)</button>` : ''}
      <div class="actions">
        <button type="button" class="btn" data-action="sheet-close">Abbrechen</button>
        <button type="submit" class="btn primary">Speichern</button>
      </div>
      <button type="button" class="btn plain danger block" data-action="ed-remove" style="margin-top:8px">Aus „${esc(t.name)}“ entfernen</button>
    </form>`, {
      'ed-add-set': () => { sets = readSetsEditor(); sets.push(clone(sets[sets.length - 1] ?? { reps: 10, weight: null })); redrawSets(); },
      'ed-del-set': el => { sets = readSetsEditor(); sets.splice(+el.dataset.si, 1); redrawSets(); },
      'ed-forget': async () => {
        ex.lastSets = null; ex.lastDate = null;
        await db.put('exercises', ex);
        toast('Letzte Werte vergessen');
        closeSheet(); renderExercises();
      },
      'ed-remove': async () => {
        if (!confirm(`„${ex.name}“ aus „${t.name}“ entfernen? Bereits eingetragene Trainings bleiben erhalten.`)) return;
        t.items.splice(i, 1);
        if (i > 0 && i >= t.items.length) t.items[i - 1].supersetWithNext = false;
        await db.put('templates', t);
        closeSheet(); renderExercises();
      },
      submit: async () => {
        const name = sheet.querySelector('#ed-name').value.trim();
        if (!name) return;
        ex.name = name;
        ex.hint = sheet.querySelector('#ed-hint').value.trim();
        const s = readSetsEditor().filter(x => x.reps !== null);
        if (s.length) ex.defaultSets = s;
        const ss = sheet.querySelector('#ed-ss');
        it.supersetWithNext = ss ? ss.checked : false;
        await db.put('exercises', ex);
        await db.put('templates', t);
        closeSheet(); toast('Gespeichert'); renderExercises();
      },
    });
  };
  const redrawSets = () => { sheet.querySelector('#ed-sets').innerHTML = setsEditorHTML(sets); };
  draw();
}

function openAddExercise(tplId) {
  const t = state.templates.get(tplId);
  const others = [...state.exercises.values()].filter(e => !t.items.some(it => it.exerciseId === e.id));
  openSheet(`<form class="sheet-inner" data-form="add">
    <h2>Übung zu „${esc(t.name)}“ hinzufügen</h2>
    ${others.length ? `<label class="lbl" for="add-existing">Vorhandene Übung</label>
      <select id="add-existing" class="text-input"><option value="">– neue Übung anlegen –</option>
      ${others.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select>` : ''}
    <label class="lbl" for="add-name">Name der neuen Übung</label>
    <input id="add-name" class="text-input" autocomplete="off" placeholder="z. B. Bizeps-Curls">
    <p class="info">Startwerte: 3 × 10 Wdh. Du kannst sie danach mit ✎ anpassen.</p>
    <div class="actions">
      <button type="button" class="btn" data-action="sheet-close">Abbrechen</button>
      <button type="submit" class="btn primary">Hinzufügen</button>
    </div></form>`, {
    submit: async () => {
      const existing = sheet.querySelector('#add-existing')?.value;
      let exId = existing;
      if (!exId) {
        const name = sheet.querySelector('#add-name').value.trim();
        if (!name) { toast('Bitte einen Namen eingeben'); return; }
        const ex = { id: 'ex-' + uid(), name, hint: '', defaultSets: [{ reps: 10, weight: null }, { reps: 10, weight: null }, { reps: 10, weight: null }], lastSets: null };
        await db.put('exercises', ex);
        state.exercises.set(ex.id, ex);
        exId = ex.id;
      }
      t.items.push({ exerciseId: exId, supersetWithNext: false });
      await db.put('templates', t);
      closeSheet(); renderExercises();
    },
  });
}

// ---------------------------------------------------------------- Backup
async function renderData() {
  let persisted = null;
  try { persisted = await navigator.storage?.persisted?.(); } catch { /* egal */ }
  const n = (await db.getAll('sessions')).length;
  const last = await db.getMeta('lastExport');
  const voiceCard = `<section class="card">
      <h2>Ansagen</h2>
      <label class="lbl" for="audio-mode">Bei Musik / Stumm-Modus</label>
      <select id="audio-mode" class="text-input">${AUDIO_MODES.map(m => `<option value="${m.v}"${m.v === speaker.audioMode ? ' selected' : ''}>${m.label}</option>`).join('')}</select>
      ${Announcer.audioSessionSupported ? '' : '<div class="meta">Diese iOS-Version unterstützt die Einstellung nicht.</div>'}
      <div class="actions"><button class="btn" data-action="voice-test">▶ Probe hören</button></div>
      <div class="info"><p>Am besten mit laufender Musik testen. Wie iOS die einzelnen Varianten umsetzt, kann je nach Gerät abweichen.</p></div>
    </section>`;
  view.innerHTML = `<div class="head"><h1>Einstellungen</h1></div>
    ${voiceCard}
    <p class="sub" style="margin-top:20px">Backup: Alle Daten liegen nur auf diesem iPhone. Sichere sie regelmäßig.</p>
    <section class="card">
      <h2>Daten exportieren</h2>
      <div class="meta">${n} gespeicherte Einheiten${last ? ` · letzter Export ${fmtShort(last.slice(0, 10))}` : ''}</div>
      <div class="actions"><button class="btn primary" data-action="export">Backup-Datei erstellen</button></div>
      <div class="info"><p>Im iPhone-Menü „In Dateien sichern“ wählen, z. B. in iCloud Drive.</p></div>
    </section>
    <section class="card">
      <h2>Daten importieren</h2>
      <div class="meta">Ersetzt alle aktuellen Daten durch die Backup-Datei.</div>
      <div class="actions"><button class="btn" data-action="import">Backup-Datei wählen …</button></div>
      <input type="file" id="import-file" accept=".json,application/json" hidden>
    </section>
    <div class="info">
      <p>Speicher dauerhaft geschützt: ${persisted === true ? 'ja' : persisted === false ? 'nein (vom System verwaltet)' : 'unbekannt'}</p>
      <p>Version ${APP_VERSION}</p>
    </div>`;
}

async function doExport() {
  const now = new Date();
  const payload = { app: 'trainings-app', schema: BACKUP_SCHEMA, appVersion: APP_VERSION, exportedAt: now.toISOString(), data: await db.exportAll() };
  const name = `training-backup-${iso(now)}.json`;
  const json = JSON.stringify(payload, null, 1);
  const file = new File([json], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ files: [file] }); // ohne Titel, sonst legt iOS eine zusätzliche Text-Datei an
    } else {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
    await db.setMeta('lastExport', now.toISOString());
    toast('Backup erstellt');
    if (state.tab === 'data') renderData();
  } catch (err) {
    if (err?.name !== 'AbortError') toast('Export fehlgeschlagen');
  }
}

async function doImport(file) {
  let payload;
  try { payload = JSON.parse(await file.text()); } catch { toast('Datei konnte nicht gelesen werden'); return; }
  if (payload?.app !== 'trainings-app' || !payload.data || !Array.isArray(payload.data.sessions)) {
    toast('Das ist keine Backup-Datei dieser App'); return;
  }
  const n = payload.data.sessions.length;
  const when = payload.exportedAt ? fmtShort(payload.exportedAt.slice(0, 10)) + ' ' + payload.exportedAt.slice(0, 4) : 'unbekannt';
  if (!confirm(`Backup vom ${when} mit ${n} Einheiten importieren?\n\nAlle aktuellen Daten auf diesem Gerät werden ersetzt.`)) return;
  await db.importAll(payload.data);
  await seedIfNeeded();
  await loadBase();
  toast('Backup importiert');
  await render();
}

// ---------------------------------------------------------------- Sheet + Toast
let sheetHandlers = {};
function openSheet(html, handlers = {}) {
  sheetHandlers = handlers;
  sheet.innerHTML = html;
  if (!sheet.open) sheet.showModal();
}
function closeSheet() { if (sheet.open) sheet.close(); sheet.innerHTML = ''; sheetHandlers = {}; }

sheet.addEventListener('click', async e => {
  if (e.target === sheet) { closeSheet(); return; } // Tipp auf den Hintergrund
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  if (a === 'sheet-close') { closeSheet(); return; }
  if (sheetHandlers[a]) { e.preventDefault(); await sheetHandlers[a](el); }
});
sheet.addEventListener('submit', async e => {
  e.preventDefault();
  if (sheetHandlers.submit) await sheetHandlers.submit();
});

let toastTimer = null;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2200);
}

function openMoveSheet(entry) {
  const mon = mondayOf(entry.date);
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  openSheet(`<div class="sheet-inner">
    <h2>„${esc(entry.title)}“ verschieben</h2>
    <p class="sub">Aktuell: ${fmtShort(entry.date)}${entry.originalDate !== entry.date ? ` · ursprünglich ${fmtShort(entry.originalDate)}` : ''}</p>
    <div class="daypick">${days.map(d => `<button class="btn${d === entry.date ? ' current' : ''}" data-action="move-to" data-date="${d}">${fmtShort(d)}</button>`).join('')}</div>
    <label class="lbl" for="move-date">Anderes Datum</label>
    <input type="date" id="move-date" class="text-input" value="${entry.date}">
    <div class="actions">
      <button class="btn" data-action="sheet-close">Abbrechen</button>
      <button class="btn primary" data-action="move-custom">Verschieben</button>
    </div>
    ${entry.originalDate !== entry.date ? `<button class="btn plain block" data-action="move-to" data-date="${entry.originalDate}">Zurück auf ${fmtShort(entry.originalDate)}</button>` : ''}
  </div>`, {
    'move-to': async el => { await moveEntry(entry.id, el.dataset.date); closeSheet(); toast(`Verschoben auf ${fmtShort(el.dataset.date)}`); await render(); },
    'move-custom': async () => {
      const v = sheet.querySelector('#move-date').value;
      if (!v) return;
      await moveEntry(entry.id, v); closeSheet(); toast(`Verschoben auf ${fmtShort(v)}`); await render();
    },
  });
}

function openStatusSheet(entry) {
  const opt = (s, label) => `<button class="btn block${entry.status === s ? ' soft' : ''}" data-action="set-status" data-status="${s}" style="margin-top:8px">${label}</button>`;
  openSheet(`<div class="sheet-inner">
    <h2>${esc(entry.title)}</h2>
    <p class="sub">${fmtShort(entry.date)} · Status ändern</p>
    ${opt('erledigt', '✓ Erledigt')}
    ${opt('verpasst', '✕ Verpasst')}
    ${opt('geplant', '○ Geplant')}
    ${entry.date < todayISO() ? '<p class="info">Hinweis: Nicht erledigte Einheiten aus der Vergangenheit gelten automatisch als verpasst.</p>' : ''}
    <button class="btn plain block" data-action="sheet-close" style="margin-top:8px">Abbrechen</button>
  </div>`, {
    'set-status': async el => { await setStatus(entry.id, el.dataset.status); closeSheet(); await render(); },
  });
}

// ---------------------------------------------------------------- Ereignisse
const actions = {
  'week-prev': () => { state.weekStart = addDays(state.weekStart, -7); return render(); },
  'week-next': () => { state.weekStart = addDays(state.weekStart, 7); return render(); },
  'week-today': () => { state.weekStart = mondayOf(todayISO()); return render(); },
  'open-day': el => { state.day = el.dataset.date; state.tab = 'day'; window.scrollTo(0, 0); return render(); },
  'day-prev': () => { state.day = addDays(state.day, -1); return render(); },
  'day-next': () => { state.day = addDays(state.day, 1); return render(); },
  'day-today': () => { state.day = todayISO(); return render(); },
  'status': async el => { await setStatus(el.dataset.id, el.dataset.status); if (el.dataset.status === 'erledigt') toast('Erledigt ✓'); return render(); },
  'more': async el => { const e = await loadEntry(el.dataset.id); if (e) openStatusSheet(e); },
  'move': async el => { const e = await loadEntry(el.dataset.id); if (e) openMoveSheet(e); },
  'open-workout': el => openWorkout(el.dataset.id),
  'close-workout': async () => { await saveWorkoutDraft(); state.workout = null; state.tab = 'day'; return render(); },
  'finish-workout': () => finishWorkout(),
  'add-set': el => {
    const ex = state.workout.rec.strength.exercises[+el.dataset.ei];
    const last = ex.sets[ex.sets.length - 1];
    ex.sets.push(last ? clone(last) : { reps: 10, weight: null });
    state.workout.dirty = true; scheduleWorkoutSave();
    return keepScroll(renderWorkout);
  },
  'del-set': el => {
    const ex = state.workout.rec.strength.exercises[+el.dataset.ei];
    ex.sets.splice(+el.dataset.si, 1);
    state.workout.dirty = true; scheduleWorkoutSave();
    return keepScroll(renderWorkout);
  },
  'ex-up': el => moveTemplateItem(el.dataset.tpl, +el.dataset.i, -1),
  'ex-down': el => moveTemplateItem(el.dataset.tpl, +el.dataset.i, 1),
  'ex-edit': el => openExerciseEditor(el.dataset.tpl, +el.dataset.i),
  'ex-add': el => openAddExercise(el.dataset.tpl),
  'tpl-rename': el => openRenameTemplate(el.dataset.tpl),
  'ex-remove': el => openRemoveExercise(+el.dataset.ei),
  'ex-new': () => openNewExercise(),
  'export': () => doExport(),
  'voice-test': () => {
    // Probe mit echtem Timing: 5 … 1 im Sekundentakt, „Los!“ nach genau 5 Sekunden
    speaker.say('cd-work');
    const lat = speaker.latency, pre = speaker.estimate('cd-work') + 150;
    [5, 4, 3, 2, 1].forEach((k, i) => setTimeout(() => speaker.say(`c${k}`), pre + i * 1000 - lat));
    setTimeout(() => speaker.say(['go', 'interval', 'n1', 'of', 'n6', 'm2']), pre + 5000 - lat);
  },
  'import': () => document.getElementById('import-file')?.click(),
};

async function keepScroll(fn) {
  const y = window.scrollY;
  document.querySelector('.footer-bar')?.remove();
  await fn();
  window.scrollTo(0, y);
}

document.addEventListener('click', async e => {
  if (sheet.contains(e.target)) return;
  const tabBtn = e.target.closest('#tabbar button');
  if (tabBtn) {
    await saveWorkoutDraft();
    const t = tabBtn.dataset.tab;
    if (t === 'day' && (state.tab === 'day' || state.tab === 'workout')) state.day = todayISO();
    if (t === 'week' && state.tab === 'week') state.weekStart = mondayOf(todayISO());
    if (t === 'week' && state.tab !== 'week') state.weekStart = mondayOf(state.day);
    state.workout = null;
    state.tab = t;
    window.scrollTo(0, 0);
    await render();
    return;
  }
  const el = e.target.closest('[data-action]');
  if (el && actions[el.dataset.action]) await actions[el.dataset.action](el);
});

view.addEventListener('input', e => {
  const inp = e.target;
  if (inp.dataset.cfg) { onConfigSlider(inp); return; }
  if (!state.workout || inp.dataset.ei === undefined) return;
  const ex = state.workout.rec.strength.exercises[+inp.dataset.ei];
  const set = ex?.sets[+inp.dataset.si];
  if (!set) return;
  const n = parseNum(inp.value);
  set[inp.dataset.f] = inp.dataset.f === 'reps' && n !== null ? Math.round(n) : n;
  state.workout.dirty = true;
  scheduleWorkoutSave();
});

view.addEventListener('change', e => {
  if (e.target.id === 'audio-mode') {
    speaker.setAudioMode(e.target.value);
    db.setMeta('audioMode', e.target.value);
    return;
  }
  if (e.target.id === 'import-file' && e.target.files?.[0]) {
    doImport(e.target.files[0]);
    e.target.value = '';
  }
});

// Beim Verlassen der App sofort speichern
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { saveWorkoutDraft(); if (run) snapshotRun(); }
  else {
    screenLock.refresh();
    if (run) { tick(); scheduleCues(); }
    else if (state.tab === 'week' || state.tab === 'day') render(); // Datum kann sich geändert haben
  }
});

// ---------------------------------------------------------------- Laufen + Intervalle
const gps = new Gps();
const AUDIO_MODES = [
  { v: 'ambient', label: 'Mit Musik mischen (stumm = keine Ansage)' },
  { v: 'transient', label: 'Musik leiser, Ansage darüber' },
  { v: 'transient-solo', label: 'Musik kurz anhalten, danach weiter' },
  { v: 'playback', label: 'Auch im Stumm-Modus (Musik stoppt evtl.)' },
  { v: 'auto', label: 'Standard (wie bisher)' },
];
const speaker = new Announcer();
const screenLock = new ScreenLock();
let prepTimer = null;
let run = null;        // laufende Aufzeichnung
let tickTimer = null;
let snapTimer = null;

function runSummary(r) {
  const parts = [];
  if (r.distanceM) parts.push(`${fmtKm(r.distanceM)} km`);
  if (r.durationS) parts.push(fmtDur(r.durationS));
  const p = paceOf(r.distanceM, r.durationS);
  if (p) parts.push(`${fmtPace(p)} /km`);
  if (r.rpe) parts.push(`RPE ${r.rpe}`);
  return parts.join(' · ') || 'Keine Daten';
}

const levelText = L => `${L.reps} × ${fmtSlider(L.workS)} / ${fmtSlider(L.restS)} Pause`;
const levelIndexOf = c => INTERVAL_LEVELS.findIndex(L => L.workS === c.workS && L.restS === c.restS && L.reps === c.reps);

function levelConfig(i, base = DEFAULT_INTERVAL_CONFIG) {
  const L = INTERVAL_LEVELS[i];
  return { warmupS: base.warmupS, cooldownS: base.cooldownS, workS: L.workS, restS: L.restS, reps: L.reps };
}

async function openRunPrep(id) {
  const entry = await loadEntry(id);
  if (!entry) return;
  const interval = entry.block.runType === 'interval';
  const progress = await db.getMeta('intervalProgress', { level: 0, count: 0 });
  const last = await db.getMeta('intervalConfig', null);
  state.runPrep = { entry, interval, progress, config: interval ? levelConfig(progress.level, last ?? DEFAULT_INTERVAL_CONFIG) : null };
  state.tab = 'runprep';
  gps.start();
  await render();
  window.scrollTo(0, 0);
}

const SLIDERS = [
  { key: 'workS', label: 'Belastung', min: 15, max: 300, step: 15, fmt: fmtSlider },
  { key: 'restS', label: 'Pause', min: 30, max: 300, step: 15, fmt: fmtSlider },
  { key: 'reps', label: 'Wiederholungen', min: 1, max: 12, step: 1, fmt: v => `${v} ×` },
  { key: 'warmupS', label: 'Einlaufen', min: 0, max: 1200, step: 60, fmt: v => v ? `${v / 60} min` : 'aus' },
  { key: 'cooldownS', label: 'Auslaufen', min: 0, max: 1200, step: 60, fmt: v => v ? `${v / 60} min` : 'aus' },
];

function renderRunPrep() {
  const p = state.runPrep;
  if (!p) { state.tab = 'day'; return render(); }
  let body = '';
  if (p.interval) {
    const c = p.config;
    const cur = levelIndexOf(c);
    body = `
      <section class="card">
        <h2>Stufe</h2>
        <div class="meta">Aktuell: ${INTERVAL_LEVELS[p.progress.level].name} · ${p.progress.count} von 3 Einheiten mit RPE ≤ 7</div>
        <div class="levels">${INTERVAL_LEVELS.map((L, i) => `<button class="btn lvl${i === cur ? ' current' : ''}" data-action="pick-level" data-i="${i}">
          <b>${i + 1}</b><span>${L.reps}×${L.workS / 60}/${L.restS / 60}</span></button>`).join('')}</div>
        <p class="info" id="lvl-hint">${cur >= 0 ? `${INTERVAL_LEVELS[cur].name}: ${levelText(INTERVAL_LEVELS[cur])}` : 'Eigene Einstellung – zählt nicht für die Stufen-Steigerung.'}</p>
      </section>
      <section class="card">
        ${SLIDERS.map(sl => `<div class="slider">
          <div class="slider-top"><label for="cfg-${sl.key}">${sl.label}</label><b id="val-${sl.key}">${sl.fmt(c[sl.key])}</b></div>
          <input type="range" id="cfg-${sl.key}" data-cfg="${sl.key}" min="${sl.min}" max="${sl.max}" step="${sl.step}" value="${c[sl.key]}">
        </div>`).join('')}
        <div class="total">Gesamtdauer <b id="cfg-total">${fmtDur(totalDuration(c))} min</b></div>
      </section>`;
  }
  view.innerHTML = `
    <div class="head"><button class="btn plain icon" data-action="close-runprep" aria-label="Zurück">‹</button>
      <h1 class="small">${esc(p.entry.title)}</h1></div>
    <p class="gps-line"><span class="gps-dot" id="gps-dot"></span><span id="gps-status">GPS wird gesucht …</span></p>
    ${body}
    <div class="info"><p>Kopfhörer verbinden und die App während des Laufs geöffnet lassen – das Display bleibt an. Bei gesperrtem Bildschirm pausieren iPhone-Web-Apps GPS und Ansagen.</p></div>`;
  view.classList.add('has-footer');
  const bar = document.createElement('div');
  bar.className = 'footer-bar';
  bar.innerHTML = `<button class="btn primary" data-action="run-start">Start</button>`;
  document.body.appendChild(bar);
  updateGpsLine();
  clearInterval(prepTimer);
  prepTimer = setInterval(updateGpsLine, 1000);
}

function updateGpsLine() {
  const st = gps.status();
  const t = document.getElementById('gps-status');
  const d = document.getElementById('gps-dot');
  if (t) t.textContent = st.text;
  if (d) d.classList.toggle('ok', st.ok);
}

function onConfigSlider(inp) {
  const c = state.runPrep.config;
  const key = inp.dataset.cfg;
  c[key] = Number(inp.value);
  const sl = SLIDERS.find(x => x.key === key);
  document.getElementById(`val-${key}`).textContent = sl.fmt(c[key]);
  document.getElementById('cfg-total').textContent = `${fmtDur(totalDuration(c))} min`;
  const cur = levelIndexOf(c);
  document.querySelectorAll('.lvl').forEach((b, i) => b.classList.toggle('current', i === cur));
  document.getElementById('lvl-hint').textContent = cur >= 0
    ? `${INTERVAL_LEVELS[cur].name}: ${levelText(INTERVAL_LEVELS[cur])}`
    : 'Eigene Einstellung – zählt nicht für die Stufen-Steigerung.';
}

// ---- Aufzeichnung
const activeMs = () => run.activeMs + (run.runningSince ? Date.now() - run.runningSince : 0);

function startRun() {
  const p = state.runPrep;
  const phases = p.interval ? buildPhases(p.config) : [];
  if (p.interval && !phases.length) { toast('Bitte mindestens ein Intervall einstellen'); return; }
  run = {
    entryId: p.entry.id, title: p.entry.title, interval: p.interval, config: p.config ? { ...p.config } : null,
    phases, phaseIdx: 0, phaseStartMs: 0, phaseDist: phases.map(() => 0), phaseDurs: phases.map(() => 0),
    startedAt: Date.now(), activeMs: 0, runningSince: Date.now(),
    distanceM: 0, track: [], lastPt: null, recent: [],
  };
  if (p.interval) db.setMeta('intervalConfig', p.config);
  gps.start();
  gps.listeners.add(onGpsPoint);
  screenLock.on();
  // Die erste Ansage muss direkt nach dem Tippen kommen (iOS gibt Ton sonst nicht frei)
  // Gibt gleichzeitig den Ton für alle späteren Ansagen frei.
  const firstInfo = run.interval && phaseInfo(run.phases[0]);
  speaker.say(firstInfo || 'start');
  state.tab = 'recording';
  render();
  scheduleCues();
  tickTimer = setInterval(tick, 250);
  snapTimer = setInterval(snapshotRun, 5000);
}

function onGpsPoint(pt) {
  if (!run || !run.runningSince) return;
  if (pt.acc > 30) return; // zu ungenau
  const tS = Math.round((pt.t - run.startedAt) / 1000);
  if (!run.lastPt) { run.lastPt = pt; run.track.push([+pt.lat.toFixed(6), +pt.lon.toFixed(6), tS]); return; }
  const d = haversine(run.lastPt, pt);
  const dt = (pt.t - run.lastPt.t) / 1000;
  if (d < Math.max(3, pt.acc / 2)) return;          // GPS-Zittern ignorieren
  if (dt > 0 && d / dt > 12) { run.lastPt = pt; return; } // Sprung (> 43 km/h) ignorieren
  run.distanceM += d;
  if (run.interval && run.phaseIdx < run.phases.length) run.phaseDist[run.phaseIdx] += d;
  run.lastPt = pt;
  run.track.push([+pt.lat.toFixed(6), +pt.lon.toFixed(6), tS]);
  const now = activeMs();
  run.recent.push({ ms: now, dist: run.distanceM });
  while (run.recent.length > 2 && now - run.recent[0].ms > 30000) run.recent.shift();
}

// Ansage zu Beginn einer Phase (kurz, weil direkt nach „Los“/„Stopp“ gesprochen)
function phaseInfo(p) {
  const d = durationKeys(p.dur);
  if (p.type === 'warmup') return ['warmup', ...d];
  if (p.type === 'cooldown') return ['cooldown', ...d];
  // Belastung und Pause: keine Ansage (Countdown reicht), nur das letzte Intervall wird genannt
  if (p.type === 'work' && p.rep === run.config.reps && run.config.reps > 1) return ['last'];
  return null;
}

function announcePhase({ interrupt = true } = {}) {
  const p = run.phases[run.phaseIdx];
  const keys = p && phaseInfo(p);
  if (keys) speaker.say(keys, { interrupt });
}

// Countdown am Ende einer Phase: „Intervallstart in 5, 4, 3, 2, 1, los“ usw.
function countdownWords(i) {
  const cur = run.phases[i], next = run.phases[i + 1];
  if (next?.type === 'work') return ['cd-work', 'go'];
  if (cur.type === 'work') return cur.rep === run.config.reps ? ['cd-end', 'stop'] : ['cd-rest', 'stop'];
  return null; // z. B. Ende des Auslaufens
}

// ---- Zeitgenaue Ansagen
// Alle Ansagen einer Phase werden beim Phasenbeginn als Timer geplant:
// „Intervallstart in“ endet kurz vor der 5-Sekunden-Marke, dann 5 … 1 im Sekundentakt,
// „Los!“/„Stopp!“ genau beim Phasenwechsel. Die Anlaufzeit der Stimme wird abgezogen.
let cueTimers = [];
function clearCues() { cueTimers.forEach(clearTimeout); cueTimers = []; }

function scheduleCues() {
  clearCues();
  if (!run?.interval || !run.runningSince || run.done) return;
  const phase = run.phases[run.phaseIdx];
  if (!phase) return;
  const remaining = phase.dur * 1000 - (activeMs() - run.phaseStartMs);
  const lat = speaker.latency;
  const at = (msBeforeEnd, text) => {
    const delay = remaining - msBeforeEnd - lat;
    if (delay >= 0) cueTimers.push(setTimeout(() => { if (run && run.runningSince) speaker.say(text); }, delay));
  };
  if (phase.dur >= 60) at(30000, 's30');
  const words = countdownWords(run.phaseIdx);
  if (words && phase.dur >= 10) {
    at(5000 + speaker.estimate(words[0]) + 150, words[0]);
    for (let k = 5; k >= 1; k--) at(k * 1000, `c${k}`);
    at(0, words[1]);
  }
}

function tick() {
  if (!run || run.done) return;
  const t = activeMs();
  if (run.interval) {
    let advanced = false;
    while (run.phaseIdx < run.phases.length && t - run.phaseStartMs >= run.phases[run.phaseIdx].dur * 1000) {
      run.phaseDurs[run.phaseIdx] = run.phases[run.phaseIdx].dur;
      run.phaseStartMs += run.phases[run.phaseIdx].dur * 1000;
      run.phaseIdx++;
      advanced = true;
    }
    if (run.phaseIdx >= run.phases.length) { finishRun(true); return; }
    if (advanced) {
      announcePhase({ interrupt: false }); // nach „Los!“/„Stopp!“ anhängen
      scheduleCues();
    }
  }
  updateRecording();
}

function renderRecording() {
  if (!run) { state.tab = 'day'; return render(); }
  view.innerHTML = `
    <div class="rec" id="rec">
      <div class="rec-top"><span class="gps-line small"><span class="gps-dot" id="gps-dot"></span><span id="gps-status"></span></span></div>
      <div class="rec-title">${esc(run.title)}</div>
      ${run.interval ? `<div class="phase-name" id="r-phase"></div>` : '<div class="phase-name">Zeit</div>'}
      <div class="bigtime" id="r-big">0:00</div>
      ${run.interval ? `<div class="pbar"><div id="r-bar"></div></div><div class="next" id="r-next"></div>` : ''}
      <div class="stats">
        <div><b id="r-s1">0:00</b><small id="r-l1">${run.interval ? 'Gesamt' : 'Distanz km'}</small></div>
        <div><b id="r-s2">0,00</b><small id="r-l2">${run.interval ? 'Distanz km' : 'Ø Pace /km'}</small></div>
        <div><b id="r-s3">–:––</b><small id="r-l3">${run.interval ? 'Pace Phase' : 'Pace aktuell'}</small></div>
      </div>
      <div class="rec-actions">
        <button class="btn big" data-action="run-pause" id="r-pause">Pause</button>
        <div class="rec-row">
          ${run.interval ? '<button class="btn" data-action="run-skip">Phase überspringen</button>' : ''}
          <button class="btn danger" data-action="run-stop">Beenden</button>
        </div>
      </div>
    </div>`;
  updateRecording();
}

function updateRecording() {
  const el = id => document.getElementById(id);
  if (!run || !el('r-big')) return;
  const t = activeMs();
  updateGpsLine();
  const paused = !run.runningSince;
  el('r-pause').textContent = paused ? 'Weiter' : 'Pause';
  el('rec').classList.toggle('paused', paused);
  const recentPace = run.recent.length >= 2
    ? paceOf(run.recent.at(-1).dist - run.recent[0].dist, (run.recent.at(-1).ms - run.recent[0].ms) / 1000) : null;
  if (run.interval) {
    const p = run.phases[run.phaseIdx];
    const inPhase = t - run.phaseStartMs;
    el('rec').dataset.phase = p.type;
    el('r-phase').textContent = paused ? `${p.label} – pausiert` : p.label;
    el('r-big').textContent = fmtDur(Math.ceil((p.dur * 1000 - inPhase) / 1000));
    el('r-bar').style.width = `${Math.min(100, inPhase / (p.dur * 10))}%`;
    const nx = run.phases[run.phaseIdx + 1];
    el('r-next').textContent = nx ? `Danach: ${nx.label} · ${fmtSlider(nx.dur)}` : 'Danach: geschafft!';
    el('r-s1').textContent = fmtDur(t / 1000);
    el('r-s2').textContent = fmtKm(run.distanceM);
    el('r-s3').textContent = fmtPace(paceOf(run.phaseDist[run.phaseIdx], inPhase / 1000));
  } else {
    el('r-big').textContent = fmtDur(t / 1000);
    el('r-s1').textContent = fmtKm(run.distanceM);
    el('r-s2').textContent = fmtPace(paceOf(run.distanceM, t / 1000));
    el('r-s3').textContent = fmtPace(recentPace);
  }
}

function togglePause() {
  if (!run) return;
  if (run.runningSince) {
    run.activeMs = activeMs();
    run.runningSince = null;
    clearCues();
    speaker.say('paused');
  } else {
    run.runningSince = Date.now();
    run.lastPt = null;
    run.recent = [];
    speaker.say('resume');
    scheduleCues();
  }
  updateRecording();
}

function skipPhase() {
  if (!run?.interval) return;
  const t = activeMs();
  run.phaseDurs[run.phaseIdx] = (t - run.phaseStartMs) / 1000;
  run.phaseStartMs = t;
  run.phaseIdx++;
  clearCues();
  if (run.phaseIdx >= run.phases.length) { finishRun(true); return; }
  announcePhase();
  scheduleCues();
  updateRecording();
}

function snapshotRun() {
  if (!run || run.done) return;
  const { lastPt, recent, ...rest } = run;
  db.setMeta('activeRun', { ...rest, activeMs: activeMs(), runningSince: null, savedAt: Date.now() }).catch(() => {});
}

function stopTimers() {
  clearCues();
  clearInterval(tickTimer); clearInterval(snapTimer);
  tickTimer = snapTimer = null;
}

function buildRunResult(r, totalMs) {
  const intervals = [];
  if (r.interval) {
    const last = Math.min(r.phaseIdx, r.phases.length - 1);
    for (let i = 0; i <= last; i++) {
      const p = r.phases[i];
      const dur = i < r.phaseIdx ? r.phaseDurs[i] : (totalMs - r.phaseStartMs) / 1000;
      if (dur < 1) continue;
      intervals.push({
        index: i + 1, type: p.type, label: p.label, rep: p.rep ?? null, plannedS: p.dur,
        durationS: Math.round(dur), distanceM: Math.round(r.phaseDist[i]),
        avgHeartRate: null, maxHeartRate: null,
      });
    }
  }
  const lvl = r.interval ? levelIndexOf(r.config) : -1;
  return {
    distanceM: Math.round(r.distanceM), durationS: Math.round(totalMs / 1000),
    startedAt: new Date(r.startedAt).toISOString(), endedAt: new Date().toISOString(),
    track: r.track, config: r.config, level: lvl >= 0 ? lvl : null, intervals,
  };
}

async function finishRun(completed) {
  if (!run || run.done) return;
  run.done = true;
  stopTimers();
  const totalMs = activeMs();
  if (completed) speaker.say('done', { interrupt: false });
  gps.listeners.delete(onGpsPoint);
  gps.stop();
  screenLock.off();
  const result = buildRunResult(run, totalMs);
  const id = run.entryId;
  run = null;
  await db.del('meta', 'activeRun');
  await saveRunResult(id, result);
}

async function discardRun() {
  stopTimers();
  gps.listeners.delete(onGpsPoint);
  gps.stop();
  screenLock.off();
  speaker.stop();
  run = null;
  await db.del('meta', 'activeRun');
  state.tab = 'day';
  toast('Lauf verworfen');
  await render();
}

async function saveRunResult(id, result) {
  const entry = await loadEntry(id);
  if (!entry) return;
  const rec = entry.rec ?? newRecord(entry);
  rec.run = { ...emptyRun(), ...(rec.run || {}), ...result, rpe: null, progressCounted: false };
  rec.status = 'erledigt';
  rec.completedAt = new Date().toISOString();
  await saveRecord(rec);
  state.detailId = id;
  state.tab = 'rundetail';
  await render();
  openRpeSheet(id, true);
}

// ---- RPE + Stufen
const RPE_HINT = { 1: 'sehr leicht', 3: 'leicht', 5: 'mittel', 7: 'hart', 9: 'sehr hart', 10: 'maximal' };

function openRpeSheet(id, afterRun = false) {
  openSheet(`<div class="sheet-inner">
    <h2>Wie anstrengend war es?</h2>
    <p class="sub">RPE: 1 = sehr leicht · 10 = maximal</p>
    <div class="rpe">${Array.from({ length: 10 }, (_, i) => `<button class="btn rpe-${i + 1}" data-action="rpe" data-v="${i + 1}">${i + 1}</button>`).join('')}</div>
    <div class="rpe-legend"><span>leicht</span><span>mittel</span><span>hart</span><span>maximal</span></div>
    <button class="btn plain block" data-action="sheet-close" style="margin-top:10px">${afterRun ? 'Später eintragen' : 'Abbrechen'}</button>
  </div>`, {
    rpe: async el => {
      const v = +el.dataset.v;
      const rec = await db.get('sessions', id);
      if (!rec?.run) { closeSheet(); return; }
      rec.run.rpe = v;
      const ask = await countProgress(rec);
      await saveRecord(rec);
      closeSheet();
      await render();
      if (ask) openLevelUpSheet();
    },
  });
}

// Zählt eine Intervall-Einheit für die Stufen-Steigerung (einmal pro Einheit).
async function countProgress(rec) {
  if (rec.runType !== 'interval' || rec.run.progressCounted || rec.run.level === null || rec.run.rpe === null) return false;
  const progress = await db.getMeta('intervalProgress', { level: 0, count: 0 });
  if (rec.run.level !== progress.level) return false;
  rec.run.progressCounted = true;
  if (rec.run.rpe <= 7) progress.count++;
  else if (rec.run.rpe >= 9) progress.count = 0;
  await db.setMeta('intervalProgress', progress);
  return progress.count >= 3 && progress.level < INTERVAL_LEVELS.length - 1;
}

async function openLevelUpSheet() {
  const progress = await db.getMeta('intervalProgress', { level: 0, count: 0 });
  const cur = INTERVAL_LEVELS[progress.level], next = INTERVAL_LEVELS[progress.level + 1];
  openSheet(`<div class="sheet-inner">
    <h2>Steigern?</h2>
    <p class="sub">Du hast ${progress.count} Einheiten auf ${cur.name} mit RPE ≤ 7 geschafft.</p>
    <section class="card" style="background:var(--card-2)"><b>${next.name}</b><div class="meta">${levelText(next)}</div></section>
    <div class="actions">
      <button class="btn" data-action="lvl-no">Noch nicht</button>
      <button class="btn primary" data-action="lvl-yes">Ja, steigern</button>
    </div></div>`, {
    'lvl-yes': async () => {
      await db.setMeta('intervalProgress', { level: progress.level + 1, count: 0 });
      closeSheet(); toast(`Nächstes Mal: ${next.name}`);
    },
    'lvl-no': () => closeSheet(),
  });
}

// ---- Detailansicht
async function renderRunDetail() {
  const entry = await loadEntry(state.detailId);
  if (!entry) { state.tab = 'day'; return render(); }
  const r = entry.rec?.run;
  const has = r?.durationS;
  const pace = has ? paceOf(r.distanceM, r.durationS) : null;
  const rows = (r?.intervals || []).filter(x => x.type !== 'rest').map(x => `<tr class="${x.type}">
      <td>${x.type === 'work' ? x.rep : x.type === 'warmup' ? 'Ein' : 'Aus'}</td>
      <td>${fmtDur(x.durationS)}</td><td>${x.distanceM} m</td><td>${fmtPace(paceOf(x.distanceM, x.durationS))}</td></tr>`).join('');
  view.innerHTML = `
    <div class="head"><button class="btn plain icon" data-action="close-rundetail" aria-label="Zurück">‹</button>
      <h1 class="small">${esc(entry.title)}</h1><span class="badge ${entry.status}">${STATUS_LABEL[entry.status]}</span></div>
    <p class="sub">${fmtShort(entry.date)}${r?.startedAt ? ` · ${new Date(r.startedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : ''}</p>
    ${has ? `<div class="statgrid">
      <div><b>${fmtKm(r.distanceM)}</b><small>km</small></div>
      <div><b>${fmtDur(r.durationS)}</b><small>Zeit</small></div>
      <div><b>${fmtPace(pace)}</b><small>Ø Pace /km</small></div>
      <div><b>${r.rpe ?? '–'}</b><small>RPE</small></div>
    </div>` : '<section class="card"><h2>Keine Aufzeichnung</h2><div class="meta">Du kannst Distanz und Zeit von Hand eintragen.</div></section>'}
    ${rows ? `<section class="card"><h2>Intervalle</h2>
      <table class="itable"><thead><tr><th>#</th><th>Zeit</th><th>Distanz</th><th>Pace</th></tr></thead><tbody>${rows}</tbody></table></section>` : ''}
    <div class="actions">
      ${has ? `<button class="btn" data-action="rpe-edit" data-id="${entry.id}">${r.rpe ? 'RPE ändern' : 'RPE eintragen'}</button>` : ''}
      <button class="btn" data-action="run-edit" data-id="${entry.id}">Werte bearbeiten</button>
    </div>`;
}

function parseDuration(v) {
  const t = String(v).trim();
  if (!t) return null;
  const parts = t.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 1) return Math.round(parts[0] * 60); // nur Minuten
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

async function openRunEdit(id) {
  const entry = await loadEntry(id);
  const r = entry?.rec?.run;
  openSheet(`<form class="sheet-inner">
    <h2>Werte bearbeiten</h2>
    <label class="lbl" for="re-dist">Distanz in km</label>
    <input id="re-dist" class="text-input" inputmode="decimal" autocomplete="off" value="${r?.distanceM ? fmtKm(r.distanceM) : ''}" placeholder="z. B. 5,2">
    <label class="lbl" for="re-time">Zeit (Minuten:Sekunden oder Std:Min:Sek)</label>
    <input id="re-time" class="text-input" inputmode="numeric" autocomplete="off" value="${r?.durationS ? fmtDur(r.durationS) : ''}" placeholder="z. B. 32:15">
    <div class="actions">
      <button type="button" class="btn" data-action="sheet-close">Abbrechen</button>
      <button type="submit" class="btn primary">Speichern</button>
    </div></form>`, {
    submit: async () => {
      const km = parseNum(sheet.querySelector('#re-dist').value);
      const dur = parseDuration(sheet.querySelector('#re-time').value);
      const e2 = await loadEntry(id);
      const rec = e2.rec ?? newRecord(e2);
      rec.run = { ...emptyRun(), ...(rec.run || {}) };
      rec.run.distanceM = km === null ? null : Math.round(km * 1000);
      rec.run.durationS = dur;
      if (dur) { rec.status = 'erledigt'; rec.completedAt = rec.completedAt ?? new Date().toISOString(); }
      await saveRecord(rec);
      closeSheet(); toast('Gespeichert'); await render();
    },
  });
}

// ---- Unterbrochener Lauf (App wurde während der Aufzeichnung geschlossen)
async function checkInterruptedRun() {
  const snap = await db.getMeta('activeRun');
  if (!snap) return;
  const r = { ...snap };
  openSheet(`<div class="sheet-inner">
    <h2>Unterbrochener Lauf</h2>
    <p class="sub">${esc(r.title)} vom ${fmtShort(iso(new Date(r.startedAt)))} · ${fmtKm(r.distanceM)} km · ${fmtDur(r.activeMs / 1000)}</p>
    <p class="info">Die App wurde während der Aufzeichnung geschlossen. Bisherige Daten speichern?</p>
    <div class="actions">
      <button class="btn" data-action="ir-drop">Verwerfen</button>
      <button class="btn primary" data-action="ir-save">Speichern</button>
    </div></div>`, {
    'ir-save': async () => {
      closeSheet();
      await db.del('meta', 'activeRun');
      await saveRunResult(r.entryId, buildRunResult(r, r.activeMs));
    },
    'ir-drop': async () => { await db.del('meta', 'activeRun'); closeSheet(); toast('Verworfen'); },
  });
}

Object.assign(actions, {
  'open-runprep': el => openRunPrep(el.dataset.id),
  'close-runprep': () => { state.runPrep = null; state.tab = 'day'; return render(); },
  'pick-level': el => { state.runPrep.config = levelConfig(+el.dataset.i, state.runPrep.config); return render(); },
  'run-start': () => startRun(),
  'run-pause': () => togglePause(),
  'run-skip': () => skipPhase(),
  'run-stop': () => {
    openSheet(`<div class="sheet-inner">
      <h2>Lauf beenden?</h2>
      <p class="sub">${fmtKm(run.distanceM)} km · ${fmtDur(activeMs() / 1000)}</p>
      <button class="btn primary block" data-action="stop-save" style="margin-top:8px">Beenden und speichern</button>
      <button class="btn block" data-action="sheet-close" style="margin-top:8px">Weiterlaufen</button>
      <button class="btn plain danger block" data-action="stop-drop" style="margin-top:8px">Verwerfen</button>
    </div>`, {
      'stop-save': async () => { closeSheet(); await finishRun(false); },
      'stop-drop': async () => { if (confirm('Aufzeichnung wirklich verwerfen?')) { closeSheet(); await discardRun(); } },
    });
  },
  'open-rundetail': el => { state.detailId = el.dataset.id; state.tab = 'rundetail'; window.scrollTo(0, 0); return render(); },
  'close-rundetail': () => { state.tab = 'day'; return render(); },
  'rpe-edit': el => openRpeSheet(el.dataset.id),
  'run-edit': el => openRunEdit(el.dataset.id),
});

// ---------------------------------------------------------------- Start
async function start() {
  try {
    await seedIfNeeded();
    await loadBase();
    speaker.setAudioMode(await db.getMeta('audioMode', 'transient'));
    await render();
    checkInterruptedRun();
    navigator.storage?.persist?.().catch(() => {});
  } catch (err) {
    console.error(err);
    view.innerHTML = `<div class="card"><h2>Fehler beim Start</h2><p class="info">${esc(err?.message ?? err)}</p></div>`;
  }
  if ('serviceWorker' in navigator) {
    // Neue Version installiert → einmal neu laden (aber nie während eines Laufs)
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !run) location.reload();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then(reg => reg.update())
      .catch(err => console.warn('Service Worker:', err));
  }
}

start();
