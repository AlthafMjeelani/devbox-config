---
name: dev-flow
description: The end-to-end development flow with human gates - agent plans into docs/PLAN.md, the developer approves it, workers develop on branches, the developer authorizes shipping, and a human approves and merges the pull request. Use for any feature or change that goes through planning, dispatch or a pull request, or when the user asks how work should flow.
---

# Dev flow

This skill is the entry point.
It links the parts: `orch-plan`, `orch-run`, `crew`, `ship-gate`, `pull-request`.
Read it first, then the step's own skill.

## Roles

- **Developer (human):** approves the plan (Gate 1), authorizes shipping (Gate 2), reviews and merges on GitHub.
- **Reviewer (human):** approves the pull request and CI (Gate 3). Can be the developer.
- **Captain (agent):** plans, dispatches, verifies, prepares the ship summary. Does not write feature code.
- **Worker (agent):** one per milestone. Edits, tests and commits on its own branch. Never pushes or merges.

## Rules that never change

- Never edit or commit on `main`, `master`, `dev`, `develop`, `staging` or `trunk`.
- One feature branch per task.
- Agents never merge, locally or on GitHub. Nothing merges into `main` locally.
- Every change ships through a pull request that a human approves.
- No yolo, skip-permission or auto-merge flags.
- Never commit `.env` files or real secrets.
- Push, PR creation, deploy and delete need the developer's explicit confirmation at that moment.

## Artifacts

| Artifact | Where | Made at | Purpose |
|---|---|---|---|
| `docs/PLAN.md` | Repo, task branch | Step 1 | The plan. Gate 1 reviews only this. |
| Milestone branch | Name in the plan | Step 2 | One worker's commits |
| Worktree | `git wt new` | Step 2 | Isolated checkout per worker |
| Run log | `~/.local/state/orch/<repo>/<run-id>/` | Step 2 | Resume state, kept outside the repo |
| Draft PR | GitHub | Step 6 | Review surface for Gate 3 |

## `docs/PLAN.md` format

```markdown
# Plan: <task title>

Status: draft
Branch: <task branch>
Base: <commit the work starts from>
Scope: <one line>

## Milestones

### <id>
- What: <result that must be true, and how we will know>
- Why: <what it is for>
- Needs: <ids that must be done first, or none>
- Tier: fast | standard | deep (reason)
- Branch: <task>/<id>
- Files: <paths the worker may edit>
- Verify: <exact command>

## Parallel safety
- <which milestones run together, and that they share no files>

## Open questions
- <or "none">

## Approval
Status: approved, <YYYY-MM-DD>, by <developer>
```

The `Approval` line is the only thing that unlocks dispatch.
Milestones say what and why. Workers decide how.

## Steps

### 0. Intake (captain)
1. Read the repo's `AGENTS.md` or `CLAUDE.md`, then its README for test, lint and typecheck commands.
2. Run `git status` and `git branch --show-current`.
3. On a protected branch, create a feature branch. On another task's branch, ask the developer first.
4. State the scope in one line.

### 1. Plan (captain): `orch-plan`
1. Write `docs/PLAN.md` on the task branch with `Status: draft`.
2. Commit it as `docs: add plan for <task>`. Do not push.
3. Show the developer the path, the milestones and the open questions.
4. Stop.

### GATE 1: developer approves the plan
- The developer approves in a reply such as "approved" or "go".
- The captain sets `Approval` to `Status: approved, <date>, by <developer>` and commits it as `docs: approve plan for <task>`.
- A change to the plan sends it back to `draft`, and the approval is asked again.
- An approval for an older version of the plan does not count.

### 2. Dispatch (captain): `orch-run`
- Runs only when the committed `docs/PLAN.md` has `Status: approved`. A chat message alone does not count.
- Creates the run log outside the repo and copies the plan into it.
- Starts at most 3 ready milestones, each in its own worktree and terminal.

### 3. Develop (workers): `crew` or `orch-run` brief
- Works only inside its allowed files. Commits on its branch. Never pushes.
- Runs the milestone's `verify` command and reports the output.

### 4. Verify (captain)
- Re-runs each `verify` command in its worktree. Reviews each diff against the plan.
- Integrates milestone branches into the task branch, in plan order.
- Runs the full lint, typecheck and test commands on the task branch, then `verify-task`.

### 5. Ship prep (captain)
- Confirms the task branch is not protected and `git status` is clean.
- Drafts the PR with the `pull-request` template, including a `Plan:` line.
- Shows the developer: branch, commits, verify output, PR text, risks, anything not verified.

### GATE 2: developer authorizes shipping
- The developer replies with explicit authorization such as "ship it". A question about the PR does not count.
- Authorization covers only the branch and text shown. A new commit needs a new authorization.

### 6. Publish (captain, after Gate 2): `ship-gate`
- Preferred: `gate run --ship`, which validates in a disposable worktree and opens a draft PR.
- Otherwise: `git push -u origin <task-branch>`, then `gh pr create --draft`.
- Headless runs fail closed on any unresolved `ask_user` finding.
- Give the developer the PR link.

### 7. Review (human, with agent support)
- The reviewer comments or approves on GitHub.
- The agent may fix comments and CI failures on the same branch. Each fix is checked, then pushed only after the developer confirms, and reported.
- `ship-local` and `steward` follow the same rule: propose fixes, then wait for the developer before any push.

### GATE 3: human approval and merge
- A human approves the PR and CI is green.
- A human merges on GitHub. The agent does not merge and does not enable auto-merge.

### 8. Cleanup (captain, after the human merge)
1. Confirm the merge on GitHub, or `git branch --merged main`.
2. `git branch -d <task-branch>` and `git push origin --delete <task-branch>`.
3. Remove milestone branches and worktrees after confirming each is merged.
4. `git fetch --prune`. Mark the run log `closed`.

Never delete a branch that is unmerged or has an open PR.

## Gate summary

| Gate | Decides | Approves | Blocks |
|---|---|---|---|
| 1 | Developer | `docs/PLAN.md` with `Status: approved` | Dispatch |
| 2 | Developer | Push and draft PR | Push, PR creation |
| 3 | Human reviewer | PR diff and CI | Merge (done by a human) |

## Decision table

| Situation | Action |
|---|---|
| Small single change | `quick` mode, one milestone; still Gates 1, 2, 3 |
| Larger change | `full` mode, several milestones, reviewer per milestone |
| Two milestones need the same file | Add `Needs` or merge them |
| Verify fails once | Worker fixes it |
| Verify fails twice | Report to the developer with the output |
| Worker edits outside its files | Stop the worker, report |
| Merge conflict between milestones | Abort, mark `held`, ask the developer |
| Plan changed after approval | Back to `draft`, ask Gate 1 again |
| New commit after Gate 2 | New authorization |
| Protected branch | Stop, create a feature branch |
| Agentic files missing | Flag it; `repo-agentic-setup` creates them on a feature branch |

## Never
- Push, merge or force-push a protected branch.
- Dispatch without `Status: approved` in the committed plan.
- Open a PR or push without Gate 2.
- Approve a permission prompt on a worker's behalf.
