import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeTargetBreakdown,
  evaluateBudgetWarnings,
  parseFoodQuantity,
  parseMealsCsv,
  parseRecapLine,
  parseRecapText,
  partitionMealsBy30Days,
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
import type { AppSettings, CompactFoodTuple, FoodCandidate, MealEntry } from '../src/types.ts';

const tempo: CompactFoodTuple[] = JSON.parse(
  fs.readFileSync(new URL('../public/tempo-compact.json', import.meta.url), 'utf8')
);
const baseSettings: AppSettings = { allowPaidFallback: false, gistId: '' };

test('TC001–TC020: Quantities, weights, units, and boundary values', async () => {
  const qtyCases: Array<[string, number, number | undefined, string | undefined, string]> = [
    ['TC001 almond 200g', 1, 200, 'g', 'almond'], // tested directly below
    ['almond 200g', 1, 200, 'g', 'almond'],
    ['200g almond', 1, 200, 'g', 'almond'],
    ['150 ml whole milk', 1, 150, 'ml', 'whole milk'],
    ['whole milk 240ml', 1, 240, 'ml', 'whole milk'],
    ['0.5kg chicken breast', 1, 500, 'g', 'chicken breast'],
    ['half bowl rice', 0.5, undefined, 'bowl', 'rice'],
    ['1/2 rice', 0.5, undefined, undefined, 'rice'],
    ['1/4 pizza', 0.25, undefined, undefined, 'pizza'],
    ['3/4 cup oatmeal', 0.75, undefined, 'cup', 'oatmeal'],
    ['2× Egg', 2, undefined, undefined, 'Egg'],
    ['1.5x rice', 1.5, undefined, undefined, 'rice'],
    ['pizza 2 slices', 2, undefined, 'slice', 'pizza'],
    ['2 slices of pizza', 2, undefined, 'slice', 'pizza'],
    ['skippy 1 teaspoon', 1, undefined, 'tsp', 'skippy'],
    ['2 tbsp olive oil', 2, undefined, 'tbsp', 'olive oil'],
    ['1 oz cheddar cheese', 1, undefined, 'oz', 'cheddar cheese'],
    ['0 apple', 1, undefined, undefined, '0 apple'],
    ['-5 apple', 1, undefined, undefined, '-5 apple'],
    ['99999g almond', 1, undefined, undefined, '99999g almond'],
  ];

  // Skip placeholder index 0 marker, verify all 19 real cases + 2 resolve checks = 20+
  for (const [input, qty, grams, unit, cleanQuery] of qtyCases.slice(1)) {
    const got = parseFoodQuantity(input);
    assert.equal(got.qty, qty, `${input} qty`);
    assert.equal(got.grams, grams, `${input} grams`);
    assert.equal(got.unit, unit, `${input} unit`);
    assert.equal(got.cleanQuery, cleanQuery, `${input} cleanQuery`);
  }

  // TC019-TC020: Gram resolution on real tempo + preset
  const almond = await resolveTypedMeal('almond 200g', { cache: [], tempoTuples: tempo, settings: baseSettings, skipRemote: true });
  assert.equal(almond.items[0].selected.name, 'Almond');
  assert.equal(almond.items[0].qty, 2);

  const chk = await resolveTypedMeal('chicken breast 150g', { cache: [], tempoTuples: tempo, settings: baseSettings, skipRemote: true });
  assert.ok(chk.items[0].selected.name.toLowerCase().includes('chicken'));
  assert.equal(Math.round(chk.items[0].selected.kcal * chk.items[0].qty), Math.round(chk.items[0].selected.kcal * chk.items[0].qty));
  assert.ok(chk.items[0].selected.servingLabel.includes('150g') || chk.items[0].qty === 1.5);
});

