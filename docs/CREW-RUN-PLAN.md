# Crew run: dependency milestones and event wake-up

Approved on 2026-12-01.

## Goal
`crew run` dispatches milestones in dependency order and wakes the captain on events.

## Decisions
- Dependent milestones use stacked branches: a child starts from its parent's branch, with one PR per branch, merged in dependency order.
- With several parents, merge them locally; a conflict holds the milestone.
- The autopilot is a plain script that uses no model tokens.
- It never pushes, ships, or merges into a protected branch.
- Herdr wake-up is included. On current machines Herdr is `herdr-core` (`hc`), not the legacy `herdr` command.
  Use `hc send <captain> "crew: run crew events" --if idle` (never `--force`), with `crew wait` as the fallback.
- Run logic lives in a Bun/TypeScript helper like `agent-route`, called by `crew run`. State stays in files so a restart resumes.

## Design
- `plan.json` milestones: `id`, `brief`, `needs`, `tier`, `why`, `engine`, `files`, `verify`, optional `hold`.
- States: waiting, ready, running, held, blocked, failed, done.
- Done means exit 0, not blocked, at least one commit, and `verify` passes.
- Default concurrency is 3. Dependents of a blocked or failed milestone wait; others continue.
- Commands: `crew run check|start|status|resume`, `crew wait`, `crew events`.

## Phases (stacked, one PR each)
1. Reliable status.
2. Plan format and states: `crew run check` and `crew run status`.
3. Autopilot: dispatch, verify, event log, `crew wait`, `crew events`, retry and resume.
4. Herdr wake-up through `hc`.
5. Skills, docs, and `gate` support for stacked branches.

## Phase 1: reliable status (this branch)
1. The crew skill, `docs/MULTI-AGENT-FLOW.md` and the `crew` header say `crew new "<task>"` names the branch, but `cmd_new` requires `-b`.
   Reproduce it, then make the docs match the script.
2. Suspected false "blocked": the worker prompt contains `BLOCKED:`, and `cmd_watch` greps the whole log for it, so an engine that echoes its prompt would trigger it.
   Also check the opposite: a worker that reports `BLOCKED:` and exits 0 shows as ready for review.
   Reproduce both with a fake engine before fixing. If one does not reproduce, say so and do not change it.
3. `crew status` and `crew watch` must agree on blocked.
4. Seen on 2026-12-01: a tasked launch on the tmux backend never starts.
   `cmd_new` types the whole command with `tmux send-keys`, the line is cut off mid-prompt, and `status` stays `running`.
   Write the command to a launcher script, as `herdr_spawn` already does, and send only `bash <launcher>`.

Tests: Bun tests in `tests/` with a fake engine and temporary repos.
Verify: `bun test tests/` and `make verify-agent-workflow`.

## Out of scope for phase 1
`crew run`, autopilot, wake-up, and an `hc` worker backend.

## Phase 2: plan format and states (branch `feat/crew-run-plan`, stacked on phase 1)

Add the Bun/TypeScript helper `scripts/.local/bin/crew-run` and route `crew run <sub>` to it.

`plan.json`:

```json
{
  "run": "short-id",
  "concurrency": 3,
  "milestones": [
    {"id": "api", "brief": "...", "needs": [], "tier": "standard", "why": "...",
     "engine": "claude", "branch": "feat/x-api", "files": ["src/api/"], "verify": "bun test", "hold": false}
  ]
}
```

- Required: `run`, and per milestone `id`, `brief`, `tier` (fast, standard, deep), `why`, `branch`, `files`, `verify`.
- Defaults: `concurrency` 3, `needs` [], `engine` opencode, `hold` false.
- `crew run check <plan.json>` reports every problem at once and exits non-zero: missing or unknown fields, bad types,
  duplicate id or branch, protected or invalid branch, unknown or circular `needs`, unknown engine or tier,
  and overlapping `files` between milestones that could run in parallel (neither depends on the other).
- On success it prints the dispatch order.
- `crew run status <plan.json>` prints each milestone as waiting, ready, running, held, blocked, failed or done.
  States are a pure function of the plan, recorded run state, and each crewmate's state.
  Read crewmate state through the same logic as `crew status`; do not duplicate blocked detection.
  Run state lives under crew's per-repo state directory, never in the worktree.
- Done needs exit 0, not blocked, and recorded verification. Phase 2 does not run `verify`, so a finished
  but unverified milestone shows as held.

Tests: Bun tests in `tests/crew-run.test.ts` for every check and every state.
Out of scope: dispatching, autopilot, wake-up, stacking or merging branches.

## Phase 3: autopilot (branch `feat/crew-run-autopilot`, stacked on phase 2)

Commands:
- `crew run start <plan.json>`: check the plan, copy it into the run directory, and launch the autopilot detached
  (a tmux session, or `hc run --bg --outlive-parent` when `HC_TERMINAL_ID` is set). Running it again resumes the same run.
  Refuse if the stored plan differs from the file, and say how to start a new run.
- `crew run autopilot <run>`: the foreground loop. Single instance per run (lock that survives a crash safely). Uses no model.
- `crew run release <run> <id>`: release a plan `hold`, or retry a merge hold after the conflict is resolved.
- `crew run retry <run> <id>`: resume a blocked or failed milestone with `crew new --resume`, with an optional extra note.
- `crew run stop <run>`: stop the autopilot only; crewmates keep running.
- `crew events [run]`: print unread events and mark them read.
- `crew wait [run] [--timeout SECONDS]`: block until there is an unread event, then print it like `crew events`.
  Also return, with a clear message and non-zero exit, if the autopilot is not running.

Dispatch:
- Dispatch ready milestones in plan order, at most `concurrency` running at once.
- Use `crew new -b <branch> --profile <tier>` plus the engine flag. opencode is the default and has NO flag.
- No `needs`: start from the commit recorded when the run was started.
- One parent: `--start <parent branch>`.
- Several parents: start from the first, merge the others in the new worktree, then dispatch with `--resume`.
  On conflict, abort the merge, hold the milestone and record an event. After the user resolves and commits,
  `release` dispatches it. Make sure the merge commits do not count as the worker's own commits.
- Never push, ship, force anything, or merge into a protected branch. Merges happen only inside a milestone's own worktree.

Completion:
- After exit 0, not blocked, with at least one commit, run `verify` with `bash -c` in the milestone worktree,
  with a timeout (default 30 minutes) and output kept in the run directory.
  Write `{verify, commit}` to the run state exactly as phase 2 reads it. Never rerun verify for the same commit.
- Dependents of a blocked, failed or held milestone wait. Independent milestones continue.
- A `crew new` that fails marks that milestone failed with its message; the autopilot keeps going.

Events (append-only file in the run directory): blocked, failed, held (with the reason), and finished when nothing
can progress without the user or everything is done. One event per transition, not repeated after a restart.
The autopilot exits after `finished` only when all milestones are done; otherwise it keeps waiting for release or retry.

Restart safety: everything needed is on disk; killing the autopilot at any point and starting it again must not
dispatch a milestone twice.

Tests: Bun tests with a fake engine, private tmux server and temporary repos, never the user's tmux or hc:
success chain, stacked start, several parents, merge conflict and release, blocked, failed, verify failure,
retry, concurrency limit, restart mid-run, second instance refused, `wait` and `events`.
Out of scope: typing into the captain's terminal (phase 4), skills and gate changes (phase 5).
