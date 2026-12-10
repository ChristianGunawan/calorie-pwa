import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTargetBreakdown,
  computeTargets,
  evaluateBudgetWarnings,
  extractLeadingQuantity,
  parseMealsCsv,
  parseRecapLine,
  parseFoodQuantity,
  parseRecapText,
  partitionMealsBy30Days,
  recomputeMealTotals,
  searchLocalFoods,
  serializeMealsCsv,
  splitComboQuery,
} from '../src/core.ts';
import {
  analyzeWithAiWaterfall,
  extractPhotoTime,
  resolveTypedMeal,
  searchTier2Apis,
  setUnlockHook,
  tryCompressImageUrlInRam,
} from '../src/lookup.ts';
import { handleApiRequest, resetUnlockRateLimit, type WorkerEnv } from '../worker/index.ts';
import type { AppSettings, MealEntry } from '../src/types.ts';

const baseSettings: AppSettings = {
  allowPaidFallback: false,
  gistId: '',
};

test('computeTargets applies Cutting -500 kcal and enforces 1,200 kcal floor', () => {
  const std = computeTargets({
    age: 28,
    sex: 'male',
    heightCm: 175,
    weightKg: 75,
    activity: 1.55,
    goal: 'cut',
  });
  // BMR = 750 + 1093.75 - 140 + 5 = 1708.75 -> TDEE 2648.56 -> Cut 2149 kcal
  assert.equal(std.targetKcal, 2149);
  assert.equal(std.targetProteinG, 135);
  assert.equal(std.targetFatG, 60);

  const tiny = computeTargets({
    age: 30,
    sex: 'female',
    heightCm: 150,
    weightKg: 42,
    activity: 1.2,
    goal: 'cut',
  });
  assert.equal(tiny.targetKcal, 1200);
});

test('evaluateBudgetWarnings triggers warn at >=90% and over at >100%', () => {
  const targets = { targetKcal: 2000, targetFatG: 60, targetCarbsG: 200 };
  assert.equal(
    evaluateBudgetWarnings({ kcal: 1000, proteinG: 80, fatG: 30, carbsG: 100 }, { kcal: 500, proteinG: 30, fatG: 10, carbsG: 40 }, targets).level,
    'ok'
  );
  const warn = evaluateBudgetWarnings(
    { kcal: 1500, proteinG: 100, fatG: 40, carbsG: 150 },
    { kcal: 320, proteinG: 20, fatG: 5, carbsG: 10 },
    targets
  );
  assert.equal(warn.level, 'warn');

  const over = evaluateBudgetWarnings(
    { kcal: 1800, proteinG: 120, fatG: 50, carbsG: 180 },
    { kcal: 350, proteinG: 10, fatG: 15, carbsG: 30 },
    targets
  );
  assert.equal(over.level, 'over');
  assert.ok(over.messages.some((m) => m.includes('Calories over')));
  assert.ok(over.messages.some((m) => m.includes('Fat over')));
});

test('splitComboQuery & Tier 1 resolves "mcd big mac combo L fries L coke" with Coke Zero candidate', async () => {
  const parts = splitComboQuery('mcd big mac combo L fries L coke');
  assert.deepEqual(parts, ['mcd big mac', 'mcd fries l', 'mcd coke l']);

  const res = await resolveTypedMeal('mcd big mac combo L fries L coke', {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    skipRemote: true,
  });
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].selected.name, "McDonald's Big Mac");
  assert.equal(res.items[1].selected.name, "McDonald's Fries Large (L)");
  assert.equal(res.items[2].selected.name, "McDonald's Coca-Cola Large (L)");
  assert.ok(
    res.items[2].candidates.some((c) => c.name.includes('Coke Zero')),
    'Coke Zero should appear in [Change] candidates'
  );
});

test('vague "ramen local" defaults to Shoyu Ramen and surfaces Tonkotsu/Miso/Rich/Left Broth', () => {
  const hits = searchLocalFoods('ramen local', [], [], 6);
  assert.ok(hits.length >= 4);
  assert.equal(hits[0].name, 'Shoyu Ramen (Local Standard)');
  assert.ok(hits.some((h) => h.name.includes('Tonkotsu')));
  assert.ok(hits.some((h) => h.name.includes('Miso')));
  assert.ok(hits.some((h) => h.name.includes('Jiro')));
  assert.ok(hits.some((h) => h.name.includes('Left Ramen Broth')));
});

