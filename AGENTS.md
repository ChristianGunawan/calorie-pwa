# Agent Instructions — calorie-pwa

- **Canonical Remote:** `https://github.com/ChristianGunawan/calorie-pwa` (`origin`).
- **Two-Branch Workflow (`staging` -> `main`):**
  - `staging`: active testing/preview branch (`origin/staging` → Cloudflare Preview URL). Push new feature and test changes to `staging` first.
  - `main`: production branch (`origin/main` → live production URL). Merge `staging` into `main` only when verified/approved.
- **Mandatory Sync Workflow:**
  1. Before starting edits, run `git pull --rebase` on the active branch (`staging` or `main`).
  2. After edits pass `npm test && npm run typecheck && npm run build`, commit and `git push` immediately so local and GitHub remain in sync.
- **Secrets Policy:** Never commit API keys (`groqKey`, `siliconflowKey`, `githubToken`) to git; keys belong strictly in browser `localStorage`.
