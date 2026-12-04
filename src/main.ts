import './styles.css';
import {
  MEAL_SLOTS,
  computeTargetBreakdown,
  currentTimeStr,
  evaluateBudgetWarnings,
  parseRecapText,
  round1,
  searchLocalFoods,
  serializeMealsCsv,
  sumMealTotals,
  todayDateStr,
} from './core.ts';
import {
  analyzeWithAiWaterfall,
  setUnlockHook,
  compressPhotoInRam,
  extractPhotoTime,
  resolveTypedMeal,
  tryCompressImageUrlInRam,
} from './lookup.ts';
import {
  createPrivateGist,
  deleteMealById,
  downloadTextFile,
  fetchArchiveMonthFromGist,
  fetchServerStatus,
  listGistArchiveMonths,
  loadFoodCache,
  loadMeals,
  loadProfile,
  loadSettings,
  logoutSession,
  requestPersistentStorage,
  restoreFromGist,
  saveFoodCacheItem,
  saveProfile,
  saveSettings,
  syncWithGist,
  unlockSession,
  upsertMeal,
} from './storage.ts';
import type {
  AppSettings,
  CompactFoodTuple,
  FoodCandidate,
  GoalMode,
  MealEntry,
  MealSubItem,
  ServerStatus,
  UserProfile,
} from './types.ts';

const ICONS = {
  camera: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
  moon: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  weekly: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20v-11"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
};

type Tab = 'today' | 'weekly' | 'history' | 'settings';

interface DraftMealState {
  editingId: string | null;
  date: string;
  time: string;
  queryText: string;
  name: string;
  source: string;
  multiplier: number;
  items: MealSubItem[];
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  busy?: boolean;
  note?: string;
}

interface RecapPhotoDraft {
  id: string;
  file: File;
  name: string;
  time: string;
  hint: string;
}

interface RecapMealRow {
  id: string;
  time: string;
  name: string;
  rawQuery: string;
  source: string;
  multiplier: number;
  items: MealSubItem[];
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
}

interface AppState {
  tab: Tab;
  profile: UserProfile;
  settings: AppSettings;
  meals: MealEntry[];
  cache: FoodCandidate[];
  tempoTuples: CompactFoodTuple[];
  omniText: string;
  modal: 'none' | 'photo' | 'confirm' | 'recap';
  analyzeBusy: boolean;
  photoBusy: boolean;
  photoStatus: string;
  photoUrl: string;
  photoHint: string;
  draft: DraftMealState | null;
  recapDate: string;
  recapPhotos: RecapPhotoDraft[];
  recapText: string;
  recapStage: 'input' | 'review';
  recapBusy: boolean;
  recapStatus: string;
  recapItems: RecapMealRow[];
  archiveMonths: string[];
  selectedArchiveMonth: string;
  archiveMeals: MealEntry[];
  archiveCsv: string;
  archiveLoading: boolean;
  syncStatus: string;
  serverStatus: ServerStatus;
}

const state: AppState = {
  tab: 'today',
  profile: loadProfile(),
  settings: loadSettings(),
  meals: [],
  cache: [],
  tempoTuples: [],
  omniText: '',
  modal: 'none',
  analyzeBusy: false,
  photoBusy: false,
  photoStatus: '',
  photoUrl: '',
  photoHint: '',
  draft: null,
  recapDate: todayDateStr(),
  recapPhotos: [],
  recapText: '',
  recapStage: 'input',
  recapBusy: false,
  recapStatus: '',
  recapItems: [],
  archiveMonths: [],
  selectedArchiveMonth: '',
  archiveMeals: [],
  archiveCsv: '',
  archiveLoading: false,
  syncStatus: '',
  serverStatus: {
    passcodeConfigured: false,
    authenticated: false,
    groqConfigured: false,
    siliconflowConfigured: false,
    gistConfigured: false,
    gistId: '',
  },
};

const appEl = document.getElementById('app')!;

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTodayTotals(excludeMealId?: string | null, targetDate = todayDateStr()) {
  return sumMealTotals(
    state.meals.filter((m) => m.date === targetDate && m.id !== excludeMealId)
  );
}

function openConfirmFromResolved(opts: {
  editingId: string | null;
  date?: string;
  time?: string;
  queryText: string;
  name: string;
  source: string;
  items: MealSubItem[];
  note?: string;
}) {
  const totals = opts.items.reduce(
    (acc, it) => ({
      kcal: acc.kcal + it.selected.kcal * it.qty,
      proteinG: acc.proteinG + it.selected.proteinG * it.qty,
      fatG: acc.fatG + it.selected.fatG * it.qty,
      carbsG: acc.carbsG + it.selected.carbsG * it.qty,
    }),
    { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }
  );
  state.draft = {
    editingId: opts.editingId,
    date: opts.date ?? todayDateStr(),
    time: opts.time ?? currentTimeStr(),
    queryText: opts.queryText,
    name: opts.name,
    source: opts.source,
    multiplier: 1,
    items: opts.items,
    kcal: Math.max(0, Math.round(totals.kcal)),
    proteinG: Math.max(0, round1(totals.proteinG)),
    fatG: Math.max(0, round1(totals.fatG)),
    carbsG: Math.max(0, round1(totals.carbsG)),
    note: opts.note,
  };
  state.modal = 'confirm';
  render();
}

function openEditMeal(meal: MealEntry) {
  const legacyMult = meal.multiplier && meal.multiplier !== 1 ? meal.multiplier : 1;
  const fallbackCandidate: FoodCandidate = {
    id: `edit-${meal.id}`,
    name: meal.name,
    servingLabel: '1 serving',
    kcal: legacyMult !== 1 ? Math.round(meal.kcal / legacyMult) : meal.kcal,
    proteinG: legacyMult !== 1 ? round1(meal.proteinG / legacyMult) : meal.proteinG,
    fatG: legacyMult !== 1 ? round1(meal.fatG / legacyMult) : meal.fatG,
    carbsG: legacyMult !== 1 ? round1(meal.carbsG / legacyMult) : meal.carbsG,
    source: 'manual',
  };
  const cloned: MealSubItem[] =
    meal.items && meal.items.length > 0
      ? JSON.parse(JSON.stringify(meal.items))
      : [
          {
            id: `sub-${meal.id}`,
            query: meal.rawQuery ?? meal.name,
            selected: fallbackCandidate,
            qty: 1,
            candidates: [fallbackCandidate],
          },
        ];
  // Fold any legacy meal.multiplier into each item's qty so Confirm Meal has one unit stepper.
  const items = cloned.map((it) => ({
    ...it,
    qty: Math.max(0.25, round1((it.qty || 1) * legacyMult)),
  }));
  state.draft = {
    editingId: meal.id,
    date: meal.date,
    time: meal.time,
    queryText: meal.rawQuery ?? meal.name,
    name: meal.name,
    source: meal.source,
    multiplier: 1,
    items,
    kcal: meal.kcal,
    proteinG: meal.proteinG,
    fatG: meal.fatG,
    carbsG: meal.carbsG,
  };
  state.modal = 'confirm';
  render();
}

function recalcDraftMacrosFromItems() {
  const d = state.draft;
  if (!d) return;
  d.multiplier = 1;
  const raw = d.items.reduce(
    (acc, it) => ({
      kcal: acc.kcal + it.selected.kcal * it.qty,
      proteinG: acc.proteinG + it.selected.proteinG * it.qty,
      fatG: acc.fatG + it.selected.fatG * it.qty,
      carbsG: acc.carbsG + it.selected.carbsG * it.qty,
    }),
    { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }
  );
  d.kcal = Math.max(0, Math.round(raw.kcal));
  d.proteinG = Math.max(0, round1(raw.proteinG));
  d.fatG = Math.max(0, round1(raw.fatG));
  d.carbsG = Math.max(0, round1(raw.carbsG));
  if (d.items.length > 0) {
    d.name =
      d.items.length === 1
        ? d.items[0].selected.name
        : d.items
            .map((i) => (i.qty !== 1 ? `${i.qty}× ${i.selected.name}` : i.selected.name))
            .join(' + ');
  }
}

async function learnCacheItem(candidate: FoodCandidate) {
  if (candidate.source === 'preset' || candidate.source === 'manual') return;
  if (state.cache.some((c) => c.name.toLowerCase() === candidate.name.toLowerCase())) return;
  const cached: FoodCandidate = { ...candidate, source: 'cache' };
  state.cache.unshift(cached);
  await saveFoodCacheItem(cached);
}

async function handleAnalyzeTyped(query: string, editingId: string | null = null) {
  const q = query.trim();
  if (!q || state.analyzeBusy) return;
  state.analyzeBusy = true;
  if (state.draft) state.draft.busy = true;
  render();
  try {
    const resolved = await resolveTypedMeal(q, {
      cache: state.cache,
      tempoTuples: state.tempoTuples,
      settings: state.settings,
      onCacheLearn: (c) => {
        void learnCacheItem(c);
      },
    });
    state.analyzeBusy = false;
    openConfirmFromResolved({
      editingId,
      date: state.draft?.date,
      time: state.draft?.time,
      queryText: q,
      name: resolved.mealName,
      source: resolved.sourceSummary,
      items: resolved.items,
      note: resolved.aiError
        ? `AI lookup skipped (${resolved.aiError}). Edit numbers manually or check server AI status in Settings.`
        : undefined,
    });
  } finally {
    state.analyzeBusy = false;
    if (state.draft) state.draft.busy = false;
  }
}

async function runBackgroundSync() {
  if (!state.serverStatus.authenticated || !state.serverStatus.gistConfigured || !state.settings.gistId.trim()) {
    return;
  }
  try {
    const res = await syncWithGist({
      settings: state.settings,
      profile: state.profile,
      meals: state.meals,
      cache: state.cache,
    });
    state.meals = res.hotMeals;
    state.settings.lastSyncAt = res.syncedAt;
    state.settings.gistAuthError = false;
    saveSettings(state.settings);
    state.syncStatus = `Synced at ${new Date(res.syncedAt).toLocaleTimeString()}`;
    render();
  } catch (err) {
    const e = err as Error & { authError?: boolean };
    if (e.authError) {
      state.settings.gistAuthError = true;
      saveSettings(state.settings);
    }
    state.syncStatus = e.message;
    render();
  }
}

