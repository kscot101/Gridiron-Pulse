# Gridiron Pulse improvement bot — Cloudflare Free setup

The bot runs in GitHub Actions. You can set it up from your Windows browser.
The previous OpenAI/Codex integration has been removed from this workflow.

## What this version does

| Mode | Behavior |
| --- | --- |
| `check-site` | Runs the existing consistency checks and collects public page/feed evidence. Makes no AI request. |
| `ai-review` | Supplies a compact report, selected code excerpts and dated source notes to Cloudflare Workers AI. Recommends improvements. |

This version produces reports, not automatic code changes. It does not browse the
web, render pages, or verify that an idea improves predictions. Dated source notes
are marked as curated; they are not described as research performed during the run.
The normal audit still fetches its fixed public site/feed endpoints.

## Cost controls and their limits

Cloudflare currently includes 10,000 neurons per day on Workers Free. When its
daily allocation is exhausted, further requests fail. Workers Paid can charge
for usage above the allocation, which is shared with other AI uses on that account.

This bot is intended for an account on **Workers Free**:

- It requires the owner to set `CLOUDFLARE_WORKERS_PLAN=free` after checking the plan.
- It requires a specific account ID and an account-scoped Workers AI API token.
- It uses one fixed Free-compatible model: `@cf/google/gemma-4-26b-a4b-it`.
- Each review makes at most one inference request, with no retries or provider/model fallback.
- Input messages are capped at 20,000 UTF-8 bytes and completion at 2,000 tokens.
- Reasoning is disabled and the request has a timeout.
- It never uses AI Gateway prepaid billing or buys/upgrades anything.
- Pushes, merges and manual `check-site` runs do not request AI inference.

**The plan variable is your confirmation, not an automatic check of Cloudflare
billing.** A small request does not guarantee zero charges on Workers Paid.
If you later change plans, remove that confirmation until the setup is reviewed.
No dollar amount is inferred from the input byte cap.

Current official pricing:
https://developers.cloudflare.com/workers-ai/platform/pricing/

## Step 1 — Confirm Workers Free

Open:
https://dash.cloudflare.com/?to=/:account/workers/plans

Select the account you will use. In **Compute & AI → Workers plans**, confirm
that it is **Workers Free**. This is separate from the plan for your domain.

If it says Paid, leave the AI setup disabled. Do not downgrade the account or
buy credits just to try this bot; the non-AI checks remain available.

## Step 2 — Get the Cloudflare AI token and account ID

Open:
https://dash.cloudflare.com/?to=/:account/ai/workers-ai

1. Select **Use REST API**.
2. Select **Create a Workers AI API Token**.
3. Review the template and limit it to the selected account.
4. Create and copy the token.
5. Copy the **Account ID** shown under **Get Account ID**.

The template grants **Workers AI – Read** and **Workers AI – Edit**.
This setup does not need Billing, DNS or Worker deployment permissions.
The bot calls the REST API directly; creating another Worker is unnecessary.

Official instructions:
https://developers.cloudflare.com/workers-ai/get-started/rest-api/

## Step 3 — Put the values into GitHub

Open:
https://github.com/kscot101/Gridiron-Pulse/settings/secrets/actions

In the **Secrets** tab, use **New repository secret** twice:

| Secret name | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account ID |
| `CLOUDFLARE_AI_API_TOKEN` | The Workers AI API token |

Paste the token only into the Secret field, never into a code file or chat.
This token is different from the RUN_KEY on your season/history Workers.

Then switch to **Variables** and create:

| Variable name | Value |
| --- | --- |
| `CLOUDFLARE_WORKERS_PLAN` | `free` |

Set that value only after confirming Workers Free for the matching account ID.
The old `OPENAI_API_KEY` secret and `GRIDIRON_AI_MODEL` variable are ignored by
this updated workflow; they are not a fallback.

## Step 4 — Try one review

Open:
https://github.com/kscot101/Gridiron-Pulse/actions/workflows/gridiron-improvement-bot.yml

1. Click **Run workflow**.
2. Choose branch **main**.
3. Choose mode **ai-review**.
4. Choose focus **balanced**, **consistency**, **analytics**, or **usability**.
5. Click **Run workflow**, then open the new run.

Read the **Cloudflare AI review** job summary. The same Markdown report and a
machine-readable status are saved in the `gridiron-ai-review` artifact for 30 days.
A setup message, quota limit or failed response is not a generated review; the
summary clearly identifies those outcomes. Workflow logs follow repository retention.

You can choose **check-site** at any time to run just the checks without AI.

## Step 5 — Enable daily review after the first result

Under **Settings → Secrets and variables → Actions → Variables**, create or update:

| Variable name | Value |
| --- | --- |
| `GRIDIRON_AI_REVIEW` | `true` |

The daily run at 13:17 UTC is about 8:17 AM Eastern in winter or 9:17 AM in summer.
GitHub may delay scheduled jobs. Each scheduled review can make one AI request;
manual reviews are additional requests and share the account's daily allowance.

Set `GRIDIRON_AI_REVIEW=false` or remove it to stop scheduled AI reviews while
retaining site checks. Remove `CLOUDFLARE_WORKERS_PLAN` to block all AI requests.
Use **Actions → Gridiron improvement bot → … → Disable workflow** to pause everything.

## What happens when a limit or error is reached

| Outcome | Behavior |
| --- | --- |
| Missing token/account ID/Free confirmation | A setup status is written; no AI request is sent. |
| Daily allocation exhausted (429 / 3036) | A quota status is written; the run stops without retrying. |
| Temporary capacity limit | The report says unavailable; no same-run retry. |
| Authentication or account-permission error | The job reports failure and requests a configuration check. |
| Model requires Paid or has been removed | The job stops; it does not choose another model or upgrade. |
| Empty, malformed or truncated output | The report is marked incomplete/failed, not successful. |

The ordinary data audit report remains available even if AI is unavailable.

## How the recommendations are grounded

The client sends selected facts from the current audit, the owner's project brief,
small excerpts from relevant source files and at most three dated source summaries.
It limits this material before calling the model. The model cannot run shell commands,
read secrets, search the web or edit the site.

Source notes are in `.github/gridiron-improver/sources.json`. They record the date
their documentation was checked. Update them deliberately when adding data sources;
do not relabel old notes as freshly researched.

The brief preserves the wide combined player chart, transparent unnumbered sidebar,
sample-size rules and original forecast history. Reports and the backlog do not
update each other automatically.

## Validation without calling Cloudflare

~~~bash
node scripts/test_improvement_audit.cjs
node scripts/test_cloudflare_improvement_review.cjs
node scripts/improvement_audit.cjs --offline --output-dir /tmp/gridiron-improvement-report
node scripts/cloudflare_improvement_review.cjs --prepare-only --focus balanced --report-dir /tmp/gridiron-improvement-report
~~~

The Cloudflare tests use mocked HTTP responses. They never need a real token.
A preparation-only run validates the bounded input without inference.

## Official references

- Free allocation and billing: https://developers.cloudflare.com/workers-ai/platform/pricing/
- Token setup: https://developers.cloudflare.com/workers-ai/get-started/rest-api/
- Selected model: https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
- Free-plan model support: https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/
- Disabling model reasoning: https://developers.cloudflare.com/workers-ai/get-started/workers-wrangler/
- Error codes: https://developers.cloudflare.com/workers-ai/platform/errors/
- GitHub secrets: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets
