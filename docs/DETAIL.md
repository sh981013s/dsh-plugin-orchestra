# Orchestra — plan-first orchestration for DeepSeek Harness

Orchestra turns "should I spawn agents for this?" into a decision you make once and a plan that
survives your context being compacted. It is a port of the loop that makes
[superpowers](https://github.com/obra/superpowers) (MIT) work on Claude Code — brainstorm → plan →
one fresh worker per task → staged review — rebuilt on the harness's own primitives instead of
Claude Code's Task tool.

## What it adds

**1. The `orchestra` skill.** Loaded with the `skill` tool (or `/` → skill). It contains:

- a decision table for the four ways this harness can spend more than one turn — inline work,
  `workflow` fan-out, parallel `subagent`/`subagent_fork`, and `agent_teams_*` — with the rule for
  choosing between them (item count, whether results are data or judgment, whether the work needs a
  review gate);
- the plan format: outcome, exact paths/signatures, one acceptance command, boundary;
- the six-part dispatch prompt, because a subagent sees none of your conversation;
- the verify-before-integrate habits (run the check yourself; read the diff; two-stage review with
  an explicit `pass` / `needs_revision` / `reject` verdict);
- a failure table and the harness-native stop conditions;
- red flags, including the ones that cost the most: orchestrating a three-line fix, and
  re-dispatching a task that is already finished.

**2. `orchestra_ledger` — an append-only plan ledger.** Writes markdown to
`<workspace>/.dsh/orchestra/<plan>.md`. `append` records one state change with evidence, `read`
returns the **latest status per task** plus what is still open, `reset` truncates a finished plan.
This is the answer to the failure the superpowers authors call the most expensive one: a controller
whose context was compacted re-dispatching work that is already done. Call `read` before resuming
anything.

**3. A bootstrap prompt section.** Short, always on, points multi-step tasks at the skill _before_
they start rather than after they have already fragmented.

## Usage

Nothing to trigger: the bootstrap section names the skill, and the skill's own description covers
multi-step work, audits over many items, migrations, and durable multi-role jobs. Request it
explicitly when you want it:

- "use the orchestra skill" / `/orchestra` in the skill picker;
- for a mission you want tracked, ask for the ledger explicitly: "keep the ledger for this".

During a run you should see the mode stated in one line ("workflow fan-out over 12 files"), a task
list, and ledger lines appear under `.dsh/orchestra/`.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `skill` | `true` | register the `orchestra` skill |
| `bootstrap` | `true` | add the short prompt section that introduces the skill |
| `bootstrapOrder` | `945` | sort order of that section; raise it to push the nudge later in the prompt |
| `ledger` | `true` | register the `orchestra_ledger` tool |
| `ledgerDir` | `.dsh/orchestra` | absolute, or relative to the session working directory |

Turn `bootstrap` off if you only want the skill on demand. Turn `ledger` off if another plugin owns
plan persistence.

## Limitations

- **It advises; it does not dispatch.** The skill selects and instructs; the actual fan-out still
  goes through `workflow`, `subagent`, or the AgentTeams captain protocol. A team plan still needs
  the user's explicit approval, and the plugin never approves one.
- **No worktree automation.** Upstream superpowers creates a git worktree per task. There is no
  worktree primitive enabled by default here; if you want that isolation, the experimental
  worktree plugin is the place to get it, and the skill stays neutral about it.
- **The ledger is plain files.** No locking: two processes appending to the same plan can interleave
  lines. Per-task latest-status reading tolerates that, and concurrent writers to one plan are a
  planning mistake anyway.
- **Not a scheduler.** Recurring or deferred work belongs to `schedule_create`, not to this plugin.
- **Cost.** The skill deliberately discourages fans wide enough to burn a context for one round of
  your time. If you find it too conservative, edit `skills/orchestra/SKILL.md` in the installed
  package and reload — the skill body is read from disk, so a reload is enough.