function trailingComboSegment(raw: string): { prefix: string; term: string } {
  const idx = raw.lastIndexOf('+');
  if (idx === -1) return { prefix: '', term: raw.trim() };
  return {
    prefix: `${raw.slice(0, idx + 1).trimEnd()} `,
    term: raw.slice(idx + 1).trim(),
  };
}

function renderSuggestionsHtml(query: string): string {
  const { term: q } = trailingComboSegment(query);
  if (q.length < 2) return '';
  const hits = searchLocalFoods(q, state.cache, state.tempoTuples, 5);
  if (hits.length === 0) return '';
  return `<div class="suggestions">
    ${hits
      .map(
        (h) => `<div class="suggestion-item">
          <button type="button" class="suggestion-main" data-pick-id="${esc(h.id)}">
            <span>${esc(h.name)}</span>
            <span class="muted num">${h.kcal} kcal · P ${h.proteinG} · F ${h.fatG} · C ${h.carbsG} (${esc(h.servingLabel)})</span>
          </button>
          <button type="button" class="secondary small" data-stack-name="${esc(h.name)}" title="Add to combo">+</button>
        </div>`
      )
      .join('')}
  </div>`;
}

function updateSuggestionsDom() {
  const box = document.getElementById('omni-suggestions');
  if (!box) return;
  box.innerHTML = renderSuggestionsHtml(state.omniText);
  wireSuggestionButtons(box);
}

function wireSuggestionButtons(root: Element) {
  root.querySelectorAll<HTMLButtonElement>('[data-pick-id]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.pickId!;
      const { term } = trailingComboSegment(state.omniText);
      const hits = searchLocalFoods(term, state.cache, state.tempoTuples, 8);
      const hit = hits.find((h) => h.id === id);
      if (!hit) return;
      openConfirmFromResolved({
        editingId: null,
        queryText: hit.name,
        name: hit.name,
        source: hit.source,
        items: [
          {
            id: `pick-${Date.now()}`,
            query: hit.name,
            selected: hit,
            qty: 1,
            candidates: hits,
          },
        ],
      });
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-stack-name]').forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.stackName!;
      const input = document.getElementById('omni-input') as HTMLInputElement | null;
      const { prefix } = trailingComboSegment(state.omniText);
      state.omniText = `${prefix}${name} + `;
      if (input) {
        input.value = state.omniText;
        input.focus();
      }
      updateSuggestionsDom();
    };
  });
}

function renderMacroBar(label: string, value: number, target: number, color: string): string {
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  return `<div>
    <div class="macro-row-head">
      <span>${esc(label)}</span>
      <span class="num">${round1(value)} / ${target}g</span>
    </div>
    <div class="progress-track">
      <div class="progress-fill" style="width:${pct}%;background:${color}"></div>
    </div>
  </div>`;
}

function formatGoalLabel(goal: GoalMode): string {
  return goal === 'cut' ? 'Cutting (-500)' : goal === 'maintain' ? 'Maintain (0)' : 'Bulk (+300)';
}

function formatBreakdownText(p: Pick<UserProfile, 'age' | 'sex' | 'heightCm' | 'weightKg' | 'activity' | 'goal'>): string {
  const b = computeTargetBreakdown(p);
  const floorNote = b.floorApplied ? ' (1,200 kcal floor)' : '';
  return `Recommended: BMR ${b.bmr} · TDEE ${b.tdee} → ${formatGoalLabel(p.goal)}: ${b.targetKcal} kcal · P ${b.targetProteinG}g · F ${b.targetFatG}g · C ${b.targetCarbsG}g${floorNote}`;
}

function renderBodyStatsCalculator(prefix: 'ob' | 'set', p: UserProfile): string {
  return `<div class="chips" style="margin-bottom:12px">
      ${(['cut', 'maintain', 'bulk'] as GoalMode[])
        .map(
          (g) => `<button type="button" class="chip ${p.goal === g ? 'active' : ''}" data-${prefix}-goal="${g}">
            ${g === 'cut' ? 'Cutting (-500 kcal)' : g === 'maintain' ? 'Maintain (0)' : 'Bulk (+300 kcal)'}
          </button>`
        )
        .join('')}
    </div>
    <div class="grid-2" style="margin-bottom:10px">
      <div class="field"><label>Age</label><input id="${prefix}-age" type="number" inputmode="numeric" value="${p.age}" /></div>
      <div class="field"><label>Sex</label>
        <select id="${prefix}-sex">
          <option value="male" ${p.sex === 'male' ? 'selected' : ''}>Male</option>
          <option value="female" ${p.sex === 'female' ? 'selected' : ''}>Female</option>
        </select>
      </div>
      <div class="field"><label>Height (cm)</label><input id="${prefix}-height" type="number" inputmode="decimal" value="${p.heightCm}" /></div>
      <div class="field"><label>Weight (kg)</label><input id="${prefix}-weight" type="number" inputmode="decimal" step="0.5" value="${p.weightKg}" /></div>
    </div>
    <div class="field" style="margin-bottom:10px">
      <label>Activity Level</label>
      <select id="${prefix}-activity">
        <option value="1.2" ${p.activity === 1.2 ? 'selected' : ''}>Sedentary (1.2x)</option>
        <option value="1.375" ${p.activity === 1.375 ? 'selected' : ''}>Light 1–3d/wk (1.375x)</option>
        <option value="1.55" ${p.activity === 1.55 ? 'selected' : ''}>Moderate 3–5d/wk (1.55x)</option>
        <option value="1.725" ${p.activity === 1.725 ? 'selected' : ''}>Hard 6–7d/wk (1.725x)</option>
      </select>
    </div>
    <div class="row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap">
      <div id="${prefix}-formula" class="muted num" style="flex:1;min-width:200px">${esc(formatBreakdownText(p))}</div>
      <button type="button" id="${prefix}-calc-btn" class="secondary small">↻ Calculate</button>
    </div>
    <div class="grid-4" style="margin-bottom:12px">
      <div class="field"><label>kcal</label><input id="${prefix}-kcal" type="number" inputmode="numeric" value="${p.targetKcal}" /></div>
      <div class="field"><label>Protein (g)</label><input id="${prefix}-p" type="number" inputmode="numeric" value="${p.targetProteinG}" /></div>
      <div class="field"><label>Fat (g)</label><input id="${prefix}-f" type="number" inputmode="numeric" value="${p.targetFatG}" /></div>
      <div class="field"><label>Carbs (g)</label><input id="${prefix}-c" type="number" inputmode="numeric" value="${p.targetCarbsG}" /></div>
    </div>`;
}

function renderOnboarding(): string {
  const p = state.profile;
  return `<div class="app-shell">
    <div class="header">
      <h1>CalTrack Setup</h1>
      <span class="badge cut">Cutting Default</span>
    </div>
    <div class="card">
      <p class="muted" style="margin-top:0">Set your body stats once so daily targets and over-budget warnings work offline (0 AI).</p>
      ${renderBodyStatsCalculator('ob', p)}
      <button type="button" id="ob-start" class="primary" style="width:100%">Start Tracking</button>
    </div>
  </div>`;
}

function renderTodayTab(): string {
  const today = todayDateStr();
  const todayMeals = state.meals
    .filter((m) => m.date === today)
    .slice()
    .sort((a, b) => a.time.localeCompare(b.time));
  const totals = sumMealTotals(todayMeals);
  const rem = state.profile.targetKcal - totals.kcal;
  const pct = state.profile.targetKcal > 0 ? Math.min(1, totals.kcal / state.profile.targetKcal) : 0;
  const circumference = 2 * Math.PI * 46;
  const offset = circumference * (1 - pct);
  const ringColor = rem < 0 ? 'var(--danger)' : pct >= 0.9 ? 'var(--warn)' : 'var(--accent)';
  const warn = evaluateBudgetWarnings(totals, { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }, state.profile);

  // Recent deduplicated meals (up to 6) for 1-tap re-log
  const recents: MealEntry[] = [];
  const seenNames = new Set<string>();
  for (const m of state.meals) {
    const key = m.name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    recents.push(m);
    if (recents.length >= 6) break;
  }

  return `${
    warn.level !== 'ok'
      ? `<div class="banner ${warn.level}">${esc(warn.messages.join(' · '))}</div>`
      : ''
  }
  <div class="card">
    <div class="ring-wrap">
      <div class="ring-box">
        <svg width="116" height="116" viewBox="0 0 116 116" role="img" aria-label="${totals.kcal} of ${state.profile.targetKcal} calories eaten">
          <circle cx="58" cy="58" r="46" fill="none" stroke="var(--surface-2)" stroke-width="11" />
          <circle class="ring-progress" cx="58" cy="58" r="46" fill="none" stroke="${ringColor}" stroke-width="11"
            stroke-linecap="round" stroke-dasharray="${circumference}" stroke-dashoffset="${offset}"
            transform="rotate(-90 58 58)" />
        </svg>
        <div class="ring-center">
          <div class="ring-kcal num" style="color:${rem < 0 ? 'var(--danger)' : 'var(--text)'}">${rem >= 0 ? rem : `+${Math.abs(rem)}`}</div>
          <div class="ring-sub">${rem >= 0 ? 'kcal left' : 'kcal over'}</div>
        </div>
      </div>
      <div class="macros-col">
        <div class="muted num">${totals.kcal} / ${state.profile.targetKcal} kcal eaten</div>
        ${renderMacroBar('Protein', totals.proteinG, state.profile.targetProteinG, 'var(--protein)')}
        ${renderMacroBar('Fat', totals.fatG, state.profile.targetFatG, 'var(--fat)')}
        ${renderMacroBar('Carbs', totals.carbsG, state.profile.targetCarbsG, 'var(--carbs)')}
      </div>
    </div>
  </div>

  <div class="card">
    <div class="card-title">Log Meal (Photo, Type, or Night Recap)</div>
    <div class="omni-row" style="margin-bottom:8px">
      <input id="omni-input" type="text" value="${esc(state.omniText)}" placeholder="e.g. matsuya size xl, mcd big mac combo L fries L coke" />
      <button id="btn-analyze" type="button" class="primary" ${state.analyzeBusy ? 'disabled' : ''}>${state.analyzeBusy ? '…' : 'Analyze'}</button>
    </div>
    <div class="omni-row">
      <button id="btn-open-photo" type="button" class="secondary" style="flex:1">${ICONS.camera}Photo Scan</button>
      <button id="btn-open-recap" type="button" class="secondary" style="flex:1">${ICONS.moon}Night Recap</button>
    </div>
    <div id="omni-suggestions">${renderSuggestionsHtml(state.omniText)}</div>
  </div>

  ${
    recents.length > 0
      ? `<div class="card">
          <div class="card-title">1-Tap Recent Meals</div>
          <div class="chips">
            ${recents
              .map(
                (r) => `<button type="button" class="chip" data-recent-id="${esc(r.id)}">
                  + ${esc(r.name.slice(0, 24))}${r.name.length > 24 ? '…' : ''} <span class="muted num">${r.kcal}</span>
                </button>`
              )
              .join('')}
          </div>
        </div>`
      : ''
  }

  <div class="card">
    <div class="row-between" style="margin-bottom:8px">
      <div class="card-title" style="margin:0">Today (${today})</div>
      <span class="muted num">${todayMeals.length} meals</span>
    </div>
    ${
      todayMeals.length === 0
        ? `<p class="muted" style="margin:6px 0">No meals logged yet today. Snap a photo or type above.</p>`
        : `<div class="meal-list">
            ${todayMeals
              .map(
                (m) => `<button type="button" class="meal-row" data-edit-meal="${esc(m.id)}">
                  <div class="meal-meta">
                    <span class="meal-name">${esc(m.name)}</span>
                    <span class="muted num">${esc(m.time)} · P ${m.proteinG}g · F ${m.fatG}g · C ${m.carbsG}g · ${esc(m.source)}</span>
                  </div>
                  <strong class="num">${m.kcal} kcal</strong>
                </button>`
              )
              .join('')}
          </div>`
    }
  </div>`;
}

