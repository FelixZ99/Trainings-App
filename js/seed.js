// Startdaten beim allerersten Öffnen der App.

const s = (reps, weight) => ({ reps, weight });

export const SEED_EXERCISES = [
  { id: 'db-press', name: 'DB Press', hint: '', defaultSets: [s(12, 9), s(12, 10), s(12, 11.5)] },
  { id: 'db-pull', name: 'DB Pull', hint: '', defaultSets: [s(12, 10), s(12, 11.5), s(12, 12.5)] },
  { id: 'lateral-raise', name: 'Lateral Raise', hint: '', defaultSets: [s(12, 4), s(10, 4), s(10, 4)] },
  { id: 'reverse-butterfly', name: 'Reverse Butterfly', hint: '', defaultSets: [s(12, 4), s(10, 4), s(10, 4)] },
  { id: 'front-raise', name: 'Front Raise', hint: '', defaultSets: [s(12, 4), s(12, 4), s(12, 4)] },
  { id: 'squats', name: 'Squats', hint: '', defaultSets: [s(12, null), s(12, null), s(12, null)] },
  { id: 'side-leg-raises', name: 'Side Leg Raises', hint: 'pro Seite', defaultSets: [s(15, null), s(15, null), s(15, null)] },
  { id: 'split-squats', name: 'Split Squats', hint: '2 Hanteln, pro Bein', defaultSets: [s(10, null), s(10, null), s(10, null)] },
].map(e => ({ ...e, lastSets: null }));

export const SEED_TEMPLATES = [
  {
    id: 'upper', name: 'Upper Body',
    items: [
      { exerciseId: 'db-press', supersetWithNext: false },
      { exerciseId: 'db-pull', supersetWithNext: false },
      { exerciseId: 'lateral-raise', supersetWithNext: true },
      { exerciseId: 'reverse-butterfly', supersetWithNext: false },
      { exerciseId: 'front-raise', supersetWithNext: false },
    ],
  },
  {
    id: 'legs-easy', name: 'Legs easy',
    items: [
      { exerciseId: 'squats', supersetWithNext: false },
      { exerciseId: 'side-leg-raises', supersetWithNext: false },
    ],
  },
  {
    id: 'legs-hard', name: 'Legs hard',
    items: [
      { exerciseId: 'squats', supersetWithNext: false },
      { exerciseId: 'side-leg-raises', supersetWithNext: false },
      { exerciseId: 'split-squats', supersetWithNext: false },
    ],
  },
];

// Wochenplan: Index 0 = Montag … 6 = Sonntag. Reihenfolge innerhalb eines Tages zählt.
// kind "run" wird in Etappe 2/3 mit GPS bzw. Intervall-Trainer ausgebaut.
export const SEED_PLAN = [
  [{ key: 'upper', kind: 'strength', templateId: 'upper' }],
  [{ key: 'easy-run', kind: 'run', runType: 'easy', title: 'Easy Run' },
   { key: 'legs-easy', kind: 'strength', templateId: 'legs-easy' }],
  [{ key: 'upper', kind: 'strength', templateId: 'upper' }],
  [{ key: 'intervals', kind: 'run', runType: 'interval', title: 'Intervalle' },
   { key: 'legs-hard', kind: 'strength', templateId: 'legs-hard' }],
  [{ key: 'upper', kind: 'strength', templateId: 'upper' }],
  [],
  [{ key: 'long-run', kind: 'run', runType: 'long', title: 'Long Run' }],
];

// Intervall-Stufen. Nach 3 Einheiten auf einer Stufe mit RPE ≤ 7 fragt die App „Steigern?“.
export const INTERVAL_LEVELS = [
  { name: 'Stufe 1', workS: 60, restS: 120, reps: 6 },
  { name: 'Stufe 2', workS: 60, restS: 120, reps: 8 },
  { name: 'Stufe 3', workS: 120, restS: 120, reps: 6 },
  { name: 'Stufe 4', workS: 240, restS: 180, reps: 4 },
];

export const DEFAULT_INTERVAL_CONFIG = { warmupS: 600, cooldownS: 300 };
