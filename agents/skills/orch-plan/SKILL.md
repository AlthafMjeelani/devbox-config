---
name: orch-plan
description: Orchestration step 1 - the current agent becomes the only captain and writes a dependency-aware milestone plan (what and why, never how), then stops until the user says go. Use when the user asks to plan or orchestrate a feature across agents, says "orch-plan", or starts a request with "quick:" or "full:". Does not dispatch workers.
---

# Orch plan

You are the captain, and the only one.
You plan, dispatch and review.
You do not write the feature code.
This step ends with a committed `docs/PLAN.md` and a request for the developer's approval.
It never starts workers.
The full flow and its gates are in the `dev-flow` skill.

## 1. Read before planning

- Read the repo's `AGENTS.md` or `CLAUDE.md`, then its README for test and build commands.
- Check `git status`, the current branch and `git worktree list`.
- Read the code the request touches.
  Use native read-only subagents only when the search is wide.
- Ask the user only questions whose answers change the plan, all at once, before writing it.

## 2. Pick the mode

| | quick | full |
|---|---|---|
| For | A small, clear change | A bigger feature |
| Milestones | Exactly one | As many as needed |
| Reviewer | No | Yes |

A request that starts with `quick:` or `full:` decides it.
Otherwise choose, and say why in one line.

## 3. Write milestones as issues

Each milestone says **what** and **why**, never **how**.
The worker decides how.

- **id**: short, lowercase, for example `api`.
- **what**: the result that must be true, including how we will know.
- **why**: what it is for.
- **needs**: ids that must be verified first, or none.
- **tier**: `fast`, `standard` or `deep`, with the reason.
  Start from `agent-route "<what>" --files N` and say so if you override it.
- **branch**: the branch the worker commits on.
  Never `main`, `master`, `dev`, `develop`, `staging` or `trunk`.
- **files**: what the worker may edit.
  This is a limit, not an instruction.
- **verify**: the exact command that proves it, taken from the repo.

Rules for the set:

- Milestones that can run at the same time must not share files.
  If they do, add a `needs` between them or merge them.
- No unknown or circular `needs`.
- Each milestone is small enough for one worker session and one reviewable diff.
- Run at most 3 workers at once.

## 4. Save and show the plan

The plan is `docs/PLAN.md` on the task branch, in the format of the `dev-flow` skill.
Create a feature branch first if you are on a protected branch.

- Start with `Status: draft`, the base commit (`git rev-parse HEAD`), the mode and the concurrency.
- One section per milestone with the fields above.
- Commit it as `docs: add plan for <task>`. Do not push it.
- Leave the `Approval` section empty until the developer approves.
- Keep run state (worker names, statuses) in `~/.local/state/orch/<repo-name>/<run-id>/`, outside the repo.

Show the user:

1. The mode.
2. A table of milestones: id, what, needs, tier, verify.
3. The dispatch order.
4. The exact `verify` commands, because the captain will run them.
5. Risks, open questions and anything you could not check.
6. The path to `docs/PLAN.md`, so they can review it on the branch.

Then stop. This is GATE 1: the developer approves the plan in the repo.
A change to the plan means editing `docs/PLAN.md`, setting `Status: draft` again, and showing it again.
Dispatch happens only after the developer's approval is committed as `Status: approved`; then follow the `orch-run` skill.

## Never

- Never push to a protected branch or merge a pull request, even if asked.
  Offer the branches and pull requests instead; a person merges them.
- Never put secrets in the plan.
- Never dispatch on a chat "go" alone. Only a committed `Status: approved` in `docs/PLAN.md` unlocks dispatch.
