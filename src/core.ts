import { PRESET_FOODS, type PresetFood } from './presets.ts';
import type {
  CompactFoodTuple,
  FoodCandidate,
  GoalMode,
  MacroTotals,
  MealEntry,
  MealSubItem,
  UserProfile,
  WarningStatus,
} from './types.ts';

export const GOAL_OFFSETS: Record<GoalMode, number> = {
  cut: -500,
  maintain: 0,
  bulk: 300,
};

export const MEAL_SLOTS = [
  { id: 'morning', label: 'Morning', time: '08:00' },
  { id: 'am_snack', label: 'AM Snack', time: '10:30' },
  { id: 'lunch', label: 'Lunch', time: '12:30' },
  { id: 'pm_snack', label: 'Snack', time: '15:30' },
  { id: 'dinner', label: 'Dinner', time: '19:00' },
  { id: 'late', label: 'Late', time: '22:00' },
] as const;

export function round1(n: number): number {
  return Math.round((Number(n) || 0) * 10) / 10;
}

export function todayDateStr(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function currentTimeStr(now = new Date()): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export interface TargetBreakdown {
  bmr: number;
  tdee: number;
  rawGoalKcal: number;
  floorApplied: boolean;
  targetKcal: number;
  targetProteinG: number;
  targetFatG: number;
  targetCarbsG: number;
}

/** Mifflin-St Jeor BMR/TDEE + cutting/bulk offset with a 1,200 kcal floor. */
export function computeTargetBreakdown(input: {
  age: number;
  sex: 'male' | 'female';
  heightCm: number;
  weightKg: number;
  activity: number;
  goal: GoalMode;
}): TargetBreakdown {
  const s = input.sex === 'male' ? 5 : -161;
  const bmrRaw = 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.age + s;
  const tdeeRaw = bmrRaw * input.activity;
  const rawGoalKcal = Math.round(tdeeRaw + GOAL_OFFSETS[input.goal]);
  const floorApplied = rawGoalKcal < 1200;
  const targetKcal = Math.max(1200, rawGoalKcal);
  const targetProteinG = Math.round(1.8 * input.weightKg);
  const targetFatG = Math.round((targetKcal * 0.25) / 9);
  const remainingKcal = Math.max(0, targetKcal - targetProteinG * 4 - targetFatG * 9);
  const targetCarbsG = Math.round(remainingKcal / 4);
  return {
    bmr: Math.round(bmrRaw),
    tdee: Math.round(tdeeRaw),
    rawGoalKcal,
    floorApplied,
    targetKcal,
    targetProteinG,
    targetFatG,
    targetCarbsG,
  };
}

export function computeTargets(input: {
  age: number;
  sex: 'male' | 'female';
  heightCm: number;
  weightKg: number;
  activity: number;
  goal: GoalMode;
}): Pick<UserProfile, 'targetKcal' | 'targetProteinG' | 'targetFatG' | 'targetCarbsG'> {
  const { targetKcal, targetProteinG, targetFatG, targetCarbsG } = computeTargetBreakdown(input);
  return { targetKcal, targetProteinG, targetFatG, targetCarbsG };
}

export function sumMealTotals(meals: Pick<MealEntry, 'kcal' | 'proteinG' | 'fatG' | 'carbsG'>[]): MacroTotals {
  return meals.reduce<MacroTotals>(
    (acc, m) => ({
      kcal: Math.round(acc.kcal + m.kcal),
      proteinG: round1(acc.proteinG + m.proteinG),
      fatG: round1(acc.fatG + m.fatG),
      carbsG: round1(acc.carbsG + m.carbsG),
    }),
    { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }
  );
}

export function recomputeMealTotals(
  items: Pick<MealSubItem, 'selected' | 'qty'>[],
  multiplier = 1
): MacroTotals {
  const raw = items.reduce<MacroTotals>(
    (acc, item) => ({
      kcal: acc.kcal + item.selected.kcal * item.qty,
      proteinG: acc.proteinG + item.selected.proteinG * item.qty,
      fatG: acc.fatG + item.selected.fatG * item.qty,
      carbsG: acc.carbsG + item.selected.carbsG * item.qty,
    }),
    { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }
  );
  return {
    kcal: Math.max(0, Math.round(raw.kcal * multiplier)),
    proteinG: Math.max(0, round1(raw.proteinG * multiplier)),
    fatG: Math.max(0, round1(raw.fatG * multiplier)),
    carbsG: Math.max(0, round1(raw.carbsG * multiplier)),
  };
}

export function evaluateBudgetWarnings(
  todayTotals: MacroTotals,
  pendingTotals: MacroTotals,
  profile: Pick<UserProfile, 'targetKcal' | 'targetFatG' | 'targetCarbsG'>
): WarningStatus {
  const combined: MacroTotals = {
    kcal: todayTotals.kcal + pendingTotals.kcal,
    proteinG: todayTotals.proteinG + pendingTotals.proteinG,
    fatG: todayTotals.fatG + pendingTotals.fatG,
    carbsG: todayTotals.carbsG + pendingTotals.carbsG,
  };

  const checks: Array<{ label: string; value: number; target: number; unit: string }> = [
    { label: 'Calories', value: combined.kcal, target: profile.targetKcal, unit: 'kcal' },
    { label: 'Fat', value: combined.fatG, target: profile.targetFatG, unit: 'g' },
    { label: 'Carbs', value: combined.carbsG, target: profile.targetCarbsG, unit: 'g' },
  ];

  const overMsgs: string[] = [];
  const warnMsgs: string[] = [];

  for (const c of checks) {
    if (c.target <= 0) continue;
    const ratio = c.value / c.target;
    if (ratio > 1) {
      overMsgs.push(`${c.label} over by ${round1(c.value - c.target)} ${c.unit}`);
    } else if (ratio >= 0.9) {
      warnMsgs.push(`${c.label} at ${Math.round(ratio * 100)}% of daily target`);
    }
  }

  if (overMsgs.length > 0) return { level: 'over', messages: overMsgs };
  if (warnMsgs.length > 0) return { level: 'warn', messages: warnMsgs };
  return { level: 'ok', messages: [] };
}

function presetToCandidate(p: PresetFood): FoodCandidate {
  return {
    id: p.id,
    name: p.name,
    servingLabel: p.servingLabel,
    kcal: p.kcal,
    proteinG: p.proteinG,
    fatG: p.fatG,
    carbsG: p.carbsG,
    source: 'preset',
  };
}

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const TOKEN_SYNONYMS: Record<string, string[]> = {
  l: ['large', 'oomori'],
  large: ['l', 'oomori'],
  m: ['medium', 'regular', 'namimori'],
  medium: ['m', 'regular'],
  s: ['small', 'mini'],
  small: ['s', 'mini'],
  xl: ['tokumori'],
  tokumori: ['xl'],
  mcd: ['mcdonalds'],
  coke: ['cola', 'coca cola'],
  eggs: ['egg'],
};

function scoreTokens(queryTokens: string[], text: string, minMatched = 1): number {
  const hay = normalizeText(text);
  if (!hay) return 0;
  const hayWords = new Set(hay.split(' '));
  const matchesTerm = (term: string): boolean =>
    term.length <= 2 ? hayWords.has(term) : hay.includes(term);

  let score = 0;
  let matched = 0;
  for (const qt of queryTokens) {
    if (hayWords.has(qt)) {
      matched++;
      score += qt.length >= 3 ? 18 : 12;
      continue;
    }
    if (matchesTerm(qt)) {
      matched++;
      score += qt.length >= 3 ? 10 : 8;
      continue;
    }
    const syns = TOKEN_SYNONYMS[qt];
    if (syns?.some((s) => hayWords.has(s))) {
      matched++;
      score += 12;
    } else if (syns?.some((s) => matchesTerm(s))) {
      matched++;
      score += 8;
    }
  }
  if (matched === 0 || matched < minMatched) return 0;
  if (matched === queryTokens.length) score += 20;
  return score;
}

const UNIT_NORMALIZE: Record<string, string> = {
  g: 'g',
  gram: 'g',
  grams: 'g',
  ml: 'ml',
  pc: 'pc',
  pcs: 'pc',
  piece: 'pc',
  pieces: 'pc',
  slice: 'slice',
  slices: 'slice',
  tsp: 'tsp',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  tbsp: 'tbsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
  cup: 'cup',
  cups: 'cup',
  bowl: 'bowl',
  bowls: 'bowl',
  plate: 'plate',
  plates: 'plate',
  pack: 'pack',
  packs: 'pack',
  bottle: 'bottle',
  bottles: 'bottle',
  can: 'can',
  cans: 'can',
  oz: 'oz',
};

const COUNT_UNIT_RE =
  'pcs?|pieces?|slices?|teaspoons?|tsp|tablespoons?|tbsp|cups?|bowls?|plates?|packs?|bottles?|cans?|oz';

const SEARCH_IGNORE_WORDS = new Set([
  ...Object.keys(UNIT_NORMALIZE),
  'kg',
  'lb',
  'serving',
  'servings',
  'of',
  'with',
  'from',
  'at',
  'the',
  'a',
  'an',
]);

const CONDIMENT_PENALTY_WORDS = [
  'sauce',
  'dipping',
  'seasoning',
  'dressing',
  'powder',
  'mix',
  'broth',
  'soup',
  'milk',
  'butter',
  'oil',
  'jam',
  'squash',
];

export interface ParsedFoodQuantity {
  qty: number;
  grams?: number;
  unit?: string;
  cleanQuery: string;
}

/** Parses leading or trailing count/weight/unit expressions (e.g. "almond 200g", "pizza 2 slices", "2 pcs of apple"). */
export function parseFoodQuantity(part: string): ParsedFoodQuantity {
  const trimmed = part.trim();
  if (!trimmed) return { qty: 1, cleanQuery: '' };

  // 1. Trailing or leading metric weight (200g / 0.5kg / 150 ml)
  const normWeight = (numStr: string, rawUnit: string): { grams: number; unit: 'g' | 'ml' } | null => {
    const val = Number(numStr);
    const u = rawUnit.toLowerCase();
    const isKg = u === 'kg';
    const grams = isKg ? Math.round(val * 1000) : val;
    if (!Number.isFinite(grams) || grams <= 0 || grams > 5000) return null;
    return { grams, unit: u.startsWith('m') ? 'ml' : 'g' };
  };
  const leadWeight = /^(\d+(?:\.\d+)?)\s*(g|grams?|kg|ml)\b\s*(?:of\s+)?(.+)$/i.exec(trimmed);
  if (leadWeight) {
    const w = normWeight(leadWeight[1], leadWeight[2]);
    if (w) return { qty: 1, grams: w.grams, unit: w.unit, cleanQuery: leadWeight[3].trim() };
  }
  const trailWeight = /^(.+?)\s+(\d+(?:\.\d+)?)\s*(g|grams?|kg|ml)$/i.exec(trimmed);
  if (trailWeight) {
    const w = normWeight(trailWeight[2], trailWeight[3]);
    if (w) return { qty: 1, grams: w.grams, unit: w.unit, cleanQuery: trailWeight[1].trim() };
  }

  // 2. Trailing count + unit ("pizza 2 slices", "skippy 1 teaspoon")
  const trailCountUnit = new RegExp(
    `^(.+?)\\s+(\\d+(?:\\.\\d+)?)\\s*[x×]?\\s*(${COUNT_UNIT_RE})$`,
    'i'
  ).exec(trimmed);
  if (trailCountUnit) {
    const val = Number(trailCountUnit[2]);
    if (Number.isFinite(val) && val > 0 && val <= 50) {
      const unit = UNIT_NORMALIZE[trailCountUnit[3].toLowerCase()];
      return { qty: val, unit, cleanQuery: trailCountUnit[1].trim() };
    }
  }

  // 3. Leading half / fraction / numeric count (+ optional unit)
  let qty = 1;
  let body = '';
  const halfMatch = /^half\b(?:\s+(?:a|an|of))?\s+(.+)$/i.exec(trimmed);
  const fracMatch = /^(\d+)\s*\/\s*(\d+)\s+(.+)$/.exec(trimmed);
  const numMatch = /^(\d+(?:\.\d+)?)\s*[x×]?\s+(.+)$/i.exec(trimmed);

  if (halfMatch) {
    qty = 0.5;
    body = halfMatch[1];
  } else if (fracMatch) {
    const den = Number(fracMatch[2]);
    const val = den > 0 ? Number(fracMatch[1]) / den : 0;
    if (!Number.isFinite(val) || val <= 0 || val > 50) return { qty: 1, cleanQuery: trimmed };
    qty = Math.round(val * 100) / 100;
    body = fracMatch[3];
  } else if (numMatch) {
    const val = Number(numMatch[1]);
    if (!Number.isFinite(val) || val <= 0 || val > 50) return { qty: 1, cleanQuery: trimmed };
    qty = val;
    body = numMatch[2];
  } else {
    return { qty: 1, cleanQuery: trimmed };
  }

  const unitPrefix = new RegExp(`^(${COUNT_UNIT_RE})\\s+(?:of\\s+)?`, 'i').exec(body);
  const unit = unitPrefix ? UNIT_NORMALIZE[unitPrefix[1].toLowerCase()] : undefined;
  const rest = (unitPrefix ? body.slice(unitPrefix[0].length) : body).trim();
  return { qty, unit, cleanQuery: rest || body.trim() };
}

export function extractLeadingQuantity(part: string): { qty: number; cleanQuery: string } {
  const { qty, cleanQuery } = parseFoodQuantity(part);
  return { qty, cleanQuery };
}

function adjustCandidateScore(
  qTokens: string[],
  qNorm: string,
  candidateName: string,
  baseScore: number
): number {
  const cleanName = normalizeText(candidateName.replace(/\([^)]*\)/g, ' '));
  if (!cleanName) return baseScore;
  const candWords = cleanName.split(' ').filter(Boolean);
  let score = baseScore;
  if (cleanName === qNorm) score += 40;
  else if (cleanName.startsWith(`${qNorm} `) || candWords[0] === qTokens[0]) score += 14;

  const extraWords = Math.max(0, candWords.length - qTokens.length);
  score -= Math.min(12, extraWords * 2);

  for (const pw of CONDIMENT_PENALTY_WORDS) {
    if (candWords.includes(pw) && !qTokens.includes(pw)) {
      score -= 32;
      break;
    }
  }
  return score;
}

