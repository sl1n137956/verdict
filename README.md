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
- **Model Learning** runs the main Verdict games model: sportsbook prices only, the best price at a major US sportsbook (DraftKings, FanDuel, BetMGM, Caesars, Fanatics, bet365, Hard Rock, BetRivers, theScore) as the bet and the grade, and a Pinnacle or consensus no-vig fair line. It covers NBA, WNBA, college basketball, NFL, college football, NHL, MLB, and soccer. All Sports combines those records, and each sport chip shows that sport on its own. Every evaluated side — bet, watch, avoid, and pass — is saved when that board loads and graded from ESPN. Only a side that clears every strict check is recorded as a Bet. A Pacific-date calendar opens each day. Separate tracks keep Main Game Picks, model-only games, the coordinator, specialists, and props shadow apart. Props stay in shadow. Coordinator and totals start suspended. The auto-learner can retune parameters and roll them back. Those records live in this browser. Specialist weights and a sport’s history file load only when that sport is graded.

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

### Live Elo forecasts saved with each picture

The same run asks the live site's NBA Elo for two home-win probabilities for every game. It does not recompute Elo in Python. `scripts/live_elo_forecast.mjs` loads `dist/models/hist_nba.json` and calls `seedHistoryAsync` and `preFeatures` in `dist/model/specialists.js`.

**`verdict_live_elo_pick_engine` is the primary baseline** for evaluating Verdict's betting decisions. It is `preFeatures(...).elo_p` with the season argument the moneyline pick engine passes today. That argument is `specialistPreFeaturesSeason` applied to the pack season from `specialistPackSeason` in `dist/model/pipeline.js`. `loadPack` and `specialistPass` call those same functions. This pull request does not change what they return.

**`verdict_live_elo_page` is a separate benchmark** for the ratings the page shows. `matchupStrength` reads each team's stored season, and `preFeatures` is called with that season. Home court is 100, or 0 when the game is marked neutral. The page text rounds the ratings to the nearest integer. The file keeps the raw rating and the raw probability.

The pick-engine `model_version` ends with `engine_season_rule=specialist_passes_nfl_season_v1`. That marker stays with this season rule. A later change to the season argument should bump the marker in the same edit, so reports can split the rows from before and after. The page rows end with `page_season_rule=matchup_strength_stored_season_v1`.

The research Elo in the feature files below (home court 55, a quarter pull back to 1500) is a different model. It is not used here.

Rows are appended to `odds/nba/forecasts/YYYY-MM-DD.jsonl.gz` on the `odds-history` branch. The date is the Eastern date of the scheduled tip, the same date as the quote file. Two rows per game per run, one for each model name.

| Field | Meaning |
| --- | --- |
| `game_id` | Same id as the quote rows. |
| `forecast_captured_utc` | Collector clock when the probability was computed. Not the tip, and not a provider timestamp. |
| `scheduled_start_utc` | Listed tip. |
| `minutes_to_start` | Minutes from `forecast_captured_utc` to the tip, rounded the same way as the quote rows. |
| `eligible_pregame` | True when `minutes_to_start` is at least 60. A later comparison should use rows where this is true and `status` is `ok`. A snapshot inside the last hour is kept and marked false. |
| `model_name` | `verdict_live_elo_pick_engine` (primary) or `verdict_live_elo_page`. |
| `model_version` | Git commit of `dist/model/specialists.js`, then the sha256 of that file, of `dist/models/hist_nba.json`, and of the ratings that replay produced, then the season-rule marker. A shallow checkout that cannot see the file's commit uses the checkout commit instead. |
| `season_arg` | The season value passed to `preFeatures` for that row. |
| `run_kind` | `manual` for a button run, `scheduled` when the Cloudflare timer sends that input, `cron` for the GitHub schedule. |
| `run_id` | `GITHUB_RUN_ID.GITHUB_RUN_ATTEMPT` for an Actions run, for example `48010528630.1`. One random id when the collector is started by hand. Quotes, live Elo forecasts, and the snapshot manifest from that run share this id. |
| `code_commit` | `GITHUB_SHA`, the commit whose collector code ran. |
| `home_win_prob` | Raw probability from `elo_p`. Not rounded. Null when the model has no forecast. |
| `status` | `ok` or `missing`. |
| `reason` | Why a row is missing. Null when the status is `ok`. Nothing is filled in. |
| `home_abbr`, `away_abbr`, `home_elo`, `away_elo`, `home_court` | Ratings that went into that row's `elo_p`. Empty ratings when the status is `missing`. |