function renderWeeklyTab(): string {
  const days: Array<{ date: string; label: string; kcal: number; p: number; f: number; c: number }> = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const ds = todayDateStr(d);
    const dayMeals = state.meals.filter((m) => m.date === ds);
    const t = sumMealTotals(dayMeals);
    days.push({
      date: ds,
      label: d.toLocaleDateString(undefined, { weekday: 'short' }),
      kcal: t.kcal,
      p: t.proteinG,
      f: t.fatG,
      c: t.carbsG,
    });
  }
  const activeDays = days.filter((d) => d.kcal > 0);
  const avgKcal = activeDays.length
    ? Math.round(activeDays.reduce((s, d) => s + d.kcal, 0) / activeDays.length)
    : 0;
  const maxVal = Math.max(state.profile.targetKcal * 1.2, ...days.map((d) => d.kcal), 1600);
  const targetY = 120 - (state.profile.targetKcal / maxVal) * 100;

  return `<div class="card">
    <div class="row-between" style="margin-bottom:8px">
      <div class="card-title" style="margin:0">Last 7 Days</div>
      <span class="muted num">Avg ${avgKcal} / ${state.profile.targetKcal} kcal</span>
    </div>
    <svg viewBox="0 0 320 150" width="100%" style="overflow:visible" role="img" aria-label="Last 7 days calorie intake chart">
      <line x1="0" y1="${targetY}" x2="320" y2="${targetY}" stroke="var(--muted)" stroke-dasharray="4 4" stroke-width="1"/>
      <text x="318" y="${Math.max(10, targetY - 4)}" text-anchor="end" fill="var(--muted)" font-size="9">${state.profile.targetKcal} goal</text>
      ${days
        .map((d, idx) => {
          const h = Math.max(2, (d.kcal / maxVal) * 100);
          const x = idx * 45 + 10;
          const y = 120 - h;
          const over = d.kcal > state.profile.targetKcal;
          const fill = d.kcal === 0 ? 'var(--surface-2)' : over ? 'var(--danger)' : 'var(--accent)';
          return `<g>
            <rect x="${x}" y="${y}" width="26" height="${h}" rx="5" fill="${fill}" />
            <text x="${x + 13}" y="138" text-anchor="middle" fill="var(--muted)" font-size="11">${esc(d.label)}</text>
            <text x="${x + 13}" y="${Math.max(10, y - 4)}" text-anchor="middle" fill="var(--text)" font-size="10">${d.kcal || ''}</text>
          </g>`;
        })
        .join('')}
    </svg>
  </div>
  <div class="card">
    <div class="card-title">Daily Breakdown</div>
    <div class="meal-list">
      ${days
        .slice()
        .reverse()
        .map(
          (d) => `<div class="meal-row" style="cursor:default">
            <div class="meal-meta">
              <span class="meal-name num">${esc(d.date)} (${esc(d.label)})</span>
              <span class="muted num">P ${round1(d.p)}g · F ${round1(d.f)}g · C ${round1(d.c)}g</span>
            </div>
            <strong class="num" style="color:${d.kcal > state.profile.targetKcal ? 'var(--danger)' : 'var(--text)'}">${d.kcal} kcal</strong>
          </div>`
        )
        .join('')}
    </div>
  </div>`;
}

function renderHistoryTab(): string {
  const byDate = new Map<string, MealEntry[]>();
  for (const m of state.meals) {
    const arr = byDate.get(m.date) ?? [];
    arr.push(m);
    byDate.set(m.date, arr);
  }
  const dates = Array.from(byDate.keys()).sort((a, b) => b.localeCompare(a));

  return `<div class="card">
    <div class="row-between">
      <div>
        <div class="card-title" style="margin-bottom:2px">Hot History (0–30 Days)</div>
        <span class="muted num">${state.meals.length} entries stored locally in IndexedDB</span>
      </div>
      <button type="button" id="btn-export-30d-csv" class="secondary small">Export .csv</button>
    </div>
  </div>
  ${
    dates.length === 0
      ? `<div class="card"><p class="muted" style="margin:0">No meal history yet.</p></div>`
      : dates
          .map((d) => {
            const list = byDate.get(d)!;
            const tot = sumMealTotals(list);
            return `<div class="card">
              <div class="row-between" style="margin-bottom:8px">
                <strong class="num">${esc(d)}</strong>
                <span class="muted num">${tot.kcal} kcal · P ${tot.proteinG}g · F ${tot.fatG}g · C ${tot.carbsG}g</span>
              </div>
              <div class="meal-list">
                ${list
                  .map(
                    (m) => `<button type="button" class="meal-row" data-edit-meal="${esc(m.id)}">
                      <div class="meal-meta">
                        <span class="meal-name">${esc(m.name)}</span>
                        <span class="muted num">${esc(m.time)} · P ${m.proteinG}g · F ${m.fatG}g · C ${m.carbsG}g</span>
                      </div>
                      <strong class="num">${m.kcal} kcal</strong>
                    </button>`
                  )
                  .join('')}
              </div>
            </div>`;
          })
          .join('')
  }
  <div class="card">
    <div class="row-between" style="margin-bottom:8px">
      <div class="card-title" style="margin:0">&gt;30 Days Archive (.csv on Gist)</div>
      <button type="button" id="btn-load-months" class="secondary small">${state.archiveLoading ? 'Loading…' : 'Check Months'}</button>
    </div>
    ${
      !state.serverStatus.authenticated || !state.serverStatus.gistConfigured || !state.settings.gistId
        ? `<p class="muted" style="margin:0">Unlock passcode &amp; connect Private GitHub Gist in Settings to browse &gt;30-day CSV months.</p>`
        : state.archiveMonths.length === 0
          ? `<p class="muted" style="margin:0">Tap "Check Months" to list archived YYYY-MM.csv files.</p>`
          : `<div class="chips" style="margin-bottom:10px">
              ${state.archiveMonths
                .map(
                  (m) => `<button type="button" class="chip ${state.selectedArchiveMonth === m ? 'active' : ''}" data-archive-month="${esc(m)}">${esc(m)}.csv</button>`
                )
                .join('')}
            </div>`
    }
    ${
      state.selectedArchiveMonth
        ? `<div class="row-between" style="margin-bottom:8px">
            <span class="muted num">${esc(state.selectedArchiveMonth)}: ${state.archiveMeals.length} rows</span>
            <button type="button" id="btn-download-archive-csv" class="secondary small">Download CSV</button>
          </div>
          <div class="meal-list">
            ${state.archiveMeals
              .slice(0, 60)
              .map(
                (m) => `<div class="meal-row" style="cursor:default">
                  <div class="meal-meta">
                    <span class="meal-name">${esc(m.name)}</span>
                    <span class="muted num">${esc(m.date)} ${esc(m.time)}</span>
                  </div>
                  <strong class="num">${m.kcal} kcal</strong>
                </div>`
              )
              .join('')}
          </div>`
        : ''
    }
  </div>`;
}

function renderSettingsTab(): string {
  const p = state.profile;
  const s = state.settings;
  const srv = state.serverStatus;
  return `<div class="card">
    <div class="card-title">Goal, Body Stats &amp; Daily Targets (0 AI)</div>
    ${renderBodyStatsCalculator('set', p)}
    <button type="button" id="btn-save-targets" class="primary small">Save Custom Targets</button>
  </div>

  <div class="card">
    <div class="card-title">Server Security &amp; Passcode Unlock</div>
    <p class="muted" style="margin-top:0">API keys live encrypted on Cloudflare (never in JS or device storage).</p>
    <div class="chips" style="margin-bottom:10px">
      <span class="badge ${srv.authenticated ? 'cut' : ''}">${srv.authenticated ? 'Unlocked (HttpOnly)' : 'Locked'}</span>
      <span class="badge ${srv.groqConfigured ? 'cut' : ''}">Groq ${srv.groqConfigured ? 'Ready' : 'Missing'}</span>
      <span class="badge ${srv.siliconflowConfigured ? 'cut' : ''}">SiliconFlow ${srv.siliconflowConfigured ? 'Ready' : 'Off'}</span>
      <span class="badge ${srv.gistConfigured ? 'cut' : ''}">Gist Token ${srv.gistConfigured ? 'Ready' : 'Missing'}</span>
    </div>
    ${
      !srv.passcodeConfigured
        ? `<div class="banner warn">Set <code>APP_PASSCODE</code> &amp; <code>GROQ_API_KEY</code> in Cloudflare Worker Secrets (or GitHub Secrets sync) to enable AI &amp; Gist backup.</div>`
        : srv.authenticated
          ? `<div class="row-between" style="margin-bottom:8px">
              <span class="muted">This device has an active 90-day HttpOnly session.</span>
              <button type="button" id="btn-lock-app" class="secondary small">Lock Device</button>
            </div>`
          : `<div class="omni-row" style="margin-bottom:8px">
              <input id="set-passcode" type="password" placeholder="Enter APP_PASSCODE to unlock AI &amp; Gist" />
              <button type="button" id="btn-unlock-app" class="primary">Unlock</button>
            </div>`
    }
    <div class="switch-row">
      <div>
        <div style="font-weight:600;font-size:14px">Allow Paid Fallback (SiliconFlow)</div>
        <div class="muted">Triggers on server ONLY if Groq fails or rate-limits</div>
      </div>
      <input id="set-paid-fallback" type="checkbox" ${s.allowPaidFallback ? 'checked' : ''} />
    </div>
  </div>

  <div class="card">
    <div class="card-title">Private GitHub Gist (&gt;30d CSV &amp; Phone Backup)</div>
    <div class="field" style="margin-bottom:10px">
      <label>Private Gist ID</label>
      <input id="set-gist-id" type="text" value="${esc(s.gistId)}" placeholder="Auto-filled via Create Private Gist or GIST_ID secret" />
    </div>
    <div class="chips" style="margin-bottom:8px">
      <button type="button" id="btn-create-gist" class="secondary small">Create Private Gist</button>
      <button type="button" id="btn-sync-gist" class="primary small">Sync Now</button>
      <button type="button" id="btn-restore-gist" class="secondary small">Restore</button>
      <button type="button" id="btn-export-json" class="secondary small">Export JSON</button>
    </div>
    ${state.syncStatus ? `<div class="muted">${esc(state.syncStatus)}</div>` : ''}
  </div>`;
}

