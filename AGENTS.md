# Agent Instructions — calorie-pwa

- **Canonical Remote:** `https://github.com/ChristianGunawan/calorie-pwa` (`origin`).
- **Two-Branch Workflow (`staging` -> `main`):**
  - `staging`: active testing/preview branch (`origin/staging` -> Cloudflare Preview URL `https://staging-calorie-pwa.gunawancg111.workers.dev/`). Push new features and fixes to `staging` first.
  - `main`: production branch (`origin/main` -> `https://calorie-pwa.gunawancg111.workers.dev/`). Merge `staging` into `main` only when verified and approved (`git merge --ff-only staging`).
- **Mandatory Sync Workflow:**
  1. Before starting edits, run `git pull --rebase` on the active branch (`staging` or `main`).
  2. Activate local safety hooks once: `git config core.hooksPath .githooks` (enforces secret scan + `commit-msg` format).
  3. After edits pass `npm run typecheck && npm test && npm run build`, commit and `git push` immediately so local and GitHub remain in sync.
- **Naming & Version Traceability:**
  - Commits & PR titles MUST match `<type>(<scope>): <summary>` (`feat|fix|refactor|perf|test|docs|chore|ci|sec|release|revert`), enforced by `.githooks/commit-msg` and CI PR checks.
  - Release merges to `main` are tagged with SemVer (`git tag -a vX.Y.Z -m "release(vX.Y.Z): <summary>"`) for instant backward tracing and rollback.
- **Architecture (4-Tier Lookup & Storage):**
  - Lookups: Tier 1 Local DB (`cache` + `presets.ts` + `tempo-compact.json`, standalone numbers ignored in `strict` mode) -> Tier 2 USDA + OpenFoodFacts -> Tier 3 Groq (`qwen/qwen3.8-27b`, free tier) -> Tier 4 SiliconFlow (`Qwen/Qwen3-VL-8B-Instruct` via `api.siliconflow.com`).
  - Storage: IndexedDB (`0–30d`) + Private GitHub Gist (`YYYY-MM.csv` + phone-loss backup). Zero meal photo bytes are persisted anywhere.
- **Secrets Policy:**
  - `APP_PASSCODE`, `GROQ_API_KEY`, `SILICONFLOW_API_KEY`, `GITHUB_TOKEN`, and `GIST_ID` live **strictly** in **Cloudflare Worker Secrets** (and optionally GitHub Repository Secrets via `.github/workflows/sync-secrets.yml`) — never in git, client JS bundles, or `localStorage`.
  - On Worker Previews (`staging`), always add bindings as Type=`Secret` (or via `npx wrangler preview secret put <KEY> --name staging`) — `wrangler preview` wipes plaintext dashboard variables.
