# Verdict

Verdict compares current sportsbook and exchange quotes using OddsLink and Polymarket and provides a research desk and practice bet tracker.

## Run locally

Use Node.js 22 or later. From this directory, run the local server and open http://127.0.0.1:8787.

```sh
node scripts/build.mjs /tmp/verdict-local --serve 8787
```

The local server requires outbound HTTPS access to OddsLink and the public Polymarket Gamma and CLOB APIs. The public board does not require an API key.

## Ollama

Set `VERDICT_OLLAMA_URL` to your Ollama server address to enable AI replies. The local server defaults to `http://127.0.0.1:11434` and model `qwen3.5:9b`. Set `VERDICT_OLLAMA_MODEL` to another exact tag from `ollama list` as needed.

For the hosted private Site, configure `VERDICT_OLLAMA_URL` with a reachable HTTPS Ollama relay and store its bearer credential as the server-side `VERDICT_OLLAMA_TOKEN` secret. The hosted worker has no route to the Tailscale-only address. Market research and the practice tracker work when Ollama is unavailable.

The model sees the question, a short conversation excerpt, and the market facts needed to explain the answer. The app renders original quotes and slip selections separately.

## Workflows

- **Odds board** shows upcoming games in rolling 24- and 48-hour windows and groups confirmed live games separately. Each matchup shows sportsbook moneylines and matching exchange asks in cents per $1 contract side by side when both are available. Open a matchup to see source names, other markets, and team context. OddsLink supplies sportsbook quotes and ESPN supplements schedules where supported. Individual live quotes outside −10,000 to +10,000 American odds are filtered.
- **Research** automatically searches across covered sports, matchups, and markets. It understands common team-name typos and full-sentence market questions without requiring a league selection. It can look up a named matchup directly on Polymarket when the general snapshots have no matching quote. It ranks the strongest listed favorites and underdogs by market probability, builds practice parlays from one sportsbook across separate matchups, and calculates payout and break-even odds. Verdict can stage a suggested parlay in the practice slip after checking that its quotes still match the board. Matchup forecasts are attributed to Bet Better.
- **My board** records only practice tickets you log or tail. It has its own monthly calendar of that personal record. Tailing does not change Model Learning, and model grades do not change the board. Records are stored in the current browser.
- **Model Learning** covers NBA and NFL moneyline Elo models and NBA player props. The NBA model uses the latest 35 days of completed ESPN results and tests over 21 days. NFL uses the current season and tests over 56 days. Both predict a day before applying its results. Every moneyline the model rates — qualified plays and passes — is saved when the odds board loads, then graded from ESPN without touching My Board. A calendar shows each day’s record and can filter qualified plays, passes, or all evaluated plays. Those evaluations live in this browser. Verdict does not run a server schedule, so a day the app never loaded the board stays blank. The prop model uses the player’s latest eight ESPN appearances to estimate points, rebounds, assists, or made threes against an entered half-point line. Historical tests report prediction performance using results only.
- **Import slip** reads pasted text or a screenshot and lets you edit the detected selections and prices before saving. The bundled OCR library processes screenshots in the browser.

The free OddsLink feed publishes a limited slate and documents an upcoming window of up to 36 hours. The 48-hour schedule can include games whose odds have not posted. Coverage varies by sport and time. Quotes may change before a sportsbook accepts a bet. Verdict records practice tickets and does not place wagers.

## Package for Sites

Build into a separate staging directory, then archive the staged manifest and Worker. The Worker serves the bundled client and reads the OddsLink public board and the public Polymarket sports feeds.

```sh
node scripts/build.mjs /tmp/verdict-build
tar -czf /tmp/verdict.tgz -C /tmp/verdict-build .openai/hosting.json dist
```

[OddsLink public board](https://oddslink.app/docs/api-reference/operations/publicboard/) · [Polymarket developer documentation](https://docs.polymarket.com/) · [Bet Better forecast API](https://betbetter.world/api/)

Bundled OCR software and model licenses are in `dist/vendor/ocr`.
