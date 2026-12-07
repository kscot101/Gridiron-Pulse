# Set up the Gridiron Pulse improvement bot

This starter runs on GitHub. You do not need to install Python, Node.js or Codex
on your Windows laptop.

## What is included

| Mode | What it does | OpenAI account needed? |
| --- | --- | --- |
| `check-site` | Runs existing consistency checks and collects bounded public site/feed evidence. Saves a readable report. | No |
| `ai-review` | Runs those checks, then asks Codex to investigate the findings and recommend one improvement plus two ideas. | Yes |

This first version reports and researches. It does not edit or publish the website.
It has read-only repository permissions and no Cloudflare deployment credential.
Its default audit checks code and source data; it does not run a browser or
replace a real usability test. Reports say what passed, failed or could not be verified.

Daily site checks start after this workflow reaches `main`. Recurring AI reviews
are off unless you explicitly enable them. Pushing or merging these files never
starts an AI review by itself.

## Step 1 — Add the prepared files

Open the setup pull request or comparison provided in the chat. Review its
**Files changed** tab, then merge the setup when you are ready.

A pull request is a reviewable set of changes to the repository. These changes
add the bot's workflow, instructions, checks and this guide.

The **Run workflow** button appears after the workflow is on `main`.
The setup branch also has a narrow push trigger so the free checks can be verified
before merging. A draft pull request is not an active scheduled bot.

## Step 2 — Try the free checks

1. Open https://github.com/kscot101/Gridiron-Pulse/actions.
2. Select **Gridiron improvement bot** on the left.
3. Click **Run workflow**.
4. Keep the branch as **main** and the mode as **check-site**.
5. Click **Run workflow** again.
6. Open the new run. Read its **Summary**, including **Check site without AI**.

The report is visible in GitHub; downloading an artifact is optional.
The `gridiron-site-check` artifact contains the same report and its JSON evidence.
Downloadable report artifacts are retained for 30 days; GitHub summaries and logs
follow the repository's workflow retention settings.

A green completed job does not turn an unverified network check into a passing
data check. Read the individual statuses in the report.

## Step 3 — Connect the optional AI review

An API key lets this workflow call your OpenAI API account. It is separate from
the Cloudflare RUN_KEY you used for the football Workers.

1. Open https://platform.openai.com/api-keys and sign in.
2. Select or create a project for Gridiron Pulse.
3. Check the project's API billing and set a spending limit you are comfortable with.
   Codex calls authenticated by an API key use API billing; do not assume your
   ChatGPT subscription covers them.
4. Create a secret key named **Gridiron Pulse Bot**.
5. Open https://github.com/kscot101/Gridiron-Pulse/settings/secrets/actions.
6. Under **Secrets**, click **New repository secret**.
7. Enter `OPENAI_API_KEY` in **Name**.
8. Paste the generated key into **Secret**, then click **Add secret**.

Put the key only in GitHub's secret field. It does not belong in a code file, an
issue, a screenshot, or a chat message. There is no need to change any Worker key.

Current OpenAI project settings document monthly spend limits and an optional
**Enforce a hard limit** control. Use the controls actually available in your
account, and check usage after the first run. Runtime limits in this workflow
are not dollar limits.

## Step 4 — Run the first AI review

1. Return to **Actions → Gridiron improvement bot → Run workflow**.
2. Choose **ai-review**.
3. Leave **focus** as **balanced**, or choose **consistency**, **analytics** or **usability**.
4. Click **Run workflow**.
5. Open the run and read **Show the AI report** in its summary.

The AI review has a 12-minute job limit. Its report contains:

- What the checks established and what remains unverified.
- One recommended improvement, with evidence and a way to test it.
- Two additional ideas, if supported.
- The next step for the owner.

If the API key is missing, the bot says so and still runs the checks without AI.
If billing, authentication, model access or the AI run fails, the report job
shows that the AI review did not complete. No website change is applied.

The action uses Codex's current default model unless you set the optional
repository variable `GRIDIRON_AI_MODEL` to a model your API project can access.
The workflow pins the Codex GitHub Action release; the CLI is installed at its
current release so that the documented permission profile remains supported.

## Step 5 — Turn on recurring AI reviews when you want them

First inspect a manual report and its API usage. To enable daily AI reviews:

1. Open **Settings → Secrets and variables → Actions → Variables**.
2. Click **New repository variable**.
3. Name: `GRIDIRON_AI_REVIEW`.
4. Value: `true`.
5. Save.

The daily workflow runs at 13:17 UTC: about **8:17 AM Eastern in winter** and
**9:17 AM Eastern in summer**. GitHub schedules can be delayed.
Each scheduled run always does the site checks. It calls AI only when this
variable is exactly `true` and the API secret exists.

To stop recurring AI calls, set `GRIDIRON_AI_REVIEW` to `false` or delete the
variable. The site checks continue. To pause the entire bot, use **Actions →
Gridiron improvement bot → … → Disable workflow**.

Manual **check-site** runs do not call AI, even if recurring AI is enabled.

## Turning reports into actual site improvements

The first report should establish a useful priority. A later implementation
stage can prepare one change in an isolated branch and open a pull request.
Before granting that stage write access, it needs an enforced list of permitted
files, relevant tests and a preview. Keep forecast history, model formulas,
data publication and Worker deployment outside a basic presentation task.

The project brief in `.github/gridiron-improver/brief.md` stores your preferences
and initial backlog. Update it when you accept, finish or reject an idea.
This starter retains run reports but does not automatically update the backlog
or remember previous reports across runs.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| No **Run workflow** button | Confirm the setup has been merged into `main`, then reopen Actions. |
| `OPENAI_API_KEY` is missing | Add it under repository **Secrets**, not **Variables**. |
| `401` or authentication error in AI review | Replace the OpenAI secret with a valid project API key. Do not use the Cloudflare RUN_KEY. |
| Quota or billing error | Check the API project's balance and spending limits. |
| Model access error | Check available API models; remove an incorrect `GRIDIRON_AI_MODEL` override. |
| Endpoint unverified | Read the reported error. A fetch failure from this runner does not prove every visitor is affected. |
| A confirmed failed consistency check | Keep the evidence report and investigate that finding before adding new analysis. |
| AI permission/actor error | Confirm the person starting the run has repository write access. Do not allow every public user to start paid runs. |

## Development checks

Run from the repository root with Node 22 and Python 3.12:

~~~bash
node scripts/test_improvement_audit.cjs
node scripts/improvement_audit.cjs --offline --output-dir /tmp/gridiron-improvement-report
~~~

The offline mode explicitly marks public sources unverified. It is useful for
testing the collector, not for claiming the live site is healthy.

## Official setup references

- Codex GitHub Action: https://github.com/openai/codex-action
- Create an OpenAI API key: https://developers.openai.com/api/docs/quickstart
- OpenAI project controls: https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform
- GitHub repository secrets: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets
- Manually run a workflow: https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow
- Scheduled workflow behavior: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule
