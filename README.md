# Verdict

Verdict compares sportsbook, exchange and prediction-market prices (OddsLink, Polymarket, Kalshi) against a no-vig fair line and flags the few prices worth betting.

## Run locally

Use Node.js 22 or later, then open http://127.0.0.1:8787.

```sh
node scripts/build.mjs /tmp/verdict-local --serve 8787
```

The local server needs outbound HTTPS to OddsLink, ESPN and the public Polymarket APIs. No API key is needed.

```sh
node --test scripts/*.test.mjs
```

## 🍏 New computer

1. Clone this repo (and `ai-video` and `trading-tool` next to it if you use the hub; see `ai-video/HUB_SETUP.md`).
2. Install **Node.js 22+** and **git**. That is all the site needs; run and test it with the two commands above.
3. Only for the old NBA research scripts: Python 3 and `pip install -r scripts/requirements-features.txt` (or `requirements-odds.txt`).
4. No secrets are needed locally. `VERDICT_LEDGER_GITHUB_TOKEN` and the optional `VERDICT_OPENAI_API_KEY` live in Cloudflare/GitHub, not in this repo.

⚠️ Pushing to `main` deploys the live site when `dist/`, `worker/` or `scripts/` change, from any computer.

## How picks work

- **Fair line**: Pinnacle with the vig removed, or the consensus of sportsbooks when Pinnacle is missing. Exchanges and prediction markets never set the fair line.
- **Your books**: Bovada, Novig, Polymarket and Kalshi (`BET_BOOKS` in `dist/model/odds.js`). Each pick uses the best price at those books. Exchange prices are shown after their fee (`EXCHANGE_FEES`): Kalshi 7%, Polymarket 11%, Novig 3% (from two real bet slips).
- **Edge** = fair chance − the chance the price implies.
  - **Main Game Picks**: edge 2.5% or more, plus every safety check (injuries, starters, line moves, juice, −150 floor).
  - **Daily picks**: edge 1% or more, with the same safety checks, one per game, up to 5 a day.
- **Beat the close**: each pick locks 30 minutes before start. The ledger compares the price you got with the fair line at the close. Over many picks, beating the close is the best early sign of a real edge. Win/loss records take hundreds of bets to mean anything.
- Bet one flat unit per pick. Verdict does not place bets.

## Pages

- **Odds board**: upcoming and live games, with each book's price.
- **Verdict**: ask about a game or a bet ("mavs +4.5") and get the pick card.
- **Model Learning**: every side the model saw, graded from ESPN, split into tracks. Records live in this browser.
- **Model Comparison**: the shared GitHub ledger.

## Ledger and alerts

The workflow `record-model-comparison.yml` runs twice an hour on a GitHub cron (:17 and :47). The Cloudflare `collector-scheduler` checks at :00 and :30 and starts a run only when the last 25 minutes have none, so a dropped cron run is filled in without spending extra Actions minutes. It saves NBA and NFL picks to `data/model-comparison.json` on the **`ledger` branch**, so bot commits stay off `main`. It also saves the fair line at the close and grades results from ESPN.

Each new pick opens a GitHub issue that mentions the repo owner. Watch the repo in the GitHub mobile app to get it as a phone alert.

The site reads the private ledger on the server with the Pages secret `VERDICT_LEDGER_GITHUB_TOKEN`: a fine-grained token for this repo only, with Contents read-only access. Earlier Elo was retired on 2026-12-12; its past rows stay in the ledger.

NBA game model (research): `python scripts/nba_model.py fetch 2004 2027` downloads ESPN box scores and lines into `data/nba/espn/`; `python scripts/nba_model.py backtest` trains on past seasons, tests each later season, and writes `data/nba/model_backtest.json`. `python scripts/nba_model.py predict` writes the next 3 days with ESPN's injury report to `data/nba-model.json`; the `nba-model.yml` workflow runs it 4 times a day onto the `ledger` branch, and Model Learning shows it.

Raw odds snapshots stay on the private `odds-history` branch. The old Python research pipeline (`scripts/*.py`) is kept for reference, but its workflows were removed.

## Deploy

Pushing to `main` deploys `dist/` to Cloudflare Pages (`deploy-pages.yml`). After changing `collector-scheduler/`, run the "Deploy Verdict collector scheduler" workflow.

### Optional hosted chat

An optional OpenAI step orders up to five verified facts for the latest question. It cannot change a pick, price or probability. Set the runtime secret `VERDICT_OPENAI_API_KEY` to turn it on, with a dedicated key and a usage limit.

Bundled OCR software and model licenses are in `dist/vendor/ocr`.
