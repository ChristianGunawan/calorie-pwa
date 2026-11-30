# Lean PRD: Personal iPhone Calorie & Macro Tracker PWA

## 1. Overview & Scope
- **Goal:** `$0` personal iPhone PWA hosted on **GitHub Pages** (*Safari → Add to Home Screen*), single-user, zero login or backend server.
- **In Scope:** Photo scan (camera, upload, paste/URL — 0 bytes saved), typed meal lookup (international + JP chains), `kcal + Protein / Fat / Carbs`, Cutting-first onboarding + over-budget warnings, Today dashboard, 7-day weekly progress, 30-day instant history + `>30d` monthly `.csv` archive, 1-tap recent meals, and full meal edit/re-calculate.
- **Out of Scope (v1):** Barcode scanning, user accounts, social features, water/fasting timers, `.xlsx` binary libraries (`SheetJS`).

## 2. Lookup Waterfall Architecture (0-AI First)

```mermaid
flowchart LR
  Input["Photo or Typed Meal"] --> Mode{"Input Type?"}
  Mode -->|"Typed Text"| T1["Tier 1: tempo-food-db + US/ID/JP Presets + Cache (0 AI)"]
  T1 -->|"Hit"| Confirm["Confirm & Edit (0.5x-2x) + Warning Check"]
  T1 -->|"Miss"| T2["Tier 2: USDA FDC + OpenFoodFacts Search API (0 AI)"]
  T2 -->|"Hit"| Confirm
  T2 -->|"Miss"| T3["Tier 3: Groq Free Vision/Text"]
  Mode -->|"Photo (Camera / Upload / URL)"| T3
  T3 -->|"Success"| Cache["Save to Meal Cache + Confirm (Wipe Photo RAM)"]
  T3 -->|"429 / 5xx / Network"| Toggle{"Paid Fallback On?"}
  Toggle -->|"Yes"| T4["Tier 4: SiliconFlow Qwen-VL"]
  Toggle -->|"No"| Manual["Manual Entry Prompt"]
  T4 --> Cache
```

| Tier | Engine / Source | Cost | Trigger |
| :--- | :--- | :--- | :--- |
| **1** | **`tempo-food-db`** (7,795 international foods/drinks compacted to lazy `[name,kcal,p,f,c]` JSON) + **US/ID/JP Presets** (US cereals & meats; Indonesian TKPI *rendang, empal, sate, ayam goreng, bakso, nasi goreng, tempe, tahu, Indomie*; JP chains *Matsuya, Sukiya, Yoshinoya, McD JP, 7-Eleven/Lawson/FamilyMart* S–XL/Tokumori + ramen toppings) + **`food_cache`** | `$0` (0 AI) | Every typed query (`<2ms`, repeat meals never hit API) |
| **2** | **USDA FoodData Central** (`api.nal.usda.gov/fdc/v1/foods/search`) + **OpenFoodFacts Search-a-licious** (`search.openfoodfacts.org/search?q=...&fields=product_name,brands,nutriments`, CORS-enabled; avoid legacy `cgi/search.pl`) | `$0` (0 AI) | Typed query misses Tier 1 |
| **3** | **Groq** (`meta-llama/llama-4-scout-17b-16e-instruct`) | `$0` (Free tier) | All photos (`<=800px` JPEG or remote URL) & complex typed combos |
| **4** | **SiliconFlow** (`Qwen/Qwen2.5-VL-7B-Instruct`) | Paid fallback | **Only** if Groq returns `429`/`5xx`/error AND user enables *"Allow Paid Fallback"* |

## 3. Photo Input & Storage Spec (Option A, 2–3 Years)
- **Photo Input Modes (0 Bytes Saved):**
  - **iPhone Camera & Photo Library:** `<input type="file" accept="image/*">` (opens native iOS *Take Photo / Photo Library / Choose File*).
  - **Website Image / URL:** Paste image from Safari clipboard or paste image URL. Resized via `<canvas>` (`<=800px` JPEG); if a remote site blocks CORS on `<canvas>`, pass the URL directly to Groq Vision.
  - **Optional 1-Line Photo Hint:** Optional short note field (e.g., `"left half soup"`, `"pork"`, `"extra oil"`) sent with the photo to Groq Vision so hidden context adjusts `kcal` & `Fat`.
  - **Zero Persistence:** Image bytes live in temporary RAM only during parsing and are immediately dereferenced (`null`)—never written to `IndexedDB`, `localStorage`, or GitHub Gist.
- **Hot DB (0–30 days):** Browser `IndexedDB` (`meals_recent` JSON + `navigator.storage.persist()`).
- **Cold DB (>30 days) + Phone-Loss Backup:** Private **GitHub Gist** (`https://api.github.com/gists/<id>`):
  - `YYYY-MM.csv` (`id,date,time,name,source,multiplier,kcal,protein_g,fat_g,carbs_g`) for months older than 30 days—opens natively in Excel, Apple Numbers, and Google Sheets.
  - `recent-30d.json`, `profile.json`, `food-cache.json` mirrored in background so a new iPhone restores 100% of data in 1 second.
- **Security:** Groq key, SiliconFlow key, and GitHub Classic PAT (`gist` scope only, no expiration) live **only** in device `localStorage` (never committed to git). HTTP `401` displays a clear token-refresh banner.

