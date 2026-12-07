---
description: Fast-forward verified staging branch to production main and verify live
---

# Release Staging to Production (`main`)

1. Confirm staging tests pass locally first:
   `git checkout staging && git pull --rebase origin staging && npm run typecheck && npm test && npm run build`
2. Fast-forward `main` to `staging` and push:
   `git checkout main && git pull --rebase origin main && git merge --ff-only staging && git push origin main`
3. Switch back to `staging`:
   `git checkout staging`
4. Verify Cloudflare production build + live endpoints:
   `gh api repos/ChristianGunawan/calorie-pwa/commits/$(git rev-parse origin/main)/check-runs --jq '.check_runs[] | {name,status,conclusion}'`
   `curl -sS https://calorie-pwa.gunawancg111.workers.dev/api/status`
   *(Note: Production Worker secrets must be configured separately from `staging` on first release.)*
