# Lean PRD: CalTrack — Personal iPhone Calorie & Macro Tracker PWA

## 1. Overview & Scope
- **Goal:** `$0` personal iPhone PWA hosted on **Cloudflare Workers** (`calorie-pwa.gunawancg111.workers.dev` + `staging` preview), single-user, passcode-protected server secrets proxy, zero SaaS subscription.
- **v1 Live on `staging`:** Photo scan (camera, library, paste/URL — `0` bytes saved), typed meal lookup (international + JP/ID presets + `tempo-food-db`), `kcal + Protein / Fat / Carbs`, Cutting-first onboarding + over-budget warnings, Today dashboard, 7-day weekly progress, 30-day instant IndexedDB history + `>30d` monthly `.csv` Private GitHub Gist archive, Night Recap bulk logging (EXIF photo times + slot/comma parsing), 1-tap recent meals, and full meal edit / Re-calculate / `Ask AI`.
- **v2 Roadmap (Sphere-Inspired):** Voice logging, frequency-ranked food search, deficit pace presets, forgiving Streaks + Earned Skip Days + Water tracker, offline pending-sync queue indicator, Barcode scanning, Weight log & trend/projection charts, and Apple Health (Day 2).

## 2. Lookup Waterfall Architecture (`0`-AI First)

```mermaid
flowchart LR
  Input["Photo / Voice / Barcode / Typed Meal"] --> Mode{"Input Type?"}
  Mode -->|"Barcode"| OFFProd["OpenFoodFacts /api/v2/product (0 AI)"]
  Mode -->|"Voice"| Speech["Web Speech API / Groq Whisper"] --> T1
  Mode -->|"Typed Text"| T1["Tier 1: tempo-food-db + US/ID/JP Presets + Cache (0 AI)"]
  T1 -->|"Hit"| Confirm["Confirm & Edit (Serving Stepper + Units) + Warning Check"]
  OFFProd -->|"Hit"| Confirm
  OFFProd -->|"Miss"| T3
  T1 -->|"Miss"| T2["Tier 2: USDA FDC + OpenFoodFacts Search API (0 AI)"]
  T2 -->|"Hit"| Confirm
  T2 -->|"Miss"| T3["Tier 3: Groq Free (qwen/qwen3.8-27b)"]
  Mode -->|"Photo (Camera / Upload / URL)"| T3
  T3 -->|"Success"| Cache["Save to Meal Cache + Confirm (Wipe Photo RAM)"]
  T3 -->|"429 / 5xx / Error"| Toggle{"Paid Fallback On?"}
  Toggle -->|"Yes"| T4["Tier 4: SiliconFlow (Qwen/Qwen3-VL-8B-Instruct)"]
  Toggle -->|"No"| Manual["Manual Entry Row"]
  T4 --> Cache
```

| Tier | Engine / Source | Cost | Trigger |
| :--- | :--- | :--- | :--- |
| **1** | **`tempo-food-db`** (`7,795` foods/drinks compacted JSON) + **US/ID/JP Presets** (US cereals/meats; Indonesian TKPI; JP chains *Matsuya, Sukiya, Yoshinoya, McD JP, 7-Eleven/Lawson/FamilyMart* + ramen/udon archetypes) + **`food_cache`** (ignores standalone numbers in strict lookup) | `$0` (0 AI) | Every typed query (`<2ms`) |
| **2** | **USDA FoodData Central** (`100g` serving normalized) + **OpenFoodFacts Search & v2 Product API** (`2-step`, CORS-enabled) | `$0` (0 AI) | Typed query misses Tier 1 (or barcode scan in v2) |
| **3** | **Groq** (`qwen/qwen3.8-27b`, free tier, 12s upstream timeout) | `$0` (Free tier) | Photos (`<=800px` JPEG / safe `https://`), unmatched typed combos, or `Ask AI` |
| **4** | **SiliconFlow** (`Qwen/Qwen3-VL-8B-Instruct` via `api.siliconflow.com`) | Paid fallback | **Only** if Groq fails AND *"Allow Paid Fallback"* is enabled (on by default) |