A manual run can be started on this branch before it is merged. In Actions, open "Record model comparison", choose this branch, leave the time box empty, leave run kind on manual, and click Run workflow. That checkout writes to `odds-history`. The GitHub cron at :17 and :47 is `cron`. The Cloudflare timer at :07 and :37 sends `scheduled` after that worker is redeployed. Until that redeploy, those dispatches are `manual`.

If the forecast step fails, the error is logged on the run and the price snapshot still saves. The first-seen final ledger is separate and is not rewritten by a forecast failure. Polymarket international is not collected.

```sh
node --test scripts/live_elo_forecast.test.mjs
python scripts/test_collect_odds.py
```

## NBA team features

There are two feature sets. Every row carries `dataset` and `timing_basis`, and the files live in different folders. Do not stack them.

**verified_timing** (`data/nba/verified_timing/`) is the only set for judging a live recommendation. A final counts only when this pipeline recorded the first time it saw the game as final. That clock is `result_available_utc` on `data/nba/games.csv`, with `result_available_source` saying who recorded it (`odds_collector_first_seen` or `feature_build_first_seen`). If the timestamp is blank, the score is ignored for Elo, form, strength of schedule, and rest. The blank is not filled in.

**historical_research** (`data/nba/historical_research/lag_6h/` and `lag_24h/`) is exploratory. Older ESPN scores have no observed availability time. `timing_basis` is `assumed_lag` and `assumed_lag_hours` is 6 or 24. The lag is an assumption: listed tip plus that many hours. It is never written into `result_available_utc`. The 24-hour run is a sensitivity check on the 6-hour default. Neither file is a live recommendation.

A schedule row's cutoff is 60 minutes before the listed tip. A result is used only when its gate time is strictly before that cutoff, and not after the run's own clock. The run clock does not move a past cutoff later. Quotes use `capture_utc` only, the moment the collector saved the row. A provider timestamp is ignored. A quote has to be at or before the row's cutoff, and at least 60 minutes before the tip written on that snapshot. Closing lines are not read.

The daily rebuild and the odds collector append a first-seen row only when they watch a game change from unscored to final, or when the collector's live scoreboard shows a final it has not recorded before. A season that is already final the first time it is downloaded stays untimed. That is why verified Elo does not move on the historical backfill.

What the columns mean, once a result is allowed in:

- **Elo.** Start 1500. Home court is 55, and 0 at a neutral site. K is 20. Blowouts move the rating more, with the FiveThirtyEight NBA margin multiplier. These constants stay frozen. `elo_diff` does not itself include the 55.
- **Season reset.** At the first rated game of a new season, the rating moves a quarter of the way back to 1500, using only results the dataset has already allowed.
- **Form.** Decay-weighted average of (actual margin minus Elo-expected margin) over the last 10 allowed games. Half-life is 14 days. Expected margin is 0.035 points per Elo.
- **Strength of schedule.** Plain mean pregame Elo of those same opponents.
- **Rest and back-to-back.** The local-date gap to the previous game, and only if that previous result is already allowed. A gap of 1 is yesterday. The flag is on when the gap is 0 or 1.
- **Injuries.** The injury columns are in the file and blank. Nothing is backfilled.

Prices stay in that dataset's `nba_quotes.csv`. Join on `dataset`, `game_id`, and `snapshot_at_utc`. Polymarket US is the exchange in the collector. Polymarket international is not collected.

The site's own NBA Elo, in `dist/model/specialists.js`, is a different formula and is not changed here. `data/nba/elo_parity.txt` replays both formulas on the site's history file. That replay is not the verified feature file. The odds collector saves both live Elo probabilities going forward in `odds/nba/forecasts/` on the `odds-history` branch. `verdict_live_elo_pick_engine` is the primary baseline. `verdict_live_elo_page` is the page benchmark. That file is not one of these feature sets.

```sh
python scripts/build_nba_features.py --refresh
python scripts/test_nba_features.py
```

## Frozen Elo seeds

Three rating files were frozen before any verified game is scored. They are not updated in place. A second run of the freeze script refuses to overwrite them.

- **new_elo_seed24** is the primary baseline. It replays the research Elo on the 24-hour assumed-lag history. The lag is an assumption, not an observed result time. The file says so.
- **new_elo_seed6** is a check. It uses the 6-hour assumption. Its included games are its own list. A game already in that list is not applied again if a real timestamp shows up later.

