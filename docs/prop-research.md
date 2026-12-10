# Player prop research

The primary visitor is researching an NFL player prop and already has a line in
mind. `props.html` lets them compare that line with published records, understand
the relevant sample and reopen or share their research. It needs no account,
paid odds feed, inference request or new external service.

## Visitor flow

1. Choose a player from the search results, a statistic, a user-entered line,
   and a window of five or ten recorded games.
2. Read the over, under and equal counts, average and median. A wide chart and
   dated game table expose the actual records behind the summary.
3. Inspect workload changes and, when verified, the next listed opponent's
   position-group context.
4. Copy a link or save the research on the current browser.

The URL carries `player` (canonical GSIS ID), `metric`, `line`, and `window`.
Saved settings use the localStorage key `gridiron-pulse-prop-research-v1`, retain
at most eight entries, and show when the manual line was saved. Shared and saved
settings load the latest available records; they are not frozen forecasts or
tracked bets. The page has no visitor analytics collection.

The homepage promotes the new research route while retaining the existing picks,
transparent section navigation, player chart and other research destinations.
The improvement bot's brief now names prop researchers as the primary audience.
This page remains outside the bot's bounded automated edit policy.

## Sources and scope

- `data/player-directory.json` supplies canonical identity, listed team,
  position, aliases and roster metadata through `GPPlayerDirectory`.
- `GPLogShards` loads the player's existing modulo-64 segment from
  `data/player-logs/`. The feature does not download the full combined log feed.
- `data/team-defense.json` supplies the saved schedule and supported
  position-group defensive allowances.

These are the site's published source records. This feature does not separately
verify the original provider statistics and does not establish current player
availability from a roster flag or scheduled team game.

The sample uses the source's labeled regular season and the directory's listed
team. The controller expects the current regular-season year from September
through December and the preceding regular season from January through August.
It rejects a different season instead of silently treating it as current. The
source itself retains only ten player rows across teams and seasons, so filtering
can leave fewer than the requested number. No full-season sample is offered.

The core sorts and limits recorded rows before excluding missing selected-stat
values from the numeric denominator. A missing game is not added as zero. Actual
zero and negative results remain. Canonical game IDs, dates, teams and opponents
are checked; conflicting duplicate game rows are withheld. Day-only rows from
today or the future are excluded because they cannot establish a final result.

The line must be a whole or half number from 0 to 1000. An equal result is shown
separately; market settlement remains dependent on the applicable market rules.
Historical counts are descriptive and never advertised as future probabilities,
expected value, profitability, or a recommendation to place a bet.

## Context panels

Workload compares the latest three with the previous three qualifying recorded
games. All six attempts, carries or targets values must be available. This
separate six-game comparison is explicitly labeled even with a five-game chart.

An upcoming matchup needs a strictly future, incomplete, internally consistent
game appearing in both teams' saved schedules. Defense data must match the
regular season, have consistent source dates, and have been generated within
48 hours. The page withholds stale or unsupported opponent figures. Player
records older than 72 hours remain a visibly dated historical snapshot.

Opponent allowances describe all opposing players at the selected position
combined per team game. They are kept separate from the individual player's line
chart. Unsupported position-specific attempts, carries, targets and completions
do not fall back to whole-team statistics.

## Verification

Run:

```sh
node --check assets/prop-research-core.js
node --check assets/prop-research.js
node scripts/test_prop_research_core.js
```

The 20 core behavior groups cover calculations, pushes, negatives, zeroes,
missing values, sample boundaries, identity and season consistency, conflicting
duplicates, workload, malformed lines, reciprocal schedule validation and source
freshness. `.github/workflows/prop-research.yml` runs these checks on relevant
source changes and pull requests.

Before publication, exercise the actual form and keyboard player selection,
five/ten-game selection, save/reopen, and copy/open links. Inspect a narrow
viewport for form overflow and chart containment. Test a player with fewer than
five current-team records; do not equate a zero-row sample with zero production.

Useful repository examples as of December 10, 2026 (demonstration lines only):

| Player | Metric and entered line | Newest five values | Over / under / equal |
| --- | --- | --- | --- |
| Tony Pollard | Rushing yards, 75 | 105, 75, 110, 33, 117 | 3 / 1 / 1 |
| Drake London | Receiving yards, 69.5 | 88, 108, 109, 68, 8 | 3 / 2 / 0 |
| Josh Allen | Passing yards, 249.5 | 217, 81, 304, 196, 234 | 1 / 4 / 0 |

These values are dated smoke-check examples, not persistent expectations for a
feed that updates. Synthetic tests preserve the exact edge cases independently
of the live data changing.

## Discovery and repeat-use experiments

The proposed promise is: **Research your NFL player prop. Enter a player, stat
and line to see recent results, workload and matchup context. Free, with no
account needed.** Historical line charts already exist at established prop
research services; this release makes the workflow accessible on Gridiron Pulse.
It does not establish a unique analytical advantage or demonstrate traffic growth.

Start with one useful, factual research example per slate that links directly to
the comparison. Include one observable workload fact and one limitation. Prepare
posts for owner review; do not publish outbound marketing automatically.

Use visitor feedback to choose subsequent work: relevant teammate/role changes
need a verified source, player landing pages need substantive indexable content,
and any future prediction claim needs evaluation on later games. Shared query
links alone are not an SEO strategy. Success should mean visitors can complete
and return to useful research, rather than a larger count of automated edits.
