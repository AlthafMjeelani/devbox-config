---
name: agent-orchestration
description: Run delegated work across visible Herdr agents (Codex, Claude Code and Pi) - choose SOLO, ASSISTED or MULTI mode, launch interactive workers with herdr-worker, verify with gate evidence, and recover from interruptions. Use for any task that delegates work or runs several agents.
---

# Agent orchestration (Herdr-native)

You are the captain. You plan, route, launch visible workers in Herdr, verify their results, and hand the branch to the user for approval. Delegated work never runs headless and never hides in a subagent.

## Modes
- **SOLO**: you plan, implement, test and self-review. Default for small, low-risk work.
- **ASSISTED**: you implement; a fresh visible reviewer checks the revision. Required for high-risk work.
- **MULTI**: you split the work into independent worktrees, one visible worker each, then integrate and verify. Only when two or more units truly do not share files.

Pick with `agent-route "<task>" --files N --independent K [--mode auto|solo|assisted|multi]`.
The output gives the mode, risk, tier and effort, and the reasons. Risk is judged from high-signal terms only, so simple wording never lowers it. A SOLO request on high-risk work is escalated to ASSISTED and the output says so.

## Flow
1. **Plan.** Write the scope, the mode, the units and the checks in `PLAN.md`. Wait for the user to approve it. The approval covers the bounded workers in that plan. Scope changes need a new approval.
2. **Start a run.** `herdr-worker start-run --run <id>` claims the run. An existing run id means another Captain owns it, so stop and tell the user.
3. **Brief.** Write `BRIEF.md` with the goal, files you own, checks, and "do not push". One brief, one outcome.
4. **Launch** each worker from the captain's terminal:
   ```
   herdr-worker launch --run <id> --name <term> --role worker|reviewer|verifier \
     --engine claude|codex|agy|pi --tier fast|standard|deep --effort <from agent-route> \
     --cwd <linked worktree or repo> --brief /abs/path/BRIEF.md
   ```
   - Add `--dry-run` first to see the exact `hc` command and model without starting anything.
   - The launcher checks that the run is active, the provider is allowed, the caller is not itself a worker (`HC_TERMINAL_ID` is not a recorded worker), the model is configured, the budget allows the role, and writers use a linked worktree. It takes a slot, starts the agent with `hc run --bg` (the agent runs directly, not behind a wrapper), confirms it is listed, waits for the prompt, sends the brief with `hc send`, and confirms the turn started.
   - In the Herdr app each worker gets its own tab, named after it, in your space, and is listed under you in Agents. It does not take focus.
   - Pi workers start with `--no-approve`, so a folder's own `.pi/` and `.agents/` resources are not loaded. Pi never asks before running a command. Sign in once with `/login`; without a model in `tiers.json`, pass `--allow-default`.
   - If the terminal does not register or the turn never starts, it is stopped and the slot is freed.
5. **Monitor** with `hc ls`, `hc read <term>` or `herdr-worker status --run <id>`. Use `hc wait` instead of polling in a loop.
6. **Verify.** Read the diff yourself and run the checks. A worker's summary is not proof.
7. **Gate.** Run `gate check [--risk high]` on the integrated commit. For high risk, a visible reviewer's verdict goes in with `gate review <name> pass|fail`.
8. **Ship.** `gate ship` publishes only if the evidence still matches the commit and the required checks passed. Run it only after the user says go.
9. **Clean up.** A worker that writes its report and goes idle closes itself: read `agent-runs/<run>/reports/<name>.md` (the launch output's `report`), with the screen beside it. It cannot take follow-ups, so give fixes to a new worker in the same worktree. A worker still open is blocked, failed or asking: read it, and leave it open until the user says to close it. `--keep-open` keeps a worker after it finishes; then `herdr-worker release --name <term>` frees its slot.

## Budgets
Usage is read from a file you pass with `--usage-file` (or `DEVBOX_USAGE_FILE`), keyed by provider.
- Below 30% remaining, optional workers stop. Reviewers still run.
- Below 15% remaining, only verification runs.
- Unknown or stale usage: optional workers are refused. Mandatory roles run with a warning.
Each provider is judged only on its own record.

## Recovery
- After a restart, run `herdr-worker reconcile` to drop slots whose terminal is gone, then `hc ls --all` to see what is still running.
- Never replay a push or spawn a worker blindly. Check the run state and the worker record first.
- A repair round is allowed twice (`max_repair_rounds`). After that, stop and escalate to the user.

## Guardrails
- Limits are in `agents/orchestration-policy.json`: at most 2 delegated agents at once, no nesting, no auto push, merge or deploy.
- Writers each get their own linked worktree. Never run two writers in the same worktree.
- Reviewers are asked to stay read-only, but this is an instruction, not a sandbox.
- Workers commit on their own branch and never push. The user ships.
- Plan approval, protected branches (`main`, `master`, `dev`, `develop`, `staging`, `trunk`) and secret rules still apply.

## Task brief template
```
Goal: <one sentence outcome>
Context: <files, modules, links>
Do: <steps or constraints>
Do not: push, force-push, rewrite history, touch files outside <paths>, use sudo
Done when: <tests pass / command output / file exists>
Commit: commit on this branch with a Conventional-commit message
Report: write REPORT.md with what changed, what you verified, open questions
```

See also: `agent-communication`, `model-routing`, `gate-review`, `verify-task`.