Two Dec 4, 2026 finals are in the 6-hour seed and not in the frozen 24-hour seed: `espn:nba:401909450` (Philadelphia at Atlanta) and `espn:nba:401909451` (San Antonio at Dallas). Both finals were first observed at 3:26 AM PT on Dec 5 (`result_available_utc` 2026-12-05T11:26:02Z), before the freeze, but fell outside the primary seed's 24-hour assumed-availability cutoff. The 24-hour seed can never apply them. The seed files are not edited to say this. See `data/nba/seeds/NOTES.md`.
- **new_elo_1500** is a check. Every team starts at 1500 and no historical game is included.

A better early score does not promote a check. The 24-hour seed stays the baseline.

Each file records the freeze time, the data cutoff, the git commit and the schedule-file hash it was built from, the Elo settings, and the game ids that seed already used.

Going forward, a separate forecast step reads the latest odds snapshot and moves a seed only when a final has an observed `result_available_utc` strictly before that snapshot. The odds collector is not changed by this step. If the forecast step fails, the snapshot that was already saved stays saved. Forecasts are appended under `odds/nba/forecasts/` on the `odds-history` branch, in the same daily files as the live Elo rows. The file date is the Eastern date of the listed tip. `model_name` is `new_elo_seed24`, `new_elo_seed6`, or `new_elo_1500`.

Logistic regression was fit once, on the 24-hour assumed-lag rows, and it is the only challenger in this round. A game is in that fit only when the listed tip plus 24 hours is before the freeze, which is when that assumed clock would have released the result. Travel is not an input. Recent form on a verified game stays blank until an observed final exists. Logistic regression is judged on verified games after the freeze, not on the history it was fit to. A shallow boosted tree was fit on the same rows and saved. It is not in this round's comparison.

```sh
python scripts/compare_nba_models.py
python scripts/compare_nba_models.py --mode historical --lag 24
python scripts/benchmark_draftkings.py --history-dir /path/to/odds-history
```

The historical command is exploratory. It compares the Elo on that assumed-lag file with logistic regression. It does not include the live site Elo, it does not change the research baseline, and it does not establish a winner between logistic regression and Elo.

The verified command scores the 24-hour seed against logistic regression on games after the freeze. The 6-hour seed and the 1500 control stay checks. `verdict_live_elo_pick_engine` is the primary live baseline for evaluating betting decisions, and only on the games where that saved forecast exists. `verdict_live_elo_page` is a separate benchmark, the forecast users see, scored on its own games with its own count. Neither live probability is recomputed. Games are not dropped from the 24-hour seed comparison just because a live forecast is missing.

The DraftKings report keeps a game only when both moneyline sides were captured at least 60 minutes before tip. The vig is removed from those two prices. A small sample cannot show a pricing edge.

## Paper check

This check does not place a bet and does not promise a profit. It compares a saved forecast with the price that was on the board before tip, then writes a paper log.

The rule is frozen in `data/nba/paper/rule.json` (`nba_moneyline_paper_v4`). Versions v1, v2, and v3 scored zero picks, so no earlier result is relabeled. The buffer is still 2 percentage points. The stake is 100 contracts. The check reads that file and does not change it. A paper candidate is written only when the low end of the model's probability range is at least 2 percentage points above the venue's break-even, after fees, at that stake. The log is `data/nba/paper/paper_picks.jsonl`. Every row carries the rule version, the buffer, and the stake.

A snapshot is the latest quote `run_id` that is still at least 60 minutes before the listed tip. The collector writes that same id on the quote rows, the live Elo forecast rows, and the manifest. In Actions the id is `GITHUB_RUN_ID.GITHUB_RUN_ATTEMPT`. Outside Actions it is one random id for the process. `QUOTE_KEYS` and `blank_quote` do not set `run_id`; the save step does, and it does not change the price. A forecast `run_id` is not a second snapshot and cannot replace the quotes. A forecast is used only when its recorded id is exactly the selected quote id. A historical forecast that stored a bare `GITHUB_RUN_ID` stays that way. The check does not append an attempt to it, so it does not match a quote id that includes the attempt. A saved row with no `run_id` is ungradable, and the missing field is `run_id`. Nothing is filled in from the clock, a file name, or a commit. A quote is used only when its `run_id` is the selected run (`quote_source` is `selected_snapshot_only`). An older run is not carried forward, even when the two captures are less than a minute apart. A final counts toward a decision's calibration, or toward the blend weight for a week, only when `result_available_utc` is already before that decision or that week's opening decision.

