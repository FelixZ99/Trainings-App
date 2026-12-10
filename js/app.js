import * as db from './db.js';
import { SEED_EXERCISES, SEED_TEMPLATES, SEED_PLAN } from './seed.js';

const APP_VERSION = '1.0.0';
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
    // Laufdaten: werden ab Etappe 2 gefüllt. Herzfrequenz-Felder bleiben vorerst leer.
    run: b.kind === 'run' ? {
      distanceM: null, durationS: null, rpe: null,
      avgHeartRate: null, maxHeartRate: null,
      intervals: [], // { index, durationS, distanceM, avgHeartRate, maxHeartRate }
    } : null,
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
    const active = t === state.tab || (state.tab === 'workout' && t === 'day');
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

async function render() {
  setTabbar();
  view.classList.remove('has-footer');
  document.querySelector('.footer-bar')?.remove();
  if (state.tab === 'week') await renderWeek();
  else if (state.tab === 'day') await renderDay();
  else if (state.tab === 'workout') await renderWorkout();
  else if (state.tab === 'exercises') renderExercises();
  else if (state.tab === 'data') await renderData();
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
      meta = 'Laufen · Aufzeichnung folgt in einer späteren Version';
    }
    const moved = e.originalDate !== e.date ? `<div class="meta">↪ verschoben von ${fmtShort(e.originalDate)}</div>` : '';
    let primary;
    if (b.kind === 'strength') {
      primary = `<button class="btn primary" data-action="open-workout" data-id="${e.id}">${e.status === 'erledigt' ? 'Ansehen / ändern' : 'Training starten'}</button>`;
    } else {
      primary = e.status === 'erledigt'
        ? `<button class="btn soft" data-action="status" data-status="geplant" data-id="${e.id}">✓ Erledigt – rückgängig</button>`
        : `<button class="btn primary" data-action="status" data-status="erledigt" data-id="${e.id}">Abhaken</button>`;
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
    <h3>${esc(ex.name)}</h3>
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
      <h1 class="small">${esc(entry.title)}</h1><span class="badge ${entry.status}">${STATUS_LABEL[effectiveStatus(rec, rec.date)]}</span></div>
    <p class="sub">${fmtShort(rec.date)} · Eingaben werden automatisch gespeichert.</p>
    ${html || '<p class="info">Dieses Training hat noch keine Übungen. Unter „Übungen“ kannst du welche hinzufügen.</p>'}`;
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
    return `<section class="card"><h2>${esc(t.name)}</h2>${rows || '<p class="info">Noch keine Übungen.</p>'}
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
  view.innerHTML = `<div class="head"><h1>Backup</h1></div>
    <p class="sub">Alle Daten liegen nur auf diesem iPhone. Sichere sie regelmäßig.</p>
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
      await navigator.share({ files: [file], title: name });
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
  'export': () => doExport(),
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
  if (e.target.id === 'import-file' && e.target.files?.[0]) {
    doImport(e.target.files[0]);
    e.target.value = '';
  }
});

// Beim Verlassen der App sofort speichern
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveWorkoutDraft();
  else if (state.tab === 'week' || state.tab === 'day') render(); // Datum kann sich geändert haben
});

// ---------------------------------------------------------------- Start
async function start() {
  try {
    await seedIfNeeded();
    await loadBase();
    await render();
    navigator.storage?.persist?.().catch(() => {});
  } catch (err) {
    console.error(err);
    view.innerHTML = `<div class="card"><h2>Fehler beim Start</h2><p class="info">${esc(err?.message ?? err)}</p></div>`;
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service Worker:', err));
  }
}

start();
