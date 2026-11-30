import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTargetBreakdown,
  computeTargets,
  evaluateBudgetWarnings,
  extractLeadingQuantity,
  parseMealsCsv,
  parseRecapLine,
  parseRecapText,
  partitionMealsBy30Days,
  recomputeMealTotals,
  searchLocalFoods,
  serializeMealsCsv,
  splitComboQuery,
} from '../src/core.ts';
import { analyzeWithAiWaterfall, extractPhotoTime, resolveTypedMeal } from '../src/lookup.ts';
import { handleApiRequest, type WorkerEnv } from '../worker/index.ts';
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
  const storeJson = (await storeStatus.json()) as { passcodeConfigured: boolean; bindingCount: number };
  assert.equal(storeJson.passcodeConfigured, true);
  assert.equal(storeJson.bindingCount, 1);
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