test('meal edit recalculation: "ramen plus egg" -> "ramen plus 2 eggs" -> "ramen plus seaweed"', async () => {
  const oneEgg = await resolveTypedMeal('ramen plus egg', {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    skipRemote: true,
  });
  const twoEggs = await resolveTypedMeal('ramen plus 2 eggs', {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    skipRemote: true,
  });
  const seaweed = await resolveTypedMeal('ramen plus seaweed', {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    skipRemote: true,
  });

  const t1 = recomputeMealTotals(oneEgg.items, 1);
  const t2 = recomputeMealTotals(twoEggs.items, 1);
  const t3 = recomputeMealTotals(seaweed.items, 1);
  assert.equal(t2.kcal - t1.kcal, 75);
  assert.ok(t3.kcal < t1.kcal);
});

test('CSV round-trip preserves commas/quotes and partitionMealsBy30Days splits hot vs cold', () => {
  const meals: MealEntry[] = [
    {
      id: 'm1',
      date: '2026-11-28',
      time: '12:30',
      name: 'Sate Ayam, "Bumbu Kacang"',
      source: 'preset',
      multiplier: 1,
      kcal: 425,
      proteinG: 32,
      fatG: 24,
      carbsG: 20,
    },
    {
      id: 'm2',
      date: '2026-10-15',
      time: '19:10',
      name: 'Rendang Sapi',
      source: 'preset',
      multiplier: 1.5,
      kcal: 443,
      proteinG: 33.9,
      fatG: 29.7,
      carbsG: 10.2,
    },
  ];
  const csv = serializeMealsCsv(meals);
  const parsed = parseMealsCsv(csv);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'Sate Ayam, "Bumbu Kacang"');
  assert.equal(parsed[1].kcal, 443);

  const part = partitionMealsBy30Days(meals, '2026-11-30');
  assert.equal(part.hot.length, 1);
  assert.equal(part.hot[0].id, 'm1');
  assert.equal(part.archiveByMonth['2026-10']?.length, 1);
});

