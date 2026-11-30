# CalTrack — Personal iPhone Calorie & Macro Tracker PWA

`$0` personal calorie & macro tracker built for iPhone (*Safari → Add to Home Screen*) and hosted free on **GitHub Pages**.

## Architecture
- **Tier 1 (0 AI, `<2ms`):** 7,795 international foods (`tempo-food-db`) + US/Indonesia/Japan presets + local meal cache.
- **Tier 2 (0 AI, `$0`):** USDA FoodData Central + OpenFoodFacts live APIs.
- **Tier 3 (Free AI):** Groq (`meta-llama/llama-4-scout-17b-16e-instruct`) for food photos (`<=800px` JPEG in RAM, **0 bytes saved**) and unmatched combos.
- **Tier 4 (Opt-In Paid Fallback):** SiliconFlow (`Qwen/Qwen2.5-VL-7B-Instruct` via `api.siliconflow.com`) only when enabled in Settings after Groq errors.
- **Storage:** `IndexedDB` (`0–30d` JSON) + **Private GitHub Gist** (`YYYY-MM.csv` for `>30d` + `recent-30d.json` / `profile.json` / `food-cache.json` backup).

## Deploy to GitHub Pages
1. Create a GitHub repo and push this folder to `main`.
2. In GitHub **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Open the published HTTPS URL in iPhone Safari → **Share → Add to Home Screen**.
4. In the app's **Settings** tab, paste your Groq key (and optional SiliconFlow key + GitHub Classic PAT with `gist` scope only) — keys stay strictly in device `localStorage`.

## Local Dev & Checks
```bash
npm install
npm test
npm run typecheck
npm run build
```