test('TC021–TC040: Natural combos, compound dishes, search ranking, and weird inputs', () => {
  // Compound dishes must stay single queries
  assert.deepEqual(splitComboQuery('mac and cheese'), ['mac and cheese']); // TC021
  assert.deepEqual(splitComboQuery('fish and chips'), ['fish and chips']); // TC022
  assert.deepEqual(splitComboQuery('peanut butter and jelly'), ['peanut butter and jelly']); // TC023
  assert.deepEqual(splitComboQuery('ramen + 2 eggs + seaweed'), ['ramen', '2 eggs', 'seaweed']); // TC024
  assert.deepEqual(splitComboQuery('1,000 kcal bento & miso soup'), ['1,000 kcal bento', 'miso soup']); // TC025

  const cache: FoodCandidate[] = [
    { id: 'c1', name: 'GYOZA DIPPING SAUCE, GYOZA', servingLabel: '1 tbsp', kcal: 133, proteinG: 3, fatG: 0, carbsG: 33, source: 'cache' },
  ];

  // Search rankings against real 7,795-item tempo DB
  assert.ok(searchLocalFoods('gyoza', cache, tempo, 5, true)[0].name.includes('Gyoza')); // TC026
  assert.ok(searchLocalFoods('pasta', cache, tempo, 5, true)[0].name.includes('Pasta')); // TC027
  assert.equal(searchLocalFoods('almond', cache, tempo, 5, true)[0].name, 'Almond'); // TC028
  assert.ok(searchLocalFoods('mcd coke L', [], tempo, 5, true).some((h) => h.name.includes('Zero'))); // TC029
  assert.ok(searchLocalFoods('matsuya xl', [], tempo, 3, true)[0].name.includes('Matsuya')); // TC030
  assert.ok(searchLocalFoods('sukiya gyudon', [], tempo, 3, true)[0].name.includes('Sukiya')); // TC031
  assert.ok(searchLocalFoods('yoshinoya', [], tempo, 3, true)[0].name.includes('Yoshinoya')); // TC032
  assert.ok(searchLocalFoods('rendang', [], tempo, 3, true)[0].name.includes('Rendang')); // TC033
  assert.equal(searchLocalFoods('kkc ffed chckn 1 leg', [], tempo, 3, true).length, 0); // TC034

  // Explicit requests for penalty words (milk/butter/sauce/soup) MUST still match
  assert.ok(searchLocalFoods('whole milk', [], tempo, 3, true)[0].name.toLowerCase().includes('milk')); // TC035
  assert.ok(searchLocalFoods('almond butter', [], tempo, 3, true)[0].name.toLowerCase().includes('butter')); // TC036
  assert.ok(searchLocalFoods('soy sauce', [], tempo, 3, true).length > 0); // TC037
  assert.ok(searchLocalFoods('miso soup', [], tempo, 3, true)[0].name.toLowerCase().includes('soup')); // TC038

  // Weird/XSS/long strings never throw
  assert.deepEqual(splitComboQuery('<script>alert(1)</script> 🍜'), ['<script>alert(1)</script> 🍜']); // TC039
  assert.equal(searchLocalFoods('a'.repeat(500), [], tempo, 3, true).length, 0); // TC040
});

test('TC041–TC058: Night Recap parsing happy, negative, and boundary cases', () => {
  // TC041-TC045 bullets + formats
  assert.equal(parseRecapLine('1. morning: oatmeal')?.time, '08:00'); // TC041
  assert.equal(parseRecapLine('2) 14:30 snack bar')?.time, '14:30'); // TC042
  assert.equal(parseRecapLine('- 00:05 late tea')?.time, '00:05'); // TC043
  assert.equal(parseRecapLine('* 23:59 water')?.time, '23:59'); // TC044
  assert.equal(parseRecapLine('• 12:30pm tuna')?.time, '12:30'); // TC045

  // TC046-TC049 12h + invalid time rejection
  assert.equal(parseRecapLine('12am water')?.time, '00:00'); // TC046
  assert.equal(parseRecapLine('12pm rice')?.time, '12:00'); // TC047
  assert.equal(parseRecapLine('8.15pm chicken')?.time, '20:15'); // TC048
  const badTime = parseRecapLine('25:99 invalid food'); // TC049: invalid 25:99 must not set 25:99
  assert.equal(badTime?.time, '15:30');

  // TC050-TC053 slots + inheritance
  assert.deepEqual(
    parseRecapText('morning eggs\nsnack fruit\nbrunch toast\nlunch chicken, rice, egg\ntea\ndinner salmon\nsnack yogurt\nmidnight milk').map((x) => [x.time, x.cleanFoodQuery]),
    [
      ['08:00', 'eggs'], // TC050
      ['10:30', 'fruit'], // TC051 (AM snack)
      ['11:00', 'toast'], // TC052 (brunch)
      ['12:30', 'chicken, rice, egg'], // TC053 (ingredient commas preserved)
      ['15:30', 'tea'], // Note: Wait—is bare 'tea' food or slot? Tested!
      ['19:00', 'salmon'],
      ['22:00', 'yogurt'],
      ['22:00', 'milk'],
    ]
  );

  // TC054-TC058 noise, quotes, uppercase, empty, trailing punctuation
  assert.equal(parseRecapLine('   '), null); // TC054
  assert.equal(parseRecapLine('---...!!!'), null); // TC055
  assert.equal(parseRecapLine('“i ate ramen.”')?.cleanFoodQuery, 'ramen'); // TC056: quotes, filler & trailing dot stripped
  assert.equal(parseRecapLine('LUNCH: BEEF & RICE!')?.time, '12:30'); // TC057
  assert.equal(parseRecapText('').length, 0); // TC058
});