Each game is judged once. The decision is that quote run. A quote or a forecast captured inside the last 60 minutes is not used. Inside the selected run the live Elo row can be stamped a second after the quotes. That row is still the run's forecast, and the decision time is the later of those captures. The last quote before tip is stored as a closing price so a later look can see the move. It is not part of the decision. Extra snapshots of the same game do not add extra scored games.

DraftKings needs both moneyline sides from the same recorded `run_id`. Each American price becomes a probability, and each side is divided by the sum. That no-vig number is a benchmark. The payout is the posted American price, and no extra fee is added. The saved DraftKings rows have no size and no settlement text, so a paper bet there stays ungraded.

Kalshi uses the buy ask. If 100 contracts is more than the best ask's size, the check walks the saved book and uses the size-weighted average price. The saved quotes store the best bid, the best ask, and those sizes. They do not store the rest of the book. A stake that fits at the best ask can be priced. A larger stake cannot. When the saved series says `quadratic` or `quadratic_with_maker_fees`, the taker fee is the July 7, 2026 schedule: round up to the next cent of multiplier × 0.07 × contracts × price × (1 − price). Buying the ask takes liquidity, so the maker rate is not used. Sources: [Kalshi fee schedule](https://kalshi.com/docs/kalshi-fee-schedule.pdf) and the [series fee_type field](https://docs.kalshi.com/api-reference/market/get-series). The saved rows mark overtime as `series`, which is not an explicit rule, and they do not say what happens if the game is postponed. Those rows stay ungraded.

