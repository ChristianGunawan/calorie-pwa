<!-- PR Title: <type>(<scope>): <summary> | Release: release(vX.Y.Z): staging -> main -->

## Summary & Traceability
- **Version / Tag:** `vX.Y.Z` (if releasing)
- **Commit / Base:** <!-- brief why + linked staging SHA -->

## Rollback
- **Revert PR:** `git revert <sha>` (or redeploy tag `git checkout vX.Y.Z`)

## Verification
- [ ] `npm run typecheck && npm test && npm run build`
- [ ] Verified live on `staging` (`https://staging-calorie-pwa.gunawancg111.workers.dev/`)
