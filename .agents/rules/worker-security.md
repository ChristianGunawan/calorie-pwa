---
description: Security invariants for the Cloudflare Worker API proxy (worker/**)
globs: ["worker/**"]
---

# Worker Security Rules (`worker/index.ts`)

1. **Secrets Isolation:** Never echo or leak `APP_PASSCODE`, `GROQ_API_KEY`, `SILICONFLOW_API_KEY`, `GITHUB_TOKEN`, or `GIST_ID` in responses or logs. Always support both string secrets and Secrets Store `{ get() }` bindings via `readEnvSecret`.
2. **Pre-Auth Gating:** Keep `GET /api/status` minimal while locked (`authenticated: false`): return `passcodeConfigured: Boolean(passcode)` and `false` for all provider flags; never expose `bindingCount` or `keyShape`.
3. **CSRF & Session Auth:** Every `POST /api/*` route must pass `isSameOriginPost(req, url)`. `/api/ai` and `/api/gist` must validate the `HttpOnly; Secure; SameSite=Strict` HMAC cookie (`verifySessionToken`) first.
4. **Unlock Rate Limiting:** Keep per-IP failure throttling (`429` + `Retry-After`) on `POST /api/unlock`.
5. **SSRF, Schema & Body Caps:**
   - Enforce `MAX_AI_BODY_BYTES` (`1.5 MB`) on `/api/ai`.
   - Validate `role` (`system` | `user` | `assistant`), content part types (`text` | `image_url`), and `isSafePublicHttpsUrl` (block `http://`, `localhost`, `*.local`, `*.internal`, private/loopback/link-local IPs).
   - Restrict `/api/gist` `fetchRaw` to `https://gist.githubusercontent.com/`, pin `get`/`patch` to server `env.GIST_ID` when configured, and attach `AbortSignal.timeout(...)` on all upstream `fetch` calls.
   - Always call `fetchImpl` unbound (`const { fetchImpl } = params; await fetchImpl(...)`) to avoid Cloudflare Workers `Illegal invocation`.
6. **Verify:** Run `npm run typecheck && npm test` after any change in `worker/`.