function renderPhotoModal(): string {
  return `<div class="modal-backdrop" id="modal-backdrop">
    <div class="modal-sheet">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="sheet-header">
        <button type="button" id="btn-close-modal" class="btn-plain sheet-left">Cancel</button>
        <strong>${ICONS.camera}Photo Scan</strong>
        <span class="sheet-right"></span>
      </div>
      ${
        !state.serverStatus.authenticated
          ? `<div class="banner warn">Locked: you will be asked for the passcode when you scan.</div>`
          : ''
      }
      <p class="muted" style="margin-top:0">Image stays in temporary RAM only during analysis and is wiped immediately.</p>
      <div class="field" style="margin-bottom:10px">
        <label>1. Take Photo or Upload from iPhone Library</label>
        <input id="photo-file-input" type="file" accept="image/*" ${state.photoBusy ? 'disabled' : ''} />
      </div>
      <div class="field" style="margin-bottom:10px">
        <label>2. Or Paste Image / Website Image URL</label>
        <input id="photo-url-input" type="url" value="${esc(state.photoUrl)}" placeholder="Paste Safari image or https://... image URL" ${state.photoBusy ? 'disabled' : ''} />
      </div>
      <div class="field" style="margin-bottom:12px">
        <label>Optional Note (helps accuracy while cutting)</label>
        <input id="photo-hint-input" type="text" value="${esc(state.photoHint)}" placeholder="e.g. left half soup, no mayo, extra oil" />
      </div>
      ${state.photoStatus ? `<div class="banner warn">${esc(state.photoStatus)}</div>` : ''}
      <button type="button" id="btn-scan-url" class="primary" style="width:100%" ${state.photoBusy ? 'disabled' : ''}>
        ${state.photoBusy ? 'Scanning…' : 'Scan Pasted Image / URL'}
      </button>
    </div>
  </div>`;
}

function renderConfirmModal(): string {
  const d = state.draft;
  if (!d) return '';
  const baseTotals = getTodayTotals(d.editingId, d.date);
  const warn = evaluateBudgetWarnings(
    baseTotals,
    { kcal: d.kcal, proteinG: d.proteinG, fatG: d.fatG, carbsG: d.carbsG },
    state.profile
  );

  return `<div class="modal-backdrop" id="modal-backdrop">
    <div class="modal-sheet">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="sheet-header">
        <button type="button" id="btn-close-modal" class="btn-plain sheet-left">Cancel</button>
        <strong>${d.editingId ? 'Edit Meal' : 'Confirm Meal'}</strong>
        <button type="button" id="btn-save-meal-top" class="btn-plain accent sheet-right">Save</button>
      </div>

      ${d.note ? `<div class="banner warn">${esc(d.note)}</div>` : ''}
      ${warn.level !== 'ok' ? `<div class="banner ${warn.level}">${esc(warn.messages.join(' · '))}</div>` : ''}

      <div class="field" style="margin-bottom:10px">
        <label>When</label>
        <div class="grid-2" style="margin-bottom:6px">
          <input id="draft-date" type="date" value="${esc(d.date)}" />
          <input id="draft-time" type="time" value="${esc(d.time)}" />
        </div>
        <div class="chips-scroll">
          ${MEAL_SLOTS.map(
            (s) => `<button type="button" class="chip ${d.time === s.time ? 'active' : ''}" data-slot-time="${s.time}">${esc(s.label)} <span class="muted">${s.time}</span></button>`
          ).join('')}
        </div>
      </div>

      <div class="field" style="margin-bottom:10px">
        <label>Meal (edit &amp; tap Re-calculate to change items)</label>
        <div class="omni-row">
          <input id="draft-query" type="text" value="${esc(d.name || d.queryText)}" />
          <button type="button" id="btn-recalc" class="secondary" ${d.busy ? 'disabled' : ''}>${d.busy ? '…' : 'Re-calculate'}</button>
          <button type="button" id="btn-ask-ai" class="secondary" ${d.busy ? 'disabled' : ''}>${d.busy ? '…' : 'Ask AI'}</button>
        </div>
      </div>

      ${
        d.items.length > 0
          ? `<div style="margin-bottom:10px">
              <div class="muted" style="margin-bottom:4px">Items &amp; Serving Size</div>
              ${d.items
                .map((item, idx) => {
                  const unit = item.selected.servingLabel || '1 serving';
                  const hasVariants = item.candidates.length > 1;
                  return `<div class="sub-item-card">
                    <div class="row-between" style="align-items:flex-start">
                      ${
                        hasVariants
                          ? `<select data-sub-select="${idx}" style="flex:1;min-height:38px;padding:6px 8px;font-size:13px">
                              ${item.candidates
                                .map(
                                  (c) => `<option value="${esc(c.id)}" ${c.id === item.selected.id ? 'selected' : ''}>
                                    ${esc(c.name)} · ${c.kcal} kcal / ${esc(c.servingLabel || '1 serving')}
                                  </option>`
                                )
                                .join('')}
                            </select>`
                          : `<div style="flex:1;min-width:0">
                              <div style="font-weight:600;font-size:14px">${esc(item.selected.name)}</div>
                              <div class="muted num">${item.selected.kcal} kcal per ${esc(unit)}</div>
                            </div>`
                      }
                      <button type="button" class="danger small" data-sub-del="${idx}" aria-label="Remove item">×</button>
                    </div>
                    <div class="stepper-row">
                      <div class="stepper">
                        <button type="button" class="secondary small" data-sub-qty="${idx}" data-delta="-0.5" aria-label="Decrease quantity">−</button>
                        <input type="number" step="0.25" min="0.25" data-sub-qty-input="${idx}" value="${item.qty}" aria-label="Quantity" />
                        <button type="button" class="secondary small" data-sub-qty="${idx}" data-delta="0.5" aria-label="Increase quantity">+</button>
                        <span class="unit-tag">× ${esc(unit)}</span>
                      </div>
                      <span class="muted num" data-sub-summary="${idx}">${Math.round(item.selected.kcal * item.qty)} kcal · P ${round1(item.selected.proteinG * item.qty)}g · F ${round1(item.selected.fatG * item.qty)}g · C ${round1(item.selected.carbsG * item.qty)}g</span>
                    </div>
                  </div>`;
                })
                .join('')}
            </div>`
          : ''
      }

      <div class="grid-4" style="margin-bottom:12px">
        <div class="field"><label>kcal</label><input id="draft-kcal" type="number" value="${d.kcal}" /></div>
        <div class="field"><label>Protein (g)</label><input id="draft-p" type="number" step="0.1" value="${d.proteinG}" /></div>
        <div class="field"><label>Fat (g)</label><input id="draft-f" type="number" step="0.1" value="${d.fatG}" /></div>
        <div class="field"><label>Carbs (g)</label><input id="draft-c" type="number" step="0.1" value="${d.carbsG}" /></div>
      </div>

      <div class="omni-row">
        ${d.editingId ? `<button type="button" id="btn-delete-meal" class="danger">Delete</button>` : ''}
        <button type="button" id="btn-save-meal" class="primary" style="flex:1">Save Meal</button>
      </div>
    </div>
  </div>`;
}

