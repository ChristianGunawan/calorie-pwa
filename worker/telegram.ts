import { parseFoodQuantity, parseRecapText, round1, searchLocalFoods, splitComboQuery } from '../src/core.ts';
import {
  callUpstreamChat,
  constantTimeEqual,
  DEFAULT_SILICONFLOW_MODEL,
  DEFAULT_SILICONFLOW_URL,
  GROQ_MODEL,
  GROQ_URL,
  readEnvSecret,
  type WorkerEnv,
} from './index.ts';

interface TelegramPhotoSize {
  file_id: string;
  file_size?: number;
  width?: number;
  height?: number;
}

interface TelegramUpdate {
  message?: {
    message_id: number;
    chat: { id: number | string };
    text?: string;
    caption?: string;
    photo?: TelegramPhotoSize[];
  };
}

interface SheetMealRow {
  date: string;
  time: string;
  meal: string;
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  source: string;
}

function jsonOk(body: unknown = { ok: true }, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function jstDateTime(nowMs = Date.now()): { date: string; time: string } {
  const iso = new Date(nowMs + 9 * 3600_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const noThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(noThink);
  const src = fenced ? fenced[1] : noThink;
  const start = src.indexOf('{');
  const end = src.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('AI response did not contain JSON');
  return JSON.parse(src.slice(start, end + 1)) as Record<string, unknown>;
}

async function runVisionOrTextAi(
  env: WorkerEnv,
  fetchImpl: typeof fetch,
  input: { text?: string; imageDataUrl?: string; caption?: string }
): Promise<{
  mealName: string;
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  source: 'groq' | 'siliconflow';
}> {
  const system =
    'You are a nutrition estimator. Return ONLY valid JSON: ' +
    '{"mealName":"short descriptive meal name","items":[{"name":"item","qty":1,"kcal":0,"proteinG":0,"fatG":0,"carbsG":0}]}. ' +
    'Use realistic standard portions.';

  const userContent = input.imageDataUrl
    ? [
        {
          type: 'text',
          text: `Estimate calories and protein/fat/carbs for every distinct food item visible.${
            input.caption ? ` Note: "${input.caption}".` : ''
          }`,
        },
        { type: 'image_url', image_url: { url: input.imageDataUrl } },
      ]
    : `Estimate calories and protein/fat/carbs for this meal: "${input.text ?? ''}"`;

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: userContent },
  ];

  const [groqKey, sfKey, sfUrlRaw, sfModelRaw] = await Promise.all([
    readEnvSecret(env, 'GROQ_API_KEY'),
    readEnvSecret(env, 'SILICONFLOW_API_KEY'),
    readEnvSecret(env, 'SILICONFLOW_URL'),
    readEnvSecret(env, 'SILICONFLOW_MODEL'),
  ]);
  const sfUrl = sfUrlRaw || DEFAULT_SILICONFLOW_URL;
  const sfModel = sfModelRaw || DEFAULT_SILICONFLOW_MODEL;

  let chosen: { source: 'groq' | 'siliconflow'; content: string } | null = null;
  if (groqKey) {
    const g = await callUpstreamChat({ url: GROQ_URL, apiKey: groqKey, model: GROQ_MODEL, messages, fetchImpl }).catch(
      () => ({ ok: false as const, status: 502 })
    );
    if (g.ok) chosen = { source: 'groq', content: g.content };
  }
  if (!chosen && sfKey) {
    const s = await callUpstreamChat({ url: sfUrl, apiKey: sfKey, model: sfModel, messages, fetchImpl }).catch(
      () => ({ ok: false as const, status: 502 })
    );
    if (s.ok) chosen = { source: 'siliconflow', content: s.content };
  }
  if (!chosen) throw new Error('No AI provider succeeded');

  const parsed = extractJsonObject(chosen.content);
  const rawItems = (Array.isArray(parsed.items) ? parsed.items : []).filter(
    (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')
  );
  if (rawItems.length === 0) throw new Error('AI returned 0 items');

  let kcal = 0;
  let proteinG = 0;
  let fatG = 0;
  let carbsG = 0;
  const names: string[] = [];
  for (const it of rawItems) {
    const q = Math.max(0.25, Number(it.qty) || 1);
    kcal += Math.max(0, Number(it.kcal) || 0) * q;
    proteinG += Math.max(0, Number(it.proteinG) || 0) * q;
    fatG += Math.max(0, Number(it.fatG) || 0) * q;
    carbsG += Math.max(0, Number(it.carbsG) || 0) * q;
    names.push(String(it.name ?? 'Item').trim() || 'Item');
  }

  return {
    mealName: String(parsed.mealName ?? '').trim() || names.join(' + '),
    kcal: Math.round(kcal),
    proteinG: round1(proteinG),
    fatG: round1(fatG),
    carbsG: round1(carbsG),
    source: chosen.source,
  };
}

async function telegramCall(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch
): Promise<void> {
  await fetchImpl(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8_000),
    body: JSON.stringify(payload),
  }).catch(() => undefined);
}

