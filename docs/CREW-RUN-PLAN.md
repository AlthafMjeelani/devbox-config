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