function renderRecapModal(): string {
  if (state.recapStage === 'review') {
    const existing = getTodayTotals(null, state.recapDate);
    const batch = sumMealTotals(state.recapItems);
    const fullDay = {
      kcal: existing.kcal + batch.kcal,
      proteinG: round1(existing.proteinG + batch.proteinG),
      fatG: round1(existing.fatG + batch.fatG),
      carbsG: round1(existing.carbsG + batch.carbsG),
    };
    const warn = evaluateBudgetWarnings(existing, batch, state.profile);

    return `<div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-sheet">
        <div class="sheet-grabber" aria-hidden="true"></div>
        <div class="sheet-header">
          <button type="button" id="btn-close-modal" class="btn-plain sheet-left">Cancel</button>
          <strong>${ICONS.moon}Review (${esc(state.recapDate)})</strong>
          <button type="button" id="btn-recap-save-top" class="btn-plain accent sheet-right" ${state.recapItems.length === 0 ? 'disabled' : ''}>Save</button>
        </div>

        <div class="banner ${warn.level === 'ok' ? 'warn' : warn.level}" style="${warn.level === 'ok' ? 'background:var(--accent-soft);border-color:rgba(34,197,94,0.4);color:var(--text)' : ''}">
          <span class="num">Full Day: <strong>${fullDay.kcal}</strong> / ${state.profile.targetKcal} kcal · P ${fullDay.proteinG}g · F ${fullDay.fatG}g · C ${fullDay.carbsG}g${warn.messages.length ? ` (${esc(warn.messages.join(' · '))})` : ''}</span>
        </div>
        ${state.recapStatus ? `<div class="banner warn">${esc(state.recapStatus)}</div>` : ''}

        ${
          state.recapItems.length === 0
            ? `<p class="muted">No items left. Go back to add meals.</p>`
            : state.recapItems
                .map((row, idx) => {
                  const singleWithCands = row.items.length === 1 && row.items[0].candidates.length > 1;
                  return `<div class="sub-item-card">
                    <div class="row-between" style="margin-bottom:6px">
                      <input type="time" data-ritem-time="${idx}" value="${esc(row.time)}" style="width:120px;min-height:38px;padding:6px 8px;font-size:13px" />
                      <span class="muted">${esc(row.source)}</span>
                      <button type="button" class="danger small" data-ritem-del="${idx}" title="Remove">×</button>
                    </div>
                    ${
                      singleWithCands
                        ? `<select data-ritem-cand="${idx}" style="margin-bottom:6px;min-height:38px;padding:6px 8px;font-size:13px">
                            ${row.items[0].candidates
                              .map(
                                (c) => `<option value="${esc(c.id)}" ${c.id === row.items[0].selected.id ? 'selected' : ''}>
                                  ${esc(c.name)} (${c.kcal} kcal)
                                </option>`
                              )
                              .join('')}
                          </select>`
                        : `<input type="text" data-ritem-name="${idx}" value="${esc(row.name)}" style="margin-bottom:6px;min-height:38px;padding:6px 10px;font-size:14px" />`
                    }
                    ${
                      row.items.length > 1
                        ? `<div class="muted num" style="margin-bottom:6px;line-height:1.4">
                            ${row.items
                              .map(
                                (it) =>
                                  `• ${it.qty !== 1 ? `${it.qty}× ` : ''}${esc(it.selected.name)} (${Math.round(it.selected.kcal * it.qty)} kcal · P ${round1(it.selected.proteinG * it.qty)}g · F ${round1(it.selected.fatG * it.qty)}g · C ${round1(it.selected.carbsG * it.qty)}g)`
                              )
                              .join('<br/>')}
                          </div>`
                        : ''
                    }
                    <div class="row-between">
                      <div class="chips">
                        ${[0.5, 1, 1.5]
                          .map(
                            (m) => `<button type="button" class="chip ${row.multiplier === m ? 'active' : ''}" data-ritem-mult="${idx}" data-val="${m}" style="min-height:30px;padding:2px 8px;font-size:12px">${m}x</button>`
                          )
                          .join('')}
                      </div>
                      <div style="display:flex;align-items:center;gap:6px">
                        <input type="number" data-ritem-kcal="${idx}" value="${row.kcal}" style="width:86px;min-height:36px;padding:4px 8px;font-size:14px;text-align:right" />
                        <span class="muted">kcal</span>
                      </div>
                    </div>
                  </div>`;
                })
                .join('')
        }

        <div class="omni-row" style="margin-top:10px">
          <button type="button" id="btn-recap-back" class="secondary">Back</button>
          <button type="button" id="btn-recap-save" class="primary" style="flex:1" ${state.recapItems.length === 0 ? 'disabled' : ''}>
            Save All (${state.recapItems.length} Meals)
          </button>
        </div>
      </div>
    </div>`;
  }

  return `<div class="modal-backdrop" id="modal-backdrop">
    <div class="modal-sheet">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="sheet-header">
        <button type="button" id="btn-close-modal" class="btn-plain sheet-left">Cancel</button>
        <strong>${ICONS.moon}Night Recap</strong>
        <span class="sheet-right"></span>
      </div>
      <div class="field" style="margin-bottom:10px">
        <label>Recap Date</label>
        <div class="omni-row">
          <input id="recap-date" type="date" value="${esc(state.recapDate)}" />
          <button type="button" id="btn-recap-yesterday" class="secondary small">Yesterday</button>
        </div>
      </div>
      <div class="field" style="margin-bottom:10px">
        <label>1. Add Food Photos (0 bytes saved · auto-reads capture time)</label>
        <input id="recap-files" type="file" accept="image/*" multiple />
      </div>
      ${
        state.recapPhotos.length > 0
          ? `<div style="margin-bottom:10px">
              ${state.recapPhotos
                .map(
                  (p, idx) => `<div class="sub-item-card">
                    <div class="row-between" style="margin-bottom:6px">
                      <span class="meal-name" style="font-size:13px">${esc(p.name)}</span>
                      <button type="button" class="danger small" data-rphoto-del="${idx}">×</button>
                    </div>
                    <div class="omni-row">
                      <input type="time" data-rphoto-time="${idx}" value="${esc(p.time)}" style="width:120px;min-height:38px;padding:6px 8px;font-size:13px" />
                      <input type="text" data-rphoto-hint="${idx}" value="${esc(p.hint)}" placeholder="Optional note (e.g. left soup)" style="min-height:38px;padding:6px 10px;font-size:13px" />
                    </div>
                  </div>`
                )
                .join('')}
            </div>`
          : ''
      }
      <div class="field" style="margin-bottom:10px">
        <label>2. Type Today's Remaining Meals (1 per line)</label>
        <textarea id="recap-text" rows="5" placeholder="lunch: yoshinoya with onsen egg&#10;apple from 7/11&#10;evening lunch at sakura udon">${esc(state.recapText)}</textarea>
      </div>
      ${state.recapStatus ? `<div class="banner warn">${esc(state.recapStatus)}</div>` : ''}
      <button type="button" id="btn-recap-analyze" class="primary" style="width:100%" ${state.recapBusy ? 'disabled' : ''}>
        ${state.recapBusy ? 'Analyzing All…' : 'Analyze All'}
      </button>
    </div>
  </div>`;
}

function render() {
  if (!state.profile.onboarded) {
    appEl.innerHTML = renderOnboarding();
    wireOnboarding();
    return;
  }

  const content =
    state.tab === 'today'
      ? renderTodayTab()
      : state.tab === 'weekly'
        ? renderWeeklyTab()
        : state.tab === 'history'
          ? renderHistoryTab()
          : renderSettingsTab();

  appEl.innerHTML = `<div class="app-shell">
    <div class="header">
      <h1>CalTrack</h1>
      <span class="badge ${state.profile.goal === 'cut' ? 'cut' : ''}">
        ${state.profile.goal === 'cut' ? 'Cutting' : state.profile.goal === 'maintain' ? 'Maintain' : 'Bulk'} · ${state.profile.targetKcal} kcal
      </span>
    </div>
    ${
      state.settings.gistAuthError
        ? `<div class="banner over">GitHub Gist token expired/invalid (HTTP 401). Update PAT in Settings.</div>`
        : ''
    }
    ${content}
  </div>
  <nav class="tab-bar" aria-label="Primary navigation">
    ${(
      [
        ['today', 'Today', ICONS.today],
        ['weekly', 'Weekly', ICONS.weekly],
        ['history', 'History', ICONS.history],
        ['settings', 'Settings', ICONS.settings],
      ] as Array<[Tab, string, string]>
    )
      .map(
        ([t, label, icon]) => `<button type="button" class="tab-btn ${state.tab === t ? 'active' : ''}" data-tab="${t}" ${state.tab === t ? 'aria-current="page"' : ''}>${icon}<span>${label}</span></button>`
      )
      .join('')}
  </nav>
  ${state.modal === 'photo' ? renderPhotoModal() : state.modal === 'confirm' ? renderConfirmModal() : state.modal === 'recap' ? renderRecapModal() : ''}`;

  wireAppEvents();
}

function wireBodyStatsCalculator(prefix: 'ob' | 'set', autoSave: boolean) {
  const updateLive = (force = false) => {
    const age = Number((document.getElementById(`${prefix}-age`) as HTMLInputElement | null)?.value);
    const sex = ((document.getElementById(`${prefix}-sex`) as HTMLSelectElement | null)?.value ?? 'male') as 'male' | 'female';
    const heightCm = Number((document.getElementById(`${prefix}-height`) as HTMLInputElement | null)?.value);
    const weightKg = Number((document.getElementById(`${prefix}-weight`) as HTMLInputElement | null)?.value);
    const activity = Number((document.getElementById(`${prefix}-activity`) as HTMLSelectElement | null)?.value) || 1.55;

    if (!force && (!(age > 0) || !(heightCm > 0) || !(weightKg > 0))) return;
    const safeAge = age > 0 ? age : state.profile.age;
    const safeHeight = heightCm > 0 ? heightCm : state.profile.heightCm;
    const safeWeight = weightKg > 0 ? weightKg : state.profile.weightKg;

    const breakdown = computeTargetBreakdown({
      age: safeAge,
      sex,
      heightCm: safeHeight,
      weightKg: safeWeight,
      activity,
      goal: state.profile.goal,
    });
    state.profile = {
      ...state.profile,
      age: safeAge,
      sex,
      heightCm: safeHeight,
      weightKg: safeWeight,
      activity,
      targetKcal: breakdown.targetKcal,
      targetProteinG: breakdown.targetProteinG,
      targetFatG: breakdown.targetFatG,
      targetCarbsG: breakdown.targetCarbsG,
      manualOverride: false,
    };

    const kcalEl = document.getElementById(`${prefix}-kcal`) as HTMLInputElement | null;
    const pEl = document.getElementById(`${prefix}-p`) as HTMLInputElement | null;
    const fEl = document.getElementById(`${prefix}-f`) as HTMLInputElement | null;
    const cEl = document.getElementById(`${prefix}-c`) as HTMLInputElement | null;
    const formulaEl = document.getElementById(`${prefix}-formula`);

    if (kcalEl) kcalEl.value = String(breakdown.targetKcal);
    if (pEl) pEl.value = String(breakdown.targetProteinG);
    if (fEl) fEl.value = String(breakdown.targetFatG);
    if (cEl) cEl.value = String(breakdown.targetCarbsG);
    if (formulaEl) formulaEl.textContent = formatBreakdownText(state.profile);

    if (autoSave) {
      saveProfile(state.profile);
      const badge = document.querySelector('.header .badge');
      if (badge) {
        badge.className = `badge ${state.profile.goal === 'cut' ? 'cut' : ''}`;
        badge.textContent = `${state.profile.goal === 'cut' ? 'Cutting' : state.profile.goal === 'maintain' ? 'Maintain' : 'Bulk'} · ${state.profile.targetKcal} kcal`;
      }
    }
  };

  appEl.querySelectorAll<HTMLButtonElement>(`[data-${prefix}-goal]`).forEach((btn) => {
    btn.onclick = () => {
      const attr = prefix === 'ob' ? btn.dataset.obGoal : btn.dataset.setGoal;
      state.profile.goal = (attr as GoalMode) || state.profile.goal;
      appEl.querySelectorAll<HTMLButtonElement>(`[data-${prefix}-goal]`).forEach((b) => {
        const bAttr = prefix === 'ob' ? b.dataset.obGoal : b.dataset.setGoal;
        b.classList.toggle('active', bAttr === state.profile.goal);
      });
      updateLive(true);
    };
  });

  ['age', 'sex', 'height', 'weight', 'activity'].forEach((field) => {
    const el = document.getElementById(`${prefix}-${field}`);
    el?.addEventListener('input', () => updateLive(false));
    el?.addEventListener('change', () => updateLive(true));
  });

  document.getElementById(`${prefix}-calc-btn`)?.addEventListener('click', () => updateLive(true));
}

