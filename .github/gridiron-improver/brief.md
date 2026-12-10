# Gridiron Pulse improvement brief

## Purpose

The primary audience is people researching NFL player props. Help a visitor
compare a specific player, statistic and user-entered line with the available
evidence, understand workload changes and matchup context, and return to useful
research. Prioritize trustworthy numbers, clear explanations and a useful
experience on phones.

Repository: kscot101/Gridiron-Pulse
Public site: https://kscot101.github.io/Gridiron-Pulse/

## Owner preferences

- Preserve the existing dark sports design.
- Preserve the transparent homepage sidebar without numbering.
- Preserve the wide combined player chart and its current comparison information.
- Favor a small, understandable improvement over a broad redesign.
- Explain proposals in plain language. The owner is new to programming.
- Keep this noncommercial project on its confirmed free setup. Do not add a paid AI
  provider, paid data API, credits, subscriptions, or automatic upgrades.

## Priorities and starting backlog

These are candidates, not completed features or proven predictive improvements.

Visitor value comes before the number of automated edits. The prop research page
at `props.html` provides a manual line comparison, recorded-game chart, workload
context and saved/shareable settings. Check the actual source and publication
evidence before describing this feature as live. It does not supply sportsbook
prices or next-game probabilities. Prefer explanations that help someone research
their player and line; do not equate historical over rates with betting value.
The new page remains outside the bot's existing bounded edit policy. Recommend a
separate reviewed feature change when a useful improvement needs those files.

1. Verify that the same statistic, player, season and time window agree across
   pages. Preserve distinct model labels when forecasts legitimately disagree.
2. Investigate a compact "What changed this week?" panel using verified changes in
   workload, results and the site's own saved model inputs.
3. Explain projection changes using inputs that the model actually used.
4. Make finding a player, interpreting the chart and understanding the next matchup
   easy on desktop and phones.
5. Evaluate frozen pregame forecasts against outcomes without revising old picks.

Before recommending a task, use the supplied excerpts to check whether it is already
implemented or appears in this backlog. When context is incomplete, say so.
Recommend one next action and describe the evidence needed to
mark it complete. A repeated unresolved finding can remain the highest priority;
do not invent a new issue just to produce a different report.

## Data and analysis rules

Published numbers come from reproducible calculations. Missing values are not
zero. Preserve timestamps, source identity, actual game counts and sample sizes.
Historical comparisons, observed statistics and forecasts need distinct labels.

For a new analytical feature, verify source fields, actual coverage, update timing,
attribution and any applicable data use terms. Never assume a public dataset
contains current tracking, route, injury or betting data without checking.

Evaluate predictive changes on later games using only information available before
those games. Compare with a simple baseline and the existing model. Until evaluated,
describe a feature as descriptive or experimental. Preserve original forecasts.

## Current automation scope

The workflow supports `check-site`, `ai-review`, and `draft-edit`. It collects
public evidence before any optional Cloudflare request. A deterministic analytics
lab measures eligible saved forecasts and reports data coverage, exclusions and
three analytical development opportunities. On scheduled and manual runs, a fixed
three-source watcher observes public release metadata; it does not ingest datasets
or establish current-week coverage. Dated source notes remain curated context.
The model has no browsing, shell, or
file-access tools. One workflow run makes at most one inference request using the
fixed configured Free-compatible model, with no retries or paid fallback.

Report-only review recommends one next action. Draft-edit requests a structured
patch for one approved task, then trusted code validates and tests it before a
separate publisher can open a draft PR. Neither a report nor an accepted proposal
means that a change has been tested, published, merged, or deployed. Describe only
the stages that the current run's evidence confirms.

The initial editable areas are deliberately small:

- `consistency`: only the `paint` function region in `assets/homepage-feed.js`,
  ending before `renderResults`; clarify freshness and unavailable-data wording.
- `analytics`: only the explanation region in `assets/pick-reasons.js`, starting
  at `describe` and ending before `hydrate`; explain existing supported statistics.
- `usability`: `assets/homepage-responsive.css` and `assets/pick-reasons.css`;
  improve readability, focus, spacing, and overflow.

A proposal is limited to two existing files, four exact-text replacements, and
8,000 UTF-8 bytes of combined search and replacement text. It cannot change scripts,
workflows, permissions, data, credentials, model guards, or forecast history. Do
not propose a broad redesign or invent new analytical inputs within these windows.
Return no change when the supplied evidence does not support a useful permitted edit.

The trusted controller parses candidate CSS as data using a pinned parser. JavaScript
syntax checks and eight regression checks run in isolated Docker without network
access or secrets. Concrete runtime image IDs are recorded for each run; their tags
can refresh between runs. The workflow publishes drafts only, with validation evidence and manual checks. It
contains no approval, merge, deployment, model-setting, or account-setting changes.
At most three same-repository `bot/improvement-*` PRs may remain open, with one per
approved scope and no overlapping files. The queue classifies proposals by actual
changed files, not model-written titles. It checks GitHub again before publishing.
An unverified queue, full queue, blocked requested scope or audit failure routes
the run to report-only review before inference. It keeps evaluating the saved data.

The queue reports open drafts and merged or closed-unmerged proposals from the
last seven days. Closing an unmerged draft puts its entire scope on a seven-day
cooldown. That is temporary feedback, not permanent memory of a rejected idea;
record lasting preferences in this brief. Merged proposals free their scope.

For scheduled runs, `GRIDIRON_AI_REVIEW=true` is the master AI switch and
`GRIDIRON_AUTO_DRAFT=true` selects draft attempts. `balanced` selects the highest
priority available scope: consistency when audit warnings exist, then analytics,
then usability (otherwise consistency follows those two). An explicit focus never
silently switches scope. Repository variables and actual run outcomes determine whether
this stage is enabled and has succeeded; do not infer either from this brief.

Automated checks establish only what they test. This bot does not render a browser,
capture screenshots, produce a review preview or measure visitor behavior. The lab
measures errors only for the eligible saved sample; stored timestamps and hashes
do not independently establish that a forecast existed before kickoff. Small
subgroups or a lower past error do not establish future predictive benefit.
Source review identifies usability hypotheses; manual visual
checks and visitor feedback are still needed. Preserve the owner's design preferences
and explain any remaining uncertainty in the proposal.
