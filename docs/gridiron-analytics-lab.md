# Gridiron analytics lab

The improvement bot can now measure the evidence already in the repository before proposing its next change. The lab recomputes errors for frozen forecasts, compares the existing two saved models on matched player games, and measures whether the current free data supports a few useful analytical features.

This is a scheduled, deterministic research report. It does not fetch data, call a model API, train or tune a model, change picks, rewrite history, or promote a model. Existing data-refresh workflows supply its inputs. The existing model clients can use a bounded summary to explain or prioritize work inside their approved edit scope; generating this report does not add new fields to a live page or grant the bot permission to change prediction formulas.

## Run it

Python 3.10 or newer is sufficient. No package installation or API key is needed.

```sh
python scripts/test_improvement_analytics.py
python scripts/improvement_analytics.py --output-dir improvement-report
```

Optional `--root /path/to/checkout` selects the source checkout. The default root is the repository containing the script. `--output-dir` is relative to the working directory unless an absolute path is supplied.

Each run writes:

| Artifact | Purpose |
|---|---|
| `analytics-report.json` | Complete calculations, exclusions, coverage, cutoffs, and source hashes |
| `analytics-report.md` | Readable findings and research priorities |
| `analytics-summary.json` | At most 3,000 bytes of fixed-schema evidence for the improvement bot |

All three include or derive from the same UTC run time. The JSON reports have `schemaVersion: 1`, `generatedAt`, `sourceCommit`, and `status`. The report's `generatedAt` uses UTC ISO format with milliseconds; original source and record timestamps retain their available precision. `sourceCommit` is the validated 40-character `GITHUB_SHA` in Actions, falling back to the local Git HEAD. This identifies the checkout; source-file SHA-256 values identify the bytes actually read, including local changes. The compact summary contains no copied source text or player names.

The consumer must verify the summary's schema, size, age, and source commit before including it in a model prompt. The detailed JSON is the place to inspect a metric's full cutoff and exclusions. A freshly generated report may describe old forecasts; `generatedAt` is not the date through which predictions were collected.

## Existing sources

| Source | What the lab uses | Limit |
|---|---|---|
| `data/projection-trial-ledger.json` | Frozen forecast records and explicitly final, graded primary-yardage outcomes | 8 MiB; 10,000 forecasts and 10,000 outcomes |
| `data/team-defense.json` | Reciprocal team schedules, ESPN and league game IDs, kickoff times, completion flags, position-specific yards allowed | 4 MiB; 32 teams; 64 schedule/game rows per team |
| `data/defense-players.json` | Player identities and dated game appearances with yardage, carries and targets | 4 MiB; 3,000 players; 128 game rows per player |

The lab never uses the current player outlook or corrected historical averages as if they were forecasts archived before an old game. It does not reuse the aggregate accuracy values in `projection-trial.json`; it recalculates its narrower cohort from the frozen ledger.

The source reader rejects missing, oversized, symlinked, hardlinked, malformed and duplicate-key JSON inputs. Numeric fields must be finite JSON numbers, excluding booleans and numeric strings. Values beyond one million yards or opportunities per game are treated as malformed. Reports are written by replacement so an existing report symlink or hardlink cannot cause a source file to be truncated.

## Saved forecast evaluation

The only evaluated models are the two already captured by `scripts/projection_trial.py`:

- Standard baseline: `v2.1-tracked-1`.
- Trial: `workload-trial-1`.

The lab evaluates one primary metric per position: quarterback passing yards, running back scrimmage yards, and wide receiver/tight end receiving yards. It does not pool these categories or combine primary yardage errors with touchdowns, receptions or probabilities.

Every admitted record must pass all of these checks:

1. Its ledger key, saved record ID, ESPN game ID, athlete ID, GSIS player ID and model agree. Duplicate player/game/model identities are all withheld.
2. The frozen record's SHA-256 matches the exact Python JSON canonicalization used by the producer. A source hash is present, and the forecast declares that it is conditional on playing.
3. The current published schedule contains two reciprocal, consistent team rows for the same game. Both teams and the saved kickoff agree. Conflicting schedule entries, multiple ESPN IDs for one league game, and unknown identities are withheld. A source cannot mark a game complete before its kickoff. nflverse's `LA` game-ID abbreviation is mapped explicitly to the published `LAR` team code.
4. The saved source and capture times have explicit timezones. The capture is more than five minutes before the earlier of the saved and schedule kickoffs; it is not in the future. The source is no later than capture and at most three hours older.
5. The schedule marks the game complete. The stored outcome is `FINAL`, has an `actualSourceHash` with the expected format, and was evaluated after kickoff and no later than the run time.
6. The primary forecast and actual are present numeric values, and the actual is explicitly `GRADED`. The prediction stored with the outcome must equal the frozen prediction.

A true zero is admitted. Missing actuals, ungraded entries, no-data outcomes, and absent forecasts are excluded and counted. The lab does not convert a nonappearance into a zero-yard outcome. Results therefore describe **graded statistical appearances**, not every player who could have been active or every forecast the model emitted.

For each model/position/metric, the detailed report includes:

- `n`, distinct NFL games, and distinct players.
- Mean absolute error (MAE), mean signed error (`actual - predicted`), and median absolute error, all recomputed from prediction and actual.
- First and last game kickoff, latest source-generation time, latest capture time, and latest stored result-evaluation time.

