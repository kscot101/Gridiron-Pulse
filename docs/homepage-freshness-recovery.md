# Homepage freshness recovery (December 7, 2026)

The homepage job is configured for :11 and :41 each hour, but GitHub recorded successful scheduled starts at 02:50:51 UTC and 13:05:17 UTC on December 7, with no intervening homepage refresh runs in the retrieved run list. The latter produced a 13:10:20 UTC snapshot and published successfully. The agent's reported version was 1.4.0 and its sourceGeneratedAt field was absent. This does not establish a failure of the refresh script or a particular upstream data source.

The recovery trigger runs only after successful scheduled main-branch production projection, player log, or improvement bot workflows, with a read-only preflight that checks the published analysis, status, and scoreboard. It refreshes only if these are missing, inconsistent, or over 45 minutes old. The original twice-hourly schedule, manual refresh, validation and publication protections remain. This is a fallback within GitHub Actions, not a guarantee of independent scheduling. No additional AI calls or paid provider are configured.

The browser shows analysis generation time and the reported input timestamp separately. A missing input timestamp remains unknown. The audit checks the public Worker, published mirror, scoreboard and refresh status independently. Do not copy a validation or publication time into sourceGeneratedAt. Actual upstream timestamp instrumentation requires the deployed homepage Worker source, not the older archived 1.3.0 copy.

No forecasting coefficients, archived grades, or saved pregame records are changed by this patch. Normal refreshes continue to use the existing production model and its existing permissions.