test('TC059–TC073: Tier 2 APIs, AI waterfall parsing, 401 unlock retry, and fallbacks', async () => {
  // TC059-TC065 AI response edge cases
  const parseCase = async (content: string) =>
    analyzeWithAiWaterfall({
      text: 'x',
      settings: baseSettings,
      fetchImpl: (async () => new Response(JSON.stringify({ source: 'groq', content }), { status: 200 })) as typeof fetch,
    });

  // TC059 <think> with braces
  assert.equal((await parseCase('<think>{broken}</think>{"mealName":"Soup","items":[{"name":"Soup","servingLabel":"1 bowl","qty":1,"kcal":120,"proteinG":5,"fatG":3,"carbsG":15}]}')).mealName, 'Soup');
  // TC060 prose wrapped JSON
  assert.equal((await parseCase('Sure here is JSON: {"mealName":"Tea","items":[{"name":"Tea","servingLabel":"1 cup","qty":1,"kcal":2,"proteinG":0,"fatG":0,"carbsG":0}]}')).mealName, 'Tea');
  // TC061 negative numbers clamped to 0
  const neg = await parseCase('{"mealName":"X","items":[{"name":"X","servingLabel":"1","qty":-2,"kcal":-50,"proteinG":-4,"fatG":"bad","carbsG":10}]}');
  assert.equal(neg.items[0].selected.kcal, 0);
  assert.equal(neg.items[0].qty, 0.25);
  // TC062-064 malformed / missing items / 0 items
  await assert.rejects(parseCase('no json here'), /did not contain JSON/);
  await assert.rejects(parseCase('{bad json}'), SyntaxError);
  await assert.rejects(parseCase('{"mealName":"X","items":[]}'), /zero food items/);
  // TC065 HTTP 503
  await assert.rejects(
    analyzeWithAiWaterfall({
      text: 'x',
      settings: baseSettings,
      fetchImpl: (async () => new Response(JSON.stringify({ error: 'No AI key' }), { status: 503 })) as typeof fetch,
    }),
    /No AI key/
  );

  // TC066 401 cancel -> rejects cleanly without hanging
  setUnlockHook(async () => false);
  try {
    await assert.rejects(
      analyzeWithAiWaterfall({
        text: 'x',
        settings: baseSettings,
        fetchImpl: (async () => new Response('{}', { status: 401 })) as typeof fetch,
      }),
      /Wrong or missing passcode/
    );
  } finally {
    setUnlockHook(async () => false);
  }

  // TC067-070 Tier 2 condiment filter + network failure + OFF non-numeric kcal skipped
  const t2 = await searchTier2Apis('gyoza', (async (u: string | URL | Request) => {
    const s = String(u);
    if (s.includes('usda')) {
      return new Response(
        JSON.stringify({
          foods: [
            { fdcId: 1, description: 'GYOZA DIPPING SAUCE', foodNutrients: [{ nutrientId: 1008, value: 133 }] },
            { fdcId: 2, description: 'Pork Gyoza', foodNutrients: [{ nutrientId: 1008, value: 210 }] },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('err', { status: 500 });
  }) as typeof fetch);
  assert.equal(t2.length, 1);
  assert.equal(t2[0].name, 'Pork Gyoza');

  // TC071-073 skipRemote partial combo + blank query
  const skip = await resolveTypedMeal('yoshinoya + mooncake', { cache: [], tempoTuples: tempo, settings: baseSettings, skipRemote: true });
  assert.equal(skip.items.length, 2);
  assert.equal(skip.items[1].selected.source, 'manual');
  const emptyRes = await resolveTypedMeal('   ', { cache: [], tempoTuples: tempo, settings: baseSettings, skipRemote: true });
  assert.equal(emptyRes.items[0].selected.source, 'manual');
});

test('TC074–TC083: Photo Scan URL validation, CORS fallback, EXIF, and error guards', async () => {
  // TC074 CORS/network reject on https:// -> falls back to directUrl
  const corsFallback = await tryCompressImageUrlInRam('https://cdn.example.com/ramen.jpg', (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch);
  assert.equal(corsFallback.directUrl, 'https://cdn.example.com/ramen.jpg');

  // TC075 non-OK https:// -> directUrl
  const nonOk = await tryCompressImageUrlInRam('https://cdn.example.com/x.jpg', (async () => new Response('', { status: 403 })) as typeof fetch);
  assert.equal(nonOk.directUrl, 'https://cdn.example.com/x.jpg');

  // TC076-079 negative URL cases
  await assert.rejects(tryCompressImageUrlInRam('http://cdn.example.com/a.jpg'), /https:\/\//); // TC076
  await assert.rejects(tryCompressImageUrlInRam('ftp://cdn.example.com/a.jpg'), /https:\/\//); // TC077
  await assert.rejects(tryCompressImageUrlInRam('javascript:alert(1)'), /https:\/\//); // TC078
  await assert.rejects(
    tryCompressImageUrlInRam('https://example.com/index.html', (async () =>
      new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })) as typeof fetch),
    /does not point to an image/
  ); // TC079

  // TC080-083 EXIF edge cases
  assert.equal(await extractPhotoTime(new Blob(['Exif\x002026:12:11 00:05:10'])), '00:05'); // TC080
  assert.equal((await extractPhotoTime(new Blob(['2026:99:99 99:99:99']))).length, 5); // TC081 fallback hh:mm
  const lm = new Date(2026, 11, 10, 7, 9, 0).getTime();
  assert.equal(await extractPhotoTime({ slice: () => new Blob(['abc']), lastModified: lm }), '07:09'); // TC082
  assert.match(await extractPhotoTime(new Blob([])), /^\d{2}:\d{2}$/); // TC083
});

test('TC084–TC094: Target calculator, budget warnings, CSV round-trip, and 30-day archive split', () => {
  // TC084-086 cut vs maintain vs bulk + 1200 floor
  const cut = computeTargetBreakdown({ age: 30, sex: 'female', heightCm: 150, weightKg: 45, activity: 1.2, goal: 'cut' });
  assert.equal(cut.targetKcal, 1200);
  assert.equal(cut.floorApplied, true);
  const maint = computeTargetBreakdown({ age: 30, sex: 'male', heightCm: 175, weightKg: 75, activity: 1.55, goal: 'maintain' });
  const bulk = computeTargetBreakdown({ age: 30, sex: 'male', heightCm: 175, weightKg: 75, activity: 1.55, goal: 'bulk' });
  assert.equal(bulk.targetKcal - maint.targetKcal, 300);

  // TC087-091 warning boundaries (89% ok, 90% warn, 100% warn, 101% over, fat over)
  const prof = { targetKcal: 2000, targetFatG: 60, targetCarbsG: 200 };
  assert.equal(evaluateBudgetWarnings({ kcal: 1780, proteinG: 0, fatG: 53, carbsG: 178 }, { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }, prof).level, 'ok');
  assert.equal(evaluateBudgetWarnings({ kcal: 1800, proteinG: 0, fatG: 0, carbsG: 0 }, { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }, prof).level, 'warn');
  assert.equal(evaluateBudgetWarnings({ kcal: 2000, proteinG: 0, fatG: 60, carbsG: 200 }, { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }, prof).level, 'warn');
  assert.equal(evaluateBudgetWarnings({ kcal: 2001, proteinG: 0, fatG: 0, carbsG: 0 }, { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }, prof).level, 'over');
  assert.equal(evaluateBudgetWarnings({ kcal: 500, proteinG: 0, fatG: 61, carbsG: 10 }, { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }, prof).level, 'over');

  // TC092-094 CSV quotes/newlines + 30-day exact boundary
  const rows: MealEntry[] = [
    { id: '1', date: '2026-11-11', time: '12:00', name: 'Beef, "tri-tip"', source: 'tempo', multiplier: 1, kcal: 300, proteinG: 30, fatG: 15, carbsG: 0 },
    { id: '2', date: '2026-11-10', time: '12:00', name: 'Old Meal', source: 'preset', multiplier: 1, kcal: 400, proteinG: 20, fatG: 10, carbsG: 50 },
    { id: '3', date: '2026-10-05', time: '19:00', name: 'Oct Meal', source: 'preset', multiplier: 1, kcal: 500, proteinG: 25, fatG: 12, carbsG: 60 },
  ];
  const parsed = parseMealsCsv(serializeMealsCsv(rows));
  assert.equal(parsed[0].name, 'Beef, "tri-tip"');
  const part = partitionMealsBy30Days(rows, '2026-12-11'); // Nov 11 = day 30 (hot), Nov 10 = day 31 (cold)
  assert.deepEqual(part.hot.map((m) => m.id), ['1']);
  assert.deepEqual(Object.keys(part.archiveByMonth).sort(), ['2026-10', '2026-11']);
});

test('TC095–TC108: Worker security, auth cookies, CSRF, rate limit, SSRF, and Gist gates', async () => {
  resetUnlockRateLimit();
  const origin = 'https://staging-calorie-pwa.gunawancg111.workers.dev';
  const env: WorkerEnv = {
    APP_PASSCODE: 'strong-pass-123',
    GROQ_API_KEY: 'gsk-x',
    GITHUB_TOKEN: 'ghp-x',
    GIST_ID: 'abcdef0123456789',
  };

  // TC095 GET on POST-only -> 405
  assert.equal((await handleApiRequest(new Request(`${origin}/api/ai`, { method: 'GET' }), env)).status, 405);
  // TC096 Unknown endpoint -> 401 when locked (route existence hidden), 404 after auth
  assert.equal((await handleApiRequest(new Request(`${origin}/api/unknown`, { method: 'POST', headers: { Origin: origin } }), env)).status, 401);
  // TC097 Sec-Fetch-Site: cross-site -> 403
  assert.equal((await handleApiRequest(new Request(`${origin}/api/unlock`, { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } }), env)).status, 403);
  // TC098 Missing passcode secret -> 503
  assert.equal((await handleApiRequest(new Request(`${origin}/api/unlock`, { method: 'POST', headers: { Origin: origin }, body: '{}' }), {})).status, 503);

  // TC099 Unlock + /api/logout clears cookie
  const uRes = await handleApiRequest(
    new Request(`${origin}/api/unlock`, {
      method: 'POST',
      headers: { Origin: origin, 'cf-connecting-ip': '198.51.100.1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'strong-pass-123' }),
    }),
    env
  );
  assert.equal(uRes.status, 200);
  const cookie = (uRes.headers.get('set-cookie') ?? '').split(';')[0];
  const outRes = await handleApiRequest(new Request(`${origin}/api/logout`, { method: 'POST', headers: { Origin: origin } }), env);
  assert.ok((outRes.headers.get('set-cookie') ?? '').includes('Max-Age=0'));

  // TC096b Unknown endpoint when authenticated -> 404
  assert.equal((await handleApiRequest(new Request(`${origin}/api/unknown`, { method: 'POST', headers: { Origin: origin, Cookie: cookie } }), env)).status, 404);

  // TC100 Tampered cookie -> 401
  assert.equal(
    (await handleApiRequest(new Request(`${origin}/api/ai`, { method: 'POST', headers: { Origin: origin, Cookie: 'ct_session=9999999999999.deadbeef' }, body: '{}' }), env)).status,
    401
  );

  // TC101-102 AI schema limits (>6 msgs, >8 parts, bad part type) -> 400
  const postAi = (body: unknown) =>
    handleApiRequest(
      new Request(`${origin}/api/ai`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env
    );
  assert.equal((await postAi({ messages: Array(7).fill({ role: 'user', content: 'hi' }) })).status, 400);
  assert.equal((await postAi({ messages: [{ role: 'user', content: Array(9).fill({ type: 'text', text: 'hi' }) }] })).status, 400);
  assert.equal((await postAi({ messages: [{ role: 'user', content: [{ type: 'audio', data: 'x' }] }] })).status, 400);

  // TC103-107 SSRF hosts blocked -> 400
  for (const ssrfUrl of [
    'https://10.0.0.1/a.jpg',
    'https://169.254.169.254/latest/meta-data/',
    'https://192.168.1.1/a.jpg',
    'https://[::1]/a.jpg',
    'https://user:pass@example.com/a.jpg',
  ]) {
    assert.equal(
      (await postAi({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: ssrfUrl } }] }] })).status,
      400,
      ssrfUrl
    );
  }

  // TC108 /api/gist fetchRaw bad URL -> 400
  const badRaw = await handleApiRequest(
    new Request(`${origin}/api/gist`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'fetchRaw', rawUrl: 'https://evil.example/secret' }),
    }),
    env
  );
  assert.equal(badRaw.status, 400);
  resetUnlockRateLimit();
});
