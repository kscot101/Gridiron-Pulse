# Gridiron Pulse improvement brief

## Purpose

Help a visitor understand what changed in football performance, why it matters,
and how much evidence supports the conclusion. Prioritize trustworthy numbers,
clear explanations, and a useful experience on phones.

Repository: kscot101/Gridiron-Pulse
Public site: https://kscot101.github.io/Gridiron-Pulse/

## Owner preferences

- Preserve the existing dark sports design.
- Preserve the transparent homepage sidebar without numbering.
- Preserve the wide combined player chart and its current comparison information.
- Favor a small, understandable improvement over a broad redesign.
- Explain proposals in plain language. The owner is new to programming.

## Priorities and starting backlog

These are candidates, not completed features or proven predictive improvements.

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

## First version's scope

The installed bot collects public evidence and optionally asks a Cloudflare-hosted
model to review a bounded evidence packet. Dated source notes are curated, not
live web research. The model has no browsing, shell or file-access tools.
Its reports are stored with GitHub Actions runs. It cannot edit the site,
open or merge a pull request, change models, deploy Workers or change account settings.

Automated checks establish only what they test. The small default audit does not
render a browser, capture screenshots, measure real user behavior, or establish
prediction accuracy. Source review may identify a usability hypothesis; a browser
check and visitor feedback are needed to confirm it.

Implementation is a later stage: one selected task, explicitly permitted files,
an isolated branch, relevant checks and a reviewable preview. The first version
does not request repository write access.
