# Verdict

Verdict compares current sportsbook and exchange quotes using OddsLink and Polymarket, and ranks picks with the games model.

## Run locally

Use Node.js 22 or later. From this directory, run the local server and open http://127.0.0.1:8787.

```sh
node scripts/build.mjs /tmp/verdict-local --serve 8787
```

The local server requires outbound HTTPS access to OddsLink and the public Polymarket Gamma and CLOB APIs. The public board does not require an API key.

## Ollama

Set `VERDICT_OLLAMA_URL` to your Ollama server address to enable AI replies. The local server defaults to `http://127.0.0.1:11434` and model `qwen3.5:9b`. Set `VERDICT_OLLAMA_MODEL` to another exact tag from `ollama list` as needed.

For the hosted private Site, configure `VERDICT_OLLAMA_URL` with a reachable HTTPS Ollama relay and store its bearer credential as the server-side `VERDICT_OLLAMA_TOKEN` secret. The hosted worker has no route to the Tailscale-only address. Market research and the practice tracker work when Ollama is unavailable.

The model sees the question, a short conversation excerpt, and the market facts needed to explain the answer. The app renders the original quotes with the answer.

## Workflows

- **Odds board** shows upcoming games in rolling 24- and 48-hour windows and groups confirmed live games separately. Each matchup shows sportsbook moneylines and matching exchange asks in cents per $1 contract side by side when both are available. Open a matchup to see source names, other markets, and team context. OddsLink supplies sportsbook quotes and ESPN supplements schedules where supported. Individual live quotes outside −10,000 to +10,000 American odds are filtered.
- **Verdict** automatically searches across covered sports, matchups, and markets. It understands common team-name typos and full-sentence market questions without requiring a league selection. It can look up a named matchup directly on Polymarket when the general snapshots have no matching quote. A direct bet such as “mavericks moneyline”, “mavs +4.5”, or “nuggets over 225.5” grades that posted DraftKings line and returns the pick card. Ranked questions such as play of the day, best underdog, best spread, best value, and a 2-leg parlay use the same card. A side that clears the strict Bet bar is the play. When nothing clears that bar, Verdict still shows the card and says it is a lean. Matchup forecasts are attributed to Bet Better.
- **Model Learning** runs the main Verdict games model: sportsbook prices only, DraftKings as the bet and the grade, and a Pinnacle or consensus no-vig fair line. It covers NBA, WNBA, college basketball, NFL, college football, NHL, MLB, and soccer. All Sports combines those records, and each sport chip shows that sport on its own. Every evaluated side — bet, watch, avoid, and pass — is saved when that board loads and graded from ESPN. Only a side that clears every strict check is recorded as a Bet. A Pacific-date calendar opens each day. Separate tracks keep Main Game Picks, model-only games, the coordinator, specialists, and props shadow apart. Props stay in shadow. Coordinator and totals start suspended. The auto-learner can retune parameters and roll them back. Those records live in this browser. Specialist weights and a sport’s history file load only when that sport is graded.

The free OddsLink feed publishes a limited slate and documents an upcoming window of up to 36 hours. The 48-hour schedule can include games whose odds have not posted. Coverage varies by sport and time. Quotes may change before a sportsbook accepts a bet. Verdict does not place wagers.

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
