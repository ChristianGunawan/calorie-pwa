import {
  computeTargets,
  parseMealsCsv,
  partitionMealsBy30Days,
  serializeMealsCsv,
} from './core.ts';
import { DEFAULT_SILICONFLOW_MODEL, DEFAULT_SILICONFLOW_URL } from './lookup.ts';
import type { AppSettings, FoodCandidate, MealEntry, UserProfile } from './types.ts';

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
    groqKey: '',
    siliconflowKey: '',
    siliconflowUrl: DEFAULT_SILICONFLOW_URL,
    siliconflowModel: DEFAULT_SILICONFLOW_MODEL,
    allowPaidFallback: false,
    githubToken: '',
    gistId: '',
  };
}

export function loadProfile(): UserProfile {
  try {
    const raw = localStorage.getItem(KEY_PROFILE);
    if (!raw) return defaultProfile();
    return { ...defaultProfile(), ...(JSON.parse(raw) as Partial<UserProfile>) };
  } catch {
    return defaultProfile();
  }
}

export function saveProfile(profile: UserProfile): void {
  localStorage.setItem(KEY_PROFILE, JSON.stringify(profile));
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY_SETTINGS);
    if (!raw) return defaultSettings();
    return { ...defaultSettings(), ...(JSON.parse(raw) as Partial<AppSettings>) };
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

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
    'Content-Type': 'application/json',
  };
}

interface GistResponse {
  id: string;
  files: Record<string, { filename: string; content?: string; raw_url?: string }>;
}

async function fetchGist(gistId: string, token: string): Promise<GistResponse> {
  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`, {
    headers: githubHeaders(token),
  });
  if (res.status === 401 || res.status === 403) {
    const err = new Error(`GitHub auth error (${res.status})`) as Error & { authError?: boolean };
    err.authError = true;
    throw err;
  }
  if (!res.ok) throw new Error(`GitHub Gist read HTTP ${res.status}`);
  return (await res.json()) as GistResponse;
}

export async function createPrivateGist(
  githubToken: string,
  state: { profile: UserProfile; meals: MealEntry[]; cache: FoodCandidate[] }
): Promise<string> {
  const res = await fetch('https://api.github.com/gists', {
    method: 'POST',
    headers: githubHeaders(githubToken),
    body: JSON.stringify({
      description: 'Personal Calorie & Macro Tracker PWA Backup (Hot 30d JSON + Cold CSV)',
      public: false,
      files: {
        'profile.json': { content: JSON.stringify(state.profile, null, 2) },
        'recent-30d.json': { content: JSON.stringify(state.meals, null, 2) },
        'food-cache.json': { content: JSON.stringify(state.cache, null, 2) },
      },
    }),
  });
  if (res.status === 401 || res.status === 403) {
    const err = new Error(`GitHub auth error (${res.status})`) as Error & { authError?: boolean };
    err.authError = true;
    throw err;
  }
  if (!res.ok) throw new Error(`Failed to create Gist (HTTP ${res.status})`);
  const data = (await res.json()) as GistResponse;
  return data.id;
}

export async function syncWithGist(state: {
  settings: AppSettings;
  profile: UserProfile;
  meals: MealEntry[];
  cache: FoodCandidate[];
}): Promise<{ hotMeals: MealEntry[]; archivedCount: number; syncedAt: string }> {
  const { githubToken, gistId } = state.settings;
  if (!githubToken.trim() || !gistId.trim()) {
    throw new Error('Configure GitHub token and Gist ID in Settings first.');
  }

  const { hot, archiveByMonth } = partitionMealsBy30Days(state.meals);
  const existing = await fetchGist(gistId, githubToken);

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

  const patchRes = await fetch(
    `https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`,
    {
      method: 'PATCH',
      headers: githubHeaders(githubToken),
      body: JSON.stringify({ files: filesPatch }),
    }
  );
  if (patchRes.status === 401 || patchRes.status === 403) {
    const err = new Error(`GitHub auth error (${patchRes.status})`) as Error & { authError?: boolean };
    err.authError = true;
    throw err;
  }
  if (!patchRes.ok) throw new Error(`GitHub Gist sync HTTP ${patchRes.status}`);

  // Only prune >30d rows from hot IndexedDB after remote Gist write succeeded
  if (archivedCount > 0) {
    await replaceAllHotMeals(hot);
  }

  return {
    hotMeals: hot,
    archivedCount,
    syncedAt: new Date().toISOString(),
  };
}

export async function listGistArchiveMonths(
  gistId: string,
  githubToken: string
): Promise<string[]> {
  const gist = await fetchGist(gistId, githubToken);
  return Object.keys(gist.files)
    .filter((f) => /^\d{4}-\d{2}\.csv$/.test(f))
    .map((f) => f.replace('.csv', ''))
    .sort((a, b) => b.localeCompare(a));
}

export async function fetchArchiveMonthFromGist(
  gistId: string,
  githubToken: string,
  monthKey: string
): Promise<{ meals: MealEntry[]; rawCsv: string }> {
  const gist = await fetchGist(gistId, githubToken);
  const file = gist.files[`${monthKey}.csv`];
  if (!file) return { meals: [], rawCsv: '' };
  let rawCsv = file.content ?? '';
  if (!rawCsv && file.raw_url) {
    const res = await fetch(file.raw_url);
    if (res.ok) rawCsv = await res.text();
  }
  return { meals: parseMealsCsv(rawCsv), rawCsv };
}

export async function restoreFromGist(
  gistId: string,
  githubToken: string
): Promise<{ profile: UserProfile | null; meals: MealEntry[]; cache: FoodCandidate[] }> {
  const gist = await fetchGist(gistId, githubToken);
  const readJson = async <T>(name: string): Promise<T | null> => {
    const f = gist.files[name];
    if (!f) return null;
    const text = f.content ?? (f.raw_url ? await (await fetch(f.raw_url)).text() : '');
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
