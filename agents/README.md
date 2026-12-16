# Agents Dotfiles Package

> 📖 See [`docs/WORKFLOW.md`](../docs/WORKFLOW.md) for the full agentic workflow (playbooks +
> command/skill/config reference).

GNU Stow package for the **shared, cross-agent layer**: the global instruction file
**and** the skills/subagent definitions, symlinked into every AI agent's config so Claude Code,
Codex, OpenCode, Kimi Code, Amp, CommandCode, and Google Antigravity all read the same instructions and portable `SKILL.md` set.

Amp-specific settings, checks, plugins, and routing guidance live in the separate `amp/` Stow package.
Its workflow plugin reports Amp lifecycle state to Herdr and asks before risky shell commands in interactive sessions.
Unattended Crew and Gate runs require that plugin and fail closed when it is not installed.

## Shared instructions

One canonical file - `agents/AGENTS.md` - symlinked into each host:

```text
agents/AGENTS.md                       <- the real file
  ~/AGENTS.md                          (stowed real file)
  ~/.claude/CLAUDE.md   -> ~/AGENTS.md (Claude Code)
  ~/.codex/AGENTS.md    -> ~/AGENTS.md (Codex)
  ~/.config/opencode/AGENTS.md -> ~/AGENTS.md (OpenCode)
  ~/.kimi-code/AGENTS.md -> ~/AGENTS.md (Kimi Code)
  ~/.commandcode/AGENTS.md -> ~/AGENTS.md (CommandCode)
  ~/.gemini/antigravity-cli/AGENTS.md -> ~/AGENTS.md (Google Antigravity)
  ~/.pi/agent/AGENTS.md -> ~/AGENTS.md (Pi)
  Amp reads ~/AGENTS.md directly
```