test('Client AI calls same-origin /api/ai proxy and Worker handles Groq -> SiliconFlow fallback + auth/CSRF/SSRF gates', async () => {
  const clientRes = await analyzeWithAiWaterfall({
    imageUrlOrData: 'data:image/jpeg;base64,AAA',
    photoHint: 'left half soup',
    settings: { ...baseSettings, allowPaidFallback: true },
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      assert.equal(String(url), './api/ai');
      assert.equal(init?.credentials, 'same-origin');
      const sent = JSON.parse(String(init?.body)) as { allowPaidFallback: boolean };
      assert.equal(sent.allowPaidFallback, true);
      return new Response(
        JSON.stringify({
          source: 'siliconflow',
          content: JSON.stringify({
            mealName: 'Homemade Ramen',
            items: [{ name: 'Ramen', servingLabel: '1 bowl', qty: 1, kcal: 610, proteinG: 25, fatG: 20, carbsG: 80 }],
          }),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });
  assert.equal(clientRes.source, 'siliconflow');
  assert.equal(clientRes.items[0].selected.kcal, 610);

  const origin = 'https://staging-calorie-pwa.gunawancg111.workers.dev';
  const env: WorkerEnv = {
    APP_PASSCODE: 'secret-1234',
    GROQ_API_KEY: 'gsk-server-secret',
    SILICONFLOW_API_KEY: 'sk-server-secret',
    GITHUB_TOKEN: 'ghp-server-secret',
  };

  // 1. Fail-closed 503 if APP_PASSCODE is missing
  const noPassRes = await handleApiRequest(
    new Request(`${origin}/api/ai`, { method: 'POST', headers: { Origin: origin }, body: '{}' }),
    {}
  );
  assert.equal(noPassRes.status, 503);

  // 2. Cross-origin CSRF blocked (403)
  const csrfRes = await handleApiRequest(
    new Request(`${origin}/api/unlock`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'secret-1234' }),
    }),
    env
  );
  assert.equal(csrfRes.status, 403);

  // 3. Unauthenticated /api/ai rejected (401)
  const unauthRes = await handleApiRequest(
    new Request(`${origin}/api/ai`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    }),
    env
  );
  assert.equal(unauthRes.status, 401);

  // 4. Wrong passcode rejected (401); right passcode issues HttpOnly Secure SameSite=Strict cookie
  const badUnlock = await handleApiRequest(
    new Request(`${origin}/api/unlock`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'wrong' }),
    }),
    env
  );
  assert.equal(badUnlock.status, 401);

  const goodUnlock = await handleApiRequest(
    new Request(`${origin}/api/unlock`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'secret-1234' }),
    }),
    env
  );
  assert.equal(goodUnlock.status, 200);
  const setCookie = goodUnlock.headers.get('set-cookie') ?? '';
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('Secure'));
  assert.ok(setCookie.includes('SameSite=Strict'));
  const cookiePair = setCookie.split(';')[0];

  // 5. Paid fallback gate on Groq 429 + SSRF check on /api/gist
  const calledUrls: string[] = [];
  const mockUpstream = (async (url: string | URL | Request) => {
    const u = String(url);
    calledUrls.push(u);
    if (u.includes('groq.com')) return new Response('rate limit', { status: 429 });
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                mealName: 'Homemade Ramen',
                items: [{ name: 'Ramen', servingLabel: '1 bowl', qty: 1, kcal: 610, proteinG: 25, fatG: 20, carbsG: 80 }],
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const noFallback = await handleApiRequest(
    new Request(`${origin}/api/ai`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookiePair, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } }] }],
        allowPaidFallback: false,
      }),
    }),
    env,
    mockUpstream
  );
  assert.equal(noFallback.status, 429);
  assert.equal(calledUrls.length, 1);

  calledUrls.length = 0;
  const withFallback = await handleApiRequest(
    new Request(`${origin}/api/ai`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookiePair, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } }] }],
        allowPaidFallback: true,
      }),
    }),
    env,
    mockUpstream
  );
  assert.equal(withFallback.status, 200);
  assert.equal(calledUrls.length, 2);
  assert.ok(calledUrls[1].includes('api.siliconflow.com'));

  const ssrfGist = await handleApiRequest(
    new Request(`${origin}/api/gist`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookiePair, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'get', gistId: '../../users/evil' }),
    }),
    env
  );
  assert.equal(ssrfGist.status, 400);

  // 6. Secrets Store binding ({ get() }) works identically to string secrets
  const storeStatus = await handleApiRequest(
    new Request(`${origin}/api/status`),
    { APP_PASSCODE: { async get() { return 'secret-1234'; } } }
  );
  const storeJson = (await storeStatus.json()) as Record<string, unknown>;
  assert.equal(storeJson.passcodeConfigured, true);
  assert.equal(storeJson.groqConfigured, false);
  assert.equal('bindingCount' in storeJson, false);
});

test('Night Recap parses meal slots/times and resolves yoshinoya+onsen egg, 7/11 apple, sakura udon', async () => {
  const p3 = parseRecapLine('3. lunch i type "yoshinoya with onsen egg"');
  assert.deepEqual(p3, { time: '12:30', cleanFoodQuery: 'yoshinoya with onsen egg' });
  const r3 = await resolveTypedMeal(p3!.cleanFoodQuery, {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    skipRemote: true,
  });
  assert.equal(r3.items.length, 2);
  assert.ok(r3.items[0].selected.name.includes('Yoshinoya'));
  assert.ok(r3.items[1].selected.name.includes('Onsen Egg'));

  const p4 = parseRecapLine('4. apple from 7/11');
  assert.deepEqual(p4, { time: '15:30', cleanFoodQuery: 'apple from 7/11' });
  const r4 = await resolveTypedMeal(p4!.cleanFoodQuery, {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    skipRemote: true,
  });
  assert.ok(r4.items[0].selected.name.includes('Apple'));

  const p5 = parseRecapLine('5. evening lunch at sakura udon');
  assert.deepEqual(p5, { time: '19:00', cleanFoodQuery: 'sakura udon' });
  const r5 = await resolveTypedMeal(p5!.cleanFoodQuery, {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    skipRemote: true,
  });
  assert.ok(r5.items[0].selected.name.includes('Udon'));
  assert.ok(r5.items[0].candidates.some((c) => c.name.includes('Tempura Udon')));

  assert.deepEqual(parseRecapLine('snack morning: banana'), {
    time: '10:30',
    cleanFoodQuery: 'banana',
  });
  assert.deepEqual(parseRecapLine('8.15pm chicken breast'), {
    time: '20:15',
    cleanFoodQuery: 'chicken breast',
  });

  const exifBlob = new Blob(['Exif\0\0MM\0*2026:11:30 08:17:42\0']);
  assert.equal(await extractPhotoTime(exifBlob), '08:17');
});

test('computeTargetBreakdown updates bmr, tdee, kcal and macros when age, sex, height, weight, or activity change', () => {
  const base = {
    age: 27,
    sex: 'male' as const,
    heightCm: 173,
    weightKg: 74,
    activity: 1.55,
    goal: 'cut' as const,
  };
  const r0 = computeTargetBreakdown(base);
  const rAge = computeTargetBreakdown({ ...base, age: 40 });
  const rSex = computeTargetBreakdown({ ...base, sex: 'female' });
  const rHeight = computeTargetBreakdown({ ...base, heightCm: 185 });
  const rWeight = computeTargetBreakdown({ ...base, weightKg: 85 });
  const rAct = computeTargetBreakdown({ ...base, activity: 1.2 });

  assert.notEqual(rAge.targetKcal, r0.targetKcal);
  assert.notEqual(rSex.targetKcal, r0.targetKcal);
  assert.notEqual(rHeight.targetKcal, r0.targetKcal);
  assert.notEqual(rWeight.targetKcal, r0.targetKcal);
  assert.notEqual(rWeight.targetProteinG, r0.targetProteinG);
  assert.notEqual(rAct.targetKcal, r0.targetKcal);
  assert.equal(r0.floorApplied, false);
});

test('parseRecapText splits comma-separated meals with evening snack detection and extractLeadingQuantity strips pcs of', () => {
  assert.deepEqual(extractLeadingQuantity('2 pcs of apple'), {
    qty: 2,
    cleanQuery: 'apple',
  });

  const parsed = parseRecapText(
    'lunch roast beef and rice, snack 2 pcs of apple, evening banmiyan fried rice, snack lawson onigiri and lawson karaage'
  );
  assert.deepEqual(parsed, [
    { time: '12:30', cleanFoodQuery: 'roast beef and rice' },
    { time: '15:30', cleanFoodQuery: '2 pcs of apple' },
    { time: '19:00', cleanFoodQuery: 'banmiyan fried rice' },
    { time: '22:00', cleanFoodQuery: 'lawson onigiri and lawson karaage' },
  ]);
});

