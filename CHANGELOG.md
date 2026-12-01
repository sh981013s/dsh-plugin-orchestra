# Changelog

## 0.1.0

First release.

- `orchestra` skill: mechanism selection across inline work, `workflow`, `subagent`/`subagent_fork`
  and `agent_teams_*`; plan format; self-contained dispatch prompt; verify-before-integrate; staged
  review verdicts; failure table and red flags.
- `orchestra_ledger` tool: append-only per-plan markdown ledger with latest-status-per-task reads.
- Bootstrap prompt section pointing multi-step tasks at the skill (configurable order, switchable).
- Display metadata (`en`, `ko`), detail page, original icon.
- `scripts/check.mjs` shape checks and GitHub Actions CI.