function wireOnboarding() {
  wireBodyStatsCalculator('ob', false);

  document.getElementById('ob-start')?.addEventListener('click', () => {
    state.profile.targetKcal = Number((document.getElementById('ob-kcal') as HTMLInputElement).value) || state.profile.targetKcal;
    state.profile.targetProteinG = Number((document.getElementById('ob-p') as HTMLInputElement).value) || state.profile.targetProteinG;
    state.profile.targetFatG = Number((document.getElementById('ob-f') as HTMLInputElement).value) || state.profile.targetFatG;
    state.profile.targetCarbsG = Number((document.getElementById('ob-c') as HTMLInputElement).value) || state.profile.targetCarbsG;
    state.profile.onboarded = true;
    saveProfile(state.profile);
    render();
  });
}

function wireAppEvents() {
  appEl.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      state.tab = btn.dataset.tab as Tab;
      render();
    };
  });

  // Today tab
  const omniInput = document.getElementById('omni-input') as HTMLInputElement | null;
  if (omniInput) {
    omniInput.oninput = () => {
      state.omniText = omniInput.value;
      updateSuggestionsDom();
    };
    omniInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void handleAnalyzeTyped(state.omniText);
      }
    };
    wireSuggestionButtons(appEl);
  }

  document.getElementById('btn-analyze')?.addEventListener('click', () => {
    void handleAnalyzeTyped(state.omniText);
  });

  document.getElementById('btn-open-photo')?.addEventListener('click', async () => {
    if (!(await ensureUnlocked())) return;
    state.photoStatus = '';
    state.photoUrl = '';
    state.photoHint = '';
    state.modal = 'photo';
    render();
  });

  document.getElementById('btn-open-recap')?.addEventListener('click', async () => {
    if (!(await ensureUnlocked())) return;
    state.recapDate = todayDateStr();
    state.recapStage = 'input';
    state.recapStatus = '';
    state.modal = 'recap';
    render();
  });

  appEl.querySelectorAll<HTMLButtonElement>('[data-recent-id]').forEach((btn) => {
    btn.onclick = () => {
      const m = state.meals.find((x) => x.id === btn.dataset.recentId);
      if (!m) return;
      openEditMeal({ ...m, id: '' });
      if (state.draft) {
        state.draft.editingId = null;
        state.draft.date = todayDateStr();
        state.draft.time = currentTimeStr();
      }
      render();
    };
  });

  appEl.querySelectorAll<HTMLButtonElement>('[data-edit-meal]').forEach((btn) => {
    btn.onclick = () => {
      const m = state.meals.find((x) => x.id === btn.dataset.editMeal);
      if (m) openEditMeal(m);
    };
  });

  // History tab
  document.getElementById('btn-export-30d-csv')?.addEventListener('click', () => {
    downloadTextFile(`caltrack-${todayDateStr()}.csv`, serializeMealsCsv(state.meals));
  });

  document.getElementById('btn-load-months')?.addEventListener('click', async () => {
    if (!state.serverStatus.authenticated || !state.settings.gistId) return;
    state.archiveLoading = true;
    render();
    try {
      state.archiveMonths = await listGistArchiveMonths(state.settings.gistId);
      state.settings.gistAuthError = false;
      saveSettings(state.settings);
    } catch (err) {
      const e = err as Error & { authError?: boolean };
      if (e.authError) state.settings.gistAuthError = true;
      state.syncStatus = e.message;
    } finally {
      state.archiveLoading = false;
      render();
    }
  });

  appEl.querySelectorAll<HTMLButtonElement>('[data-archive-month]').forEach((btn) => {
    btn.onclick = async () => {
      const month = btn.dataset.archiveMonth!;
      state.archiveLoading = true;
      render();
      try {
        const res = await fetchArchiveMonthFromGist(state.settings.gistId, month);
        state.selectedArchiveMonth = month;
        state.archiveMeals = res.meals;
        state.archiveCsv = res.rawCsv;
      } finally {
        state.archiveLoading = false;
        render();
      }
    };
  });

  document.getElementById('btn-download-archive-csv')?.addEventListener('click', () => {
    if (!state.archiveCsv) return;
    downloadTextFile(`${state.selectedArchiveMonth}.csv`, state.archiveCsv);
  });

  // Settings tab
  if (state.tab === 'settings') {
    wireBodyStatsCalculator('set', true);
  }

  document.getElementById('btn-save-targets')?.addEventListener('click', () => {
    state.profile.age = Number((document.getElementById('set-age') as HTMLInputElement).value) || state.profile.age;
    state.profile.sex = ((document.getElementById('set-sex') as HTMLSelectElement).value as 'male' | 'female') || state.profile.sex;
    state.profile.heightCm = Number((document.getElementById('set-height') as HTMLInputElement).value) || state.profile.heightCm;
    state.profile.weightKg = Number((document.getElementById('set-weight') as HTMLInputElement).value) || state.profile.weightKg;
    state.profile.activity = Number((document.getElementById('set-activity') as HTMLSelectElement).value) || state.profile.activity;
    state.profile.targetKcal = Number((document.getElementById('set-kcal') as HTMLInputElement).value) || state.profile.targetKcal;
    state.profile.targetProteinG = Number((document.getElementById('set-p') as HTMLInputElement).value) || state.profile.targetProteinG;
    state.profile.targetFatG = Number((document.getElementById('set-f') as HTMLInputElement).value) || state.profile.targetFatG;
    state.profile.targetCarbsG = Number((document.getElementById('set-c') as HTMLInputElement).value) || state.profile.targetCarbsG;
    state.profile.manualOverride = true;
    saveProfile(state.profile);
    state.syncStatus = 'Targets saved on device.';
    render();
  });

  document.getElementById('btn-unlock-app')?.addEventListener('click', async () => {
    const passcode = (document.getElementById('set-passcode') as HTMLInputElement | null)?.value ?? '';
    try {
      await unlockSession(passcode);
      state.serverStatus = await fetchServerStatus();
      if (!state.settings.gistId && state.serverStatus.gistId) {
        state.settings.gistId = state.serverStatus.gistId;
        saveSettings(state.settings);
      }
      state.syncStatus = 'Device unlocked (HttpOnly session).';
    } catch (err) {
      state.syncStatus = err instanceof Error ? err.message : 'Unlock failed';
    }
    render();
  });

  document.getElementById('btn-lock-app')?.addEventListener('click', async () => {
    await logoutSession();
    state.serverStatus = await fetchServerStatus();
    state.syncStatus = 'Device locked.';
    render();
  });

  document.getElementById('set-paid-fallback')?.addEventListener('change', (e) => {
    state.settings.allowPaidFallback = (e.target as HTMLInputElement).checked;
    saveSettings(state.settings);
    state.syncStatus = state.settings.allowPaidFallback
      ? 'Paid fallback (SiliconFlow) enabled.'
      : 'Paid fallback (SiliconFlow) disabled.';
    render();
  });

  const readGistInputs = () => {
    state.settings.gistId = (document.getElementById('set-gist-id') as HTMLInputElement).value.trim();
    saveSettings(state.settings);
  };

  document.getElementById('btn-create-gist')?.addEventListener('click', async () => {
    readGistInputs();
    try {
      const id = await createPrivateGist({
        profile: state.profile,
        meals: state.meals,
        cache: state.cache,
      });
      state.settings.gistId = id;
      state.settings.gistAuthError = false;
      saveSettings(state.settings);
      state.syncStatus = `Created Private Gist ${id}`;
    } catch (err) {
      state.syncStatus = err instanceof Error ? err.message : 'Failed to create Gist';
    }
    render();
  });

  document.getElementById('btn-sync-gist')?.addEventListener('click', () => {
    readGistInputs();
    void runBackgroundSync();
  });

  document.getElementById('btn-restore-gist')?.addEventListener('click', async () => {
    readGistInputs();
    try {
      const restored = await restoreFromGist(state.settings.gistId);
      if (restored.profile) state.profile = restored.profile;
      state.meals = restored.meals;
      state.cache = restored.cache;
      state.settings.gistAuthError = false;
      saveSettings(state.settings);
      state.syncStatus = `Restored ${restored.meals.length} meals from Gist.`;
    } catch (err) {
      state.syncStatus = err instanceof Error ? err.message : 'Restore failed';
    }
    render();
  });

  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    downloadTextFile(
      `caltrack-backup-${todayDateStr()}.json`,
      JSON.stringify({ profile: state.profile, meals: state.meals, cache: state.cache }, null, 2),
      'application/json'
    );
  });

  // Modals
  document.getElementById('btn-close-modal')?.addEventListener('click', () => {
    state.modal = 'none';
    state.draft = null;
    state.recapPhotos = [];
    render();
  });

  if (state.modal === 'photo') wirePhotoModal();
  if (state.modal === 'confirm') wireConfirmModal();
  if (state.modal === 'recap') wireRecapModal();
}