async function resolveTextMeals(
  text: string,
  env: WorkerEnv,
  fetchImpl: typeof fetch,
  fallbackTime: string,
  dateStr: string
): Promise<SheetMealRow[]> {
  const parsedMeals = parseRecapText(text);
  const entries = parsedMeals.length > 0 ? parsedMeals : [{ time: fallbackTime, cleanFoodQuery: text.trim() }];
  const hasExplicitDefaultSlot =
    parsedMeals.length > 1 ||
    /^(?:\s*(?:\d+[.)]\s+|[-*•]\s*))?(?:15[:.]30|3[:.]30\s*pm|afternoon|pm\s+snack|snack|tea\s+time)/i.test(text);

  const rows: SheetMealRow[] = [];
  for (const entry of entries) {
    const time = entry.time === '15:30' && !hasExplicitDefaultSlot ? fallbackTime : entry.time;
    const parts = splitComboQuery(entry.cleanFoodQuery);
    const matchedNames: string[] = [];
    const unmatched: string[] = [];
    const sources = new Set<string>();
    let kcal = 0;
    let proteinG = 0;
    let fatG = 0;
    let carbsG = 0;

    for (const part of parts) {
      const pq = parseFoodQuantity(part);
      const hits = searchLocalFoods(pq.cleanQuery, [], [], 3, true);
      if (hits.length > 0) {
        const hit = hits[0];
        let qty = pq.qty;
        if (pq.grams) {
          const gm = /\b(\d+(?:\.\d+)?)\s*(?:g|ml)\b/i.exec(hit.servingLabel);
          const base = gm ? Number(gm[1]) : 0;
          if (base > 0) qty = Math.max(0.05, Math.round((pq.grams / base) * 100) / 100);
          else {
            unmatched.push(part);
            continue;
          }
        }
        kcal += hit.kcal * qty;
        proteinG += hit.proteinG * qty;
        fatG += hit.fatG * qty;
        carbsG += hit.carbsG * qty;
        matchedNames.push(qty !== 1 ? `${qty}x ${hit.name}` : hit.name);
        sources.add(hit.source);
      } else {
        unmatched.push(part);
      }
    }

    if (unmatched.length > 0) {
      const ai = await runVisionOrTextAi(env, fetchImpl, { text: unmatched.join(', ') });
      kcal += ai.kcal;
      proteinG += ai.proteinG;
      fatG += ai.fatG;
      carbsG += ai.carbsG;
      matchedNames.push(ai.mealName);
      sources.add(ai.source);
    }

    rows.push({
      date: dateStr,
      time,
      meal: matchedNames.join(' + ') || entry.cleanFoodQuery,
      kcal: Math.max(0, Math.round(kcal)),
      proteinG: Math.max(0, round1(proteinG)),
      fatG: Math.max(0, round1(fatG)),
      carbsG: Math.max(0, round1(carbsG)),
      source: Array.from(sources).join('+') || 'preset',
    });
  }
  return rows;
}

