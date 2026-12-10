# Gridiron Pulse improvement bot — evidence, analytics and independent drafts

The bot runs in GitHub Actions. Its edit stage prepares one small improvement,
tests it in an isolated environment, and can open a **draft pull request** for
the owner to review. A draft is a proposed change; it does not update the live site.

This guide describes the supported workflow and its setup. Check the repository
variables and the latest Actions run to establish what is actually enabled and
what has succeeded. These files alone are not evidence of a successful AI request,
test run, or published draft.

## Choose a mode

| Mode | Behavior |
| --- | --- |
| `check-site` | Runs consistency checks, collects public page/feed evidence and evaluates saved forecasts. Manual/scheduled runs also observe fixed dataset metadata; main-branch runs inspect the proposal queue. Makes no AI request. |
| `ai-review` | Sends a bounded evidence packet to Cloudflare Workers AI and saves recommendations. Makes at most one inference request. |
| `draft-edit` | When the edit gates pass, asks for one bounded patch, validates it, runs the approved checks, and publishes a draft PR if those steps succeed. Makes at most one inference request. |

AI modes run only from `main`. Push-triggered runs perform checks without
inference. A blocked or unverified queue or a failed audit routes a requested draft run to
report-only AI review before inference. The workflow does not request both a
review and an edit in the same run. If an attempted edit is malformed, unsupported,
empty, or fails testing, it stops without a second AI request.

The bot now independently evaluates eligible saved forecasts and watches three
fixed public dataset releases. It does not conduct open-ended web research, render
a browser, produce a preview or establish that a proposed change improves future
forecast accuracy. Dated external source notes remain curated context. Release
metadata observations do not prove that a current week is complete or correct.

## Analytics lab and free-source monitoring

Each evidence run executes `scripts/improvement_analytics.py` using the existing
forecast ledger and game/player data. It independently verifies stored forecast
hashes and timing, excludes ineligible or unavailable rows, and measures absolute
error and signed bias. Paired comparisons use the same player, game and statistic
with comparable capture times. The report shows sample sizes and excluded rows.
Hashes verify integrity against stored content; they do not independently prove
that the forecast existed before kickoff. Read [the analytics lab guide](gridiron-analytics-lab.md)
for eligibility, pairing and interpretation limits.

The lab also reports three research opportunities: clearer model reliability,
workload versus efficiency changes, and better opponent-position context. These
are development tasks with evidence and evaluation gates. They are not newly
published features. Production formulas and saved history remain outside the
bot's edit policy, and no model is automatically promoted.

On scheduled and manual runs, `scripts/improvement_research.cjs` makes at most
three public metadata requests to fixed nflverse release endpoints: player stats,
play-by-play and Next Gen Stats. It downloads no dataset assets, uses no credentials
or paid search service, follows no redirects and retries no request. A failed or
rate-limited request is reported as unverified. License and coverage notes are
dated human-reviewed references; the watcher cannot independently certify them.

Fresh, same-commit summaries can enter the AI evidence packet. Stale, malformed,
oversized or mismatched artifacts stop preparation before inference. The model
may use observed results to prioritize explanations, but it may not hardcode lab
numbers into website copy or turn a descriptive result into an accuracy claim.

## Prioritized queue and progress

Up to **three** bot drafts may remain open, with **one per approved scope** and
no overlapping files. The controller reads each matching PR's actual changed
files, including drafts created before this queue was introduced. It ignores PR
titles and bodies for classification. A pending usability draft can therefore
coexist with an independent analytics or consistency draft.

With `balanced` focus, audit warnings put consistency first; otherwise analytics
comes first, followed by usability and consistency. The controller selects the
highest-priority available scope. An explicitly requested focus never silently
switches to a different scope. Selection permits one bounded proposal attempt;
the model can still return no change when there is no useful supported edit.

Closing an unmerged bot draft places that scope on a **seven-day cooldown**.
Merging frees the scope. This is bounded feedback, not permanent memory of an
idea: lasting preferences belong in the project brief. Each main-branch run
reports open proposals and the last seven days of merged and closed-unmerged
proposals. A report or an open draft is never counted as a live improvement.

Queue and history lookups are bounded and fail closed when incomplete or
unclassifiable. The publisher independently checks the live queue again just
before its first write. Scheduled runs still evaluate analytics and produce
reports when all three scopes are awaiting review.

## What the bot can edit

Each proposal selects one task. The editable areas are defined in
`.github/gridiron-improver/edit-policy.json` and checked by trusted validation code.