function wirePhotoModal() {
  const urlInput = document.getElementById('photo-url-input') as HTMLInputElement | null;
  const hintInput = document.getElementById('photo-hint-input') as HTMLInputElement | null;
  if (urlInput) {
    urlInput.oninput = () => {
      state.photoUrl = urlInput.value;
    };
  }
  if (hintInput) {
    hintInput.oninput = () => {
      state.photoHint = hintInput.value;
    };
  }

  const runPhotoScan = async (imageSource: { file?: Blob; url?: string }) => {
    if (state.photoBusy) return;
    const hint = (hintInput?.value ?? state.photoHint).trim();
    state.photoHint = hint;
    state.photoBusy = true;
    state.photoStatus = '';
    render();
    let tempImage: string | undefined;
    try {
      let detectedTime = currentTimeStr();
      if (imageSource.file) {
        detectedTime = await extractPhotoTime(imageSource.file);
        tempImage = await compressPhotoInRam(imageSource.file);
      } else if (imageSource.url) {
        const res = await tryCompressImageUrlInRam(imageSource.url);
        tempImage = res.dataUrl ?? res.directUrl;
      }
      if (!tempImage) throw new Error('No image provided');

      const aiRes = await analyzeWithAiWaterfall({
        imageUrlOrData: tempImage,
        photoHint: hint,
        settings: state.settings,
      });
      if (state.modal !== 'photo') return;
      for (const item of aiRes.items) void learnCacheItem(item.selected);
      state.photoBusy = false;
      openConfirmFromResolved({
        editingId: null,
        date: todayDateStr(),
        time: detectedTime,
        queryText: hint ? `${aiRes.mealName} (${hint})` : aiRes.mealName,
        name: aiRes.mealName,
        source: aiRes.source,
        items: aiRes.items,
      });
    } catch (err) {
      if (state.modal !== 'photo') return;
      state.photoStatus = err instanceof Error ? err.message : 'Photo scan failed';
      state.photoBusy = false;
      render();
      window.alert(`Scan failed: ${state.photoStatus}`);
    } finally {
      tempImage = undefined; // Zero bytes retained
      state.photoBusy = false;
    }
  };

  document.getElementById('photo-file-input')?.addEventListener('change', (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) void runPhotoScan({ file });
  });

  urlInput?.addEventListener('paste', (e) => {
    if (state.photoBusy) return;
    const items = (e as ClipboardEvent).clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          e.preventDefault();
          void runPhotoScan({ file: blob });
          return;
        }
      }
    }
  });

  const submitUrl = () => {
    const url = (urlInput?.value ?? state.photoUrl).trim();
    state.photoUrl = url;
    if (!url) {
      state.photoStatus = 'Pick a photo file or paste an image URL first.';
      render();
      return;
    }
    void runPhotoScan({ url });
  };

  document.getElementById('btn-scan-url')?.addEventListener('click', submitUrl);
  for (const el of [urlInput, hintInput]) {
    el?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitUrl();
      }
    });
  }
}