async function resolvePhotoMeal(
  photos: TelegramPhotoSize[],
  caption: string,
  botToken: string,
  env: WorkerEnv,
  fetchImpl: typeof fetch,
  date: string,
  time: string
): Promise<SheetMealRow> {
  const withinLimit = photos.filter((p) => (p.file_size ?? 0) <= 1_200_000);
  const chosen = (withinLimit.length > 0 ? withinLimit[withinLimit.length - 1] : photos[0])!;
  const getFileRes = await fetchImpl(
    `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(chosen.file_id)}`,
    { signal: AbortSignal.timeout(8_000) }
  );
  if (!getFileRes.ok) throw new Error(`Telegram getFile HTTP ${getFileRes.status}`);
  const fileJson = (await getFileRes.json()) as { ok?: boolean; result?: { file_path?: string } };
  const filePath = fileJson.result?.file_path;
  if (!filePath) throw new Error('Missing Telegram file_path');

  const binRes = await fetchImpl(`https://api.telegram.org/file/bot${botToken}/${filePath}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!binRes.ok) throw new Error(`Telegram file download HTTP ${binRes.status}`);
  const bytes = new Uint8Array(await binRes.arrayBuffer());
  const dataUrl = `data:image/jpeg;base64,${bytesToBase64(bytes)}`;
  const ai = await runVisionOrTextAi(env, fetchImpl, { imageDataUrl: dataUrl, caption });

  return {
    date,
    time,
    meal: ai.mealName,
    kcal: ai.kcal,
    proteinG: ai.proteinG,
    fatG: ai.fatG,
    carbsG: ai.carbsG,
    source: ai.source,
  };
}

/** Handles POST /api/telegram webhook requests locked by secret header + allowed chat_id. */
export async function handleTelegramWebhook(
  req: Request,
  env: WorkerEnv,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const [webhookSecret, botToken] = await Promise.all([
    readEnvSecret(env, 'TELEGRAM_WEBHOOK_SECRET'),
    readEnvSecret(env, 'TELEGRAM_BOT_TOKEN'),
  ]);
  if (!webhookSecret || !botToken) {
    return jsonOk({ error: 'Telegram secrets are not configured.' }, 503);
  }

  const hdrSecret = (req.headers.get('x-telegram-bot-api-secret-token') ?? '').trim();
  if (!hdrSecret || !(await constantTimeEqual(hdrSecret, webhookSecret))) {
    return jsonOk({ error: 'Unauthorized' }, 401);
  }

  const update = (await req.json().catch(() => null)) as TelegramUpdate | null;
  const msg = update?.message;
  if (!msg?.chat?.id) return jsonOk();

  const chatId = msg.chat.id;
  const chatIdStr = String(chatId);
  const text = (msg.text ?? msg.caption ?? '').trim();
  const isIdCmd = /^\/id(?:@\w+)?\b/i.test(text);

  const allowedRaw = await readEnvSecret(env, 'TELEGRAM_ALLOWED_CHAT_ID');
  const allowedIds = allowedRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (allowedIds.length === 0) {
    if (isIdCmd) {
      await telegramCall(botToken, 'sendMessage', { chat_id: chatId, text: `Your chat_id: ${chatIdStr}` }, fetchImpl);
    }
    return jsonOk();
  }
  if (!allowedIds.includes(chatIdStr)) return jsonOk();

  const send = (reply: string) => telegramCall(botToken, 'sendMessage', { chat_id: chatId, text: reply }, fetchImpl);

  if (isIdCmd) {
    await send(`Your chat_id: ${chatIdStr}`);
    return jsonOk();
  }
  if (/^\/(?:start|help)(?:@\w+)?\b/i.test(text)) {
    await send(
      'CalTrack Bot:\n• Text meal: breakfast 2 eggs, lunch ramen\n• Photo: send food photo + optional note\n• /today — today totals · /id — chat ID'
    );
    return jsonOk();
  }

  const { date, time } = jstDateTime();
  const [sheetsUrl, sheetsSecret, deleteInput] = await Promise.all([
    readEnvSecret(env, 'SHEETS_WEBHOOK_URL'),
    readEnvSecret(env, 'SHEETS_WEBHOOK_SECRET'),
    readEnvSecret(env, 'TELEGRAM_DELETE_INPUT'),
  ]);

  if (/^\/today(?:@\w+)?\b/i.test(text)) {
    if (!sheetsUrl) {
      await send('SHEETS_WEBHOOK_URL is not configured yet.');
      return jsonOk();
    }
    try {
      const res = await fetchImpl(sheetsUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({ secret: sheetsSecret, action: 'today', date }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = (await res.json()) as { count?: number; kcal?: number; proteinG?: number; fatG?: number; carbsG?: number };
      await send(
        `Today (${date}): ${Math.round(d.kcal ?? 0)} kcal · P ${round1(d.proteinG ?? 0)}g / F ${round1(
          d.fatG ?? 0
        )}g / C ${round1(d.carbsG ?? 0)}g (${d.count ?? 0} meals)`
      );
    } catch (e) {
      await send(`Sheet /today failed: ${e instanceof Error ? e.message : 'error'}`);
    }
    return jsonOk();
  }

  try {
    const rows =
      msg.photo && msg.photo.length > 0
        ? [await resolvePhotoMeal(msg.photo, msg.caption ?? '', botToken, env, fetchImpl, date, time)]
        : text
          ? await resolveTextMeals(text, env, fetchImpl, time, date)
          : [];
    if (rows.length === 0) return jsonOk();

    let sheetNote = 'Sheet skipped (no URL)';
    if (sheetsUrl) {
      try {
        const sRes = await fetchImpl(sheetsUrl, {
          method: 'POST',
          redirect: 'follow',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(8_000),
          body: JSON.stringify({ secret: sheetsSecret, action: 'append', rows }),
        });
        if (!sRes.ok) throw new Error(`HTTP ${sRes.status}`);
        sheetNote = 'Saved to Sheet';
      } catch (err) {
        sheetNote = `Sheet error: ${err instanceof Error ? err.message : 'failed'}`;
      }
    }

    const lines = rows.map(
      (r) => `• ${r.time} ${r.meal}: ${r.kcal} kcal (P ${r.proteinG}g · F ${r.fatG}g · C ${r.carbsG}g) [${r.source}]`
    );
    const totKcal = rows.reduce((s, r) => s + r.kcal, 0);
    await send(`${lines.join('\n')}\nTotal: ${totKcal} kcal · ${sheetNote}`);

    if (deleteInput.toLowerCase() === 'true') {
      await telegramCall(botToken, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id }, fetchImpl);
    }
  } catch (err) {
    await send(`Could not log meal: ${err instanceof Error ? err.message : 'unknown error'}`);
  }
  return jsonOk();
}