/**
 * Tier 1 instant search across local meal cache, curated international presets
 * (US/ID/JP + ramen archetypes), and compacted tempo-food-db tuples.
 */
export function searchLocalFoods(
  rawQuery: string,
  cache: FoodCandidate[],
  tempoTuples: CompactFoodTuple[],
  limit = 6,
  strict = false
): FoodCandidate[] {
  const { cleanQuery } = parseFoodQuantity(rawQuery);
  const qNorm = normalizeText(cleanQuery);
  if (!qNorm) return [];
  const qTokens = qNorm
    .split(' ')
    .filter((t) => Boolean(t) && !/^\d+(?:\.\d+)?$/.test(t) && !SEARCH_IGNORE_WORDS.has(t));
  if (qTokens.length === 0) return [];
  const qCoreNorm = qTokens.join(' ');

  const scored: Array<{ score: number; candidate: FoodCandidate; group?: string }> = [];

  for (const item of cache) {
    const base = scoreTokens(qTokens, item.name.replace(/\([^)]*\)/g, ' '));
    if (base <= 0) continue;
    const adj = adjustCandidateScore(qTokens, qCoreNorm, item.name, base) + 4;
    if (!strict || adj >= 14) scored.push({ score: adj, candidate: item });
  }

  for (const preset of PRESET_FOODS) {
    const cleanPresetName = preset.name.replace(/\([^)]*\)/g, ' ');
    const searchStr = `${cleanPresetName} ${preset.aliases.join(' ')}`;
    const base = scoreTokens(qTokens, searchStr);
    if (base <= 0) continue;
    let adj = adjustCandidateScore(qTokens, qCoreNorm, preset.name, base) + 2;
    if (preset.aliases.some((a) => normalizeText(a) === qCoreNorm)) adj += 30;
    if (!strict || adj >= 14) {
      scored.push({ score: adj, candidate: presetToCandidate(preset), group: preset.archetypeGroup });
    }
  }

  // ponytail: linear scan over 7,795 tuples takes ~1.5ms on mobile JS; upgrade to trigram index if >50k items.
  const minTempo = strict ? Math.min(2, qTokens.length) : 1;
  for (let i = 0; i < tempoTuples.length; i++) {
    const [name, kcal, proteinG, fatG, carbsG] = tempoTuples[i];
    const base = scoreTokens(qTokens, name, minTempo);
    if (base < 18) continue;
    const adj = adjustCandidateScore(qTokens, qCoreNorm, name, base);
    if (adj >= 14) {
      scored.push({
        score: adj,
        candidate: {
          id: `tempo-${i}`,
          name,
          servingLabel: '100g',
          kcal,
          proteinG,
          fatG,
          carbsG,
          source: 'tempo',
        },
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  const results: FoodCandidate[] = [];
  const seenIds = new Set<string>();
  for (const entry of scored) {
    if (seenIds.has(entry.candidate.id)) continue;
    seenIds.add(entry.candidate.id);
    results.push(entry.candidate);
    if (results.length >= limit) break;
  }

  // Surface archetype siblings (e.g. Tonkotsu/Miso/Left Broth or Coke Zero) for [Change ▾] picker
  const topGroup = scored[0]?.group;
  if (topGroup && results.length < limit) {
    for (const preset of PRESET_FOODS) {
      if (preset.archetypeGroup === topGroup && !seenIds.has(preset.id)) {
        seenIds.add(preset.id);
        results.push(presetToCandidate(preset));
        if (results.length >= limit) break;
      }
    }
  }

  return results;
}

const BRAND_TOKENS = new Set(['mcd', 'mcdonalds', 'matsuya', 'sukiya', 'yoshinoya']);
const FILLER_TOKENS = new Set(['combo', 'set', 'meal', 'the', 'a', 'an', 'from', 'at']);
const SIZE_TOKENS = new Set([
  's',
  'm',
  'l',
  'xl',
  'small',
  'medium',
  'large',
  'regular',
  'mini',
  'oomori',
  'tokumori',
  'namimori',
]);

interface AnchorDef {
  tokens: string[];
  sizable: boolean;
}

const MENU_ANCHORS: AnchorDef[] = [
  { tokens: ['quarter', 'pounder'], sizable: false },
  { tokens: ['double', 'cheeseburger'], sizable: false },
  { tokens: ['filet', 'o', 'fish'], sizable: false },
  { tokens: ['big', 'mac'], sizable: false },
  { tokens: ['coke', 'zero'], sizable: true },
  { tokens: ['coca', 'cola'], sizable: true },
  { tokens: ['chicken', 'mcnuggets'], sizable: false },
  { tokens: ['salad', 'chicken'], sizable: false },
  { tokens: ['chicken', 'breast'], sizable: false },
  { tokens: ['nasi', 'goreng'], sizable: false },
  { tokens: ['ayam', 'goreng'], sizable: false },
  { tokens: ['ayam', 'bakar'], sizable: false },
  { tokens: ['sate', 'ayam'], sizable: false },
  { tokens: ['rendang', 'sapi'], sizable: false },
  { tokens: ['mcchicken'], sizable: false },
  { tokens: ['cheeseburger'], sizable: false },
  { tokens: ['nuggets'], sizable: false },
  { tokens: ['fries'], sizable: true },
  { tokens: ['coke'], sizable: true },
  { tokens: ['cola'], sizable: true },
  { tokens: ['gyudon'], sizable: true },
  { tokens: ['gyumeshi'], sizable: true },
  { tokens: ['curry'], sizable: true },
  { tokens: ['udon'], sizable: true },
  { tokens: ['onsen', 'egg'], sizable: false },
  { tokens: ['ramen'], sizable: false },
  { tokens: ['eggs'], sizable: false },
  { tokens: ['egg'], sizable: false },
  { tokens: ['seaweed'], sizable: false },
  { tokens: ['nori'], sizable: false },
  { tokens: ['chashu'], sizable: false },
  { tokens: ['rice'], sizable: false },
  { tokens: ['onigiri'], sizable: false },
  { tokens: ['indomie'], sizable: false },
  { tokens: ['rendang'], sizable: false },
  { tokens: ['bakso'], sizable: false },
  { tokens: ['tempe'], sizable: false },
  { tokens: ['tahu'], sizable: false },
  { tokens: ['cheerios'], sizable: false },
  { tokens: ['steak'], sizable: false },
];

function splitNaturalClause(clause: string): string[] {
  const words = normalizeText(clause).split(' ').filter(Boolean);
  if (words.length <= 2) return [clause.trim()];

  let brand = '';
  const body: string[] = [];
  for (const w of words) {
    if (!brand && BRAND_TOKENS.has(w)) {
      brand = w;
      continue;
    }
    if (FILLER_TOKENS.has(w)) continue;
    body.push(w);
  }

  interface ParsedChunk {
    qty?: string;
    size?: string;
    anchor: string;
    sizable: boolean;
    hadPrefixSize: boolean;
  }

  const chunks: ParsedChunk[] = [];
  let pendingQty = '';
  let pendingSize = '';
  let i = 0;

  while (i < body.length) {
    const tok = body[i];
    if (/^\d+(?:\.\d+)?x?$/.test(tok)) {
      pendingQty = tok;
      i++;
      continue;
    }
    if (SIZE_TOKENS.has(tok)) {
      pendingSize = tok;
      i++;
      continue;
    }
    const matched = MENU_ANCHORS.find(
      (a) =>
        i + a.tokens.length <= body.length &&
        a.tokens.every((at, offset) => body[i + offset] === at)
    );
    if (!matched) {
      // Unknown phrase: do not mangle natural food descriptions like "homemade chicken soup"
      return [clause.trim()];
    }
    const anchorText = matched.tokens.join(' ');
    i += matched.tokens.length;

    let size = '';
    let hadPrefixSize = false;
    if (matched.sizable && pendingSize) {
      size = pendingSize;
      pendingSize = '';
      hadPrefixSize = true;
    } else if (matched.sizable && i < body.length && SIZE_TOKENS.has(body[i])) {
      // Consume trailing size if user didn't use prefix-size earlier, or if at end of phrase
      const prefixStyleActive = chunks.some((c) => c.hadPrefixSize);
      if (!prefixStyleActive || i === body.length - 1) {
        size = body[i];
        i++;
      }
    }

    chunks.push({
      qty: pendingQty || undefined,
      size: size || undefined,
      anchor: anchorText,
      sizable: matched.sizable,
      hadPrefixSize,
    });
    pendingQty = '';
    if (!matched.sizable) pendingSize = '';
  }

  if (chunks.length <= 1) return [clause.trim()];

  return chunks.map((c) => [c.qty, brand, c.anchor, c.size].filter(Boolean).join(' '));
}

/**
 * Splits explicit combos ("ramen plus egg", "steak, rice") and natural chain combos
 * ("mcd big mac combo L fries L coke") into sub-item query strings.
 */
const COMPOUND_AND_RE =
  /\b(?:mac(?:aroni)?\s+and\s+cheese|fish\s+and\s+chips|peanut\s+butter\s+and\s+jelly|rice\s+and\s+beans|cookies\s+and\s+cream|bread\s+and\s+butter)\b/gi;

export function splitComboQuery(rawQuery: string): string[] {
  const cleaned = rawQuery.trim();
  if (!cleaned) return [];

  const savedCompounds: string[] = [];
  const masked = cleaned.replace(COMPOUND_AND_RE, (m) => {
    const idx = savedCompounds.push(m) - 1;
    return `__CMP_${idx}__`;
  });

  const explicitParts = masked
    .split(/\s*(?:\+|&|(?<!\d),(?!\d)|;|\bplus\b|\band\b|\bwith\b)\s*/i)
    .map((p) => p.replace(/__CMP_(\d+)__/g, (_, i) => savedCompounds[Number(i)] ?? '').trim())
    .filter(Boolean);

  const out: string[] = [];
  for (const part of explicitParts) {
    out.push(...splitNaturalClause(part));
  }
  return out;
}

const CSV_HEADER = 'id,date,time,name,source,multiplier,kcal,protein_g,fat_g,carbs_g';

function csvEscape(value: string | number): string {
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeMealsCsv(meals: MealEntry[]): string {
  const lines = [CSV_HEADER];
  for (const m of meals) {
    lines.push(
      [
        csvEscape(m.id),
        csvEscape(m.date),
        csvEscape(m.time),
        csvEscape(m.name),
        csvEscape(m.source),
        csvEscape(m.multiplier),
        csvEscape(m.kcal),
        csvEscape(m.proteinG),
        csvEscape(m.fatG),
        csvEscape(m.carbsG),
      ].join(',')
    );
  }
  return lines.join('\n');
}

function parseCsvRow(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

export function parseMealsCsv(csv: string): MealEntry[] {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length <= 1) return [];
  const entries: MealEntry[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvRow(lines[i]);
    if (cols.length < 10) continue;
    entries.push({
      id: cols[0],
      date: cols[1],
      time: cols[2],
      name: cols[3],
      source: cols[4],
      multiplier: Number(cols[5]) || 1,
      kcal: Number(cols[6]) || 0,
      proteinG: Number(cols[7]) || 0,
      fatG: Number(cols[8]) || 0,
      carbsG: Number(cols[9]) || 0,
    });
  }
  return entries;
}

const RECAP_SLOT_PATTERNS: Array<{ re: RegExp; time: string }> = [
  { re: /^(?:snack\s+morning|morning\s+snack|am\s+snack)\b/i, time: '10:30' },
  { re: /^(?:afternoon\s+snack|pm\s+snack|afternoon|tea(?:\s+time)?)\b/i, time: '15:30' },
  { re: /^(?:evening\s+snack|midnight(?:\s+snack)?|late\s*night|late|supper|night)\b/i, time: '22:00' },
  { re: /^(?:evening\s+lunch|dinner|evening)\b/i, time: '19:00' },
  { re: /^(?:morning|breakfast)\b/i, time: '08:00' },
  { re: /^(?:brunch)\b/i, time: '11:00' },
  { re: /^(?:lunch)\b/i, time: '12:30' },
  { re: /^(?:snack)\b/i, time: '15:30' },
];

/**
 * Parses a single Night Recap line into an inferred 24h time and clean food query.
 * Supports numbered bullets, 24h/12h times ("15:30", "8.15pm", "9am"), and meal slot words.
 */
export function parseRecapLine(
  rawLine: string,
  defaultTime = '15:30'
): { time: string; cleanFoodQuery: string } | null {
  let line = rawLine.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s*)/, '').trim();
  if (!line) return null;

  let time = defaultTime;
  const timeMatch = /^(\d{1,2})(?:[:.](\d{2})\s*(am|pm)?|\s*(am|pm))\b/i.exec(line);
  if (timeMatch) {
    let hh = Number(timeMatch[1]);
    const mm = timeMatch[2] ? Number(timeMatch[2]) : 0;
    const ampm = (timeMatch[3] || timeMatch[4])?.toLowerCase();
    if (ampm === 'pm' && hh < 12) hh += 12;
    if (ampm === 'am' && hh === 12) hh = 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      line = line.slice(timeMatch[0].length).trim();
    }
  } else {
    for (const slot of RECAP_SLOT_PATTERNS) {
      const m = slot.re.exec(line);
      if (m) {
        const remainder = line.slice(m[0].length).replace(/^(?:[:\-–]\s*)+/, '').trim();
        // If user literally logged "tea" with no food after it, keep "tea" as the food item.
        if (!remainder && /\btea\b/i.test(m[0])) {
          time = slot.time;
          break;
        }
        time = slot.time;
        line = line.slice(m[0].length).trim();
        break;
      }
    }
  }

  const stripQuotes = (v: string): string =>
    (v.startsWith('"') && v.endsWith('"')) ||
    (v.startsWith("'") && v.endsWith("'")) ||
    (v.startsWith('“') && v.endsWith('”')) ||
    (v.startsWith('‘') && v.endsWith('’'))
      ? v.slice(1, -1).trim()
      : v;

  line = stripQuotes(line.replace(/^(?:[:\-–]\s*)+/, '').trim());
  line = stripQuotes(
    line.replace(/^(?:i\s+(?:ate|eat|had|type|typed|photo|took)\s+|at\s+|from\s+)/i, '').trim()
  )
    .replace(/[.,!]+$/, '')
    .trim();

  if (!/[a-z0-9]/i.test(line)) return null;
  return { time, cleanFoodQuery: line };
}

const RECAP_COMMA_SPLIT_RE =
  /,\s*(?=(?:\d+[.)]\s+|[-*•]\s*)?(?:snack\s+morning|morning\s+snack|am\s+snack|afternoon\s+snack|pm\s+snack|evening\s+snack|evening\s+lunch|midnight(?:\s+snack)?|late\s*night|late|supper|night|dinner|evening|morning|breakfast|brunch|lunch|afternoon|tea(?:\s+time)?|snack|\d{1,2}(?:[:.]\d{2}|\s*(?:am|pm)))\b)/i;