## 3. Photo Input, Storage & Security Architecture
- **Photo Input Modes (`0` Bytes Saved):**
  - **iPhone Camera & Photo Library:** `<input type="file" accept="image/*">` compressed in RAM via `<canvas>` (`<=800px` JPEG) + EXIF capture-time detection (`DateTimeOriginal` → `lastModified` → now).
  - **Website Image / URL & Paste:** Paste clipboard image or `https://` URL (CORS canvas compress or direct HTTPS URL after SSRF filtering).
  - **Zero Persistence:** Image data lives in temporary RAM only during analysis and is cleared immediately (`undefined`).
- **Hot DB (`0–30` days):** Browser `IndexedDB` (`meals_recent` JSON + `navigator.storage.persist()`).
- **Cold DB (`>30` days) + Phone-Loss Backup:** Private **GitHub Gist** (`YYYY-MM.csv` for `>30d` + `recent-30d.json`, `profile.json`, `food-cache.json`).
- **Server-Side Security (`worker/index.ts`):**
  - Secrets (`APP_PASSCODE`, `GROQ_API_KEY`, `SILICONFLOW_API_KEY`, `GITHUB_TOKEN`, optional `GIST_ID`) stored strictly in **Cloudflare Worker Secrets** (supports Secrets Store bindings), never in git, client JS, or `localStorage`.
  - Auth & Hardening: `HttpOnly; Secure; SameSite=Strict` HMAC-SHA256 cookie (90d TTL), per-IP `/api/unlock` rate limit (`5` failures / `15m` → `429`), pre-auth `/api/status` hiding provider flags, `Origin`/`Sec-Fetch-Site` CSRF check, `1.5 MB` `/api/ai` body cap, role/schema validation + `https://` private-IP SSRF guard, pinned server `GIST_ID`, `12s`/`10s` upstream timeouts, and HSTS + strict CSP (`script-src 'self'`).

## 4. Functional Requirements (v1 Implemented)
- **Cutting-First Onboarding & Live Calculator (`0` AI):** Defaults to `Cutting (-500 kcal)` (switchable to `Maintain 0` / `Bulk +300`), computes live Mifflin-St Jeor `BMR / TDEE / kcal / Protein / Fat / Carbs` on every input change (`1,200 kcal` floor).
- **Hybrid Omnibox + Natural Combo Splitter:** Live typeahead for trailing `+` segments, natural multi-item splitting (`+`, `&`, `,`, `plus`, `and`, `with`, chain combos like `"mcd big mac combo L fries L coke"`), and vague local dish archetypes with `[Change ▾]` chooser.
- **Confirm Meal Sheet (Single Quantity Stepper + Units):** Unified editable Meal phrase (`Re-calculate` + `Ask AI`), Date/Time + horizontally scrollable Quick Slots, single `− [qty] + × <servingLabel>` stepper, explicit `g`/`kcal` units, and over-budget banners (`>=90%` yellow, `>100%` red).
- **Night Recap (`🌙` Bulk Mode):** Multi-photo EXIF capture times + slot/comma/semicolon single-line or multi-line batch parser (`morning`, `brunch`, `lunch`, AM/PM/evening `snack`, `dinner`, `midnight`, `9am`, `8.15pm`, `half bowl rice`, `2 pcs of apple`) + full-day review before `Save All`.
- **4 Core Views:** `Today`, `Weekly`, `History`, `Settings` (SVG icons, automatic iOS Dark/Light mode via `ui-ux-pro-max`).

## 5. v1 Acceptance Criteria & Verification
- Typecheck (`tsc --noEmit`), Vite production build (`npm run build`), and `16/16` unit/security tests in `tests/core.test.ts` pass cleanly (enforced by `.githooks/pre-commit`).

---

## 6. Competitive REA: Sphere (`getsphere.io`) & v2 Roadmap

