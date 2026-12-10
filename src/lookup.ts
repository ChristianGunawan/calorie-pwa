import {
  currentTimeStr,
  extractLeadingQuantity,
  parseFoodQuantity,
  round1,
  searchLocalFoods,
  splitComboQuery,
} from './core.ts';
import type {
  AppSettings,
  CompactFoodTuple,
  FoodCandidate,
  FoodSource,
  MealSubItem,
} from './types.ts';

export const AI_PROXY_URL = './api/ai';

/** Set by the UI: prompts for passcode, returns true if unlocked. */
let unlockHook: (() => Promise<boolean>) | null = null;
export function setUnlockHook(fn: () => Promise<boolean>): void {
  unlockHook = fn;
}

export interface AiParsedMeal {
  mealName: string;
  source: 'groq' | 'siliconflow';
  items: MealSubItem[];
}

/**
 * Best-effort zero-dependency EXIF DateTimeOriginal reader (returns HH:mm),
 * falling back to File.lastModified or current local time.
 */
export async function extractPhotoTime(file: File | Blob): Promise<string> {
  try {
    const buf = await file.slice(0, 65536).arrayBuffer();
    const ascii = new TextDecoder('latin1').decode(buf);
    const match = /\b20\d{2}:\d{2}:\d{2} (\d{2}):(\d{2}):\d{2}\b/.exec(ascii);
    if (match) {
      const hh = Number(match[1]);
      const mm = Number(match[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      }
    }
  } catch {
    // Ignore EXIF read failures and fall back to lastModified
  }
  const f = file as Partial<File>;
  if (typeof f.lastModified === 'number' && f.lastModified > 0) {
    return currentTimeStr(new Date(f.lastModified));
  }
  return currentTimeStr();
}

export async function compressPhotoInRam(
  input: File | Blob,
  maxDim = 800,
  quality = 0.78
): Promise<string> {
  const objectUrl = URL.createObjectURL(input);
  const canvas = document.createElement('canvas');
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image'));
      el.src = objectUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(objectUrl);
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function tryCompressImageUrlInRam(
  url: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ dataUrl?: string; directUrl?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error('Invalid image URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only https:// image URLs are supported.');
  }
  try {
    const res = await fetchWithTimeout(parsed.href, { mode: 'cors' }, 8000, fetchImpl);
    if (!res.ok) return { directUrl: parsed.href };
    const blob = await res.blob();
    if (blob.type && !blob.type.startsWith('image/')) {
      throw new Error('URL does not point to an image.');
    }
    const dataUrl = await compressPhotoInRam(blob);
    return { dataUrl };
  } catch (err) {
    if (err instanceof Error && err.message === 'URL does not point to an image.') throw err;
    return { directUrl: parsed.href };
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeOffNutriment(
  nutriments: Record<string, unknown>,
  key: string,
  preferServing: boolean
): number {
  const servingVal = Number(nutriments[`${key}_serving`]);
  const per100Val = Number(nutriments[`${key}_100g`] ?? nutriments[key]);
  if (preferServing && Number.isFinite(servingVal)) return servingVal;
  return Number.isFinite(per100Val) ? per100Val : 0;
}

const CONDIMENT_FILTER_RE = /\b(?:sauce|dipping|seasoning|dressing|powder|mix)\b/i;
const STRICT_UNIT_SET = new Set(['g', 'ml', 'tsp', 'tbsp', 'cup', 'oz', 'slice']);

function isCondimentMismatch(name: string, query: string): boolean {
  const m = CONDIMENT_FILTER_RE.exec(name);
  if (!m) return false;
  return !new RegExp(`\\b${m[0]}\\b`, 'i').test(query);
}

function servingMatchesUnit(servingLabel: string, unit: string): boolean {
  const s = servingLabel.toLowerCase();
  switch (unit) {
    case 'g':
    case 'ml':
      return /\b100\s*(?:g|ml)\b/.test(s);
    case 'slice':
      return /\bslices?\b/.test(s);
    case 'tsp':
      return /\b(?:tsp|teaspoons?)\b/.test(s);
    case 'tbsp':
      return /\b(?:tbsp|tablespoons?)\b/.test(s);
    case 'cup':
      return /\bcups?\b/.test(s);
    case 'oz':
      return /\boz\b/.test(s);
    case 'skewer':
      return /\bskewers?\b/.test(s);
    case 'scoop':
      return /\bscoops?\b/.test(s);
    case 'bowl':
      return /\b(?:bowl|plate|serving|order)\b/.test(s);
    case 'pc':
      return /\b(?:pcs?|pieces?|egg|eggs|rice ball)\b/.test(s) || /^1\b/.test(s);
    default:
      return true;
  }
}

const SERVING_COUNT_RE: Record<string, RegExp> = {
  pc: /\b(\d+(?:\.\d+)?)\s*(?:pcs?|pieces?)\b/i,
  slice: /\b(\d+(?:\.\d+)?)\s*slices?\b/i,
  skewer: /\b(\d+(?:\.\d+)?)\s*skewers?\b/i,
  scoop: /\b(\d+(?:\.\d+)?)\s*scoops?\b/i,
  tbsp: /\b(\d+(?:\.\d+)?)\s*(?:tbsp|tablespoons?)\b/i,
  tsp: /\b(\d+(?:\.\d+)?)\s*(?:tsp|teaspoons?)\b/i,
  cup: /\b(\d+(?:\.\d+)?)\s*cups?\b/i,
  oz: /\b(\d+(?:\.\d+)?)\s*oz\b/i,
  pack: /\b(\d+(?:\.\d+)?)\s*packs?\b/i,
};

function extractServingUnitCount(servingLabel: string, unit: string): number | null {
  const re = SERVING_COUNT_RE[unit];
  if (!re) return null;
  const m = re.exec(servingLabel);
  const val = m ? Number(m[1]) : NaN;
  return Number.isFinite(val) && val > 0 ? val : null;
}

function pickBestUnitMatch(
  hits: FoodCandidate[],
  parsed: { qty: number; grams?: number; unit?: string }
): { selected: FoodCandidate; qty: number } | null {
  if (hits.length === 0) return null;
  if (parsed.grams) {
    for (const h of hits) {
      const m = /\b(\d+(?:\.\d+)?)\s*(?:g|ml)\b/i.exec(h.servingLabel);
      if (m) {
        const base = Number(m[1]);
        if (base > 0) {
          return { selected: h, qty: Math.max(0.05, Math.round((parsed.grams / base) * 100) / 100) };
        }
      }
    }
    return null;
  }
  if (parsed.unit && STRICT_UNIT_SET.has(parsed.unit)) {
    const matched = hits.find((h) => servingMatchesUnit(h.servingLabel, parsed.unit!));
    if (matched) {
      const baseCount = extractServingUnitCount(matched.servingLabel, parsed.unit) ?? 1;
      const scaledQty =
        baseCount > 1 ? Math.max(0.05, Math.round((parsed.qty / baseCount) * 100) / 100) : parsed.qty;
      return { selected: matched, qty: scaledQty };
    }
    return null;
  }
  const top = hits[0];
  if (parsed.unit) {
    const baseCount = extractServingUnitCount(top.servingLabel, parsed.unit);
    if (baseCount && baseCount > 1 && servingMatchesUnit(top.servingLabel, parsed.unit)) {
      return {
        selected: top,
        qty: Math.max(0.05, Math.round((parsed.qty / baseCount) * 100) / 100),
      };
    }
  }
  return { selected: top, qty: parsed.qty };
}

export async function searchTier2Apis(
  query: string,
  fetchImpl: typeof fetch = fetch
): Promise<FoodCandidate[]> {
  const q = query.trim();
  if (!q) return [];
  const usdaResults: FoodCandidate[] = [];
  const offResults: FoodCandidate[] = [];

  const usdaTask = (async () => {
    try {
      const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=DEMO_KEY&query=${encodeURIComponent(q)}&pageSize=3`;
      const res = await fetchWithTimeout(url, undefined, 4500, fetchImpl);
      if (!res.ok) return;
      const data = (await res.json()) as {
        foods?: Array<{
          fdcId: number;
          description: string;
          foodNutrients?: Array<{ nutrientId: number; value: number }>;
        }>;
      };
      for (const f of data.foods ?? []) {
        const byId = new Map((f.foodNutrients ?? []).map((n) => [n.nutrientId, Number(n.value) || 0]));
        const kcal = Math.round(byId.get(1008) ?? 0);
        if (kcal <= 0) continue;
        if (isCondimentMismatch(f.description, q)) continue;
        usdaResults.push({
          id: `usda-${f.fdcId}`,
          name: f.description,
          servingLabel: '100g',
          kcal,
          proteinG: round1(byId.get(1003) ?? 0),
          fatG: round1(byId.get(1004) ?? 0),
          carbsG: round1(byId.get(1005) ?? 0),
          source: 'usda',
        });
      }
    } catch {
      // Ignore network/timeout on free public Tier 2
    }
  })();

  const offTask = (async () => {
    try {
      const searchUrl = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=3`;
      const searchRes = await fetchWithTimeout(searchUrl, undefined, 4500, fetchImpl);
      if (!searchRes.ok) return;
      const searchData = (await searchRes.json()) as {
        hits?: Array<{ code?: string; product_name?: string; product_name_en?: string }>;
      };
      const topCodes = (searchData.hits ?? [])
        .map((h) => h.code)
        .filter((c): c is string => Boolean(c))
        .slice(0, 2);

      await Promise.allSettled(
        topCodes.map(async (code) => {
          const prodUrl = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=product_name,brands,nutriments,serving_size`;
          const prodRes = await fetchWithTimeout(prodUrl, undefined, 4500, fetchImpl);
          if (!prodRes.ok) return;
          const prodData = (await prodRes.json()) as {
            product?: {
              product_name?: string;
              brands?: string;
              serving_size?: string;
              nutriments?: Record<string, unknown>;
            };
          };
          const p = prodData.product;
          if (!p?.nutriments) return;
          const preferServing = Number(p.nutriments['energy-kcal_serving']) > 0;
          const kcal = Math.round(normalizeOffNutriment(p.nutriments, 'energy-kcal', preferServing));
          if (kcal <= 0) return;
          const offName = p.brands ? `${p.product_name ?? q} (${p.brands})` : p.product_name ?? q;
          if (isCondimentMismatch(offName, q)) return;
          offResults.push({
            id: `off-${code}`,
            name: offName,
            servingLabel: preferServing && p.serving_size ? p.serving_size : '100g',
            kcal,
            proteinG: round1(normalizeOffNutriment(p.nutriments, 'proteins', preferServing)),
            fatG: round1(normalizeOffNutriment(p.nutriments, 'fat', preferServing)),
            carbsG: round1(normalizeOffNutriment(p.nutriments, 'carbohydrates', preferServing)),
            source: 'off',
          });
        })
      );
    } catch {
      // Ignore network/timeout on free public Tier 2
    }
  })();

  await Promise.all([usdaTask, offTask]);
  return [...usdaResults, ...offResults];
}

function extractJsonObject(rawText: string): Record<string, unknown> {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(withoutThink);
  const candidate = fenced ? fenced[1] : withoutThink;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('AI response did not contain JSON');
  }
  return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
}

function buildAiMessages(params: { text?: string; imageUrlOrData?: string; photoHint?: string }) {
  const systemPrompt =
    'You are a nutrition estimator. Return ONLY valid JSON with no markdown or extra prose: ' +
    '{"mealName":"short descriptive meal name","items":[{"name":"item name","servingLabel":"1 serving","qty":1,"kcal":0,"proteinG":0,"fatG":0,"carbsG":0}]}. ' +
    'Use realistic standard portions (Japan, Indonesia, US). If user says they left soup/broth/rice behind, subtract/reduce macros accordingly.';

  const userParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [];

  if (params.imageUrlOrData) {
    const hintText = params.photoHint?.trim()
      ? ` Additional user note: "${params.photoHint.trim()}".`
      : '';
    userParts.push({
      type: 'text',
      text: `Estimate calories and protein/fat/carbs for every distinct food item visible in this meal photo.${hintText}`,
    });
    userParts.push({
      type: 'image_url',
      image_url: { url: params.imageUrlOrData },
    });
  } else {
    userParts.push({
      type: 'text',
      text: `Estimate calories and protein/fat/carbs for this meal: "${params.text ?? ''}"`,
    });
  }

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userParts },
  ];
}

function parseAiMealContent(content: string, source: 'groq' | 'siliconflow'): AiParsedMeal {
  const parsed = extractJsonObject(content);
  const rawItems = (Array.isArray(parsed.items) ? parsed.items : []).filter(
    (raw): raw is Record<string, unknown> => Boolean(raw && typeof raw === 'object')
  );
  const items: MealSubItem[] = rawItems.map((obj, idx) => {
    const name = String(obj.name ?? `Item ${idx + 1}`);
    const cand: FoodCandidate = {
      id: `${source}-${Date.now()}-${idx}`,
      name,
      servingLabel: String(obj.servingLabel ?? '1 serving'),
      kcal: Math.max(0, Math.round(Number(obj.kcal) || 0)),
      proteinG: Math.max(0, round1(Number(obj.proteinG) || 0)),
      fatG: Math.max(0, round1(Number(obj.fatG) || 0)),
      carbsG: Math.max(0, round1(Number(obj.carbsG) || 0)),
      source,
    };
    return {
      id: `sub-${idx}-${Date.now()}`,
      query: name,
      selected: cand,
      qty: Math.max(0.25, Number(obj.qty) || 1),
      candidates: [cand],
    };
  });

  if (items.length === 0) {
    throw new Error('AI returned zero food items');
  }

  return {
    mealName: String(parsed.mealName ?? '').trim() || items.map((i) => i.selected.name).join(' + '),
    source,
    items,
  };
}

/**
 * Tier 3/4 via same-origin encrypted Worker proxy (/api/ai). Zero API keys on client.
 */
export async function analyzeWithAiWaterfall(params: {
  text?: string;
  imageUrlOrData?: string;
  photoHint?: string;
  settings: AppSettings;
  fetchImpl?: typeof fetch;
}): Promise<AiParsedMeal> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const messages = buildAiMessages(params);

  const call = () =>
    fetchWithTimeout(
      AI_PROXY_URL,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages,
          allowPaidFallback: params.settings.allowPaidFallback,
        }),
      },
      22000,
      fetchImpl
    );
  let res = await call();
  // Locked? Ask for passcode once (popup), then retry.
  if (res.status === 401 && unlockHook && (await unlockHook())) res = await call();

  const payload = (await res.json().catch(() => ({}))) as {
    source?: 'groq' | 'siliconflow';
    content?: string;
    error?: string;
  };

  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('Wrong or missing passcode.');
    }
    if (res.status === 503) {
      throw new Error(payload.error || 'Server AI secrets not configured yet.');
    }
    throw new Error(payload.error || `AI proxy HTTP ${res.status}`);
  }

  const source = payload.source === 'siliconflow' ? 'siliconflow' : 'groq';
  return parseAiMealContent(payload.content ?? '', source);
}

export async function resolveTypedMeal(
  rawQuery: string,
  deps: {
    cache: FoodCandidate[];
    tempoTuples: CompactFoodTuple[];
    settings: AppSettings;
    fetchImpl?: typeof fetch;
    onCacheLearn?: (candidate: FoodCandidate) => void;
    skipRemote?: boolean;
  }
): Promise<{
  mealName: string;
  items: MealSubItem[];
  sourceSummary: string;
  aiError?: string;
}> {
  const parts = splitComboQuery(rawQuery);
  const subItems: MealSubItem[] = [];
  const unmatchedParts: string[] = [];
  const usedSources = new Set<FoodSource>();

  for (let idx = 0; idx < parts.length; idx++) {
    const part = parts[idx];
    const parsedQty = parseFoodQuantity(part);
    const localHits = searchLocalFoods(parsedQty.cleanQuery, deps.cache, deps.tempoTuples, 6, true);
    const localPick = pickBestUnitMatch(localHits, parsedQty);
    if (localPick) {
      usedSources.add(localPick.selected.source);
      subItems.push({
        id: `part-${idx}-${Date.now()}`,
        query: part,
        selected: localPick.selected,
        qty: localPick.qty,
        candidates: localHits,
      });
      continue;
    }

    if (!deps.skipRemote) {
      const apiHits = await searchTier2Apis(parsedQty.cleanQuery, deps.fetchImpl);
      const apiPick = pickBestUnitMatch(apiHits, parsedQty);
      if (apiPick) {
        usedSources.add(apiPick.selected.source);
        deps.onCacheLearn?.(apiPick.selected);
        subItems.push({
          id: `part-${idx}-${Date.now()}`,
          query: part,
          selected: apiPick.selected,
          qty: apiPick.qty,
          candidates: apiHits,
        });
        continue;
      }
    }

    unmatchedParts.push(part);
  }

  let aiError: string | undefined;
  let aiSolvedUnmatched = false;
  if (unmatchedParts.length > 0 && !deps.skipRemote) {
    try {
      const aiRes = await analyzeWithAiWaterfall({
        text: unmatchedParts.join(', '),
        settings: deps.settings,
        fetchImpl: deps.fetchImpl,
      });
      usedSources.add(aiRes.source);
      for (const item of aiRes.items) {
        deps.onCacheLearn?.(item.selected);
        subItems.push(item);
      }
      aiSolvedUnmatched = true;
    } catch (err) {
      aiError = err instanceof Error ? err.message : 'Lookup failed';
    }
  }

  if (!aiSolvedUnmatched && unmatchedParts.length > 0) {
    for (let uIdx = 0; uIdx < unmatchedParts.length; uIdx++) {
      const uPart = unmatchedParts[uIdx];
      const { qty, cleanQuery } = extractLeadingQuantity(uPart);
      const fallback: FoodCandidate = {
        id: `manual-${Date.now()}-${uIdx}`,
        name: cleanQuery || uPart,
        servingLabel: '1 serving',
        kcal: 0,
        proteinG: 0,
        fatG: 0,
        carbsG: 0,
        source: 'manual',
      };
      subItems.push({
        id: `part-manual-${uIdx}-${Date.now()}`,
        query: uPart,
        selected: fallback,
        qty,
        candidates: [fallback],
      });
    }
    usedSources.add('manual');
  }

  if (subItems.length === 0) {
    const fallback: FoodCandidate = {
      id: `manual-${Date.now()}`,
      name: rawQuery.trim() || 'Custom Meal',
      servingLabel: '1 serving',
      kcal: 0,
      proteinG: 0,
      fatG: 0,
      carbsG: 0,
      source: 'manual',
    };
    subItems.push({
      id: `part-0-${Date.now()}`,
      query: rawQuery,
      selected: fallback,
      qty: 1,
      candidates: [fallback],
    });
    usedSources.add('manual');
  }

  return {
    mealName:
      subItems.length === 1
        ? subItems[0].selected.name
        : subItems.map((i) => (i.qty !== 1 ? `${i.qty}x ${i.selected.name}` : i.selected.name)).join(' + '),
    items: subItems,
    sourceSummary: Array.from(usedSources).join('+'),
    aiError,
  };
}
