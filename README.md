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

If a price is missing, or a Kalshi or Polymarket market cannot be matched to one game with confidence, that gap is left empty and the reason is saved. Nothing is filled in.

How often: a small timer already running for Verdict asks GitHub to take this picture at 7 and 37 minutes past every hour. GitHub also tries on its own at 17 and 47 minutes past the hour.

Where: a separate branch named `odds-history`, in the folder `odds/nba/`. The daily files are compressed lists of prices. `closing_lines.csv` on that same branch is the first price seen for a side and the last price seen while the game was still before its scheduled start. Those are not the sportsbook's official opening or closing lines. The "minutes before tip" column shows how early that last saved price was. A large number means the last saved price is stale.

Run it by hand: on GitHub, open Actions, choose "Record model comparison", and click Run workflow. Leave the time box empty for a live picture.

A paid Odds API key is optional. If the repository secret `ODDS_API_KEY` is set, you can type a past time in that box (for example `2026-12-01T00:00:00Z`) to ask The Odds API for the DraftKings prices it had at that moment. If the secret is not set, that extra request is skipped and the live picture still runs. The key is never written into the log.

## NBA team features

`data/nba/nba_features.csv` is one row per NBA game at a prediction cutoff. It is the team information you would have had before the game. It does not contain the final score, and it does not contain the betting line. Prices, when any have been saved, live in `data/nba/nba_quotes.csv`. Join the two files on `game_id` and `snapshot_at_utc`.

The schedule comes from ESPN's public NBA team schedule on `site.api.espn.com`, the same site the odds board already uses for the scoreboard. Preseason is left out. All-Star games are left out because they are not games between the 30 franchises. Team ids are the stable short ids from the odds collector (`bos`, `gsw`, `nyk`), not the abbreviations ESPN changes from year to year.

Each season in the file is the year that season ends. The build keeps that season, the three before it, and rebuilds from the cached `data/nba/games.csv` unless you pass `--refresh`.

Time rule. A schedule row is taken 60 minutes before the listed tip. A final score is treated as known only at that listed tip plus 3 hours. ESPN does not publish the actual tip or the minute the final was posted, so the 3 hours is a stand-in. A result that becomes known at the exact cutoff, or later, is not used in that row. Only one row is written per game per cutoff. If the odds-history branch has a snapshot at least 60 minutes before the tip recorded on that snapshot, the game also gets a market row at the snapshot time. Prices saved within five minutes of each other are one snapshot, because one collection run stamps its rows a few seconds apart. The row's time is the latest of those stamps. A later run, such as the next half hour, replaces it. The schedule row is still there. Right now that branch may have few snapshots, or none; the quote file is then just a header and the count is in the build report.

What the columns mean:

- **Elo.** Each team starts at 1500. Home court is 55 Elo points, and it is not added at a neutral site. K is 20. A blowout moves the rating more than a close win, using the FiveThirtyEight NBA margin multiplier, `((margin + 3) ^ 0.8) / (7.5 + 0.006 * the winner's pregame Elo gap, home court included)`. The gap term keeps a win the favorite was supposed to get from moving the rating as much. `elo_diff` is home Elo minus away Elo and does not itself include the 55.
- **Season reset.** At the first rated game of a new season, a team's rating moves a quarter of the way back to 1500. These constants are frozen. This file does not tune them.
- **Form.** For each of the last 10 completed games, take that team's score margin minus the margin Elo expected (`0.035` points per Elo, home court included, and no home court at a neutral site). Average those leftovers with a 14-day half-life. A game twice as old counts half as much. If the team has no completed game yet, form is blank. The count columns say how many games went into the number.
- **Strength of schedule.** The plain average of those same opponents' Elo at the start of each of those games.
- **Rest and back-to-back.** The gap in venue-local calendar dates since the team's previous scheduled game. A gap of 1 means they played yesterday. The back-to-back flag is on when the gap is 0 or 1. The first game in the cache is blank, because the earlier schedule is not in the file.
- **Neutral.** 1 when ESPN marks the site neutral. Home court is 0 for that game.
- **Injuries.** `home_injury_status`, `away_injury_status`, `home_expected_minutes`, and `away_expected_minutes` are in the file and left blank. Nothing is filled in from old news. They stay blank until an injury snapshot is saved going forward.

The quote table keeps the venue, the side, the best bid and ask, the sizes, and a vig-free probability. The vig-free number is written only when both sides of that venue have a price; it is each side's implied probability divided by the two-side total. A sportsbook row often has no bid or ask. Those cells stay blank.

The Elo shown on the site is a different formula: home court 100, a one-third pull back to 1500, and a log margin multiplier, in `dist/model/specialists.js`. This pipeline does not change that model. `data/nba/elo_parity.txt` says how far the two disagree on the history file the site already ships.

Known approximations:

- The 3-hour wait is not the real posting time. A game that tips much later than listed can be treated as final a little early.
- Rest uses the schedule ESPN returns at build time, not a copy of the schedule as it looked before each tip. A postponed game that was later moved shows up on its final date.
- A venue city this file does not recognize uses Eastern time for the local date, and the build report counts those games.
- A market row uses the collector's capture time, and the tip written on that snapshot. It does not use a later correction.
- Ratings before the first cached season start at 1500. There is no earlier history in this file.
- Games ESPN marks postponed, canceled, or forfeited are left out. The site history file is also missing 18 mid-April games that ESPN does list. This file keeps those.
- Feature rows whose cutoff is still in the future only know results that are already final. Rebuild closer to tip to pick up the games in between.

Run it:

```sh
python scripts/build_nba_features.py --refresh
python scripts/test_nba_features.py
```

A daily GitHub Action rebuilds the files from this same script. It does not add a new server. If the `odds-history` branch exists, that run reads it. If it does not, the quote file stays empty and the build still finishes.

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