## 4. Functional Requirements (EARS Format)
- **Cutting-First Onboarding & Targets (0 AI):** Onboarding shall pre-select **`Cutting (-500 kcal)`** by default (1-tap switch to `Maintain 0` / `Bulk +300 kcal`), compute daily `kcal` via Mifflin-St Jeor from age/sex/height/weight/activity, and set default macros (`Protein 1.8g/kg`, `Fat 25% kcal`, remainder `Carbs`), all manually overridable in Onboarding & Settings.
- **Hybrid Omnibox Typing UX (Live Suggestions + Combo Breakdown):**
  - **As You Type (`0 AI`, `<2ms`):** Fuzzy-searches Tier 1 (`tempo-food-db` + US/ID/JP presets + `food_cache`) and shows top 5 dropdown matches; tap to pick or `+` to stack items.
  - **Natural Combo Submit (e.g., `"mcd big mac combo L fries L coke"`):** Tapping **Analyze / Enter** splits multi-item phrases into sub-items (`Big Mac`, `Fries L`, `Coke L`), resolves each via Tier 1 → Tier 2 (Tier 3 Groq only for unmatched parts), auto-selects the nearest match, and shows a **`[Change ▾]`** top-3 variant chooser (e.g., swap `Coke L` → `Coke Zero L`) plus per-item qty/delete controls before saving.
  - **Vague Local Dish Archetypes (e.g., `"ramen local"`, `"curry"`):** Pre-fills a middle baseline (*Shoyu Ramen ~530 kcal*) and populates **`[Change ▾]`** with major style variants (*Miso ~760 kcal*, *Tonkotsu ~850 kcal*, *Rich/Jiro ~1,200 kcal*, plus *"Left broth (-220 kcal)"*) instead of silently guessing one number.
- **Confirm & Edit Before Save:** When Tier 1–4 returns nutrition values, the app shall show `0.5x / 0.75x / 1x / 1.25x / 1.5x / 2x` portion chips and editable `kcal/P/F/C` fields before saving.
- **Edit & Re-calculate Logged Meals:** Saved meals optionally store itemized `items[]`; tapping any saved meal (`0–30d`) opens the Edit Meal modal to tweak a single sub-item, rewrite the meal text and tap **"Re-calculate"** (e.g., `"ramen plus egg"` → `"ramen plus 2 eggs"` or `"ramen plus seaweed"`), adjust `0.5x–2x`/macros manually, or delete—immediately updating daily/weekly totals, warnings, and Gist sync.
- **Editable Date/Time/Slots & `🌙 Night Recap` Bulk Mode:** Every meal supports editable Date, Time, and 1-tap slot chips (`Morning/AM Snack/Lunch/Snack/Dinner/Late`); Night Recap lets you pick multiple photos (auto-reading capture time, 0 bytes saved) plus multi-line slot-aware text (`"lunch: yoshinoya with onsen egg"`) and review full-day totals before 1-tap Save All.
- **Over-Budget Warnings (0 AI):** Where `today + pending_meal >= 90%` of daily `kcal`, `Fat`, or `Carbs`, show a yellow alert; where `> 100%`, show a red over-budget banner before and after saving.
- **4 Core Views:** `Today` (remaining `kcal` ring, `P/F/C` bars, warning banner, 1-tap recents, photo/text bar), `Weekly` (7-day `kcal` & macro chart vs target), `History` (instant 0–30d log + lazy-load `YYYY-MM.csv` months from Gist + `.csv` export), `Settings` (goals, API keys, paid fallback toggle, Gist sync/restore).

## 5. Acceptance Criteria & Self-Check
- **Photo Compression & Wipe:** Given an iPhone photo `>1 MB` or pasted image, when scanned, then it resizes to `<=800px` JPEG in RAM and the image reference is cleared immediately after macros return (`0` image bytes stored).
- **International Tier 1/2 Lookup:** Given `"Cheerios"` or `"Rendang sapi"`, when searched in typed log, then Tier 1 (`tempo-food-db` / US-ID-JP presets) or Tier 2 (USDA / OpenFoodFacts `search.openfoodfacts.org`) resolves macros without calling Groq/SiliconFlow.
- **Combo Breakdown & Variant Swap:** Given typed input `"mcd big mac combo L fries L coke"`, when submitted, then the app splits it into itemized rows (`Big Mac`, `Fries L`, `Coke L`) with best-match macros pre-filled and a `[Change ▾]` dropdown of close Tier 1/2 matches per item before saving.
- **Meal Re-calculate Edit:** Given a logged meal `"ramen plus egg"`, when the user edits text to `"ramen plus seaweed"` and taps **Re-calculate** → **Save**, then Today's `kcal/P/F/C` and warning state update immediately.
- **Waterfall Fallback:** Given Groq returns HTTP `429`, when *"Allow Paid Fallback"* is ON, retry once on SiliconFlow; when OFF, show manual-entry prompt without calling SiliconFlow.
- **30-Day Rollover & Self-Check:** Ship a lightweight test script verifying TDEE/Cutting math, CSV round-trip serialization, 30-day rollover partitioning, meal edit recalculation, and waterfall fallback order.