### 6.1 Sphere (`getsphere.io`) Reverse-Engineering Findings
*Sources verified on `https://www.getsphere.io/` (`/`, `/support`, `/privacy`, `/terms`, `/mcp`) and Apple App Store (`id6759507165`):*
- **Facts Observed on Sphere:** Native iOS app (*"Log food in seconds"*). Features single-sentence NL splitting (`"oatmeal with berries, 2 eggs, coffee"`), on-device frequency-ranked search (`"personalized by what you actually eat"`), photo + barcode scanning in one camera sheet, **Mifflin-St Jeor** onboarding plan with an editable 6-month projected weight curve (`Today → In 6 months`), a **7-day streak circle strip** earning **1 schedulable Skip Day per week** logged (plus warm guilt-free comeback UX), home `+` **water logging**, and **Apple Health** sync (writes nutrition/water/weight + reads Workouts active energy back into today's budget). Has an OAuth 2.1 remote MCP server (`/mcp`).
- **Important Fact Check:** Despite user/App Store shorthand calling NL input "voice logging", `getsphere.io` does **not** advertise a native microphone voice pipeline — users rely on iOS keyboard dictation into the NL box (and free vs paid feature gating isn't itemized on their site). **Opportunity for CalTrack:** build true 1-tap voice + keep everything `$0` in a PWA.

### 6.2 Feature-by-Feature Gap Matrix (All 9 Requested Features)

| # | Requested Feature | CalTrack Current Status | Sphere Benchmark | v2 Implementation Spec (`$0`-First PWA) |
|---|---|---|---|---|
| **1** | **Voice logging & food search** | Text search done (`7,795` foods + presets + cache); **no voice** | NL text split + personalized frequency search + iOS dictation | **Add 1-tap Mic button** in Omnibox & Night Recap: try native Safari `SpeechRecognition` (`$0` on-device) first, fall back to recorded WebM/MP4 audio → `/api/transcribe` (Groq `whisper-large-v3-turbo`, already listed on user's Groq account) → feeds existing `splitComboQuery` / `parseRecapText`. **Search:** boost `state.cache` items by frequency count + recency (`score += logFreq * 8`). |
| **2** | **Calorie goal & deficit calculator** | Mifflin-St Jeor + Cut/Maintain/Bulk presets done | Guided onboarding + pace selector + 6-month weight projection | Add pace chips (`Mild -250`, `Standard -500`, `Aggressive -750 kcal/day`) + live estimated weekly rate (`-0.23 / -0.45 / -0.68 kg/wk`) and 6-month projected weight preview in Onboarding & Settings. |
| **3** | **Streaks, skip days & water** | **Missing** | 7-day circle strip, 1 Skip Day earned per 7 logged days, schedulable skip days, `+` water log | **Streaks & Skip Days:** Computed locally from logged dates + `skip_days[]` (earn `1` Skip Day per `7` logged days, max banked e.g. `3`, schedulable for today/upcoming rest days, guilt-free reset banner on gaps). Render compact 7-day strip (`✓` green logged, `S` amber skip) on `Today`. **Water:** Quick `+250 ml` / `+500 ml` chips + slim daily hydration bar (configurable target, default `2,500 ml`). |
| **4** | **Offline logging** | Works via Service Worker + IndexedDB (`Tier 1`); no queue UI | Works offline, syncs later | Add `pendingSyncCount` indicator (`Offline · N queued` badge in header) + `window.addEventListener('online', runBackgroundSync)` auto-flush to Gist when reconnected. |
| **5** | **Photo logging** | **Done** (`0` bytes persisted, camera/library/paste/URL, hint, Groq → SiliconFlow) | AI plate photo → editable item breakdown | Already matches/beats Sphere (includes `0`-byte RAM guarantee, custom note hints, and multi-photo Night Recap EXIF timestamps). |
| **6** | **Barcode scanning** | **Missing** (`OFF v2 product API` already implemented in `lookup.ts`) | Shared Photo + Barcode camera | Scan EAN/UPC → `$0` OpenFoodFacts `/api/v2/product/{code}.json` (`0 AI`). **iOS Safari Caveat:** iOS Safari does **not** expose `window.BarcodeDetector` natively — see Open Decision #1 below (`lightweight barcode library` vs `Photo-to-Groq fallback`). |
| **7** | **Macro tracking** | **Done** (`P / F / C` bars, targets, per-item grams, warnings) | `P / F / C` rings & gram goals | Complete for single-day & per-item; surface Weekly macro averages alongside kcal in `Weekly`. |
| **8** | **Progress & weight charts** | 7-day kcal bar chart done; **no weight log or trend curve** | Weight history + 6-month projection curve | Add 1-tap `Log Weight (kg)` card (`Today` or `Weekly`), store `weight_logs` in IndexedDB + `weight.csv` in Gist, and add `7d / 30d / 6m` SVG line chart comparing **Actual Weight** vs **Projected Cutting Curve** (`7,700 kcal ≈ 1 kg`). |
| **9** | **Apple Health (Day 2)** | **Missing — Hard PWA Boundary** | Read Workouts Active Energy (`+cal earned`), write nutrition/water/weight | Browser PWAs on iOS **cannot** access HealthKit directly (`webkit` sandbox). **Two viable paths** — see Open Decision #2 below (**Path A: `$0` iOS Shortcuts Bridge** vs **Path B: `$99/yr` Capacitor Native iOS App**). |

### 6.3 Proposed v2 Data Model Additions (`types.ts`, `storage.ts`, Gist)
- **`water_logs` (IndexedDB + Gist):** `{ date: string; ml: number; updatedAt: string }` (included in `recent-30d.json` and daily `.csv` summary or `water-weight.csv`).
- **`weight_logs` (IndexedDB + Gist):** `{ date: string; kg: number; source: 'manual' | 'health_shortcut'; updatedAt: string }` (synced to `weight.csv` in Gist).
- **`UserProfile` additions:** `waterTargetMl` (default `2500`), `targetPaceKcal` (`-500`), `activeEnergyBonusKcal` (for optional Day-2 Workout energy), `skipDays: string[]` (`YYYY-MM-DD`), `healthBridgeTokenHash` (if Path A Shortcuts enabled).
- **`FoodCandidate` frequency boost:** Track `{ useCount: number; lastUsedAt: string }` on cached items so repeated foods rise to #1 instantly.

### 6.4 Phased Delivery Plan
- **Phase 2A (`$0`, zero new npm dependencies — high daily ROI):**
  1. Frequency-ranked Tier 1 search + offline pending-sync badge & auto-reconnect flush.
  2. Deficit pace presets (`-250 / -500 / -750 kcal`) + Weight Log (`kg`) + `Weekly` SVG Weight & Projection chart.
  3. 7-day Streak strip + Earned Skip Days (`1` per `7` logged days) + 1-tap Water bar (`+250 ml` / `+500 ml`).
  4. 1-tap Voice Logging (Safari Web Speech API + `/api/transcribe` Groq `whisper-large-v3-turbo` fallback).
- **Phase 2B (Packaged Food Scanning):**
  5. Unified Photo + Barcode mode inside `Photo Scan` (`OpenFoodFacts` product lookup at `0 AI`).
- **Phase 2C (Day 2 — Apple Health Ecosystem):**
  6. Apple Health bridge per chosen option below (`GET /api/health` / `POST /api/health` authenticated for iOS Shortcuts, or Capacitor native shell).

### 6.5 Open Decisions Before Coding v2
1. **Barcode Scanner on iPhone Safari (iOS lacks native `BarcodeDetector`):**
   - **Option 1A (Recommended Ponytail, zero cost, ~60KB gzip):** Use a small WASM/JS barcode detector (`barcode-detector` polyfill or `html5-qrcode`) for instant live camera EAN/UPC → `0 AI` OpenFoodFacts lookup, with Photo AI fallback if barcode isn't in OFF.
   - **Option 1B (Zero new dependencies):** Take a barcode photo and let Groq Vision read the digits → OpenFoodFacts lookup (slightly slower ~1.5s, zero library added).
2. **Apple Health (Day 2) Architecture:**
   - **Option 2A (`$0`, No Mac/Xcode/App Store review):** **iOS Shortcuts Automation Bridge** — tiny token-protected Worker endpoint (`POST /api/health` + `GET /api/health/today`). A 1-time iPhone Shortcut auto-syncs Apple Health Active Energy + Weight in & writes Calories/Macros/Water back to Apple Health nightly or on app open.
   - **Option 2B (`$99/yr` Apple Developer Account):** Wrap the exact Vite app in **Capacitor** with a HealthKit plugin and sideload/TestFlight to iPhone for native in-app HealthKit sync.
