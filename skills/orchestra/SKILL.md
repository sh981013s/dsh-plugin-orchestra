---
name: orchestra
description: Plan-first orchestration for multi-step or multi-agent work on DeepSeek Harness. Use when a task needs more than a couple of dependent steps, splits across files/repos/items, or is big enough that a compacted context could lose the plan. Chooses between single-agent work, workflow fan-out, parallel subagents, and AgentTeams, then runs plan → dispatch → verify → integrate with a durable ledger.
---

# Orchestra

Orchestration is not "spawn agents and hope". It is four decisions made once, and four habits kept
afterwards.

**Before you start, say one line to the user about the mode you picked** (for example
"Running this as a 4-task workflow fan-out"). Silent orchestration looks like thrashing.

If the task is a one-line fix, a question, a single file edit, or something you can finish in one
tool round — **do not orchestrate.** Answer, do the edit, done. Orchestra on trivial work is pure
overhead and the most common way this skill makes things worse.

## 1. Pick the mechanism (decide once, write it down)

DeepSeek Harness gives you four ways to spend more than one turn on a problem. They are not
interchangeable; picking the wrong one is the failure that costs the most tokens.

| Situation | Mechanism | Why |
|---|---|---|
| ≤3 tightly coupled edits, one area of one repo | **none** — `todo_write` + edit in this turn | coordination cost exceeds the work |
| Many independent items, mechanical per-item work (N files, N pages, N failing tests, N repos) | **`workflow`** | the fan-out lives in a script; results come back as validated data, not prose |
| 2–5 independent items that each need judgment, and you consume the results now | **parallel `subagent` calls in one message** | independent context; you keep the decision |
| The child must build on *this* conversation (a review, a follow-up, a continuation) | **`subagent_fork`** | fork inherits completed turns; a plain subagent does not |
| Durable multi-role work: a real DAG, quality gates, review → repair loops, something the user should see on a board | **`agent_teams_*`** (captain protocol) | tasks, dependencies and verdicts survive outside your context |
| Work that should happen later / repeatedly | **`schedule_create`** | not orchestration, but the same planning discipline |

Rules that decide between `workflow` and `subagent`:

- **`workflow` when the number of items is large or unknown until you look** (audit 60 files,
  migrate 14 modules). You write the loop once; the script enforces phases, `parallel` barriers
  and per-item failure isolation. Remember: no filesystem, no network, no timers inside the
  script — the agents do the work. Structured output needs `opts.schema` (object-rooted; only
  `type`/`properties`/`required`/`additionalProperties`/`items`/`enum`/`const`/`oneOf`).
  A stage that throws drops that item to `null`; `.filter(Boolean)` and count the losses.
- **`subagent` when you need 2–5 results and will read each one yourself.** Start them in the
  same assistant message so they run concurrently. Never chain a subagent behind a subagent for
  one logical step.
- **`agent_teams_*` only when the work needs review gates, a reviewer separate from the
  implementer, or a plan the user must approve.** A team for three sequential edits is waste.
  The full captain protocol is in the system prompt — follow it, do not re-invent it.

Cost sanity check before fanning out: **width > 5 usually means you should loop, not parallelize**,
and a fan-out that saves one round of your time but costs 10,000 words of child context is a loss.

## 2. Plan (the part people skip)

A plan is a list of **verifiable outcomes**, not a list of verbs.

For each task record, in a few lines:

