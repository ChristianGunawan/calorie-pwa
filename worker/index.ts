import { handleTelegramWebhook } from './telegram.ts';

export type SecretBinding = string | { get: () => Promise<string> };

export interface WorkerEnv {
  APP_PASSCODE?: SecretBinding;
  GROQ_API_KEY?: SecretBinding;
  SILICONFLOW_API_KEY?: SecretBinding;
  SILICONFLOW_URL?: SecretBinding;
  SILICONFLOW_MODEL?: SecretBinding;
  GITHUB_TOKEN?: SecretBinding;
  GIST_ID?: SecretBinding;
  TELEGRAM_BOT_TOKEN?: SecretBinding;
  TELEGRAM_WEBHOOK_SECRET?: SecretBinding;
  TELEGRAM_ALLOWED_CHAT_ID?: SecretBinding;
  SHEETS_WEBHOOK_URL?: SecretBinding;
  SHEETS_WEBHOOK_SECRET?: SecretBinding;
  TELEGRAM_DELETE_INPUT?: SecretBinding;
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
}

export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODEL = 'qwen/qwen3.8-27b';
export const DEFAULT_SILICONFLOW_URL = 'https://api.siliconflow.com/v1/chat/completions';
export const DEFAULT_SILICONFLOW_MODEL = 'Qwen/Qwen3-VL-8B-Instruct';
const MAX_AI_BODY_BYTES = 1_500_000;
const SESSION_TTL_SEC = 90 * 24 * 60 * 60;
const COOKIE_NAME = 'ct_session';
const GIST_ID_RE = /^[a-f0-9]{10,64}$/i;
const IMAGE_URL_RE = /^(?:https:\/\/|data:image\/(?:jpeg|jpg|png|webp);base64,)/i;

const MAX_UNLOCK_FAILS = 5;
const UNLOCK_WINDOW_MS = 15 * 60 * 1000;
// ponytail: isolate-local fail counter stops casual brute-force; add a Cloudflare WAF rate-limit rule for distributed attacks.
const unlockAttempts = new Map<string, { count: number; resetAt: number }>();

export function resetUnlockRateLimit(): void {
  unlockAttempts.clear();
}

const enc = new TextEncoder();

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      ...extraHeaders,
    },
  });
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[a-f0-9]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Constant-time string comparison using an ephemeral HMAC key. */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey(
    'raw',
    randomBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(a));
  return crypto.subtle.verify('HMAC', key, sig, enc.encode(b));
}

