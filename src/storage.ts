import {
  computeTargets,
  parseMealsCsv,
  partitionMealsBy30Days,
  serializeMealsCsv,
} from './core.ts';
import type {
  AppSettings,
  FoodCandidate,
  MealEntry,
  ServerStatus,
  UserProfile,
} from './types.ts';

const DB_NAME = 'calorie_tracker_v1';
const DB_VERSION = 1;
const STORE_MEALS = 'meals_recent';
const STORE_CACHE = 'food_cache';

const KEY_PROFILE = 'ct_profile_v1';
const KEY_SETTINGS = 'ct_settings_v1';
const KEY_FALLBACK_MEALS = 'ct_meals_fallback_v1';
const KEY_FALLBACK_CACHE = 'ct_cache_fallback_v1';

export function defaultProfile(): UserProfile {
  const base = {
    age: 27,
    sex: 'male' as const,
    heightCm: 173,
    weightKg: 74,
    activity: 1.55,
    goal: 'cut' as const,
  };
  return {
    ...base,
    ...computeTargets(base),
    manualOverride: false,
    onboarded: false,
  };
}

export function defaultSettings(): AppSettings {
  return {
    allowPaidFallback: true,
    gistId: '',
  };
}

export function loadProfile(): UserProfile {
  const def = defaultProfile();
  try {
    const raw = localStorage.getItem(KEY_PROFILE);
    if (!raw) return def;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    if (!parsed || typeof parsed !== 'object') return def;
    const posNum = (v: unknown, fallback: number, minZero = false): number =>
      typeof v === 'number' && Number.isFinite(v) && (minZero ? v >= 0 : v > 0) ? v : fallback;
    return {
      age: posNum(parsed.age, def.age),
      sex: parsed.sex === 'female' ? 'female' : parsed.sex === 'male' ? 'male' : def.sex,
      heightCm: posNum(parsed.heightCm, def.heightCm),
      weightKg: posNum(parsed.weightKg, def.weightKg),
      activity: posNum(parsed.activity, def.activity),
      goal:
        parsed.goal === 'cut' || parsed.goal === 'maintain' || parsed.goal === 'bulk'
          ? parsed.goal
          : def.goal,
      targetKcal: posNum(parsed.targetKcal, def.targetKcal),
      targetProteinG: posNum(parsed.targetProteinG, def.targetProteinG),
      targetFatG: posNum(parsed.targetFatG, def.targetFatG),
      targetCarbsG: posNum(parsed.targetCarbsG, def.targetCarbsG, true),
      manualOverride: Boolean(parsed.manualOverride),
      onboarded: Boolean(parsed.onboarded),
    };
  } catch {
    return def;
  }
}

export function saveProfile(profile: UserProfile): void {
  localStorage.setItem(KEY_PROFILE, JSON.stringify(profile));
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY_SETTINGS);
    if (!raw) return defaultSettings();
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: AppSettings = {
      allowPaidFallback: parsed.allowPaidFallback !== false,
      gistId: typeof parsed.gistId === 'string' ? parsed.gistId : '',
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : undefined,
      gistAuthError: Boolean(parsed.gistAuthError),
    };
    // Scrub legacy plaintext client secrets if present from earlier versions
    if ('groqKey' in parsed || 'siliconflowKey' in parsed || 'githubToken' in parsed) {
      localStorage.setItem(KEY_SETTINGS, JSON.stringify(clean));
    }
    return clean;
  } catch {
    return defaultSettings();
  }
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(KEY_SETTINGS, JSON.stringify(settings));
}

export async function requestPersistentStorage(): Promise<void> {
  try {
    await navigator.storage?.persist?.();
  } catch {
    // Best-effort only
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MEALS)) {
          db.createObjectStore(STORE_MEALS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          db.createObjectStore(STORE_CACHE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetAll<T>(storeName: string, fallbackKey: string): Promise<T[]> {
  const db = await openIdb();
  if (!db) {
    try {
      return JSON.parse(localStorage.getItem(fallbackKey) ?? '[]') as T[];
    } catch {
      return [];
    }
  }
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => resolve([]);
  });
}

async function idbPutAll<T extends { id: string }>(
  storeName: string,
  items: T[],
  fallbackKey: string,
  replaceAll = false
): Promise<void> {
  const db = await openIdb();
  if (!db) {
    if (replaceAll) {
      localStorage.setItem(fallbackKey, JSON.stringify(items));
    } else {
      const existing = await idbGetAll<T>(storeName, fallbackKey);
      const map = new Map(existing.map((i) => [i.id, i]));
      for (const item of items) map.set(item.id, item);
      localStorage.setItem(fallbackKey, JSON.stringify(Array.from(map.values())));
    }
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (replaceAll) store.clear();
    for (const item of items) store.put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
  });
}

async function idbDeleteById(storeName: string, id: string, fallbackKey: string): Promise<void> {
  const db = await openIdb();
  if (!db) {
    const existing = await idbGetAll<{ id: string }>(storeName, fallbackKey);
    localStorage.setItem(fallbackKey, JSON.stringify(existing.filter((x) => x.id !== id)));
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
  });
}

export async function loadMeals(): Promise<MealEntry[]> {
  const rows = await idbGetAll<MealEntry>(STORE_MEALS, KEY_FALLBACK_MEALS);
  return rows.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
}

export async function upsertMeal(meal: MealEntry): Promise<void> {
  await idbPutAll(STORE_MEALS, [meal], KEY_FALLBACK_MEALS, false);
}

export async function replaceAllHotMeals(meals: MealEntry[]): Promise<void> {
  await idbPutAll(STORE_MEALS, meals, KEY_FALLBACK_MEALS, true);
}

export async function deleteMealById(id: string): Promise<void> {
  await idbDeleteById(STORE_MEALS, id, KEY_FALLBACK_MEALS);
}

export async function loadFoodCache(): Promise<FoodCandidate[]> {
  return idbGetAll<FoodCandidate>(STORE_CACHE, KEY_FALLBACK_CACHE);
}

export async function saveFoodCacheItem(item: FoodCandidate): Promise<void> {
  await idbPutAll(STORE_CACHE, [item], KEY_FALLBACK_CACHE, false);
}

export async function replaceFoodCache(items: FoodCandidate[]): Promise<void> {
  await idbPutAll(STORE_CACHE, items, KEY_FALLBACK_CACHE, true);
}

export async function fetchServerStatus(): Promise<ServerStatus> {
  try {
    const res = await fetch('./api/status', { credentials: 'same-origin' });
    if (!res.ok) throw new Error('status failed');
    return (await res.json()) as ServerStatus;
  } catch {
    return {
      passcodeConfigured: false,
      authenticated: false,
      groqConfigured: false,
      siliconflowConfigured: false,
      gistConfigured: false,
      gistId: '',
    };
  }
}

