# Verdict chat notes

_Last updated 2026-12-16._

## Done
- **PR #51 (merged):** the "Record model comparison" job now runs about twice an hour (about 48 runs a day) instead of every 10 minutes (about 144).
  - The GitHub cron at :17 and :47 does the work.
  - The Cloudflare `collector-scheduler` checks at :00 and :30. It starts a run only if none started in the last 25 minutes.
- **Scheduler redeployed:** pushed from the Windows PC with `wrangler deploy` (schedule `*/30 * * * *`). Its `GITHUB_COLLECTOR_TOKEN` secret is still set.
- **Windows PC setup:** the GitHub CLI (`gh`) is installed and logged in. Wrangler is logged in to Cloudflare.
- **Live site checked:** `verdict-web.pages.dev` was up, and `/api/odds?sport=nba`, `/api/nba-model` and `/api/model-ledger` all returned data.

## Next
- The user must fix GitHub billing (github.com → Settings → Billing and plans). Until then, every Actions job is refused before it starts.
- After that:
  - Rerun "Deploy Verdict to Cloudflare Pages". The live site still lacks #50 (the -150 floor); its three `dist/model/*.js` files are old there.
  - Check that the model comparison and NBA model jobs succeed again.

## Decisions & preferences
- **Model comparison:** the user picked twice an hour over once an hour.
- **Merging:** the user said "Merge and redeploy" for #51. PRs here are squash-merged.
- **Auto-archive:** the user does not want the chat auto-archived when a PR merges. It is now off for this chat. Warn before any action that could archive the chat.
- **Replies:** the user wants short, plain answers.

## Watch out
- **Billing:** the repo is private. Each Actions job bills at least 1 full minute, and the free plan has 2,000 a month. Keep job frequency low.
- **Scheduler deploys:** changes to `collector-scheduler/` don't go live until the worker is redeployed, either with the "Deploy Verdict collector scheduler" workflow or with a local `wrangler deploy`.
- **Windows PC:** run `wrangler` in the user's own terminal. Claude's shell sees an app-private `%APPDATA%`, so it doesn't see the user's Wrangler login. After installing `gh`, an old terminal needs the full path `C:\Program Files\GitHub CLI\gh.exe` or a new terminal tab.