Pi (https://pi.dev) reads the shared skills from `~/.agents/skills`, so it needs no skills link.
`setup.sh` installs it, and the `pi` launcher in `scripts/.local/bin` runs it with Node >= 22.19 even when the default Node is older.
Sign in once with `/login` inside Pi.
Pi has no permission prompts or sandbox: it runs shell commands and file edits without asking.
Its `settings.json` and `auth.json` stay machine-local and untracked.
`herdr-worker launch --engine pi` runs Pi as a visible worker (see the `agent-orchestration` skill).
The `usage-status` extension shows 5h and 7d quota from `ai-usage` in Pi's footer for Codex and Claude models.
On Codex models it also records Pi's remaining quota in `~/.local/state/devbox/usage.json` and sets `DEVBOX_USAGE_FILE`, so `herdr-worker` can budget Pi workers.

### Chosen models

`/pick` in Pi (or `model-picks` in a shell) keeps your chosen models and a default per provider in `~/.config/agents/model-picks.json`; see `agents/model-picks.example.json`.
It limits Pi's `Ctrl+P` cycle and the default `/model` list (`Tab` shows all) from the next Pi start and sets the `standard` model of `claude`, `codex`, `antigravity` and `pi` workers.
In `/pick`, `/` searches and `Enter` switches to the highlighted model at once; `/provider <name>` switches to a provider's default.
Saving from `/scoped-models` replaces the list until the next `model-picks apply`.
After signing in to a new provider, run `model-picks apply` so it is not left out of the cycle.

## Shared Skills

Skills use the portable format all seven tools support (`SKILL.md` = `name` + `description` +
markdown). The canonical set lives at `agents/skills/`.
Every tool gets a symlink to it, so there is one copy and no per-tool duplicates. The folder sits at `agents/skills/` (not inside any tool's folder) and is excluded from Stow by `.stow-local-ignore`; each tool's own `skills` entry in this package is a relative symlink to it. Codex gets per-skill directory links under its shared user directory, and Amp discovers the Claude path:

```text
agents/skills/                          <- canonical SKILL.md set (real files, the only copy)
  ~/.claude/skills                      -> agents/skills  (Claude Code)
  ~/.config/opencode/skills             -> agents/skills  (OpenCode)
  ~/.kimi-code/skills                   -> agents/skills  (Kimi Code)
  ~/.commandcode/skills                 -> agents/skills  (CommandCode)
  ~/.gemini/antigravity-cli/skills      -> agents/skills  (Google Antigravity)
  ~/.agents/skills/<name>               -> agents/skills/<name>  (Codex - alongside third-party skills)
  Amp discovers ~/.claude/skills
```

New command-backed skills: `autoplan`, `research`, `critique` and `explain`.
These replace tool-specific command trees for Claude/Codex.
OpenCode keeps thin slash-command wrappers where model routing is useful.

> Note: OpenCode also discovers `~/.claude/skills`, which now resolves to the same set. If
> its skill picker shows duplicates, drop one discovery path - but skills key by name, so
> it usually dedupes.

## Professional Document and Design Pack

The shared set includes `professional-artifact-design` plus focused companions for storytelling, data visualisation, diagrams, technical documentation, screenshot walkthroughs, interactive prototypes, artifact review, business presentations and educational content.
Use the master skill with the host's installed PPTX, PDF, DOCX, XLSX or frontend skill; it adds content/design standards rather than replacing a format engine.
The master includes reusable theme tokens and format-specific references.
Sample figures must be labelled, real capabilities must be grounded in evidence, and final exports must be rendered and reviewed.

These skills live under the same canonical directory and reach all seven agents through the existing shared links.
After adding or pulling them, run `make agents-sync && make restow-agents`.
Start a new session or refresh skills in each host to discover additions.
The upstream design and document foundations are now vendored into the shared pack.
See [Design skill sources and setup](../docs/DESIGN-SKILLS.md) for the inventory, pinned sources, runtime requirements and update procedure.
`premium-artifact-design-director` routes requests to the existing standards and relevant format skills.

The shared set also includes `proposal-writing` and `prototyping-proposals` for commercially scoped proposals and client demonstration material.
Keep the proposal builder, Word template and logo assets together with the skill; its DOCX workflow depends on the complete package.

## Generated Subagents

OpenCode remains the canonical source for role prompts:

```text
opencode/.config/opencode/agents/*.md      <- canonical prompts and descriptions
agents/models.json                         <- role -> model and reasoning-effort map
agents/.claude/agents/*.md                 <- generated Claude Code subagents
agents/.codex/agents/*.toml                <- generated Codex subagents
```

Kimi Code does not currently document an equivalent format for independently model-pinned custom
role agents.
It uses the shared skills and the native `coder`, `explore`, and `plan` subagents instead;
workflows that require explicit K2.7 or K3 routing launch that model through `crew` or `gate`.

Run `make agents-sync` after editing an OpenCode agent, `agents/models.json`, or the canonical skill set.
Run `agents-sync --check` in verification to fail if generated files are stale.
The sync also creates one directory symlink per shared user skill under `~/.agents/skills/` because Codex follows symlinked skill folders but not Stow's per-file links.
It excludes `.system`, which Codex supplies separately as bundled skills.

Read-only roles (`reviewer`, `security-reviewer`, `critic`, `architect`, `refactor-planner`, `researcher`) get Claude `Read, Grep, Glob, Bash` tools and Codex `sandbox_mode = "read-only"`.
Edit-capable roles (`debugger`, `tester`, `docs-writer`, `pr-writer`) also get Claude `Edit, Write` and Codex `sandbox_mode = "workspace-write"`.

`agents/models.json` is listed in `.stow-local-ignore`, so it stays repo-local and never stows into `$HOME`.

## Claude Code Config

This package owns `~/.claude/settings.json`.
It merges the live settings with permission parity and the statusline command:

- allow `git status`, `git diff`, `git log`, and common test runners without prompting
- allow pushes to `dev` and `staging`; deny pushes to `main`, `master`, `develop` and `trunk` (other pushes prompt)
- run `~/.local/bin/claude-statusline` for the status line

Write-through the symlink is desired dotfiles behavior: Claude `/config` edits should land in this repo and show in `git diff`.
If Claude Code ever writes via atomic rename, it may replace the symlink with a real file.
After a `/config` change, check `test -L ~/.claude/settings.json`.
If it is no longer a symlink, diff the real file, merge wanted changes into `agents/.claude/settings.json`, remove the real file, and run `make restow-agents`.

## Codex Config

Do not symlink `~/.codex/config.toml`.
It contains machine-local churn such as project trust levels and NUX state.
The `codex/` directory is ignored, so it is never a Stow package.

`agents/codex-config.toml.example` is the portable baseline and is ignored by this package's `.stow-local-ignore`.
On each machine, create the real `~/.codex/config.toml` from it if no configuration exists:

```bash
mkdir -p "$HOME/.codex"
[ -e "$HOME/.codex/config.toml" ] || \
  cp agents/codex-config.toml.example "$HOME/.codex/config.toml"
```

If the file already exists, merge the template's settings manually instead of overwriting it.
Do not copy `[projects."..."]` `trust_level` entries, TUI NUX state, credentials, or absolute machine-specific command paths.
Codex recreates trust entries when you explicitly trust each project.

The package includes `agents/.codex/rules/default.rules` using Codex `prefix_rule()` syntax.
It allows git status/diff/log and common test runners, allows pushes to `dev`/`staging`, forbids pushes to `main`/`master`/`develop`/`trunk`, and leaves everything else to the approval policy.
Codex discovers user skills from `~/.agents/skills`.
Keep that path as a real directory so `agents-sync` can link the shared skills alongside third-party skills without replacing them.
The legacy `~/.codex/skills` path is not managed by this package.

## Install / update

Stow refuses to overwrite real files/dirs, so clear conflicting paths first:

```bash
# 1. Back up an existing real global CLAUDE.md (e.g. from another tool)
[ -e "$HOME/.claude/CLAUDE.md" ] && [ ! -L "$HOME/.claude/CLAUDE.md" ] && \
  mv "$HOME/.claude/CLAUDE.md" "$HOME/.claude/CLAUDE.md.bak"

# 2. Claude can use the shared skills symlink. Keep Codex's user skills as a
# real directory so Stow links shared skills alongside third-party skills.
rmdir "$HOME/.claude/skills" 2>/dev/null || true
mkdir -p "$HOME/.agents/skills"

# 3. Back up a real Claude settings file before stowing this package
[ -e "$HOME/.claude/settings.json" ] && [ ! -L "$HOME/.claude/settings.json" ] && \
  mv "$HOME/.claude/settings.json" "$HOME/.claude/settings.json.pre-stow.bak"

# New machine: install the active package set.
make agents-sync && make stow

# Existing machine after pulling changes: refresh the active package set.
make agents-sync && make restow
```

`make stow` creates missing links.
`make restow` refreshes links that are already managed by the selected packages and creates newly added links.
Both use the same default package set: `agents`, `alacritty`, `git`, `herdr`, `kitty`, `niri`, `noctalia`, `nvim`, `opencode`, `scripts`, `tmux`, `zprofile`, `zsh`, and `zshenv`.
Use `make restow-agents`, `make restow-opencode`, or `make restow-scripts` only when updating that package alone.

Codex provides its bundled system skills separately from user-authored skills.
`agents-sync` excludes the canonical set's `.system` directory from `~/.agents/skills`, avoiding duplicate built-ins while continuing to share user skills.
On an older setup, `agents-sync` removes only the legacy links managed by this repository under `~/.codex/skills` and preserves Codex's `.system` directory.

`~/AGENTS.md` and `~/.codex/AGENTS.md` do not usually exist yet, so they stow cleanly.

## Verify

```bash
make verify-agent-workflow
readlink -f ~/.claude/CLAUDE.md ~/.codex/AGENTS.md ~/.config/opencode/AGENTS.md ~/.kimi-code/AGENTS.md ~/.pi/agent/AGENTS.md   # -> agents/AGENTS.md
readlink -f ~/.claude/skills ~/.kimi-code/skills                                                        # -> the shared skills dir
readlink -f ~/.agents/skills/code-review/SKILL.md                                                       # -> the canonical shared skill
readlink -f ~/.claude/settings.json ~/.claude/agents/reviewer.md ~/.codex/agents/reviewer.toml
agents-sync --check
ls ~/.claude/skills ~/.config/opencode/skills | sort -u | head                     # same skill set
```

## Notes

- The OpenCode `opencode/` package owns `~/.config/opencode/opencode.json`, `tui.json`,
  `agents/`, `commands/`, `themes/`. This package owns `~/.config/opencode/AGENTS.md` and
  `~/.config/opencode/skills` (a symlink to `agents/skills`), so there is no stow conflict.
- The `amp/` package owns `~/.config/amp/settings.json`, Amp-specific guidance, checks, and plugins.
- Keep `AGENTS.md` short - it loads into every agent's context on every session.
