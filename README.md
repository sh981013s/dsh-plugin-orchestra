# dsh-plugin-orchestra

Plan-first orchestration for **DeepSeek Harness** (`dsh`).

It answers the question that decides whether a multi-agent run is cheap or ruinous: *which
delegation mechanism does this task actually need?* Then it keeps the answer somewhere that
survives your context being compacted.

It is a port of the workflow loop that makes [superpowers](https://github.com/obra/superpowers)
(MIT) work on Claude Code — brainstorm → plan → one fresh worker per task → staged review — rebuilt
on DeepSeek Harness's own primitives instead of Claude Code's Task tool.

## What you get

| Piece | What it does |
|---|---|
| **`orchestra` skill** | Decision table across inline work, `workflow` fan-out, parallel `subagent`/`subagent_fork`, and `agent_teams_*`; the plan format; the six-part self-contained dispatch prompt; verify-before-integrate rules; two-stage review with `pass` / `needs_revision` / `reject` verdicts; a failure table and red flags. |
| **`orchestra_ledger` tool** | Append-only markdown ledger per plan under `<workspace>/.dsh/orchestra/`. `read` returns the latest status **per task**, so a compacted controller cannot re-dispatch finished work — the single most expensive failure mode in long agent runs. |
| **Bootstrap prompt section** | One short paragraph that points multi-step tasks at the skill *before* they fragment. On by default, switchable off. |
| **Plugin metadata** | Original icon, `en`/`ko` display metadata, and a detail page (`docs/DETAIL.md`). |

## Install

Inside a `dsh` session, use the plugin manager tool:

```text
plugin_manager { action: "install_bundle", target: "github:sh981013s/dsh-plugin-orchestra" }
```

Or from a local clone (this links the directory, so edits are live):

```text
plugin_manager { action: "install_bundle", target: "<absolute path to the clone>" }
```

Once the package is published to npm, `target: "dsh-plugin-orchestra"` works as well.

After installing, the `orchestra` skill appears in the skill catalog and `orchestra_ledger` appears
in the tool list. Replacing an already-installed version needs a restart; a first install activates
through HMR.

## Use it

You rarely invoke it by name — the bootstrap section and the skill description cover multi-step
work, audits over many items, migrations, and durable multi-role jobs. When you want it explicitly:

- "use the orchestra skill"
- "keep a ledger for this — I may come back to it tomorrow"

A run looks like one line of intent ("workflow fan-out over 12 files"), a task list, and ledger
lines appearing under `.dsh/orchestra/`.

## How it maps to this harness

The point of the port is that none of these are emulated:

| Task shape | Mechanism | Why the skill picks it |
|---|---|---|
| ≤3 tightly coupled edits | no delegation | coordination costs more than the work |
| many independent items, mechanical | `workflow` | the loop lives in a script; results come back as validated data |
| 2–5 items needing judgment | parallel `subagent` calls | independent context, you keep the decision |
| child needs this conversation | `subagent_fork` | fork inherits completed turns |
| durable DAG, review gates | `agent_teams_*` | tasks, dependencies and verdicts outlive your context |

## Configuration

Set these on the plugin's row `config` in the profile patch:

| Key | Default | Meaning |
|---|---|---|
| `skill` | `true` | register the `orchestra` skill |
| `bootstrap` | `true` | add the prompt section that introduces it |
| `bootstrapOrder` | `945` | sort order of that section |
| `ledger` | `true` | register the `orchestra_ledger` tool |
| `ledgerDir` | `.dsh/orchestra` | absolute, or relative to the session working directory |

The plugin intentionally exports no `Config` schema — a bundle installed as a link resolves imports
from its own directory, and a schema package such as `zod` is not reachable from there. Defaults are
merged in `index.js`.

## Limits

- It **advises, it does not dispatch**: fan-out still goes through `workflow`, `subagent`, or the
  AgentTeams captain protocol (and a staged team plan still needs the user's approval).
- No git-worktree automation (the upstream skill creates one per task; this harness has no default
  worktree primitive).
- The ledger is plain files with no locking; concurrent writers to one plan are a planning mistake.
- Not a scheduler — recurring work belongs to `schedule_create`.

More detail: [docs/DETAIL.md](docs/DETAIL.md).

## Development

```bash
node scripts/check.mjs   # 23 shape checks, no dependencies
```

## Attribution

The method is adapted from **superpowers** by Jesse Vincent / Prime Radiant (MIT). This is an
independent reimplementation: no upstream source is bundled, and the mechanisms, review contracts
and ledger are DeepSeek Harness services. See [LICENSE](LICENSE).