test('Night Recap comprehensive scenario suite (bullets, commas, times, slots, qty, punctuation, anti-hijack)', async () => {
  // TC01: Newlines + mixed bullets
  assert.deepEqual(
    parseRecapText('1. morning: oatmeal\n- lunch: chicken rice\n• dinner: ramen'),
    [
      { time: '08:00', cleanFoodQuery: 'oatmeal' },
      { time: '12:30', cleanFoodQuery: 'chicken rice' },
      { time: '19:00', cleanFoodQuery: 'ramen' },
    ]
  );

  // TC02: Context-aware comma split (keeps single-meal ingredient commas & 1,000 numbers intact)
  assert.deepEqual(
    parseRecapText('lunch chicken, rice, egg; dinner 1,000 kcal bento, late milk'),
    [
      { time: '12:30', cleanFoodQuery: 'chicken, rice, egg' },
      { time: '19:00', cleanFoodQuery: '1,000 kcal bento' },
      { time: '22:00', cleanFoodQuery: 'milk' },
    ]
  );
  assert.deepEqual(splitComboQuery('1,000 kcal bento & miso soup'), ['1,000 kcal bento', 'miso soup']);

  // TC03 & TC04: 24h, dotted 12h, and colonless 12h times
  assert.deepEqual(
    parseRecapText('07:45 coffee\n14:30 protein bar\n8.15pm chicken\n9am latte\n7pm gyudon\n12pm salad'),
    [
      { time: '07:45', cleanFoodQuery: 'coffee' },
      { time: '14:30', cleanFoodQuery: 'protein bar' },
      { time: '20:15', cleanFoodQuery: 'chicken' },
      { time: '09:00', cleanFoodQuery: 'latte' },
      { time: '19:00', cleanFoodQuery: 'gyudon' },
      { time: '12:00', cleanFoodQuery: 'salad' },
    ]
  );

  // TC05 & TC06: Repeated slots (AM/PM/post-dinner snacks, brunch, midnight) + untimed inherit
  assert.deepEqual(
    parseRecapText(
      'morning eggs\nsnack banana\nbrunch toast\nlunch udon\ngreen tea\nsnack yogurt\ndinner salmon\nsnack onigiri\nevening snack pudding\nmidnight milk'
    ),
    [
      { time: '08:00', cleanFoodQuery: 'eggs' },
      { time: '10:30', cleanFoodQuery: 'banana' },
      { time: '11:00', cleanFoodQuery: 'toast' },
      { time: '12:30', cleanFoodQuery: 'udon' },
      { time: '12:30', cleanFoodQuery: 'green tea' },
      { time: '15:30', cleanFoodQuery: 'yogurt' },
      { time: '19:00', cleanFoodQuery: 'salmon' },
      { time: '22:00', cleanFoodQuery: 'onigiri' },
      { time: '22:00', cleanFoodQuery: 'pudding' },
      { time: '22:00', cleanFoodQuery: 'milk' },
    ]
  );

  // TC07 & TC08 & TC09: Quantities (half bowl, 1/2, 2×, 1.5x) & connectors (&)
  assert.deepEqual(extractLeadingQuantity('half bowl rice'), { qty: 0.5, cleanQuery: 'rice' });
  assert.deepEqual(extractLeadingQuantity('1/2 rice'), { qty: 0.5, cleanQuery: 'rice' });
  assert.deepEqual(extractLeadingQuantity('2× Egg'), { qty: 2, cleanQuery: 'Egg' });
  assert.deepEqual(extractLeadingQuantity('1.5x rice'), { qty: 1.5, cleanQuery: 'rice' });
  assert.deepEqual(splitComboQuery('beef & rice'), ['beef', 'rice']);

  // TC13: Punctuation-only / emoji noise ignored, smart quotes & trailing periods cleaned
  assert.deepEqual(parseRecapText('---\n...\n🍔🔥\n“ramen”\nlunch ramen.'), [
    { time: '15:30', cleanFoodQuery: 'ramen' },
    { time: '12:30', cleanFoodQuery: 'ramen' },
  ]);

  // TC11 Anti-hijack: "lawson karaage" must NOT hit 7-Eleven Salad Chicken; unlisted multi-word dish must NOT hit 1-word tempo tuple
  const lawsonHits = searchLocalFoods('lawson karaage', [], [], 6, true);
  assert.equal(lawsonHits.length, 0);

  const tempoStrictHits = searchLocalFoods(
    'banmiyan fried rice',
    [],
    [['Rice cracker', 380, 7, 2, 82]],
    6,
    true
  );
  assert.equal(tempoStrictHits.some((h) => h.id === 'tempo-0'), false);

  // "lawson onigiri" still matches Konbini Onigiri preset cleanly
  const onigiriHits = searchLocalFoods('lawson onigiri', [], [], 6, true);
  assert.ok(onigiriHits.some((h) => h.name.includes('Onigiri')));
});

test('Analyze parser: strips <think> braces, fenced JSON, null items, empty mealName, and throws on 0 items', async () => {
  const res = await analyzeWithAiWaterfall({
    text: 'mystery bento',
    settings: baseSettings,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          source: 'groq',
          content:
            '<think>Ignore {bad: json} here</think>\n```json\n{"mealName":"  ","items":[null,{"name":"Bento","servingLabel":"1 box","qty":1,"kcal":650,"proteinG":28,"fatG":20,"carbsG":88}]}\n```',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch,
  });
  assert.equal(res.mealName, 'Bento');
  assert.equal(res.items[0].selected.kcal, 650);

  await assert.rejects(
    analyzeWithAiWaterfall({
      text: 'nothing',
      settings: baseSettings,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ source: 'groq', content: '{"mealName":"X","items":[]}' }), {
          status: 200,
        })) as typeof fetch,
    }),
    /zero food items/
  );
});

