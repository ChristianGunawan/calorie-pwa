import {
  currentTimeStr,
  extractLeadingQuantity,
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

export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODEL = 'meta-llama/llama-4-scout-17b-16e-instruct';
export const DEFAULT_SILICONFLOW_URL = 'https://api.siliconflow.com/v1/chat/completions';
export const DEFAULT_SILICONFLOW_MODEL = 'Qwen/Qwen2.5-VL-7B-Instruct';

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
  url: string
): Promise<{ dataUrl?: string; directUrl?: string }> {
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) return { directUrl: url };
    const blob = await res.blob();
    const dataUrl = await compressPhotoInRam(blob);
    return { dataUrl };
  } catch {
    return { directUrl: url };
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

export async function searchTier2Apis(
  query: string,
  fetchImpl: typeof fetch = fetch
): Promise<FoodCandidate[]> {
  const q = query.trim();
  if (!q) return [];
  const results: FoodCandidate[] = [];

  const usdaTask = (async () => {
    try {
      const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=DEMO_KEY&query=${encodeURIComponent(q)}&pageSize=3`;
      const res = await fetchWithTimeout(url, undefined, 4500, fetchImpl);
      if (!res.ok) return;
      const data = (await res.json()) as {
        foods?: Array<{
          fdcId: number;
          description: string;
          servingSize?: number;
          servingSizeUnit?: string;
          foodNutrients?: Array<{ nutrientId: number; value: number }>;
        }>;
      };
      for (const f of data.foods ?? []) {
        const byId = new Map((f.foodNutrients ?? []).map((n) => [n.nutrientId, Number(n.value) || 0]));
        const kcal = Math.round(byId.get(1008) ?? 0);
        if (kcal <= 0) continue;
        results.push({
          id: `usda-${f.fdcId}`,
          name: f.description,
          servingLabel: f.servingSize ? `${f.servingSize}${f.servingSizeUnit ?? 'g'}` : '100g',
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

      await Promise.all(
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
          const preferServing = p.nutriments['energy-kcal_serving'] != null;
          const kcal = Math.round(normalizeOffNutriment(p.nutriments, 'energy-kcal', preferServing));
          if (kcal <= 0) return;
          results.push({
            id: `off-${code}`,
            name: p.brands ? `${p.product_name ?? q} (${p.brands})` : p.product_name ?? q,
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
  return results;
}

function extractJsonObject(rawText: string): Record<string, unknown> {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidate = fenced ? fenced[1] : rawText;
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

async function callChatCompletion(params: {
  url: string;
  apiKey: string;
  model: string;
  messages: unknown[];
  source: 'groq' | 'siliconflow';
  fetchImpl: typeof fetch;
}): Promise<AiParsedMeal> {
  const res = await fetchWithTimeout(
    params.url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        messages: params.messages,
        temperature: 0.2,
        max_tokens: 700,
      }),
    },
    18000,
    params.fetchImpl
  );

  if (!res.ok) {
    const err = new Error(`${params.source} HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content ?? '';
  const parsed = extractJsonObject(content);
  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items: MealSubItem[] = rawItems.map((raw, idx) => {
    const obj = raw as Record<string, unknown>;
    const name = String(obj.name ?? `Item ${idx + 1}`);
    const cand: FoodCandidate = {
      id: `${params.source}-${Date.now()}-${idx}`,
      name,
      servingLabel: String(obj.servingLabel ?? '1 serving'),
      kcal: Math.max(0, Math.round(Number(obj.kcal) || 0)),
      proteinG: Math.max(0, round1(Number(obj.proteinG) || 0)),
      fatG: Math.max(0, round1(Number(obj.fatG) || 0)),
      carbsG: Math.max(0, round1(Number(obj.carbsG) || 0)),
      source: params.source,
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
    mealName: String(parsed.mealName ?? items.map((i) => i.selected.name).join(' + ')),
    source: params.source,
    items,
  };
}

/**
 * Tier 3 (Groq free tier) -> Tier 4 (SiliconFlow paid fallback only if opted-in).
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

  let groqErr: unknown = null;
  if (params.settings.groqKey.trim()) {
    try {
      return await callChatCompletion({
        url: GROQ_URL,
        apiKey: params.settings.groqKey.trim(),
        model: GROQ_MODEL,
        messages,
        source: 'groq',
        fetchImpl,
      });
    } catch (err) {
      groqErr = err;
    }
  } else {
    groqErr = new Error('Missing Groq API key');
  }

  if (params.settings.allowPaidFallback && params.settings.siliconflowKey.trim()) {
    return await callChatCompletion({
      url: params.settings.siliconflowUrl.trim() || DEFAULT_SILICONFLOW_URL,
      apiKey: params.settings.siliconflowKey.trim(),
      model: params.settings.siliconflowModel.trim() || DEFAULT_SILICONFLOW_MODEL,
      messages,
      source: 'siliconflow',
      fetchImpl,
    });
  }

  throw groqErr instanceof Error ? groqErr : new Error('AI lookup failed');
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
    const { qty, cleanQuery } = extractLeadingQuantity(part);
    const localHits = searchLocalFoods(cleanQuery, deps.cache, deps.tempoTuples, 6);
    if (localHits.length > 0) {
      usedSources.add(localHits[0].source);
      subItems.push({
        id: `part-${idx}-${Date.now()}`,
        query: part,
        selected: localHits[0],
        qty,
        candidates: localHits,
      });
      continue;
    }

    if (!deps.skipRemote) {
      const apiHits = await searchTier2Apis(cleanQuery, deps.fetchImpl);
      if (apiHits.length > 0) {
        usedSources.add(apiHits[0].source);
        deps.onCacheLearn?.(apiHits[0]);
        subItems.push({
          id: `part-${idx}-${Date.now()}`,
          query: part,
          selected: apiHits[0],
          qty,
          candidates: apiHits,
        });
        continue;
      }
    }

    unmatchedParts.push(part);
  }

  let aiError: string | undefined;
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
    } catch (err) {
      aiError = err instanceof Error ? err.message : 'Lookup failed';
    }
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
