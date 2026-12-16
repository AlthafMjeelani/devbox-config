# Multi-agent flow: captain and visible workers

Use this when a task is large enough to split, or when two or more independent changes should be built in parallel.
For a single small change, ask your agent to do it directly (SOLO mode).

## How it works

- **You talk to the captain.** It is your interactive Codex or Claude Code session, running inside a Herdr pane.
- **The captain plans, routes and verifies.** It writes the plan, chooses the mode, and checks every result.
- **Workers are visible.** Each delegated agent is an interactive session in its own Herdr terminal (`hc`). You can watch and interrupt any of them.
- **Workers never push and never start other workers.**
- **Writers get their own linked worktree and branch.** They commit there with a Conventional Commit message.
- **You approve and ship.** `gate ship` publishes a branch only after you say so.

## Modes

| Mode     | When                                                       | Who does what                                              |
|----------|------------------------------------------------------------|------------------------------------------------------------|
| SOLO     | Small, low-risk work                                       | Captain plans, implements, tests and self-reviews          |
| ASSISTED | High-risk work, or any work that needs a second look        | Captain implements; a fresh visible reviewer checks it     |
| MULTI    | Two or more independent units that touch disjoint files    | Captain dispatches one visible worker per unit and integrates |

`agent-route "<task>" --files N --independent K` prints the mode, risk, tier, effort and reasons.
Risk comes from high-signal terms only, so simple wording never lowers it.
A SOLO request on high-risk work is escalated to ASSISTED, and the output says so.

## What you need

- `hc` (Herdr core), `claude`, `codex` and, if used, `agy` on your PATH.
- `git`, `jq`, `gh` (for shipping).
- `agents/orchestration-policy.json` valid (`orch-policy validate`).
- Model slots set for the providers you allow (`agent-model --check`). Unset models are refused for managed launches.
- Run the read-only check at any time: `make agent-doctor`.

## Example: two features at once

Goal: add a dark mode toggle and fix the login redirect bug, in the same repo.

1. **Start the captain** in a Herdr pane inside the repo.

   ```bash
   cd ~/code/my-app
   claude        # or: codex
   ```

2. **Ask for the work and say the units are independent.**

   ```text
   Build these two in parallel as separate visible workers:
   1. Add a dark mode toggle in settings (files: src/settings, src/theme).
   2. Fix the login redirect bug (files: src/auth).
   They don't share files. Run the tests for each.
   ```

3. **The captain plans and waits for your approval.** The plan lists the units, their files, the checks, the mode and the provider. Your approval covers those bounded workers. A change of scope needs a new approval.

4. **The captain claims a run and launches each worker.**

   ```bash
   herdr-worker start-run --run dark-login
   herdr-worker launch --run dark-login --name dark-mode --role worker --engine claude \
     --tier standard --effort low --cwd ~/code/my-app-dark --brief /abs/BRIEF-dark.md
   ```

   Run with `--dry-run` first to see the exact `hc` command and model.
   Each launch appears in Herdr, where you can watch it.

5. **Watch.** `hc ls` lists the terminals, `hc read dark-mode` shows its screen, and `herdr-worker status --run dark-login` lists the run's terminals.

6. **Review each result on its own.** The captain reads the diff and runs the tests.

   ```bash
   git diff main...<branch>
   ```

7. **Record the checks, then a review if the work is high risk.**

   ```bash
   gate check --risk high
   gate review security-reviewer pass "no secrets; auth unchanged"
   ```

8. **Ship each branch separately, when you say go.**

   ```bash
   gate ship        # publishes the branch and opens a draft PR only if the evidence still matches
   ```

   Nothing is pushed to `main` directly, and you merge the PR yourself.

9. **Clean up.** `herdr-worker release --name dark-mode` frees the slot once the result is accepted. Close finished terminals only when you are done inspecting them.

## Integrated delivery (one feature, several workers)

When several workers build one feature, the captain integrates their approved branches locally, reruns the checks on the integrated commit, and prepares one PR.
Independent tasks keep separate PRs.
The captain does not push or merge.

