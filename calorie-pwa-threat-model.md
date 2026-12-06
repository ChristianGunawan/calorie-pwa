# CalTrack Threat Model (`calorie-pwa`)

Generated following `security-threat-model` for single-user personal deployment on Cloudflare Workers (`*.workers.dev`).

## 1. Scope & Architecture
- **Frontend PWA (`src/`, `public/`):** Client-only TypeScript SPA storing 0–30 day meals in IndexedDB and profile/settings in `localStorage`. Compresses meal photos in RAM (`<=800px` JPEG); 0 bytes of photos stored or transmitted beyond `/api/ai`.
- **Edge Proxy (`worker/index.ts`):** Same-origin `/api/*` Cloudflare Worker holding encrypted Worker Secrets (`APP_PASSCODE`, `GROQ_API_KEY`, `SILICONFLOW_API_KEY`, `GITHUB_TOKEN`, optional `GIST_ID`).
- **Out of scope:** Multi-tenant user accounts, Cloudflare Access, GitHub CI build runners.

## 2. Trust Boundaries & Assets
- **Boundary 1 — Browser ↔ `/api/*`:** HTTPS, `HttpOnly; Secure; SameSite=Strict` HMAC-SHA256 session cookie, `Origin`/`Sec-Fetch-Site` CSRF gate, HSTS, strict CSP (`script-src 'self'`).
- **Boundary 2 — Worker ↔ Groq / SiliconFlow (`https://api.groq.com`, `https://api.siliconflow.com`):** Bearer API keys isolated in Worker env; `1.5 MB` body cap; schema/role allowlist; `https://` + anti-SSRF IP/localhost filter on `image_url`; 12s upstream timeout.
- **Boundary 3 — Worker ↔ GitHub Gist (`https://api.github.com/gists`):** `GITHUB_TOKEN` isolated in Worker env; `GIST_ID` regex + server pinning; raw fetch restricted to `https://gist.githubusercontent.com/`; 10s upstream timeout.
- **Primary Assets:** `SILICONFLOW_API_KEY` (paid usage), `GITHUB_TOKEN` & Private Gist data (30d+ nutrition CSV & phone-loss backup), `APP_PASSCODE` / session signing secret, `GROQ_API_KEY`.

## 3. Prioritized Threats & Mitigations

| Priority | Threat & Abuse Path | Existing Controls | Hardening Applied / Required |
|---|---|---|---|
| **High** | **Passcode brute-force against `/api/unlock`** — Attacker guesses weak passcode to mint 90-day session cookie and drain paid SiliconFlow quota or access Gist backups. | Constant-time HMAC comparison; `SameSite=Strict` cookie. | **Applied:** Per-IP 5-failure / 15-min `429` rate limit in [`worker/index.ts`](worker/index.ts). **User action:** Set a 12+ character `APP_PASSCODE` secret before moving to Production. |
| **Medium** | **Pre-auth secret recon via `GET /api/status`** — Unauthenticated caller learns active bindings/providers (`groqConfigured`, `bindingCount`). | Values never exposed. | **Applied:** `/api/status` returns only `{ passcodeConfigured, authenticated }` details while locked and drops `bindingCount`. |
| **Medium** | **Unpinned Gist target & upstream hang** — Unlocked session passes arbitrary `gistId`, or hung GitHub API stalls Worker isolate. | `GIST_ID_RE` hex allowlist; `gist.githubusercontent.com` prefix on `fetchRaw`. | **Applied:** Pin `get`/`patch` to `env.GIST_ID` when configured (`403` mismatch) and add 10s `AbortSignal.timeout`. |
| **Low** | **First-visit HTTP downgrade** — First request before HTTPS redirect on `http://`. | `Secure` cookie flag; Cloudflare SSL. | **Applied:** `Strict-Transport-Security: max-age=31536000; includeSubDomains` in [`public/_headers`](public/_headers). |