Polymarket US uses the same ask and the same book walk. The standard fee is coefficient × contracts × price × (1 − price), rounded to the nearest cent. Source: [Polymarket US fees](https://docs.polymarket.us/fees.md). That schedule sets the coefficient by channel and trailing volume. API trades use 0.0695, with a rebate from November 21, 2026. The saved quote stores a coefficient and does not store the channel or the tier, so the fee is unknown and the row stays ungraded. Overtime is marked explicit. Postponement handling is not in the saved quote, so the row stays ungraded for that too. Polymarket outside the US is not used.

Bands are wide. Each band shows the games, the average forecast, the share that won, and a Wilson range. A band with fewer than 30 games is marked insufficient. Pick-engine Elo, the 24-hour seed, and logistic regression are scored on the same verified games. Page Elo has its own count. The DraftKings no-vig price has its own count, and only where both sides were saved from one snapshot. A correction is fit only on earlier verified games and applied to later ones. Until there are 200 earlier verified games, there is not enough evidence to learn a correction, and the reported probabilities stay the raw model outputs.

The blend is a weighted average of the pick-engine forecast and the DraftKings no-vig price. The weight is chosen on earlier weeks, frozen, and then used on the next week. Market-only stays in the comparison. If the blend does not beat the market on later games, the report says the model has not shown added value.

Only verified games are scored. A final counts when this pipeline recorded the time it first saw the result. The 6-hour and 24-hour files use an assumed delay. This check does not score them.

```sh
python scripts/nba_calibration.py --history-dir /path/to/odds-history
python scripts/test_nba_phase5.py
```

The boosted tree is not in this check. The seeds and the live site Elo are not changed. The collector still saves the same prices, on the same venues, on the same schedule. It writes one run id on the quotes, the live Elo forecasts, and the manifest.

## Paper backtest

This is a paper record of what the rule would have done. It does not place a bet, and it does not make a live recommendation.

The rule is frozen in `data/nba/backtest/rule.json` (`nba_moneyline_backtest_v2`). It was written before any return was computed. Version v1 scored zero picks, so no v1 result is relabeled. The buffer is 2 percentage points. Each pick risks 100 dollars, and at most one pick per game. For an exchange, the contract count is the largest whole number whose walked cost plus fees is within that 100 dollars. If the saved book cannot cover that fill, the price is ungradable. DraftKings risks the same 100 dollars at the posted price. A recorded limit is compared with that cash. An unknown limit is not an accepted stake. Wins and losses are reported in dollars and in units of the 100 dollar risk. Every fill is simulated.

Tip time is the earlier of the scheduled tip and a recorded actual tip, when both exist. The captured decision is kept. It counts only when that capture is at least 60 minutes before the earlier tip. If the actual tip makes the captured decision too late, the row is marked `ineligible_actual_tip_earlier` and left out of picks, the return, and closing value. The close is the last DraftKings moneyline snapshot with both sides captured together, from 30 minutes before that tip up to but not including the tip. A quote exactly 30 minutes before tip counts. A quote at tip does not. If that pair is missing, the settled pick stays in the return and is left out of closing value. Every row in `data/nba/backtest/ledger.jsonl` records that version. A later change is a new version, scored only on games after the new version starts. Older rows stay on the old version and are labeled research.

Each game is judged once, from the latest saved snapshot run that is still at least 60 minutes before the scheduled tip. The calibration and the blend weight come only from earlier verified games whose results were already recorded. That freeze stays in place for the rest of the week.

A pick is logged only when the low end of the model range clears the fee-adjusted break-even by 2 percentage points. Among venues with the same overtime treatment and a known postponement rule, the check takes the best after-fee price that can fill the cash risk. The other quotes are kept for comparison. DraftKings needs a recorded size at least as large as the 100 dollar risk. A posted price with no size is an unknown limit, not an accepted stake. Every execution is marked simulated.

Settlement is win, loss, push, or void, using that venue's rules. Fees are in the profit and the loss. A void is left out of the return. A missing close skips the closing-value comparison, and the settled pick still counts in the return.

Closing value is the early test. It uses the last DraftKings two-sided price with the margin removed, in that 30-minute window, on the same side and with the same overtime treatment. Net profit in units of the 100 dollar risk is reported on its own. ROI is total net profit in dollars divided by the cash actually risked, premium plus fees, on settled picks that were not voided. Forecast scores include games that were passed.

The formal review waits for 200 settled picks that have a usable close, across at least 20 different weeks. Until then the report says the review is not reached. The report never turns that into a live recommendation. The 6-hour and 24-hour files use an assumed delay and are not part of this test.

```sh
python scripts/nba_backtest.py --history-dir /path/to/odds-history
python scripts/test_nba_phase6.py
```

## Paper bet selection

Singles stay one flat paper unit of 100 dollars, at most one per game, under the locked 2 percentage point rule. That is the only stake the singles backtest measures. This section does not place a bet, and it does not change the 30-minute close.

For a graded price, net profit on a win is W and net loss on a loss is L, in units of that 100 dollar risk, after fees. Expected value at a probability p is p times W minus (1 minus p) times L. The break-even probability is L divided by W plus L. Every gradable single, whether it is a candidate or a pass, gets EV_low, EV_high, and the break-even. If the depth, the fee, or the settlement rule cannot be checked, the row is ungradable and has no expected value.

A separate, inactive sizer can show a shadow stake. It is off (`nba_live_trial_sizing_v2`). One flat unit in that shadow is 0.25 percent of bankroll, shown as 1 unit. The shadow stake is the smaller of that unit and a quarter of the Kelly fraction at the low end of the range, shown as a fraction of bankroll and as units. The placeholder bankroll in the config is not shown as dollars. If that Kelly cap is below one unit, the shadow row is a pass, reason `kelly_below_unit`. The day's shadow budget is 3 units of potential loss, including bets that are still open. A win does not put that budget back. Anything past the cap is a pass, reason `daily_cap`. None of this sends an order.

Parlays and flex-style tickets are a different paper ledger. A rerun appends tickets and merges them by ticket id, so earlier tickets stay on the ledger. They are not in the singles closing value and they are not in the singles return. A two-leg ticket needs an exact price. Without that price the row is a pass, reason `no_exact_ticket`. The joint chance is P(A) times P(B given A), as a range. If that conditional range is not available, the row is a pass, reason `no_joint_range`. Same-game legs are not treated as independent unless that choice is explicit and labeled. Payout multiples in the tests are hypothetical. They are not a PrizePicks, Underdog, or sportsbook price.

```sh
python scripts/nba_selection.py --history-dir /path/to/odds-history
python scripts/test_nba_phase7.py
```

## Phase 8 paper report

This is the daily paper table. It does not fetch odds, retrain a model, place a bet, or make a live recommendation.

`scripts/nba_phase8_report.py` reads the quotes and forecasts already saved on `odds-history`. The snapshot is the collector `run_id` that the seed-forecast job just used. A newer snapshot already on the branch is not a substitute. If that snapshot is missing, the script fails and writes nothing.

Inside that snapshot the decision is paper rule v4. A quote counts only when it is still at least 60 minutes before tip. A forecast is used only when its `run_id` is exactly that quote run. A row with no `run_id` stays ungradable and is not matched by the clock. Nothing is backfilled. A quote inside the last 60 minutes is ineligible. It stays in the table with that reason, and it is not ranked as a candidate.

The ranked columns are bet, platform, model probability range, market probability, edge, suggested stake, confidence, and main reasons. Suggested stake is one flat paper unit. The sizing shadow stays inactive. Zero candidates is a normal result while no probability band has 30 verified games. The buffer, the cutoff, and the band minimum are not loosened to fill the table.

The paper bet log records each row. Closing line value uses the backtest's DraftKings close: the last two-sided no-vig price from 30 minutes before tip up to but not including tip, with the same overtime treatment. ROI is net profit in dollars divided by the cash actually risked, overall and per venue. Calibration is Brier and log loss, including passes. A rerun for the same `run_id` adds nothing and changes nothing.

The venue gap file counts, for DraftKings, Kalshi, and Polymarket US, the rows and sides in that snapshot and how many are missing size or depth, settlement or postponement, and (Polymarket US only) the fee tier. It also records whether that gap blocked grading. Missing fees, sizes, and settlement rules are not filled in.

Quotes and forecasts are copied once at the start of the run. A newer snapshot that lands after that copy is not an input.

When nothing is a candidate, the report counts three reasons, and a side can have more than one: the calibration band is still under 30 verified games, venue data is missing (fee, size or depth, settlement, or `run_id`), or the low end of the range does not clear the fee-adjusted break-even by 2 percentage points.

A paper decision is provisional while the snapshot is still at least 60 minutes before tip, and a later eligible snapshot can replace it. After the cutoff, the latest eligible snapshot is locked. A retry of that same `run_id` does not change the locked entry. A later run may append settlement and closing line value as new lines. It does not rewrite the locked decision. A different paper-rule version has its own lock. The log is `odds/nba/paper-reports/decisions.jsonl`.

The report also prints the last successful Build NBA features run. The time is the run clock recorded in `data/nba/build_report.txt`. The commit is the git commit that last changed that file. The line is marked stale when that recorded run is more than 30 hours before the snapshot.

The seed-forecast job writes `odds/nba/forecasts/triggers/<seed run id>.<attempt>.json` with the collector `run_id`. The workflow "NBA phase 8 paper report" runs after "Forecast NBA seed Elo" and reads that pointer. Reports are committed to `odds-history` under `odds/nba/paper-reports/`, keyed by the collector `run_id`, through `publish_git_changes.sh`.

```sh
python scripts/nba_phase8_report.py --history-dir /path/to/odds-history --run-id 48036427386.1
python scripts/test_nba_phase8.py
```

## Phase 9 monitor

This is a paper monitor. It does not place a bet, recommend a live bet, retrain a model, or change the frozen rule. A missing fee, price, score, or time stays missing.

Each phase 8 snapshot is checked before new paper decisions are locked. The quote snapshot id and the forecast snapshot id have to be the same id. A forecast used for that snapshot has to be captured at least 60 minutes before tip. There is one locked decision per game per rule version. The locked line is compared, byte for byte, with the copy saved when it was first locked. A forecast that records information from after its own capture time is rejected. The last successful feature build still has to be inside the existing 30-hour limit.

If one of those checks fails, the monitor writes `odds/nba/paper-reports/monitor/state.json` with the pause, the reason, the run id, and the snapshot time. New paper decisions and new locks stop. Locks that were already written stay as they are. A locked entry is still graded after a verified result is on file. A duplicate lock, a lock that changed after it was locked, future information in a forecast, or a venue fee or settlement config that does not match the saved fingerprint pauses immediately. Each venue's fee and settlement config is fingerprinted in `venue-config.json`. The first saved shape is the baseline. A new shape is not trusted. Clearing the cause does not resume the monitor. Resume also takes a replay, which marks each affected lock trusted or unverifiable.

Once a day the coverage report counts, for DraftKings, Kalshi, and Polymarket US, missing fees, missing depth or limits, missing settlement rules, and missing eligible closing quotes. Each side keeps the reason it passed or could not be graded. A side or a venue with a missing field is blocked. If that day's usable sides fall below half the recent days, or the blocked share jumps, the report says: investigate data before reading a quiet slate as a model signal.

Once a week the scorecard reports log loss, Brier, and the calibration bands on the same verified games, including sides that were eligible passes. It also reports fee-adjusted closing value, closing coverage, net units, ROI as net profit divided by cash risked, and max drawdown, separately by venue. A settled pick with no close stays in the ROI and counts as closing-value missing. Rolling windows say whether the recent weeks got worse, and whether that looks like the forecast, the fill, or missing data. The closing-value range is a resample of whole weeks.

The review floor is 200 settled paper picks with a usable close, across 20 NBA weeks. Reaching it earns a review. It does not make the rule live. The rule is retired from selection only when the weekly closing-value range is entirely below zero and closing coverage is adequate. Adequate is frozen at 0.80, four settled picks out of five with a usable close. A range that contains zero is inconclusive. A positive ROI with weak closing value is not sufficient. Going live is never automatic. A person has to decide that separately.

Once a month a challenger report can compare a saved challenger, under that challenger's own version id, with the frozen model and the market. Only games after the challenger's training cutoff are used. Nothing in this report fits a new model, and nothing swaps the frozen model.

The daily, weekly, and monthly reports run on a schedule and can be started by hand. They commit with `scripts/publish_git_changes.sh` and do not force-push. The per-snapshot gate runs inside the phase 8 report job.

## Paper testing on the site

Model Learning has a paper-testing section. It is read-only. It does not place a bet, and it does not turn a paper rule on.

The decision log stays on the private `odds-history` branch. That log is not what the browser fetches. After each phase 8 report and each phase 9 monitor run, `scripts/nba_paper_public_summary.py` writes `odds/nba/paper-reports/public-summary.json` on that same branch. The file copies fields the reports already stored. It does not recompute a score, and it leaves out stake, shadow stake, and point-probability fields. When the weekly scorecard or the daily coverage file is missing, those parts stay missing. Log loss and Brier can still come from the phase 8 paper-log summary, which is a different file and is labeled as such.

The Pages worker serves that one file at `GET /api/paper-testing`. It uses the same server-side `VERDICT_LEDGER_GITHUB_TOKEN` as the model ledger. The token is not sent to the browser. A local server without the token reads `data/nba/paper-public-summary.json`, or the file in `PAPER_SUMMARY_PATH`, and otherwise says the summary is not available.

```sh
python scripts/nba_phase9_monitor.py --gate --history-dir /path/to/odds-history --run-id 48036427386.1
python scripts/nba_phase9_monitor.py --daily --history-dir /path/to/odds-history
python scripts/nba_phase9_monitor.py --weekly --history-dir /path/to/odds-history
python scripts/nba_phase9_monitor.py --monthly --history-dir /path/to/odds-history
python scripts/test_nba_phase9.py
```

## Package for Sites

Build into a separate staging directory, then archive the staged manifest and Worker. The Worker serves the bundled client and reads the OddsLink public board and the public Polymarket sports feeds.

```sh
node scripts/build.mjs /tmp/verdict-build
tar -czf /tmp/verdict.tgz -C /tmp/verdict-build .openai/hosting.json dist
```

[OddsLink public board](https://oddslink.app/docs/api-reference/operations/publicboard/) · [Polymarket developer documentation](https://docs.polymarket.com/) · [Bet Better forecast API](https://betbetter.world/api/)

Bundled OCR software and model licenses are in `dist/vendor/ocr`.

## Model results ledger

The private GitHub workflow records Current Verdict NBA and NFL decisions every 30 minutes at the best price among major US sportsbooks, saves the fair chance near the start for closing value, and grades them with ESPN finals. The first observed pregame price for each side is frozen. Earlier Elo was retired on 2026-12-12; its past rows stay in the ledger. For automatic sync, set the server-side Sites secret `VERDICT_LEDGER_GITHUB_TOKEN` to a fine-grained GitHub token for this repository alone with Contents read-only access. The Site fetches the private ledger on the server and keeps the published snapshot and JSON import available as fallbacks.

### Optional hosted chat

Verdict resolves selections and computes odds and model estimates locally. An optional OpenAI step orders up to five verified facts for the latest question, using up to three recent chat turns. It cannot change a pick, quote, probability, or fact. Set the server-side runtime secret `VERDICT_OPENAI_API_KEY` to enable it. Leave it unset for the built-in chat. Use a dedicated key and enforce a provider usage quota before enabling on a public deployment.
