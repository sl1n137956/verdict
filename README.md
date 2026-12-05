# Verdict

Verdict compares current sportsbook and exchange quotes using OddsLink and Polymarket, and ranks picks with the games model.

## Run locally

Use Node.js 22 or later. From this directory, run the local server and open http://127.0.0.1:8787.

```sh
node scripts/build.mjs /tmp/verdict-local --serve 8787
```

The local server requires outbound HTTPS access to OddsLink and the public Polymarket Gamma and CLOB APIs. The public board does not require an API key.

## Workflows

- **Odds board** shows upcoming games in rolling 24- and 48-hour windows and groups confirmed live games separately. Each matchup shows sportsbook moneylines and matching exchange asks in cents per $1 contract side by side when both are available. Open a matchup to see source names, other markets, and team context. OddsLink supplies sportsbook quotes and ESPN supplements schedules where supported. Individual live quotes outside −10,000 to +10,000 American odds are filtered.
- **Verdict** automatically searches across covered sports, matchups, and markets. It understands common team-name typos and full-sentence market questions without requiring a league selection. It can look up a named matchup directly on Polymarket when the general snapshots have no matching quote. A direct bet such as “mavericks moneyline”, “mavs +4.5”, or “nuggets over 225.5” grades that posted DraftKings line and returns the pick card. Ranked questions such as play of the day, best underdog, best spread, best value, and a 2-leg parlay use the same card. A side that clears the strict Bet bar is the play. When nothing clears that bar, Verdict still shows the card and says it is a lean. Matchup forecasts are attributed to Bet Better.
- **Model Learning** runs the main Verdict games model: sportsbook prices only, DraftKings as the bet and the grade, and a Pinnacle or consensus no-vig fair line. It covers NBA, WNBA, college basketball, NFL, college football, NHL, MLB, and soccer. All Sports combines those records, and each sport chip shows that sport on its own. Every evaluated side — bet, watch, avoid, and pass — is saved when that board loads and graded from ESPN. Only a side that clears every strict check is recorded as a Bet. A Pacific-date calendar opens each day. Separate tracks keep Main Game Picks, model-only games, the coordinator, specialists, and props shadow apart. Props stay in shadow. Coordinator and totals start suspended. The auto-learner can retune parameters and roll them back. Those records live in this browser. Specialist weights and a sport’s history file load only when that sport is graded.

The free OddsLink feed publishes a limited slate and documents an upcoming window of up to 36 hours. The 48-hour schedule can include games whose odds have not posted. Coverage varies by sport and time. Quotes may change before a sportsbook accepts a bet. Verdict does not place wagers.

## Saved NBA prices

Verdict also keeps a history of NBA moneyline prices so a later check can compare a bet with the last price seen before tip. This does not place a bet.

Each run saves one picture of today's games and tomorrow's games:

- DraftKings, and any other sportsbook on the Verdict board, as American odds.
- Kalshi's public order book for the NBA game-winner market. The price to buy Yes is one minus the best No bid.
- Polymarket US, the US-regulated exchange at polymarket.us. The public market-data gateway lists NBA games and each game's order book. No API key is required, and this job never places an order. A key from [polymarket.us/developer](https://polymarket.us/developer) is only for trading. Do not add a trading key to GitHub for this snapshot.
- The international Polymarket site (polymarket.com) is saved separately, labeled `polymarket_intl`, so it is not mixed up with Polymarket US.

If a price is missing, or a Kalshi or Polymarket market cannot be matched to one game with confidence, that gap is left empty and the reason is saved. Nothing is filled in.

How often: a small timer already running for Verdict asks GitHub to take this picture at 7 and 37 minutes past every hour. GitHub also tries on its own at 17 and 47 minutes past the hour.

Where: a separate branch named `odds-history`, in the folder `odds/nba/`. The daily files are compressed lists of prices. `closing_lines.csv` on that same branch is the first price seen for a side and the last price seen while the game was still before its scheduled start. Those are not the sportsbook's official opening or closing lines. The "minutes before tip" column shows how early that last saved price was. A large number means the last saved price is stale.

Run it by hand: on GitHub, open Actions, choose "Record model comparison", and click Run workflow. Leave the time box empty for a live picture.

A paid Odds API key is optional. If the repository secret `ODDS_API_KEY` is set, you can type a past time in that box (for example `2026-12-01T00:00:00Z`) to ask The Odds API for the DraftKings prices it had at that moment. If the secret is not set, that extra request is skipped and the live picture still runs. The key is never written into the log.

## Package for Sites

Build into a separate staging directory, then archive the staged manifest and Worker. The Worker serves the bundled client and reads the OddsLink public board and the public Polymarket sports feeds.

```sh
node scripts/build.mjs /tmp/verdict-build
tar -czf /tmp/verdict.tgz -C /tmp/verdict-build .openai/hosting.json dist
```

[OddsLink public board](https://oddslink.app/docs/api-reference/operations/publicboard/) · [Polymarket developer documentation](https://docs.polymarket.com/) · [Bet Better forecast API](https://betbetter.world/api/)

Bundled OCR software and model licenses are in `dist/vendor/ocr`.

## Head-to-head model results

The private GitHub workflow records NBA and NFL DraftKings moneyline decisions every 30 minutes and grades them with ESPN finals. The first observed pregame price for each model and side is frozen. The comparison keeps qualifying bets separate from hypothetical watch and pass returns. For automatic sync, set the server-side Sites secret `VERDICT_LEDGER_GITHUB_TOKEN` to a fine-grained GitHub token for this repository alone with Contents read-only access. The Site fetches the private ledger on the server and keeps the published snapshot and JSON import available as fallbacks.

### Optional hosted chat

Verdict resolves selections and computes odds and model estimates locally. An optional OpenAI step orders up to five verified facts for the latest question, using up to three recent chat turns. It cannot change a pick, quote, probability, or fact. Set the server-side runtime secret `VERDICT_OPENAI_API_KEY` to enable it. Leave it unset for the built-in chat. Use a dedicated key and enforce a provider usage quota before enabling on a public deployment.
