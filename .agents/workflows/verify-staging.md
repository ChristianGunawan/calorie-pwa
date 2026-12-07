---
description: Typecheck, test, build, push to staging, and verify live Cloudflare preview
---

# Verify & Deploy Staging

1. Ensure you are on `staging` and up to date:
   `git checkout staging && git pull --rebase origin staging`
2. Run local checks & build:
   `npm run typecheck && npm test && npm run build`
3. Commit and push to `staging`:
   `git push origin staging`
4. Verify CI + Cloudflare Workers Builds succeeded on the pushed SHA:
   `gh api repos/ChristianGunawan/calorie-pwa/commits/$(git rev-parse HEAD)/check-runs --jq '.check_runs[] | {name,status,conclusion}'`
5. Verify live staging `/api/status` and asset hash:
   `curl -sS https://staging-calorie-pwa.gunawancg111.workers.dev/api/status`
   `curl -sSI https://staging-calorie-pwa.gunawancg111.workers.dev/ | grep -i strict-transport-security`
