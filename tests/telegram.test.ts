import test from 'node:test';
import assert from 'node:assert/strict';
import { handleApiRequest, type WorkerEnv } from '../worker/index.ts';

const origin = 'https://staging-calorie-pwa.gunawancg111.workers.dev';

function baseEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    TELEGRAM_BOT_TOKEN: '12345:bot-token',
    TELEGRAM_WEBHOOK_SECRET: 'tg-hook-secret',
    TELEGRAM_ALLOWED_CHAT_ID: '999001',
    GROQ_API_KEY: 'gsk-test',
    SILICONFLOW_API_KEY: 'sf-test',
    SHEETS_WEBHOOK_URL: 'https://script.google.com/macros/s/demo/exec',
    SHEETS_WEBHOOK_SECRET: 'sheet-sec',
    ...overrides,
  };
}

function tgReq(update: unknown, secret = 'tg-hook-secret', method = 'POST'): Request {
  return new Request(`${origin}/api/telegram`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {}),
    },
    body: method === 'POST' ? JSON.stringify(update) : undefined,
  });
}

test('Telegram webhook validates secret header, method, and unauthorized chat_id', async () => {
  const getRes = await handleApiRequest(tgReq({}, 'tg-hook-secret', 'GET'), baseEnv());
  assert.equal(getRes.status, 405);

  const badSecret = await handleApiRequest(tgReq({ message: { message_id: 1, chat: { id: 999001 }, text: '/id' } }, 'wrong'), baseEnv());
  assert.equal(badSecret.status, 401);

  let called = 0;
  const stranger = await handleApiRequest(
    tgReq({ message: { message_id: 2, chat: { id: 777777 }, text: 'breakfast eggs' } }),
    baseEnv(),
    async () => {
      called++;
      return new Response('{}');
    }
  );
  assert.equal(stranger.status, 200);
  assert.equal(called, 0);
});

test('Telegram /id discovers chat_id when TELEGRAM_ALLOWED_CHAT_ID is unset', async () => {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  const res = await handleApiRequest(
    tgReq({ message: { message_id: 3, chat: { id: 424242 }, text: '/id' } }),
    baseEnv({ TELEGRAM_ALLOWED_CHAT_ID: undefined }),
    async (url, init) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response('{"ok":true}');
    }
  );
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.match(String(sent[0].body.text), /424242/);
});

test('Telegram logs Tier 1 multi-meal text ("breakfast 2 eggs, lunch ramen") and /today summary', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fx: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ url: String(url), body });
    if (String(url).includes('script.google.com') && body.action === 'today') {
      return new Response(
        JSON.stringify({ ok: true, count: 2, kcal: 680, proteinG: 37, carbsG: 76.2, fatG: 24.4, targetKcal: 1900 })
      );
    }
    return new Response('{"ok":true,"appended":2}');
  };

  const logRes = await handleApiRequest(
    tgReq({ message: { message_id: 4, chat: { id: 999001 }, text: 'breakfast 2 eggs, lunch ramen' } }),
    baseEnv(),
    fx
  );
  assert.equal(logRes.status, 200);
  const sheetAppend = calls.find((c) => c.url.includes('script.google.com'));
  assert.ok(sheetAppend);
  const rows = sheetAppend.body.rows as Array<{ mealSlot: string; meal: string; portion: string; time: string }>;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].mealSlot, 'Breakfast');
  assert.equal(rows[0].time, '08:00');
  assert.equal(rows[1].mealSlot, 'Lunch');
  assert.equal(rows[1].time, '12:30');
  const tgReply = calls.find((c) => c.url.includes('sendMessage'));
  assert.match(String(tgReply?.body.text), /Saved to Food Log/);

  calls.length = 0;
  const todayRes = await handleApiRequest(
    tgReq({ message: { message_id: 5, chat: { id: 999001 }, text: '/today' } }),
    baseEnv(),
    fx
  );
  assert.equal(todayRes.status, 200);
  assert.match(String(calls.find((c) => c.url.includes('sendMessage'))?.body.text), /680 \/ 1900 kcal/);
});

test('Telegram falls back Groq -> SiliconFlow for unknown dish & handles photo + deleteMessage', async () => {
  const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const fx: typeof fetch = async (url, init) => {
    const u = String(url);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ url: u, body });
    if (u.includes('groq.com')) return new Response('err', { status: 429 });
    if (u.includes('siliconflow.com')) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '<think>estimating</think>\n```json\n{"mealName":"Truffle Lobster Thermidor","items":[{"name":"Lobster Thermidor","qty":1,"kcal":610,"proteinG":25,"fatG":18,"carbsG":72}]}\n```',
              },
            },
          ],
        })
      );
    }
    if (u.includes('getFile')) return new Response(JSON.stringify({ ok: true, result: { file_path: 'photos/1.jpg' } }));
    if (u.includes('/file/bot')) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200 });
    return new Response('{"ok":true}');
  };

  const txtRes = await handleApiRequest(
    tgReq({ message: { message_id: 6, chat: { id: 999001 }, text: 'homemade truffled lobster thermidor' } }),
    baseEnv(),
    fx
  );
  assert.equal(txtRes.status, 200);
  const txtReply = calls.find((c) => c.url.includes('sendMessage'));
  assert.match(String(txtReply?.body?.text), /Lobster Thermidor.*610 kcal.*\[siliconflow\]/);

  calls.length = 0;
  const photoRes = await handleApiRequest(
    tgReq({
      message: {
        message_id: 7,
        chat: { id: 999001 },
        caption: 'extra chashu',
        photo: [
          { file_id: 'small', file_size: 12000 },
          { file_id: 'med', file_size: 85000 },
        ],
      },
    }),
    baseEnv({ TELEGRAM_DELETE_INPUT: 'true' }),
    fx
  );
  assert.equal(photoRes.status, 200);
  assert.ok(calls.some((c) => c.url.includes('getFile?file_id=med')));
  assert.ok(calls.some((c) => c.url.includes('deleteMessage')));
});
