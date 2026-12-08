# Notes on the frozen seeds

The three JSON files in this folder were frozen at 2026-12-05T11:29:09Z. They are not edited after that. A later note does not change their bytes.

`new_elo_seed24` is the research baseline. `new_elo_seed6` and `new_elo_1500` are checks. A better score does not promote a check.

## Two Dec 4 finals the 24-hour seed can never apply

These games are in the 6-hour seed and not in the frozen 24-hour seed. The local date of both is 2026-12-04.

- `espn:nba:401909450` — Philadelphia at Atlanta, listed tip 2026-12-05T00:00:00Z. The 6-hour gate is 2026-12-05T06:00:00Z, which is before the freeze. The 24-hour gate is 2026-12-06T00:00:00Z, which is after the freeze.
- `espn:nba:401909451` — San Antonio at Dallas, listed tip 2026-12-05T02:30:00Z. The 6-hour gate is 2026-12-05T08:30:00Z, before the freeze. The 24-hour gate is 2026-12-06T02:30:00Z, after the freeze.

Both finals were first observed at 3:26 AM PT on Dec 5 (`result_available_utc` 2026-12-05T11:26:02Z), before the freeze, but fell outside the primary seed's 24-hour assumed-availability cutoff. The 24-hour seed can never apply them. The 6-hour seed already included them under its assumed lag, and that inclusion is not repeated.