export async function unlockSession(passcode: string): Promise<void> {
  const res = await fetch('./api/unlock', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Unlock failed (HTTP ${res.status})`);
  }
}

export async function logoutSession(): Promise<void> {
  await fetch('./api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
}

interface GistResponse {
  id: string;
  files: Record<string, { filename: string; content?: string; raw_url?: string }>;
}

async function callGistProxy<T>(payload: Record<string, unknown>): Promise<T> {
  const res = await fetch('./api/gist', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.status === 401 || res.status === 403) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    const err = new Error(data.error || `Auth error (${res.status})`) as Error & {
      authError?: boolean;
    };
    err.authError = true;
    throw err;
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `GitHub Gist HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function createPrivateGist(state: {
  profile: UserProfile;
  meals: MealEntry[];
  cache: FoodCandidate[];
}): Promise<string> {
  const data = await callGistProxy<{ id: string }>({
    action: 'create',
    description: 'Personal Calorie & Macro Tracker PWA Backup (Hot 30d JSON + Cold CSV)',
    files: {
      'profile.json': { content: JSON.stringify(state.profile, null, 2) },
      'recent-30d.json': { content: JSON.stringify(state.meals, null, 2) },
      'food-cache.json': { content: JSON.stringify(state.cache, null, 2) },
    },
  });
  return data.id;
}

export async function syncWithGist(state: {
  settings: AppSettings;
  profile: UserProfile;
  meals: MealEntry[];
  cache: FoodCandidate[];
}): Promise<{ hotMeals: MealEntry[]; archivedCount: number; syncedAt: string }> {
  const { gistId } = state.settings;
  if (!gistId.trim()) {
    throw new Error('Configure Gist ID in Settings (or click Create Private Gist) first.');
  }

  const { hot, archiveByMonth } = partitionMealsBy30Days(state.meals);
  const existing = await callGistProxy<GistResponse>({ action: 'get', gistId });

  const filesPatch: Record<string, { content: string }> = {
    'profile.json': { content: JSON.stringify(state.profile, null, 2) },
    'recent-30d.json': { content: JSON.stringify(hot, null, 2) },
    'food-cache.json': { content: JSON.stringify(state.cache, null, 2) },
  };

  let archivedCount = 0;
  for (const [monthKey, olderMeals] of Object.entries(archiveByMonth)) {
    const filename = `${monthKey}.csv`;
    const prevCsv = existing.files[filename]?.content ?? '';
    const prevRows = prevCsv ? parseMealsCsv(prevCsv) : [];
    const byId = new Map<string, MealEntry>();
    for (const r of prevRows) byId.set(r.id, r);
    for (const m of olderMeals) {
      byId.set(m.id, m);
      archivedCount++;
    }
    const merged = Array.from(byId.values()).sort((a, b) =>
      `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)
    );
    filesPatch[filename] = { content: serializeMealsCsv(merged) };
  }

  await callGistProxy<{ ok: boolean }>({ action: 'patch', gistId, files: filesPatch });

  if (archivedCount > 0) {
    await replaceAllHotMeals(hot);
  }

  return {
    hotMeals: hot,
    archivedCount,
    syncedAt: new Date().toISOString(),
  };
}

export async function listGistArchiveMonths(gistId: string): Promise<string[]> {
  const gist = await callGistProxy<GistResponse>({ action: 'get', gistId });
  return Object.keys(gist.files)
    .filter((f) => /^\d{4}-\d{2}\.csv$/.test(f))
    .map((f) => f.replace('.csv', ''))
    .sort((a, b) => b.localeCompare(a));
}

export async function fetchArchiveMonthFromGist(
  gistId: string,
  monthKey: string
): Promise<{ meals: MealEntry[]; rawCsv: string }> {
  const gist = await callGistProxy<GistResponse>({ action: 'get', gistId });
  const file = gist.files[`${monthKey}.csv`];
  if (!file) return { meals: [], rawCsv: '' };
  let rawCsv = file.content ?? '';
  if (!rawCsv && file.raw_url) {
    const rawRes = await callGistProxy<{ content: string }>({
      action: 'fetchRaw',
      rawUrl: file.raw_url,
    });
    rawCsv = rawRes.content;
  }
  return { meals: parseMealsCsv(rawCsv), rawCsv };
}

export async function restoreFromGist(
  gistId: string
): Promise<{ profile: UserProfile | null; meals: MealEntry[]; cache: FoodCandidate[] }> {
  const gist = await callGistProxy<GistResponse>({ action: 'get', gistId });
  const readJson = async <T>(name: string): Promise<T | null> => {
    const f = gist.files[name];
    if (!f) return null;
    let text = f.content ?? '';
    if (!text && f.raw_url) {
      const rawRes = await callGistProxy<{ content: string }>({
        action: 'fetchRaw',
        rawUrl: f.raw_url,
      });
      text = rawRes.content;
    }
    return text ? (JSON.parse(text) as T) : null;
  };

  const profile = await readJson<UserProfile>('profile.json');
  const meals = (await readJson<MealEntry[]>('recent-30d.json')) ?? [];
  const cache = (await readJson<FoodCandidate[]>('food-cache.json')) ?? [];

  if (profile) saveProfile(profile);
  await replaceAllHotMeals(meals);
  await replaceFoodCache(cache);

  return { profile, meals, cache };
}

export function downloadTextFile(filename: string, content: string, mimeType = 'text/csv'): void {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