test('Tier 2 USDA 100g & OpenFoodFacts empty serving fallback + partial combo preserves manual fallback', async () => {
  const t2 = await searchTier2Apis('greek yogurt', (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('api.nal.usda.gov')) {
      return new Response(
        JSON.stringify({
          foods: [
            {
              fdcId: 42,
              description: 'Greek Yogurt',
              servingSize: 170,
              servingSizeUnit: 'g',
              foodNutrients: [
                { nutrientId: 1008, value: 97 },
                { nutrientId: 1003, value: 9 },
                { nutrientId: 1004, value: 5 },
                { nutrientId: 1005, value: 4 },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('search.openfoodfacts.org')) {
      return new Response(JSON.stringify({ hits: [{ code: '12345' }] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        product: {
          product_name: 'Plain Yogurt',
          brands: 'BrandX',
          serving_size: '150g',
          nutriments: {
            'energy-kcal_serving': '',
            'energy-kcal_100g': 65,
            proteins_100g: 4.5,
            fat_100g: 3.2,
            carbohydrates_100g: 4.8,
          },
        },
      }),
      { status: 200 }
    );
  }) as typeof fetch);

  const usda = t2.find((x) => x.source === 'usda');
  const off = t2.find((x) => x.source === 'off');
  assert.equal(usda?.servingLabel, '100g');
  assert.equal(off?.servingLabel, '100g');
  assert.equal(off?.kcal, 65);

  // Partial combo: 1 local preset + 1 unmatched dish when remote fails -> preserves unmatched manual item
  const combo = await resolveTypedMeal('yoshinoya + mysterious zaru', {
    cache: [],
    tempoTuples: [],
    settings: baseSettings,
    fetchImpl: (async () => new Response(JSON.stringify({ error: 'down' }), { status: 502 })) as typeof fetch,
  });
  assert.equal(combo.items.length, 2);
  assert.equal(combo.items[1].selected.source, 'manual');
  assert.equal(combo.items[1].selected.name, 'mysterious zaru');
  assert.ok(combo.aiError);
});

test('Photo Scan & AI security: 401 unlock retry + photoHint, http:// block, lastModified time, Worker 413/400 SSRF', async () => {
  let aiCalls = 0;
  setUnlockHook(async () => true);
  try {
    const retried = await analyzeWithAiWaterfall({
      imageUrlOrData: 'https://cdn.example.com/meal.jpg',
      photoHint: 'left half soup',
      settings: baseSettings,
      fetchImpl: (async (_u: string | URL | Request, init?: RequestInit) => {
        aiCalls++;
        const sent = JSON.parse(String(init?.body)) as { messages: Array<{ content: unknown }> };
        assert.ok(JSON.stringify(sent.messages).includes('left half soup'));
        if (aiCalls === 1) return new Response(JSON.stringify({ error: 'locked' }), { status: 401 });
        return new Response(
          JSON.stringify({
            source: 'groq',
            content: '{"mealName":"Soup","items":[{"name":"Soup","servingLabel":"1 bowl","qty":1,"kcal":180,"proteinG":8,"fatG":5,"carbsG":24}]}',
          }),
          { status: 200 }
        );
      }) as typeof fetch,
    });
    assert.equal(aiCalls, 2);
    assert.equal(retried.mealName, 'Soup');
  } finally {
    setUnlockHook(async () => false);
  }

  await assert.rejects(tryCompressImageUrlInRam('http://example.com/a.jpg'), /https:\/\//);
  await assert.rejects(tryCompressImageUrlInRam('not a url'), /Invalid image URL/);

  const fixedTs = new Date(2026, 10, 30, 18, 45, 0).getTime();
  assert.equal(await extractPhotoTime({ slice: () => new Blob(['no-exif']), lastModified: fixedTs }), '18:45');

  const origin = 'https://staging-calorie-pwa.gunawancg111.workers.dev';
  const env: WorkerEnv = { APP_PASSCODE: 'secret-1234', GROQ_API_KEY: 'gsk-x' };
  const unlock = await handleApiRequest(
    new Request(`${origin}/api/unlock`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'secret-1234' }),
    }),
    env
  );
  const cookie = (unlock.headers.get('set-cookie') ?? '').split(';')[0];

  // >1.5MB -> 413
  const bigRes = await handleApiRequest(
    new Request(`${origin}/api/ai`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(1_550_000) }] }),
    }),
    env
  );
  assert.equal(bigRes.status, 413);

  // Invalid role -> 400
  const badRole = await handleApiRequest(
    new Request(`${origin}/api/ai`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'tool', content: 'hi' }] }),
    }),
    env
  );
  assert.equal(badRole.status, 400);

  // SSRF / http image_url -> 400
  for (const badUrl of ['http://example.com/a.jpg', 'https://127.0.0.1/a.jpg', 'https://localhost/a.jpg']) {
    const ssrfRes = await handleApiRequest(
      new Request(`${origin}/api/ai`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: badUrl } }] }],
        }),
      }),
      env
    );
    assert.equal(ssrfRes.status, 400, `Expected 400 for ${badUrl}`);
  }
});