/** Splits multi-line, semicolon, or slot/time-prefixed comma Night Recap text into timed meal queries. */
export function parseRecapText(
  rawText: string
): Array<{ time: string; cleanFoodQuery: string }> {
  const chunks = rawText
    .split(/(?:\r?\n|;)+/)
    .flatMap((seg) => seg.split(RECAP_COMMA_SPLIT_RE))
    .map((c) => c.trim())
    .filter(Boolean);
  const out: Array<{ time: string; cleanFoodQuery: string }> = [];
  let lastTime = '';
  for (const chunk of chunks) {
    const isBareSnack =
      /^(?:\d+[.)]\s+|[-*•]\s*)?snack\b/i.test(chunk) &&
      !/^(?:\d+[.)]\s+|[-*•]\s*)?(?:snack\s+morning|morning\s+snack|am\s+snack|afternoon\s+snack|pm\s+snack|evening\s+snack)/i.test(
        chunk
      );
    const parsed = parseRecapLine(chunk, lastTime || '15:30');
    if (!parsed) continue;
    if (isBareSnack && lastTime) {
      if (lastTime < '12:00') parsed.time = '10:30';
      else if (lastTime >= '18:00') parsed.time = '22:00';
    }
    lastTime = parsed.time;
    out.push(parsed);
  }
  return out;
}

export function partitionMealsBy30Days(
  meals: MealEntry[],
  referenceDateStr = todayDateStr()
): { hot: MealEntry[]; archiveByMonth: Record<string, MealEntry[]> } {
  const refMs = Date.parse(`${referenceDateStr}T00:00:00Z`);
  const cutoffMs = refMs - 30 * 24 * 60 * 60 * 1000;
  const hot: MealEntry[] = [];
  const archiveByMonth: Record<string, MealEntry[]> = {};

  for (const m of meals) {
    const mealMs = Date.parse(`${m.date}T00:00:00Z`);
    if (!Number.isNaN(mealMs) && mealMs < cutoffMs) {
      const monthKey = m.date.slice(0, 7); // YYYY-MM
      if (!archiveByMonth[monthKey]) archiveByMonth[monthKey] = [];
      archiveByMonth[monthKey].push(m);
    } else {
      hot.push(m);
    }
  }

  return { hot, archiveByMonth };
}