function wireConfirmModal() {
  const d = state.draft;
  if (!d) return;

  document.getElementById('draft-date')?.addEventListener('change', (e) => {
    d.date = (e.target as HTMLInputElement).value || d.date;
    render();
  });
  document.getElementById('draft-time')?.addEventListener('change', (e) => {
    d.time = (e.target as HTMLInputElement).value || d.time;
  });
  appEl.querySelectorAll<HTMLButtonElement>('[data-slot-time]').forEach((btn) => {
    btn.onclick = () => {
      d.time = btn.dataset.slotTime || d.time;
      render();
    };
  });

  const bindDraftNum = (id: string, key: 'kcal' | 'proteinG' | 'fatG' | 'carbsG', intOnly = false) => {
    document.getElementById(id)?.addEventListener('input', (e) => {
      const raw = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(raw) && raw >= 0) {
        d[key] = intOnly ? Math.round(raw) : round1(raw);
      }
    });
  };
  bindDraftNum('draft-kcal', 'kcal', true);
  bindDraftNum('draft-p', 'proteinG');
  bindDraftNum('draft-f', 'fatG');
  bindDraftNum('draft-c', 'carbsG');

  const draftQueryEl = document.getElementById('draft-query') as HTMLInputElement | null;
  draftQueryEl?.addEventListener('input', () => {
    d.queryText = draftQueryEl.value;
    d.name = draftQueryEl.value;
  });
  draftQueryEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      d.queryText = draftQueryEl.value;
      void handleAnalyzeTyped(draftQueryEl.value, d.editingId);
    }
  });

  document.getElementById('btn-recalc')?.addEventListener('click', () => {
    const q = draftQueryEl?.value ?? d.queryText;
    d.queryText = q;
    void handleAnalyzeTyped(q, d.editingId);
  });

  document.getElementById('btn-ask-ai')?.addEventListener('click', async () => {
    const q = (draftQueryEl?.value ?? d.queryText).trim();
    if (!q || d.busy) return;
    if (!(await ensureUnlocked())) return;
    d.busy = true;
    d.note = undefined;
    render();
    try {
      const aiRes = await analyzeWithAiWaterfall({ text: q, settings: state.settings });
      for (const item of aiRes.items) void learnCacheItem(item.selected);
      d.busy = false;
      openConfirmFromResolved({
        editingId: d.editingId,
        date: d.date,
        time: d.time,
        queryText: q,
        name: aiRes.mealName,
        source: aiRes.source,
        items: aiRes.items,
      });
    } catch (err) {
      d.note = `AI failed (${err instanceof Error ? err.message : 'error'}). Edit numbers manually.`;
      d.busy = false;
      render();
    } finally {
      if (state.draft) state.draft.busy = false;
    }
  });

  appEl.querySelectorAll<HTMLSelectElement>('[data-sub-select]').forEach((sel) => {
    sel.onchange = () => {
      const idx = Number(sel.dataset.subSelect);
      const item = d.items[idx];
      const next = item?.candidates.find((c) => c.id === sel.value);
      if (!item || !next) return;
      item.selected = next;
      recalcDraftMacrosFromItems();
      render();
    };
  });

  appEl.querySelectorAll<HTMLButtonElement>('[data-sub-qty]').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.subQty);
      const delta = Number(btn.dataset.delta);
      const item = d.items[idx];
      if (!item) return;
      item.qty = Math.max(0.25, round1(item.qty + delta));
      recalcDraftMacrosFromItems();
      render();
    };
  });

  appEl.querySelectorAll<HTMLInputElement>('[data-sub-qty-input]').forEach((input) => {
    input.oninput = () => {
      const idx = Number(input.dataset.subQtyInput);
      const item = d.items[idx];
      const val = Number(input.value);
      if (!item || !Number.isFinite(val) || val <= 0) return;
      item.qty = round1(val);
      recalcDraftMacrosFromItems();
      const setVal = (id: string, v: number) => {
        const el = document.getElementById(id) as HTMLInputElement | null;
        if (el) el.value = String(v);
      };
      setVal('draft-kcal', d.kcal);
      setVal('draft-p', d.proteinG);
      setVal('draft-f', d.fatG);
      setVal('draft-c', d.carbsG);
      const sumEl = appEl.querySelector(`[data-sub-summary="${idx}"]`);
      if (sumEl) {
        sumEl.textContent = `${Math.round(item.selected.kcal * item.qty)} kcal · P ${round1(item.selected.proteinG * item.qty)}g · F ${round1(item.selected.fatG * item.qty)}g · C ${round1(item.selected.carbsG * item.qty)}g`;
      }
    };
    input.onchange = () => {
      const idx = Number(input.dataset.subQtyInput);
      const item = d.items[idx];
      if (!item) return;
      item.qty = Math.max(0.25, round1(Number(input.value) || 0.25));
      recalcDraftMacrosFromItems();
      render();
    };
  });

  appEl.querySelectorAll<HTMLButtonElement>('[data-sub-del]').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.subDel);
      d.items.splice(idx, 1);
      recalcDraftMacrosFromItems();
      render();
    };
  });

  document.getElementById('btn-delete-meal')?.addEventListener('click', async () => {
    if (!d.editingId) return;
    await deleteMealById(d.editingId);
    state.meals = state.meals.filter((m) => m.id !== d.editingId);
    state.modal = 'none';
    state.draft = null;
    render();
    void runBackgroundSync();
  });

  const saveDraftMeal = async () => {
    const queryText = (document.getElementById('draft-query') as HTMLInputElement).value.trim();
    const name = queryText || d.name;
    const kcal = Math.max(0, Math.round(Number((document.getElementById('draft-kcal') as HTMLInputElement).value) || 0));
    const proteinG = Math.max(0, round1(Number((document.getElementById('draft-p') as HTMLInputElement).value) || 0));
    const fatG = Math.max(0, round1(Number((document.getElementById('draft-f') as HTMLInputElement).value) || 0));
    const carbsG = Math.max(0, round1(Number((document.getElementById('draft-c') as HTMLInputElement).value) || 0));
    const date = (document.getElementById('draft-date') as HTMLInputElement | null)?.value || d.date;
    const time = (document.getElementById('draft-time') as HTMLInputElement | null)?.value || d.time;

    const meal: MealEntry = {
      id: d.editingId ?? `meal-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date,
      time,
      name,
      rawQuery: queryText || name,
      source: d.source,
      multiplier: 1,
      kcal,
      proteinG,
      fatG,
      carbsG,
      items: d.items,
    };

    await upsertMeal(meal);
    const idx = state.meals.findIndex((m) => m.id === meal.id);
    if (idx >= 0) state.meals[idx] = meal;
    else state.meals.unshift(meal);

    state.omniText = '';
    state.modal = 'none';
    state.draft = null;
    render();
    void runBackgroundSync();
  };
  document.getElementById('btn-save-meal')?.addEventListener('click', saveDraftMeal);
  document.getElementById('btn-save-meal-top')?.addEventListener('click', saveDraftMeal);
}

function wireRecapModal() {
  if (state.recapStage === 'input') {
    document.getElementById('recap-date')?.addEventListener('change', (e) => {
      state.recapDate = (e.target as HTMLInputElement).value || todayDateStr();
    });

    document.getElementById('btn-recap-yesterday')?.addEventListener('click', () => {
      const y = new Date();
      y.setDate(y.getDate() - 1);
      state.recapDate = todayDateStr(y);
      render();
    });

    document.getElementById('recap-text')?.addEventListener('input', (e) => {
      state.recapText = (e.target as HTMLTextAreaElement).value;
    });

    document.getElementById('recap-files')?.addEventListener('change', async (e) => {
      const files = Array.from((e.target as HTMLInputElement).files ?? []);
      for (const file of files) {
        const time = await extractPhotoTime(file);
        state.recapPhotos.push({
          id: `rp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          file,
          name: file.name || 'Photo',
          time,
          hint: '',
        });
      }
      render();
    });

    appEl.querySelectorAll<HTMLInputElement>('[data-rphoto-time]').forEach((el) => {
      el.onchange = () => {
        const idx = Number(el.dataset.rphotoTime);
        if (state.recapPhotos[idx]) state.recapPhotos[idx].time = el.value || state.recapPhotos[idx].time;
      };
    });

    appEl.querySelectorAll<HTMLInputElement>('[data-rphoto-hint]').forEach((el) => {
      el.oninput = () => {
        const idx = Number(el.dataset.rphotoHint);
        if (state.recapPhotos[idx]) state.recapPhotos[idx].hint = el.value;
      };
    });

    appEl.querySelectorAll<HTMLButtonElement>('[data-rphoto-del]').forEach((btn) => {
      btn.onclick = () => {
        state.recapPhotos.splice(Number(btn.dataset.rphotoDel), 1);
        render();
      };
    });

    document.getElementById('btn-recap-analyze')?.addEventListener('click', async () => {
      const textEl = document.getElementById('recap-text') as HTMLTextAreaElement | null;
      if (textEl) state.recapText = textEl.value;
      const lines = parseRecapText(state.recapText);

      if (state.recapPhotos.length === 0 && lines.length === 0) {
        state.recapStatus = 'Add at least 1 photo or 1 meal line first.';
        render();
        return;
      }

      state.recapBusy = true;
      state.recapStatus = '';
      render();

      const rows: RecapMealRow[] = [];
      const errors: string[] = [];
      const photosToScan = state.recapPhotos.slice();

      try {
        for (const p of photosToScan) {
          let tempImg: string | undefined;
          try {
            tempImg = await compressPhotoInRam(p.file);
            const aiRes = await analyzeWithAiWaterfall({
              imageUrlOrData: tempImg,
              photoHint: p.hint,
              settings: state.settings,
            });
            for (const it of aiRes.items) void learnCacheItem(it.selected);
            const totals = sumMealTotals(
              aiRes.items.map((it) => ({
                kcal: Math.round(it.selected.kcal * it.qty),
                proteinG: round1(it.selected.proteinG * it.qty),
                fatG: round1(it.selected.fatG * it.qty),
                carbsG: round1(it.selected.carbsG * it.qty),
              }))
            );
            rows.push({
              id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              time: p.time,
              name: aiRes.mealName,
              rawQuery: p.hint ? `${aiRes.mealName} (${p.hint})` : aiRes.mealName,
              source: aiRes.source,
              multiplier: 1,
              items: aiRes.items,
              ...totals,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'scan failed';
            errors.push(`${p.name}: ${msg}`);
            rows.push({
              id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              time: p.time,
              name: p.hint ? `Photo (${p.hint})` : `Photo Meal (${p.time})`,
              rawQuery: p.hint || p.name,
              source: 'manual',
              multiplier: 1,
              items: [],
              kcal: 0,
              proteinG: 0,
              fatG: 0,
              carbsG: 0,
            });
          } finally {
            tempImg = undefined;
          }
        }
        state.recapPhotos = [];

        for (const line of lines) {
          const res = await resolveTypedMeal(line.cleanFoodQuery, {
            cache: state.cache,
            tempoTuples: state.tempoTuples,
            settings: state.settings,
            onCacheLearn: (c) => {
              void learnCacheItem(c);
            },
          });
          if (res.aiError) errors.push(`${line.cleanFoodQuery}: ${res.aiError}`);
          const totals = sumMealTotals(
            res.items.map((it) => ({
              kcal: Math.round(it.selected.kcal * it.qty),
              proteinG: round1(it.selected.proteinG * it.qty),
              fatG: round1(it.selected.fatG * it.qty),
              carbsG: round1(it.selected.carbsG * it.qty),
            }))
          );
          rows.push({
            id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            time: line.time,
            name: res.mealName,
            rawQuery: line.cleanFoodQuery,
            source: res.sourceSummary,
            multiplier: 1,
            items: res.items,
            ...totals,
          });
        }

        rows.sort((a, b) => a.time.localeCompare(b.time));
        state.recapItems = rows;
        state.recapStatus = errors.length > 0 ? `Review note: ${errors.join(' | ')}` : '';
        state.recapStage = 'review';
      } finally {
        state.recapBusy = false;
        render();
      }
    });
    return;
  }

  // Stage: review
  const recomputeRecapRow = (row: RecapMealRow) => {
    if (row.items.length === 0) return;
    const raw = row.items.reduce(
      (acc, it) => ({
        kcal: acc.kcal + it.selected.kcal * it.qty,
        proteinG: acc.proteinG + it.selected.proteinG * it.qty,
        fatG: acc.fatG + it.selected.fatG * it.qty,
        carbsG: acc.carbsG + it.selected.carbsG * it.qty,
      }),
      { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }
    );
    row.kcal = Math.max(0, Math.round(raw.kcal * row.multiplier));
    row.proteinG = Math.max(0, round1(raw.proteinG * row.multiplier));
    row.fatG = Math.max(0, round1(raw.fatG * row.multiplier));
    row.carbsG = Math.max(0, round1(raw.carbsG * row.multiplier));
  };

  appEl.querySelectorAll<HTMLInputElement>('[data-ritem-time]').forEach((el) => {
    el.onchange = () => {
      const idx = Number(el.dataset.ritemTime);
      if (state.recapItems[idx]) state.recapItems[idx].time = el.value || state.recapItems[idx].time;
    };
  });

  appEl.querySelectorAll<HTMLInputElement>('[data-ritem-name]').forEach((el) => {
    el.oninput = () => {
      const idx = Number(el.dataset.ritemName);
      if (state.recapItems[idx]) state.recapItems[idx].name = el.value;
    };
  });

  appEl.querySelectorAll<HTMLSelectElement>('[data-ritem-cand]').forEach((sel) => {
    sel.onchange = () => {
      const idx = Number(sel.dataset.ritemCand);
      const row = state.recapItems[idx];
      const next = row?.items[0]?.candidates.find((c) => c.id === sel.value);
      if (!row || !next) return;
      row.items[0].selected = next;
      row.name = next.name;
      row.source = next.source;
      recomputeRecapRow(row);
      render();
    };
  });

  appEl.querySelectorAll<HTMLButtonElement>('[data-ritem-mult]').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.ritemMult);
      const row = state.recapItems[idx];
      if (!row) return;
      const prevMult = row.multiplier || 1;
      const nextMult = Number(btn.dataset.val) || 1;
      row.multiplier = nextMult;
      if (row.items.length > 0) {
        recomputeRecapRow(row);
      } else {
        const factor = nextMult / prevMult;
        row.kcal = Math.round(row.kcal * factor);
        row.proteinG = round1(row.proteinG * factor);
        row.fatG = round1(row.fatG * factor);
        row.carbsG = round1(row.carbsG * factor);
      }
      render();
    };
  });

  appEl.querySelectorAll<HTMLInputElement>('[data-ritem-kcal]').forEach((el) => {
    el.onchange = () => {
      const idx = Number(el.dataset.ritemKcal);
      const row = state.recapItems[idx];
      if (!row) return;
      const nextKcal = Math.max(0, Math.round(Number(el.value) || 0));
      if (row.kcal > 0) {
        const ratio = nextKcal / row.kcal;
        row.proteinG = round1(row.proteinG * ratio);
        row.fatG = round1(row.fatG * ratio);
        row.carbsG = round1(row.carbsG * ratio);
      }
      row.kcal = nextKcal;
      render();
    };
  });

  appEl.querySelectorAll<HTMLButtonElement>('[data-ritem-del]').forEach((btn) => {
    btn.onclick = () => {
      state.recapItems.splice(Number(btn.dataset.ritemDel), 1);
      render();
    };
  });

  document.getElementById('btn-recap-back')?.addEventListener('click', () => {
    state.recapStage = 'input';
    render();
  });

  document.getElementById('btn-recap-save-top')?.addEventListener('click', () => {
    document.getElementById('btn-recap-save')?.click();
  });

  document.getElementById('btn-recap-save')?.addEventListener('click', async () => {
    for (const row of state.recapItems) {
      const meal: MealEntry = {
        id: `meal-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: state.recapDate,
        time: row.time,
        name: row.name.trim() || 'Logged Meal',
        rawQuery: row.rawQuery,
        source: row.source,
        multiplier: row.multiplier,
        kcal: row.kcal,
        proteinG: row.proteinG,
        fatG: row.fatG,
        carbsG: row.carbsG,
        items: row.items.length > 0 ? row.items : undefined,
      };
      await upsertMeal(meal);
      state.meals.unshift(meal);
    }
    state.recapText = '';
    state.recapItems = [];
    state.recapPhotos = [];
    state.recapStatus = '';
    state.recapStage = 'input';
    state.modal = 'none';
    state.tab = 'today';
    render();
    void runBackgroundSync();
  });
}

async function boot() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  }
  void requestPersistentStorage();

  const [meals, cache, srvStatus] = await Promise.all([
    loadMeals(),
    loadFoodCache(),
    fetchServerStatus(),
  ]);
  state.meals = meals;
  state.cache = cache;
  state.serverStatus = srvStatus;
  if (!state.settings.gistId && srvStatus.gistId) {
    state.settings.gistId = srvStatus.gistId;
    saveSettings(state.settings);
  }
  render();

  // Lazy-load compacted 7,795-food international DB
  fetch('./tempo-compact.json')
    .then((r) => (r.ok ? r.json() : []))
    .then((tuples: CompactFoodTuple[]) => {
      state.tempoTuples = tuples;
      if (state.omniText.trim().length >= 2) updateSuggestionsDom();
    })
    .catch(() => undefined);

  if (srvStatus.authenticated && srvStatus.gistConfigured && state.settings.gistId) {
    void runBackgroundSync();
  }
}

void boot();

// Passcode popup: asked when user taps Photo Scan / Night Recap (before camera), and on any 401.
async function ensureUnlocked(): Promise<boolean> {
  state.serverStatus = await fetchServerStatus();
  if (state.serverStatus.authenticated) return true;
  if (!state.serverStatus.passcodeConfigured) {
    window.alert('Server passcode is not set yet (APP_PASSCODE).');
    return false;
  }
  let msg = 'Enter app passcode to use AI';
  for (let i = 0; i < 3; i++) {
    const code = window.prompt(msg);
    if (!code) return false;
    try {
      await unlockSession(code.trim());
      state.serverStatus = await fetchServerStatus();
      return true;
    } catch {
      msg = `Wrong passcode (${i + 1}/3). Try again`;
    }
  }
  return false;
}
setUnlockHook(ensureUnlocked);