test('Tier 1 ignores standalone numbers so typo "kkc ffed chckn 1 leg" falls through to AI', () => {
  assert.equal(searchLocalFoods('kkc ffed chckn 1 leg', [], [], 6, true).length, 0);
});

test('Threat model hardenings: /api/unlock 429 rate limit, /api/status auth gating, and pinned GIST_ID 403', async () => {
  resetUnlockRateLimit();
  const origin = 'https://staging-calorie-pwa.gunawancg111.workers.dev';
  const env: WorkerEnv = {
    APP_PASSCODE: 'strong-passphrase-test',
    GROQ_API_KEY: 'gsk-x',
    GITHUB_TOKEN: 'ghp-x',
    GIST_ID: 'abcdef0123456789',
  };

  // Unauthenticated /api/status hides provider booleans and omits bindingCount
  const lockedStatus = (await (await handleApiRequest(new Request(`${origin}/api/status`), env)).json()) as Record<
    string,
    unknown
  >;
  assert.equal(lockedStatus.passcodeConfigured, true);
  assert.equal(lockedStatus.authenticated, false);
  assert.equal(lockedStatus.groqConfigured, false);
  assert.equal(lockedStatus.gistConfigured, false);
  assert.equal('bindingCount' in lockedStatus, false);

  // 5 failed unlocks -> 6th blocked with 429 + Retry-After
  for (let i = 0; i < 5; i++) {
    const bad = await handleApiRequest(
      new Request(`${origin}/api/unlock`, {
        method: 'POST',
        headers: { Origin: origin, 'cf-connecting-ip': '203.0.113.9', 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'wrong' }),
      }),
      env
    );
    assert.equal(bad.status, 401);
  }
  const throttled = await handleApiRequest(
    new Request(`${origin}/api/unlock`, {
      method: 'POST',
      headers: { Origin: origin, 'cf-connecting-ip': '203.0.113.9', 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'strong-passphrase-test' }),
    }),
    env
  );
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);

  // Unlock from clean IP -> /api/status reveals providers; mismatched gistId rejected with 403
  const goodUnlock = await handleApiRequest(
    new Request(`${origin}/api/unlock`, {
      method: 'POST',
      headers: { Origin: origin, 'cf-connecting-ip': '203.0.113.10', 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'strong-passphrase-test' }),
    }),
    env
  );
  assert.equal(goodUnlock.status, 200);
  const cookie = (goodUnlock.headers.get('set-cookie') ?? '').split(';')[0];

  const unlockedStatus = (await (
    await handleApiRequest(new Request(`${origin}/api/status`, { headers: { Cookie: cookie } }), env)
  ).json()) as Record<string, unknown>;
  assert.equal(unlockedStatus.authenticated, true);
  assert.equal(unlockedStatus.groqConfigured, true);
  assert.equal(unlockedStatus.gistConfigured, true);

  const otherGist = await handleApiRequest(
    new Request(`${origin}/api/gist`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'get', gistId: '1111222233334444' }),
    }),
    env
  );
  assert.equal(otherGist.status, 403);
  resetUnlockRateLimit();
});

