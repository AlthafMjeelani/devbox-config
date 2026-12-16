# Plan: chosen models and a default per provider

Status: phases 1 and 2 built. Phase 3 is waiting for OpenCode.

## Goal

- Choose which models you use from each provider.
- Set a default model for each provider.
- Add or remove a model with one key.
- Reuse the same choices in Pi, Herdr workers and OpenCode where each tool allows it.

## One local file

`~/.config/agents/model-picks.json`, next to `tiers.json`:

```json
{
  "providers": {
    "openai-codex": { "models": ["<model-a>", "<model-b>"], "default": "<model-a>" },
    "anthropic": { "models": ["<model-c>"], "default": "<model-c>" }
  }
}
```

It stays on your machine, because this repo stores no model names.
A tracked `agents/model-picks.example.json` holds placeholders only.

Rules:
- A provider's default must be one of its chosen models.
- A provider that is not listed is left unrestricted.
- Removing the default makes the first remaining model the default.
- A malformed file is reported and never overwritten.

## Phase 1: the file and Pi

1. **Check first.** Confirm that Pi keeps an `enabledModels` value written to `~/.pi/agent/settings.json` while it is running. Pi writes that file too. If it overwrites the value, stop and revise the plan.
2. `scripts/.local/bin/model-picks`: `list`, `add`, `remove`, `default`, `apply`, `check`.
3. `agents/.pi/agent/extensions/model-picks.ts`:
   - `/pick` lists signed-in models by provider.
   - `Space` adds or removes a model (✓).
   - `d` sets the provider's default (★).
   - `/provider <name>` switches to that provider's default.
4. Apply writes `enabledModels` to Pi's settings, keeping every other key. `Ctrl+P` then cycles only chosen models, from the next Pi start.
5. If you select an unchosen model in `/model`, show a warning. It is not blocked.

## Phase 2: Herdr workers

1. `model-picks apply` sets the `standard` tier in `tiers.json` from the defaults:

| Pi provider | Worker engine |
|---|---|
| `anthropic` | `claude` |
| `openai-codex` | `codex` |

2. `fast` and `deep` are left as you set them.
3. The `pi` engine gets the default of one provider, which you name with `"piProvider"` in the picks file.
4. `agy` uses its own model names, so it is set only if you add an `agy` entry.

## Phase 3: OpenCode

OpenCode is not on your `PATH`, so this waits until it is installed and can be tested.
Your `opencode.json` is tracked in this public repo, so picks must not be written into it.
The first step is to find a local override that OpenCode merges.

## Tests

- Validation: bad default, unknown provider, malformed file.
- Apply twice gives the same result and keeps unrelated keys.
- Pi: run `/pick` in a real session, restart, and confirm the `Ctrl+P` list.
- Herdr: `herdr-worker launch --dry-run` shows the chosen model for each engine.
- `make verify-agent-workflow` and `bun test`.

## Limits

- `/model` in Pi opens on the chosen models; `Tab` shows every signed-in model.
- Changes reach Pi's `Ctrl+P` list at the next start.
- The ★ and ✓ screen exists in Pi only. Herdr has no model picker.
- Claude, Codex and `agy` run directly (outside Herdr workers) keep their own model settings.

## Delivery

A new branch, `feat/model-picks`, based on `feat/pi-usage-bar`.
Phases 1 and 2 go in one pull request. Phase 3 is separate.