1. **Outcome** — the state that will be true afterwards ("`parseInvoice` returns `Result` and the
   three call sites compile"), not the activity ("work on parsing").
2. **Exact surface** — file paths, function signatures, command names. If you cannot name the file,
   you are not ready to dispatch; spend one read to find it.
3. **Acceptance** — the single command or check that proves it, with the expected result
   ("`pnpm test -- invoice` → 12 passed, exit 0").
4. **Boundary** — what this task must not touch, so two workers never edit the same file.

Task sizing: one task = one reviewable diff. If a task cannot be verified without re-running the
whole suite, it is too big. If a task is "add the import", it is too small — fold it in.

Write the plan where it survives compaction:

- One or two `todo_write` calls for session-visible structure.
- `orchestra_ledger` for anything that spans a fan-out or a long run (see §5). The context window
  is not a storage medium; a compacted controller that re-dispatches finished work is the single
  most expensive failure mode there is.
- For AgentTeams, the plan is the task list itself — do not duplicate it in prose.

## 3. Dispatch (self-contained or useless)

A plain `subagent` sees **none of this conversation**. A `subagent_fork` sees the completed turns
but not the in-flight one. Either way, the prompt is the whole world the child has.

Every dispatch prompt carries all six:

```
GOAL: the outcome, one sentence, in the user's terms
CONTEXT: absolute paths / URLs the child must read first (name them; don't paste big files)
TASK: the specific change or investigation, ordered steps if order matters
ACCEPTANCE: the exact command or check, and what passing looks like
BOUNDARY: files/dirs it must not touch; no new dependencies; no commits/pushes
OUTPUT: what to return — ≤200 words, files changed with paths, the command run and its exit code
```

Non-negotiables:

- **Absolute paths, never "the usual place".**
- **Never let two workers write the same file.** Split by file, or serialize.
- **Never tell a child to "improve" or "clean up"** — that is unbounded. Name the change.
- **Ask for evidence, not adjectives.** "Tests pass" is not a result; `command + exit code` is.
- **Say what is forbidden** (pushing, installing, deleting, touching out-of-scope dirs) because the
  child cannot infer your boundaries and has no user to ask.

## 4. Verify and integrate (the review is yours)

Treat every child's report as a **claim**. Before you integrate it:

1. **Run the acceptance check yourself.** If the child could not run it, you run it.
2. **Read the actual diff** for the files it claimed. A summary can be true while the code is not.
3. **Check scope.** Files outside `BOUNDARY` are a finding, not a bonus.
4. **Check the edges** the child could not see: callers, types, config, docs that repeat the fact
   you just changed.

Review has two stages, in this order, and they are not the same question:

- **Spec compliance** — does it do exactly what was asked, and nothing else? (No → repair.)
- **Quality** — would this survive a stranger reading it? Naming, error paths, tests that assert
  behavior rather than existence, no dead scaffolding. (No → repair, but say why.)

Verdicts are explicit: `pass`, `needs_revision` (with findings that name the fix), `reject` (wrong
approach — go back to planning). "Looks good" is not a verdict. AgentTeams review tasks require
`verdict` + `findings` with `id`, `severity`, `problem`, `requiredFix`; use them instead of prose.

Integrate in one pass at the end: run the full relevant test suite once, not after every child.

## 5. Keep a ledger (survive compaction)

`orchestra_ledger` writes an append-only markdown file per plan under
`<workspace>/.dsh/orchestra/`. Use it whenever work spans more than one dispatch or may outlive
the current context.

- `append` on every state change: `task`, `status` (`planned`/`running`/`done`/`failed`/
  `blocked`), one-line `note` with the evidence (command + exit code, or the file that now exists).
- `read` **before resuming anything** — after a compaction, after a user pause, when the user says
  "continue". It returns the latest status per task.
- `reset` only when the plan is genuinely abandoned, not to clean up.

The ledger is not a diary. One line per transition, evidence in the line. If you would not want to
read it after losing your context, it is too long.

## 6. When it goes wrong

| Symptom | Move |
|---|---|
| Child returns a vague summary | re-dispatch the same task with the acceptance check spelled out; do not "trust and continue" |
| Two children edited the same file | stop, take the file, reconcile by hand, then re-dispatch with a tighter boundary |
| Review fails twice on the same task | the task, not the worker, is wrong — re-plan and split it |
| Fan-out is 40% failures on the same error | the prompt or the shared assumption is wrong; fix once, re-run the loop, do not debug item by item |
| Context is getting long and the plan is fuzzy | `orchestra_ledger read`, restate the plan in 10 lines, continue — never re-plan from scratch |
| User changes the goal mid-run | stop dispatching, restate the new goal, mark affected tasks `blocked`, then re-plan |

Stop conditions — **stop and tell a human** only when: an operation is irreversible or destructive
outside a worktree, an action is security-sensitive (secrets, auth, permissions), a side effect
would land outside the agreed worktree/workspace, or every remaining path is a guess. Everything
else is a ruling you make and record.

## 7. Red flags (in yourself, not the children)

- You are orchestrating a fix that is three lines.
- You dispatched a task you could not state an acceptance check for.
- You spawned a team before the user approved the plan, or approved it in the turn you created it.
- You are about to add a sixth parallel child "to be safe".
- You are re-dispatching a task whose ledger line says `done`.
- You accepted a completion because the report sounded confident.
- You are writing a `workflow` script that calls `parallel` for one item.
- You are summarizing child output into your own workspace instead of the deliverable.

## Attribution

Method adapted from **superpowers** (obra/superpowers, MIT) — brainstorming → plan → fresh worker
per task → staged review, with the ledger and "rulings not stalls" rules. Rebuilt for DeepSeek
Harness: the delegation mechanisms, review contracts and durable ledgers are the harness's own
(`workflow`, `subagent`, `agent_teams_*`, `orchestra_ledger`), not Claude Code's Task tool.