test('Night Recap regression: almond 200g, skippy 1 teaspoon, pizza 2 slices, gyoza, pasta resolve accurately without unit/sauce hijack', async () => {
  assert.deepEqual(parseFoodQuantity('almond 200g'), { qty: 1, grams: 200, unit: 'g', cleanQuery: 'almond' });
  assert.deepEqual(parseFoodQuantity('pizza 2 slices'), { qty: 2, unit: 'slice', cleanQuery: 'pizza' });
  assert.deepEqual(parseFoodQuantity('skippy 1 teaspoon'), { qty: 1, unit: 'tsp', cleanQuery: 'skippy' });

  const sampleTempo: Array<[string, number, number, number, number]> = [
    ['Almond milk', 24, 0.8, 1.2, 3],
    ['Almond', 579, 21.2, 49.9, 21.6],
    ['Milk soup with pasta', 92, 4.2, 2.4, 13.8],
    ['Pasta, cooked, with added salt', 157, 5.8, 0.9, 30.6],
  ];
  const poisonedCache = [
    {
      id: 'cache-gyoza-sauce',
      name: 'GYOZA DIPPING SAUCE, GYOZA',
      servingLabel: '1 tbsp (15ml)',
      kcal: 133,
      proteinG: 3.3,
      fatG: 0,
      carbsG: 33.3,
      source: 'cache' as const,
    },
    {
      id: 'cache-skippy-2tbsp',
      name: 'Skippy Super Crunchy Peanut Butter',
      servingLabel: '2 tbsp (32g)',
      kcal: 190,
      proteinG: 7,
      fatG: 16,
      carbsG: 6,
      source: 'cache' as const,
    },
  ];

  const lines = parseRecapText(
    'breakfast ramen local with gyoza and egg, snack almond 200g and skippy 1 teaspoon, dinner pizza 2 slices and pasta'
  );
  assert.deepEqual(
    lines.map((l) => l.time),
    ['08:00', '10:30', '19:00']
  );

  // 1) breakfast -> Shoyu Ramen + Gyoza (NOT dipping sauce) + Boiled Egg
  const bfast = await resolveTypedMeal(lines[0].cleanFoodQuery, {
    cache: poisonedCache,
    tempoTuples: sampleTempo,
    settings: baseSettings,
    skipRemote: true,
  });
  assert.ok(bfast.items[0].selected.name.includes('Shoyu Ramen'));
  assert.ok(bfast.items[1].selected.name.includes('Gyoza'));
  assert.equal(bfast.items[1].selected.name.includes('DIPPING SAUCE'), false);
  assert.ok(bfast.items[2].selected.name.includes('Egg'));

  // 2) snack -> Almond qty=2 (200g = 1158 kcal, NOT Steak) + Skippy 1 tsp routed to AI (32 kcal, NOT cached 2 tbsp 190 kcal)
  let aiQuerySent = '';
  const snack = await resolveTypedMeal(lines[1].cleanFoodQuery, {
    cache: poisonedCache,
    tempoTuples: sampleTempo,
    settings: baseSettings,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === './api/ai') {
        aiQuerySent = String(init?.body ?? '');
        return new Response(
          JSON.stringify({
            source: 'groq',
            content: JSON.stringify({
              mealName: 'Skippy Peanut Butter (1 tsp)',
              items: [{ name: 'Skippy Peanut Butter', servingLabel: '1 tsp (5g)', qty: 1, kcal: 32, proteinG: 1.2, fatG: 2.7, carbsG: 1 }],
            }),
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch,
  });
  assert.equal(snack.items[0].selected.name, 'Almond');
  assert.equal(snack.items[0].qty, 2);
  assert.equal(Math.round(snack.items[0].selected.kcal * snack.items[0].qty), 1158);
  assert.ok(aiQuerySent.includes('skippy 1 teaspoon'));
  assert.equal(snack.items[1].selected.kcal, 32);

  // 3) dinner -> Pizza qty=2 slices (NOT Tempe Goreng) + Pasta (NOT Milk soup with pasta)
  const dinner = await resolveTypedMeal(lines[2].cleanFoodQuery, {
    cache: poisonedCache,
    tempoTuples: sampleTempo,
    settings: baseSettings,
    skipRemote: true,
  });
  assert.ok(dinner.items[0].selected.name.includes('Pizza'));
  assert.equal(dinner.items[0].qty, 2);
  assert.ok(dinner.items[1].selected.name.includes('Pasta'));
  assert.equal(dinner.items[1].selected.name.includes('Milk soup'), false);
});