async function importSessionKey(passcode: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    enc.encode(`caltrack-session-v1:${passcode}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signSessionToken(passcode: string, expMs: number): Promise<string> {
  const key = await importSessionKey(passcode);
  const payload = String(expMs);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return `${payload}.${toHex(sig)}`;
}

export async function verifySessionToken(
  token: string | undefined,
  passcode: string | undefined,
  nowMs = Date.now()
): Promise<boolean> {
  if (!token || !passcode) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const expStr = token.slice(0, dot);
  if (!/^\d+$/.test(expStr)) return false;
  const sigHex = token.slice(dot + 1);
  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || expMs <= nowMs) return false;
  const sigBytes = fromHex(sigHex);
  if (!sigBytes) return false;
  const key = await importSessionKey(passcode);
  return crypto.subtle.verify('HMAC', key, sigBytes, enc.encode(expStr));
}

function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.get('cookie') ?? '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
}

function isSameOriginPost(req: Request, url: URL): boolean {
  const secFetchSite = req.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }
  const origin = req.headers.get('origin');
  if (origin && origin !== url.origin) return false;
  return true;
}

function isSafePublicHttpsUrl(raw: string): boolean {
  if (raw.length > 2048 || !raw.toLowerCase().startsWith('https://')) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  if (
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host === '::' ||
    host === '0:0:0:0:0:0:0:0' ||
    (host.includes(':') &&
      (host.startsWith('fc') ||
        host.startsWith('fd') ||
        host.startsWith('fe80:') ||
        host.startsWith('::ffff:') ||
        host.includes(':ffff:')))
  ) {
    return false;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [, a, b] = v4.map(Number);
    if (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return false;
    }
  }
  return true;
}

function validateAiMessages(messages: unknown): boolean {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 6) return false;
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') return false;
    const role = (msg as { role?: unknown }).role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') return false;
    const content = (msg as { content?: unknown }).content;
    if (typeof content === 'string') {
      if (content.length > 12_000) return false;
      continue;
    }
    if (!Array.isArray(content) || content.length === 0 || content.length > 8) return false;
    for (const part of content) {
      if (!part || typeof part !== 'object') return false;
      const p = part as { type?: unknown; text?: unknown; image_url?: { url?: unknown } };
      if (p.type === 'text') {
        if (typeof p.text !== 'string' || p.text.length > 8_000) return false;
      } else if (p.type === 'image_url') {
        const u = p.image_url?.url;
        if (typeof u !== 'string' || !IMAGE_URL_RE.test(u)) return false;
        if (u.toLowerCase().startsWith('https://') && !isSafePublicHttpsUrl(u)) return false;
      } else {
        return false;
      }
    }
  }
  return true;
}

export async function callUpstreamChat(params: {
  url: string;
  apiKey: string;
  model: string;
  messages: unknown[];
  fetchImpl: typeof fetch;
}): Promise<{ ok: true; content: string } | { ok: false; status: number }> {
  const { fetchImpl } = params; // unbound call: avoids Workers "Illegal invocation"
  const res = await fetchImpl(params.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({
      model: params.model,
      messages: params.messages,
      temperature: 0.2,
      max_tokens: 1200,
    }),
  });
  if (!res.ok) return { ok: false, status: res.status };
  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content ?? '';
  if (!content) return { ok: false, status: 502 };
  return { ok: true, content };
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'User-Agent': 'CalTrack-Worker/1.0',
  };
}

export async function readEnvSecret(env: WorkerEnv, key: string): Promise<string> {
  const rec = env as unknown as Record<string, unknown>;
  let raw: unknown = rec[key];
  if (raw === undefined) {
    const wanted = key.toLowerCase();
    for (const [k, v] of Object.entries(rec)) {
      if (k.trim().toLowerCase() === wanted) {
        raw = v;
        break;
      }
    }
  }
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object' && 'get' in raw && typeof (raw as { get: unknown }).get === 'function') {
    try {
      const val = await (raw as { get: () => Promise<string> }).get();
      return typeof val === 'string' ? val.trim() : '';
    } catch {
      return '';
    }
  }
  return '';
}

export async function handleApiRequest(
  req: Request,
  env: WorkerEnv,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === '/api/telegram') {
    if (req.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }
    return handleTelegramWebhook(req, env, fetchImpl);
  }
  const passcode = await readEnvSecret(env, 'APP_PASSCODE');

  if (req.method === 'GET' && url.pathname === '/api/status') {
    const token = readCookie(req, COOKIE_NAME);
    const authenticated = await verifySessionToken(token, passcode);
    if (!authenticated) {
      return jsonResponse({
        passcodeConfigured: Boolean(passcode),
        authenticated: false,
        groqConfigured: false,
        siliconflowConfigured: false,
        gistConfigured: false,
        gistId: '',
      });
    }
    const [groqKey, sfKey, ghToken, serverGistId] = await Promise.all([
      readEnvSecret(env, 'GROQ_API_KEY'),
      readEnvSecret(env, 'SILICONFLOW_API_KEY'),
      readEnvSecret(env, 'GITHUB_TOKEN'),
      readEnvSecret(env, 'GIST_ID'),
    ]);
    return jsonResponse({
      passcodeConfigured: Boolean(passcode),
      authenticated: true,
      groqConfigured: Boolean(groqKey),
      siliconflowConfigured: Boolean(sfKey),
      gistConfigured: Boolean(ghToken),
      gistId: GIST_ID_RE.test(serverGistId) ? serverGistId : '',
    });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  if (!isSameOriginPost(req, url)) {
    return jsonResponse({ error: 'Cross-origin request blocked' }, 403);
  }

  if (url.pathname === '/api/logout') {
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    return jsonResponse(
      { ok: true },
      200,
      {
        'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0${secure}`,
      }
    );
  }

  if (!passcode) {
    return jsonResponse(
      { error: 'APP_PASSCODE is not configured in server secrets yet.' },
      503
    );
  }

  if (url.pathname === '/api/unlock') {
    const ip = (req.headers.get('cf-connecting-ip') || 'unknown').trim();
    const now = Date.now();
    const rec = unlockAttempts.get(ip);
    if (rec && rec.resetAt > now && rec.count >= MAX_UNLOCK_FAILS) {
      const retrySec = Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
      return jsonResponse(
        { error: 'Too many passcode attempts. Try again later.' },
        429,
        { 'Retry-After': String(retrySec) }
      );
    }
    const body = (await req.json().catch(() => null)) as { passcode?: unknown } | null;
    const candidate = typeof body?.passcode === 'string' ? body.passcode.trim() : '';
    if (!candidate || !(await constantTimeEqual(candidate, passcode))) {
      const next = rec && rec.resetAt > now ? rec : { count: 0, resetAt: now + UNLOCK_WINDOW_MS };
      next.count += 1;
      unlockAttempts.set(ip, next);
      return jsonResponse({ error: 'Invalid passcode' }, 401);
    }
    unlockAttempts.delete(ip);
    const expMs = now + SESSION_TTL_SEC * 1000;
    const session = await signSessionToken(passcode, expMs);
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    return jsonResponse(
      { ok: true },
      200,
      {
        'Set-Cookie': `${COOKIE_NAME}=${session}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${SESSION_TTL_SEC}${secure}`,
      }
    );
  }

  const sessionToken = readCookie(req, COOKIE_NAME);
  if (!(await verifySessionToken(sessionToken, passcode))) {
    return jsonResponse({ error: 'Unauthorized. Unlock passcode in Settings.' }, 401);
  }

  if (url.pathname === '/api/ai') {
    const declaredLen = Number(req.headers.get('content-length') ?? '0');
    if (declaredLen > MAX_AI_BODY_BYTES) {
      return jsonResponse({ error: 'Payload too large' }, 413);
    }
    const raw = await req.text();
    if (enc.encode(raw).byteLength > MAX_AI_BODY_BYTES) {
      return jsonResponse({ error: 'Payload too large' }, 413);
    }
    const body = (() => {
      try {
        return JSON.parse(raw) as { messages?: unknown; allowPaidFallback?: unknown };
      } catch {
        return null;
      }
    })();
    if (!body || !validateAiMessages(body.messages)) {
      return jsonResponse({ error: 'Invalid AI request payload' }, 400);
    }

    const allowPaidFallback = body.allowPaidFallback === true;
    const groqKey = await readEnvSecret(env, 'GROQ_API_KEY');
    const sfKey = await readEnvSecret(env, 'SILICONFLOW_API_KEY');
    const sfUrl = (await readEnvSecret(env, 'SILICONFLOW_URL')) || DEFAULT_SILICONFLOW_URL;
    const sfModel = (await readEnvSecret(env, 'SILICONFLOW_MODEL')) || DEFAULT_SILICONFLOW_MODEL;

    let lastStatus = 503;
    const notes: string[] = [];
    if (groqKey) {
      try {
        const res = await callUpstreamChat({
          url: GROQ_URL,
          apiKey: groqKey,
          model: GROQ_MODEL,
          messages: body.messages as unknown[],
          fetchImpl,
        });
        if (res.ok) return jsonResponse({ source: 'groq', content: res.content }, 200);
        lastStatus = res.status;
        notes.push(`Groq ${res.status}`);
      } catch (e) {
        lastStatus = 502;
        notes.push(`Groq ${e instanceof Error ? e.name : 'error'}`);
      }
    }

    if (allowPaidFallback && sfKey) {
      try {
        const res = await callUpstreamChat({
          url: sfUrl,
          apiKey: sfKey,
          model: sfModel,
          messages: body.messages as unknown[],
          fetchImpl,
        });
        if (res.ok) return jsonResponse({ source: 'siliconflow', content: res.content }, 200);
        lastStatus = res.status;
        notes.push(`SiliconFlow ${res.status}`);
      } catch (e) {
        lastStatus = 502;
        notes.push(`SiliconFlow ${e instanceof Error ? e.name : 'error'}`);
      }
    }

    if (!groqKey && !(allowPaidFallback && sfKey)) {
      return jsonResponse({ error: 'No AI key configured in server secrets.' }, 503);
    }
    return jsonResponse(
      { error: `AI failed: ${notes.join(', ') || lastStatus}` },
      lastStatus === 429 ? 429 : 502
    );
  }

  if (url.pathname === '/api/gist') {
    const ghToken = await readEnvSecret(env, 'GITHUB_TOKEN');
    if (!ghToken) {
      return jsonResponse({ error: 'GITHUB_TOKEN is not configured in server secrets.' }, 503);
    }
    const body = (await req.json().catch(() => null)) as {
      action?: string;
      gistId?: string;
      description?: string;
      files?: Record<string, { content: string }>;
      rawUrl?: string;
    } | null;

    if (!body?.action) {
      return jsonResponse({ error: 'Missing gist action' }, 400);
    }

    if (body.action === 'create') {
      const res = await fetchImpl('https://api.github.com/gists', {
        method: 'POST',
        headers: githubHeaders(ghToken),
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          description: body.description || 'CalTrack Backup',
          public: false,
          files: body.files ?? {},
        }),
      });
      if (!res.ok) return jsonResponse({ error: `GitHub Gist HTTP ${res.status}` }, res.status);
      const data = (await res.json()) as { id: string };
      return jsonResponse({ id: data.id }, 200);
    }

    if (body.action === 'fetchRaw') {
      const rawUrl = (body.rawUrl ?? '').trim();
      let parsedRaw: URL | null = null;
      try {
        parsedRaw = new URL(rawUrl);
      } catch {
        parsedRaw = null;
      }
      if (
        !parsedRaw ||
        parsedRaw.protocol !== 'https:' ||
        parsedRaw.hostname !== 'gist.githubusercontent.com' ||
        parsedRaw.username ||
        parsedRaw.password
      ) {
        return jsonResponse({ error: 'Invalid gist raw URL' }, 400);
      }
      const res = await fetchImpl(parsedRaw.href, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return jsonResponse({ error: `GitHub raw HTTP ${res.status}` }, res.status);
      return jsonResponse({ content: await res.text() }, 200);
    }

    const serverGistId = (await readEnvSecret(env, 'GIST_ID')).trim();
    const requestedId = (body.gistId ?? '').trim();
    if (GIST_ID_RE.test(serverGistId) && requestedId && requestedId !== serverGistId) {
      return jsonResponse({ error: 'Gist ID is pinned by server configuration' }, 403);
    }
    const targetId = requestedId || serverGistId;
    if (!GIST_ID_RE.test(targetId)) {
      return jsonResponse({ error: 'Invalid Gist ID format' }, 400);
    }
    const gistEndpoint = `https://api.github.com/gists/${targetId}`;

    if (body.action === 'get') {
      const res = await fetchImpl(gistEndpoint, {
        headers: githubHeaders(ghToken),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return jsonResponse({ error: `GitHub Gist HTTP ${res.status}` }, res.status);
      return jsonResponse(await res.json(), 200);
    }

    if (body.action === 'patch') {
      const res = await fetchImpl(gistEndpoint, {
        method: 'PATCH',
        headers: githubHeaders(ghToken),
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ files: body.files ?? {} }),
      });
      if (!res.ok) return jsonResponse({ error: `GitHub Gist HTTP ${res.status}` }, res.status);
      return jsonResponse({ ok: true }, 200);
    }

    return jsonResponse({ error: 'Unknown gist action' }, 400);
  }

  return jsonResponse({ error: 'Not found' }, 404);
}

export default {
  async fetch(req: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(req, env);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(req);
    }
    return new Response('Not found', { status: 404 });
  },
};
