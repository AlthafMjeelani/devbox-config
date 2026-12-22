---
name: model-routing
description: Choose the right model and reasoning effort per task for Claude, Codex and Antigravity (agy) to keep quality high and token cost low. Use when picking a model, setting up subagents, running agent-route, or when usage limits matter.
---

# Model routing

Use the strongest model where mistakes are expensive, and the cheapest one that does the job everywhere else.
Reasoning effort is a second dial: raise it for hard thinking, lower it for mechanical work.
This skill covers three engines: Claude, Codex and Antigravity (`agy`).
The full how-to is `docs/agent-routing.md`.

## Task to tier

| Task | Tier | Effort |
|---|---|---|
| Architecture, security review, hard or unclear bugs, risky refactors | deep | high |
| Normal features, fixes, tests, code review | standard | medium |
| Docs, renames, formatting, search, summaries, commit messages | fast | low |

The efforts above are the ceiling for each tier, not the starting point.
`agent-route` picks the tier and effort. Its default is low effort. It raises the effort only for risk or size signals.

## Model names

No model names live in the repo. Setting them is optional: an empty name means the CLI's own default model.

- Resolution order: env `AGENT_MODEL_<ENGINE>_<TIER>`, then `~/.config/agents/tiers.json` (local; create with `agent-model --init`), then the alias template `agents/tiers.example.json`.
- Check gaps with `agent-model --check`.
- Claude's tiers are aliases: `fast` = haiku, `standard` = sonnet, `deep` = opus. Aliases track the newest release.
- Codex and Antigravity have no aliases in the template. Set their names in `~/.config/agents/tiers.json` when you want them pinned.
- Role-to-tier mapping lives in `agents/models.json`. Change it there, then run `agents-sync`.

## Rules

1. Use the newest model in the tier. For Codex and Antigravity, update `~/.config/agents/tiers.json` when a newer model ships.
2. Plan and review with the deep tier. Implement with standard or fast. Do not run deep for everything.
3. Pick the model at the start of a session and keep it. Switching mid-session breaks prompt caching.
4. Escalate one tier only after a real failure, such as tests still red after one honest attempt. Do not escalate by habit.
5. Use a different engine for second-opinion reviews.
6. Check headroom first with `ai-usage`. Spend from the engine with the most quota left.

## Per engine

| Engine | Switch in a session | Tier flag | Effort flag |
|---|---|---|---|
| Claude Code | `/model` | `--model <name>` | `--effort low\|medium\|high` |
| Codex | `/model` | `-m <name>` | `-c model_reasoning_effort=<level>` |
| Antigravity (`agy`) | not documented here; pass flags at start | `--model <name>` | `--effort low\|medium\|high` |

Subagents set `model:` in their frontmatter, generated from `models.json`.
Codex profiles in `~/.codex/config.toml` can also be used: `codex -p fast|standard|deep|max`; they start at low effort except `max`, so raise effort when risk calls for it.

## Automatic routing

Before a task, or when splitting work, run:

```sh
agent-route "short task description" --files <expected file count>
```

It prints the tier, the effort, and the launch command for `claude`, `codex` and `agy`.
Use `--engine claude|codex|agy|pi` to print one engine only.
Use `--tier` or `--effort` to print only that value.

Follow the output:

- If it says a higher tier than the current session, switch (`/model`), or hand that subtask to a subagent started with the printed command.
- If it says fast, do not spend the deep model on it.
- If you override it, say so in the plan or report, with the reason.

`crew new -b <branch> --profile auto "task"` applies it per crewmate. It uses both the tier and the effort from `agent-route`.
To tune routing, edit the word lists at the top of `agent-route`.