## Budgets

Usage comes from a file you pass with `--usage-file` (or `DEVBOX_USAGE_FILE`).
Optional workers stop below 30% remaining. Only verification runs below 15%.
Unknown or stale usage refuses optional workers. Each provider is judged only on its own record.

## Limits

- At most 2 delegated agents at once (`max_delegated_active`), counted across all runs.
- No nested delegation. Workers cannot start workers.
- Plan approval is always required.
- Crewmate and worker branches are never pushed by the worker. Only `gate ship`, run by you, publishes.
- Direct and force pushes to `main`, `master`, `dev`, `develop`, `staging` and `trunk` are blocked.

## Milestone plans

For work with dependencies, record the milestones in a plan file (for example `docs/PLAN.md` or `plan.json`).
Each milestone names its files, checks, mode and provider.
Two milestones may share files only if one depends on the other.

## Legacy Crew

`crew` and `crew-run` still work for existing repositories and unrelated tasks until the migration is complete.
The Herdr-native flow above does not use them.

### `crew run` autopilot

For work with dependencies, write the milestones in a `plan.json`:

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

`run`, `milestones`, and each milestone's `id`, `brief`, `tier`, `why`, `branch`, `files` and `verify` are required.
`concurrency` defaults to 3, `needs` to none, `engine` to `opencode` and `hold` to false.
`engine` is one of `opencode`, `claude`, `codex`, `kimi`, `amp`, `commandcode` or `antigravity`.
`files` are paths inside the repository; a glob counts as everything under the part before its first wildcard.
Two milestones may share files only if one depends on the other, directly or through others.

```bash
crew run check plan.json      # every problem at once, or the dispatch order
crew run start plan.json      # dispatch with a detached autopilot; run it again to resume
crew run status plan.json     # waiting, ready, running, held, blocked, failed or done
crew wait                     # block until something needs you (--timeout SECONDS)
crew events                   # print unread events without waiting
```

#### What the autopilot does

It is a plain script that uses no model tokens.
`start` records the current commit, copies the plan and launches it detached: with `hc run --bg --outlive-parent` inside an `hc` terminal, otherwise in a tmux session.

- Ready milestones start in plan order, at most `concurrency` at once.
- A milestone without `needs` starts from the commit recorded by `start`.
- With one parent it starts from the parent's branch.
- With several parents it starts from the first and merges the others in its own worktree.
- A finished crewmate with at least one commit is checked with `verify`, run by `bash -c` in its worktree.
  The limit is 30 minutes (`CREW_VERIFY_TIMEOUT`, in seconds), and a commit is never verified twice.
- It never pushes, ships or merges into a protected branch.

A branch that already exists without a crewmate fails its milestone.
A crewmate that already exists on a milestone's branch is taken as that milestone's work.

#### When it needs you

Events are `blocked`, `failed`, `held` (with the reason) and `finished`.
Dependents of such a milestone wait, and independent milestones continue.
`finished` means that everything is done, or that nothing can progress without you.
The autopilot exits only when everything is done.

```bash
crew run release <run> <id>           # lift a plan `hold`, or continue after resolving a merge conflict
crew run retry <run> <id> "<note>"    # resume a blocked or failed milestone with an optional note
crew run stop <run>                   # stop the autopilot; crewmates keep running
```

For a merge conflict, run `git merge <parent>` in the worktree named by the event, resolve, commit, then `release`.
A failed verification is judged per commit, so a retry has to produce a new commit to be verified again.

To change a plan after `start`, give it a new `run` id and new branches.
A run is kept in crew's per-repo state directory under `.runs/<run>/`, never in the worktree:
the plan, state, events, `autopilot.log`, and the `verify/` and `dispatch/` output.
The autopilot can be killed at any point and started again.
`crew run autopilot <run>` runs it in the foreground.

## When not to use it

- A single change: do it directly in SOLO mode.
- Read-only exploration, review or research: a native subagent in your own session is fine.
- Tasks that need the same files: do them in order.
