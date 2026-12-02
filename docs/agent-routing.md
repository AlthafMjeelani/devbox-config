# Agent routing: which model and effort a task gets

This page explains how `agent-route` picks a tier and an effort for a task, how a tier becomes a model, and how `crew` uses the result.
It covers three engines: Claude (`claude`), Codex (`codex`) and Antigravity (`agy`).

Source files:

- `scripts/.local/bin/agent-route`: the scoring and the launch commands.
- `scripts/.local/bin/agent-model`: resolves model names and efforts from the config.
- `scripts/.local/bin/crew`: runs crewmates, including `--profile auto`.
- `agents/models.json`: role-to-tier mapping for subagents.
- `agents/tiers.example.json`: the alias template. It pins nothing.

## 1. Run it

```sh
agent-route "add login endpoint with JWT auth" --files 4
```

```text
tier: deep   effort: medium   (score 4)
claude    claude --model opus --effort medium
codex     codex -c model_reasoning_effort=medium
agy       agy --effort medium
```

The first line is the decision. The other lines are the launch command per engine.
`agent-route` only prints commands. It never starts an agent or calls a model.

Options:

| Option | Output |
|---|---|
| `--files N` | Adds to the score for the number of files the task will touch |
| `--engine claude\|codex\|agy` | Prints one engine instead of all three |
| `--json` | Prints the decision and the commands as JSON |
| `--tier` | Prints only the tier, for example `deep` |
| `--effort` | Prints only the effort, for example `medium` |

## 2. How the score is made

The score is a sum of keyword and size points. Keyword matching is case-insensitive.

| Signal | Words or rule | Points |
|---|---|---|
| Risk | security, vulnerab, exploit, auth, oauth, permission, encrypt, crypto, secret | +3 |
| Money | payment, billing, checkout, invoice, money, refund | +3 |
| Data | migrate, migration, schema change, data loss, backfill, irreversible | +3 |
| Hard bugs | race condition, deadlock, concurren, memory leak, root cause, flaky, intermittent | +3 |
| Design | architect, redesign, rewrite, re-platform, system design, monorepo | +2 |
| Change | refactor, performance, optimize, scale, distributed | +1 |
| Investigation | plan, investigate, debug, diagnose | +1 |
| Mechanical | typo, rename, comment, format, lint, prettier, readme, changelog, commit message, branch name, docstring, bump version | -2 |
| Light | summarize, list, explain, translate, boilerplate, scaffold | -1 |
| Files | 3 to 5 files / 6 to 14 files / 15 or more | +1 / +2 / +3 |
| Length | task text over 600 characters | +1 |

Each row above adds its points once, if its pattern matches the task text.
The lists are at the top of `scripts/.local/bin/agent-route`. Edit them there to tune the routing.

## 3. Score to tier and effort

| Score | Tier | Effort |
|---|---|---|
| -1 or lower | fast | low |
| 0 to 2 | standard | low |
| 3 to 5 | deep | medium |
| 6 or higher | deep | high |

The default is cheap: low effort, unless the task shows a risk or size signal.

## 4. Tier to model

The tier picks a model name for each engine. The name is never written in the repo.
`agent-model <engine> <tier>` looks it up in this order:

1. The environment variable `AGENT_MODEL_<ENGINE>_<TIER>`, for one run.
2. `~/.config/agents/tiers.json` on this machine. Create it with `agent-model --init`.
3. The alias template `agents/tiers.example.json`.

If no name is found, the launch command leaves out the model flag, and the CLI uses its own default.

| Engine | fast | standard | deep | Where the name comes from |
|---|---|---|---|---|
| Claude | haiku | sonnet | opus | Template aliases, which follow the newest release |
| Codex | empty | empty | empty | Your `tiers.json` |
| Antigravity (`agy`) | empty | empty | empty | Your `tiers.json` |

Check the gaps with `agent-model --check`.
Read a single value with `agent-model claude deep model` (prints `opus`).

## 5. Tier and effort to the command

| Engine | Command `agent-route` prints | How the effort is passed |
|---|---|---|
| Claude | `claude --model <model> --effort <effort>` | `--effort` (values: low, medium, high, xhigh, max) |
| Codex | `codex -m <model> -c model_reasoning_effort=<effort>` | A config key |
| Antigravity | `agy --model <model> --effort <effort>` | `--effort` (values: low, medium, high, xhigh, max) |

When no model is set, the `--model` or `-m` part is left out.

## 6. Where routing is used

| Place | What happens |
|---|---|
| Planning (`dev-flow`, step 1) | The captain runs `agent-route` per milestone and writes the tier in `docs/PLAN.md`. |
| Dispatch (`orch-run`) | The worker starts with the model for that tier. |
| `crew new --profile auto` | `crew` asks `agent-route` for the tier and the effort, and uses both. |
| `crew new --profile fast\|standard\|deep` | `crew` uses that tier. Effort comes from `tiers.json`, as before. |
| Any session | Run `agent-route` before a task, then follow the tier it prints. |

With `--profile auto`, the effort from `agent-route` overrides the effort in `tiers.json`.
Claude and Antigravity get `--effort` from `crew`.
Codex gets `-c model_reasoning_effort` from `crew`.

## 7. Examples (real output)

| Task | Files | Tier | Effort | Why |
|---|---|---|---|---|
| fix typo in README | none | fast | low | "typo" and "readme" are mechanical (-4) |
| add a dark mode toggle to settings | 3 | standard | low | No risk words; +1 for files |
| add login endpoint with JWT auth | 4 | deep | medium | "auth" +3; +1 for files |
| debug race condition in auth refresh | none | deep | high | race condition +3, debug +1, auth +3 |
| refactor payment module and migrate schema | 16 | deep | high | refactor +1, payment +3, migrate +3, files +3 |

## 8. Rules for agents

1. Run `agent-route` before a task. Write the tier in the plan when there is one.
2. Follow the tier it prints. Do not use the deep tier for everything.
3. Escalate one tier only after a real failure, such as tests still failing after an honest attempt.
4. Keep the model for the whole session. Switching mid-session breaks prompt caching.
5. If a task needs a higher tier than the current session has, switch with `/model`, or start a subagent with the printed command.
6. If you override the tier, say why in the plan or the report.
7. Check quota with `ai-usage` before a long run.

## 9. Limits

- The scoring is keyword matching. It can be wrong. "plan" alone adds +1, so a small task with that word is scored higher than it needs to be. When routing looks wrong, fix the word lists, not the output.
- Antigravity and Codex have no model names in the template. Until you set them, the CLI's default model is used.
- `agent-route` returns one effort for the whole task. It does not vary effort between subtasks.