The stored `error` and `absoluteError` fields are not used in the calculation. Negative mean signed error indicates overprediction on this admitted sample; positive error indicates underprediction.

### Paired comparisons

Comparisons use the same player, game, position, metric, teams, kickoff and actual for both saved models. Captures must be no more than five minutes apart. A trial record without an eligible baseline, a mismatched identity or actual, or a wider capture gap does not enter a paired comparison. The report counts each reason.

For each position, the lab computes both MAEs on exactly these matched rows and reports `trialMinusBaselineMAE`. A negative difference means the trial had a lower error on that observed cohort. The individual-model metrics may have more rows and must not be compared as if they shared this matched cohort.

Any group with fewer than 30 player games or five distinct NFL games is labeled `small_sample`. This is a display flag, not a validated model-acceptance criterion. Every position remains descriptive, including groups above the threshold. Repeated players, teammates and shared games create dependence; there is no confidence interval, significance test, or claim of future improvement in this lab. Differences in sample selection and conditional appearances can also affect the result.

If no eligible matched pair exists, the overall report is `not_ready`, the comparison array is empty, and `missingInputs` explains what must be supplied. Individual-model descriptive errors or current feature coverage may still be available separately. The lab never invents accuracy to fill an empty report.

### Timing evidence and its limits

The timing basis is the **stored source/capture timestamps corroborated against the current published schedule**. A frozen-record hash detects a changed record; it does not independently authenticate when the record was first published. A hash of the result source likewise does not prove the first time that source became available. `evaluatedAt` describes when the saved final result was checked, not an independent timestamp of its original publication.

Actual values are **ledger-stored graded outcomes**, not a fresh independent source retrieval. `actualSourceHash` is checked for presence and format only. Its original source response is not available in the ledger, so the lab cannot rederive that hash from the saved final metrics. The lab independently recomputes prediction errors; it does not independently reverify the underlying box scores.

The repository does not provide a separately authenticated immutable capture service or every historical schedule revision. Those limits remain visible in both detailed and compact reports. The lab applies temporal admission checks to the supplied records and does not claim a stronger audit trail than those records establish.

The baseline is the existing saved standard model. A simple historical average is not reconstructed from today's corrected history and presented as an archived baseline. A future last-five-average baseline would need to be saved before kickoff with its feature snapshot, model/version ID and capture time, then settled and compared by the same rules.

## Three concrete research opportunities

The priority numbers are fixed product priorities, not learned impact estimates or rankings generated by a language model. Each opportunity has a status, numeric evidence, a next step and a validation gate.

### 1. Explain how the saved estimates compare

The lab's matched cohorts can support a transparent per-position evaluation explanation: which estimate was closer, how many player games were compared, and through which game date. The evidence can favor either model; the script does not presume that the trial wins.

Before changing a model, freeze a candidate and evaluate it on a future period that has not been used for model selection. Choose the metric and cohort rules beforehand and quantify uncertainty with the dependence between player games in mind. Repeatedly using the same holdout to choose new models turns it into development data.

### 2. Explain defense performance against each position

For each team and position, the lab compares the latest three completed games with the preceding three. It requires valid values for all six most recent games on the verified schedule; a missing recent game is not replaced by an older one. Both sample sizes, average values, the difference, the percent difference where the earlier average is nonzero, and the window's kickoff cutoff are retained. The detailed report contains up to eight largest absolute percentage changes for bounded review.

These are descriptive yards-allowed changes. Small starting averages can produce large percentages, and opponent strength, game script and opponent workload can explain a change. A prototype should display the yard values and samples together. Before using the trend in a forecast, validate workload and opponent adjustment on time-separated data.

### 3. Separate usage changes from yardage changes

The lab counts player histories with five verified appearances containing yardage and, separately, usage: carries for running backs and targets for receivers and tight ends. Usage must be nonnegative; negative yardage remains valid. Missing latest values and duplicate appearances prevent a complete window; they are not silently zeroed. Unverifiable game identities prevent the player window from being counted.

The current source has no quarterback passing-attempt field, so quarterback usage-window coverage is explicitly zero. Published statistical appearances are not starts or every active game. Before shipping usage or efficiency explanations, verify roster and role changes, zero-opportunity appearances, and the intended denominator. Additional runtime fields would require a separately reviewed data/frontend change.

## Checks and operating limits

`scripts/test_improvement_analytics.py` covers capture leakage, future source/results, final-game gating, null versus zero, changed forecast hashes, conflicting actuals, pair capture gaps, duplicate identities, distinct-game sample sizes, malformed shapes, schedule aliases/conflicts, complete descriptive windows, report size, commit identity, deterministic results and safe output replacement.

The lab's own network-request and model-request counts are zero. It uses existing free data already in the checkout and Python's standard library. Running the surrounding GitHub Actions workflow still consumes the account's normal Actions allocation, and any separate suggestion/edit model calls keep their existing limits. This lab does not enable a paid API or remove those limits.

Research reports and draft changes are separate outcomes. A successful report means the evidence has been measured and priorities recorded. It does not mean an analytical feature reached the live site or prediction accuracy improved.