| Task | Approved source area | Intended improvement |
| --- | --- | --- |
| `consistency` | `assets/homepage-feed.js`, from `function paint(snapshot)` up to, but excluding, `function renderResults(snapshot)` | Clarify freshness, saved data, and unavailable-data messages using existing feed status. |
| `analytics` | `assets/pick-reasons.js`, from `function describe(` up to, but excluding, `function hydrate(` | Explain existing recent-form and opponent statistics, sample sizes, and limitations more clearly. |
| `usability` | `assets/homepage-responsive.css` and `assets/pick-reasons.css` | Improve readability, focus visibility, spacing, and mobile overflow. |

The initial limits are **two existing files, four exact-text replacements, and
8,000 UTF-8 bytes combined across all search and replacement strings**. A proposal
cannot create, delete, or empty a file. Each search must match exactly once in the
original file, stay inside its approved area, and avoid overlapping another edit.
Function boundary markers remain intact. Replacement text is not searched again by a
later replacement.

The proposal must identify the expected full commit and have a UTC timestamp no
more than two hours old or five minutes ahead. Validation rejects extra schema
fields, invalid text, ambiguous matches, traversal, symlinks, hard links, stale
baselines, and oversized input. The publisher checks the proposed content against
the trusted baseline again before creating its branch.

The bot cannot edit its own scripts or workflows, the permission policy, secrets,
data files, forecast history, model guards, or production model settings. Broader
features and new data integrations remain recommendations for a separate reviewed
change. These small permitted edits do not establish that the bot can independently
build a new analytical system.

## How a draft reaches review

1. The audit collects current evidence and runs the existing checks.
2. The analytics lab evaluates saved observations. The queue checks audit failures,
   open bot PR files and recent closed history, then selects an available scope.
   A blocked edit uses report-only review.
3. The selected task's source window, project preferences, audit and bounded relevant evidence go
   into one bounded Cloudflare request. The model returns structured exact-text
   changes, not shell commands. Usability proposals also receive the homepage's
   linked stylesheet order so the model can change a rule in its owning file.
4. Trusted code validates the schema, commit, timing, paths, ranges, and size caps.
   An empty `changes` array is reported as **no change**.
5. The candidate is applied in an isolated checkout. A pinned CSS parser checks
   styles as data in the trusted controller; it does not execute candidate code.
   A targeted cascade check rejects changed declarations that a later unconditional
   rule with the same selector and property would override. This checks the actual
   stylesheet order, including proposed changes to both approved stylesheets; it
   is not a complete layout or cascade engine.
   JavaScript syntax checks and eight regression checks run in Docker with **no
   network and no secrets**. The candidate receives neither the Cloudflare token
   nor a GitHub write token. The model cannot choose the commands that run.
6. A separate publishing stage checks the proposal and validation result, creates
   a `bot/improvement-*` branch, and opens a **draft** PR containing the explanation,
   validation evidence, run links, and remaining manual checks.

Passing these tests confirms only the properties they check. This workflow has no
automatic browser review or preview deployment. Read the diff and perform the
listed visual checks before merging, especially for mobile layout and keyboard
focus. A draft PR's later matching CI workflows may require owner approval; the
validation run linked from the PR is the bot pipeline's evidence, not a claim that
all later PR checks have already completed.

The publisher contains no PR approval, automatic merge, deployment, model switch,
or account-setting change. Open scopes and the seven-day rejection cooldown govern
the next proposal. Record permanent preferences in the project brief when needed.

Node and Python image tags are refreshed between validation runs. The controller
records the resolved image IDs and uses those IDs within that run, but the tags can
advance later. The runtime environment is not fully pinned across future runs.

## Cost controls and their limits

