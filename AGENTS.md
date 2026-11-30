# Agent Instructions — calorie-pwa

- **Canonical Remote:** `https://github.com/ChristianGunawan/calorie-pwa` (`origin`, branch `main`).
- **Mandatory Sync Workflow:**
  1. Before starting edits, run `git pull --rebase origin main`.
  2. After edits pass `npm test && npm run typecheck && npm run build`, commit and `git push origin main` immediately so local and GitHub remain in sync.
- **Secrets Policy:** Never commit API keys (`groqKey`, `siliconflowKey`, `githubToken`) to git; keys belong strictly in browser `localStorage`.