[Cloudflare's pricing documentation](https://developers.cloudflare.com/workers-ai/platform/pricing/)
lists a free allocation of 10,000 neurons per day. Workers Free requests fail when
that allocation is exhausted; Workers Paid can charge for use above the allocation.
Other AI use on the same account shares the allowance. Pricing was checked on
December 9, 2026; confirm the plan again if the account setup changes.

The bot requires an account on **Workers Free**:

- The owner must set `CLOUDFLARE_WORKERS_PLAN=free` after checking the matching account.
- It uses an account-scoped Workers AI token and the fixed model
  `@cf/google/gemma-4-26b-a4b-it`.
- Each workflow run makes at most one inference request. Report-only fallback
  happens before that request; there are no same-run retries or provider/model fallbacks.
- Input messages are capped at 20,000 UTF-8 bytes and completion at 2,000 tokens.
- Reasoning is disabled, and the request has a timeout.
- It never uses AI Gateway prepaid billing, buys credits, or upgrades a plan.
- `check-site`, pushes, and merges do not request AI inference. Manual AI runs are
  additional requests that share the account's daily allowance.

**The plan variable is the owner's confirmation, not an automatic billing check.**
Small requests do not guarantee zero charges on Workers Paid. If the plan changes,
remove that confirmation until the setup is reviewed. The input byte cap is not a
dollar spending cap. No paid AI or data API is introduced by this edit stage.

## Step 1 — Confirm Workers Free

Open [Cloudflare Workers plans](https://dash.cloudflare.com/?to=/:account/workers/plans).
Select the account the bot uses. In **Compute & AI → Workers plans**, confirm
**Workers Free**. This is separate from the plan for a domain.

If it says Paid, leave AI disabled. Do not buy credits or downgrade an unrelated
account just to try the bot. The non-AI checks remain available.

## Step 2 — Configure the Cloudflare credentials

If the existing review mode already works with the correct Free account, reuse its
configuration. No additional AI provider or token is needed for draft edits.

For a new setup, open [Cloudflare Workers AI](https://dash.cloudflare.com/?to=/:account/ai/workers-ai),
choose **Use REST API**, create an account-scoped Workers AI token, and copy the
account ID. The token template grants Workers AI read and edit access; this bot
does not need Billing, DNS, or Worker deployment permissions. See the
[official REST setup instructions](https://developers.cloudflare.com/workers-ai/get-started/rest-api/).

In [GitHub Actions secrets](https://github.com/kscot101/Gridiron-Pulse/settings/secrets/actions),
save these repository **secrets**:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | The matching Cloudflare account ID |
| `CLOUDFLARE_AI_API_TOKEN` | Its account-scoped Workers AI API token |

Paste the token only into GitHub's secret field, never into a code file or chat.
It is different from the `RUN_KEY` on the season/history Workers.

Under **Variables**, set `CLOUDFLARE_WORKERS_PLAN` to `free` after confirming the
plan. The old `OPENAI_API_KEY` and `GRIDIRON_AI_MODEL` settings are ignored by this
workflow and are not fallbacks.

## Step 3 — Allow draft creation in GitHub

In [Settings → Actions → General](https://github.com/kscot101/Gridiron-Pulse/settings/actions),
find **Workflow permissions**, enable **Allow GitHub Actions to create and approve
pull requests**, and save. GitHub uses this single setting for both capabilities;
the bot's publisher uses draft creation and contains no approval or merge code.
The workflow requests repository-write permissions only for its publishing stage.

The [GitHub Actions settings documentation](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#preventing-github-actions-from-creating-or-approving-pull-requests)
describes this control. If GitHub or an organization policy blocks it, the bot can
still save reports and proposals, but publication will report that it could not
open the draft. Do not treat a proposal artifact as a created PR.

## Step 4 — Try the first draft manually

Open [Gridiron improvement bot in Actions](https://github.com/kscot101/Gridiron-Pulse/actions/workflows/gridiron-improvement-bot.yml).

1. Click **Run workflow**.
2. Choose branch **main**.
3. Choose mode **draft-edit**.
4. Choose focus **usability** for the first demonstration.
5. Start the run and open its job summaries.

The first demonstration is verified only when the run shows a validated proposal,
successful candidate checks, and a draft PR link. A no-change result, setup message,
quota limit, blocked gate, rejected patch, or failed publication is a different
outcome and is reported as such.

Use **ai-review** when you want recommendations without a patch. Use **check-site**
for checks without any inference. Manual choices do not require scheduled AI
flags to be enabled; the Free-plan and credential checks still apply.

## Step 5 — Choose scheduled behavior

In **Settings → Secrets and variables → Actions → Variables**, use these controls:

| `GRIDIRON_AI_REVIEW` | `GRIDIRON_AUTO_DRAFT` | Scheduled behavior |
| --- | --- | --- |
| Missing or anything other than `true` | Any value | Site checks only; no inference. |
| `true` | Missing or anything other than `true` | One report-only AI review. |
| `true` | `true` | One draft-edit attempt when eligible; otherwise one report-only review. |

`GRIDIRON_AI_REVIEW` is the master scheduled AI switch. `GRIDIRON_AUTO_DRAFT`
chooses draft-edit behavior only when that master switch is enabled. Inspect the
current repository variables before saying daily drafts are enabled.

The daily schedule is **13:17 UTC**, about **8:17 AM Eastern in winter** and
**9:17 AM Eastern in summer**. Scheduled jobs may start later. Scheduled focus is
`balanced`, which selects the highest-priority available scope using current audit
warnings, open proposals and the seven-day rejection cooldown. It does not combine
all three scopes into a larger patch.

Set `GRIDIRON_AUTO_DRAFT=false` to return scheduled AI to reports. Set
`GRIDIRON_AI_REVIEW=false` to keep only site checks. Remove
`CLOUDFLARE_WORKERS_PLAN` to block AI requests, including manual ones. Use
**Actions → Gridiron improvement bot → … → Disable workflow** to pause the workflow.

## Where to find the evidence

Open the Actions run and read its job summaries and artifacts. Artifacts are
retained for 30 days; workflow logs follow repository retention settings.

| Artifact | Contents and meaning |
| --- | --- |
| `gridiron-site-check` | Audit, analytics lab and compact summaries; fixed-source metadata report on manual/scheduled runs; proposal queue and seven-day progress when inspected on main. Always the starting evidence. |
| `gridiron-ai-review` | Recommendations or an explicit setup, quota, or failure status for report-only review. |
| `gridiron-edit-proposal` | Proposed exact replacements and status; an accepted patch has `proposal.json`. A proposal is not evidence of a published change. |
| `gridiron-edit-validation` | Candidate validation and approved test results. Passing checks do not replace visual review. |
| `gridiron-edit-publication` | Whether publication succeeded, was blocked, or failed, including the draft PR link when created. |

Only artifacts for stages actually reached will be present. A linked draft PR
provides the change for review; the live site remains on the merged version until
the owner's normal merge and deployment process runs.

## Limits and failure outcomes

| Outcome | Behavior |
| --- | --- |
| Missing account ID, token, or Free confirmation | Writes a setup status without making an AI request. |
| Full/unverified queue, blocked requested scope or failed audit | Chooses report-only review before inference and explains the gate. Independent analytics evidence still runs. |
| Free allocation exhausted or temporary capacity limit | Writes an unavailable/quota status and stops without retrying. |
| Authentication error, model unavailable, or model requires Paid | Stops and requests a configuration check; no model switch or upgrade. |
| Empty `changes` array | Reports no supported edit; creates no branch or PR. |
| Invalid, oversized, stale, sensitive, or unauthorized patch | Rejects it; does not apply or publish it. |
| Candidate checks fail | Saves validation evidence and does not publish a draft. |
| Baseline changes, a conflicting draft appears, the queue fills, or GitHub denies creation | Stops publication; does not silently claim success. |

The ordinary audit remains available when it was produced, even if AI or a later
edit stage fails. Queue progress is rebuilt from GitHub's PR history. The bot never
marks an idea complete merely because a report was generated.

## Validate locally without calling Cloudflare

```bash
node --test scripts/test_improvement_audit.cjs
node --test scripts/test_cloudflare_improvement_review.cjs
node --test scripts/test_improvement_edit_policy.cjs
node --test scripts/test_cloudflare_improvement_edit.cjs
node --test scripts/test_improvement_queue.cjs scripts/test_improvement_context.cjs scripts/test_improvement_research.cjs
python -m unittest discover -s scripts -p test_improvement_analytics.py
node scripts/improvement_audit.cjs --offline --output-dir /tmp/gridiron-improvement-report
python scripts/improvement_analytics.py --output-dir /tmp/gridiron-improvement-report
node scripts/cloudflare_improvement_review.cjs --prepare-only --focus balanced --report-dir /tmp/gridiron-improvement-report
node scripts/cloudflare_improvement_edit.cjs --prepare-only --focus usability --report-dir /tmp/gridiron-improvement-report --output-dir /tmp/gridiron-improvement-edit
```

Cloudflare unit tests use mocked responses and need no real token. Preparation
validates bounded evidence without inference. These commands do not exercise
GitHub publication or prove that an actual Cloudflare request will produce a
usable edit. The workflow's separate candidate tests run in the isolated Docker
environment described above, while the trusted controller parses CSS as data.

## Official references

- [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [REST token setup](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)
- [Selected model](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/)
- [Free-plan model support](https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/)
- [Model reasoning control](https://developers.cloudflare.com/workers-ai/get-started/workers-wrangler/)
- [Workers AI error codes](https://developers.cloudflare.com/workers-ai/platform/errors/)
- [GitHub Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository)
- [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)
