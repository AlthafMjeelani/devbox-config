import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const bin = join(repo, "scripts/.local/bin");
const crew = join(bin, "crew");
const root = mkdtempSync(join(tmpdir(), "crew-"));
const fakes = join(root, "bin");
const home = join(root, "home");
for (const dir of [fakes, home]) mkdirSync(dir);

function executable(name: string, body: string) {
  writeFileSync(join(fakes, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(fakes, name), 0o755);
}

// The fake engine gets the prompt as its last argument, like the real headless CLIs.
// Markers in the task pick its behaviour.
executable(
  "codex",
  `prompt="\${@: -1}"
[[ "$prompt" != *do-echo* ]] || printf 'user\\n%s\\n' "$prompt"
[[ "$prompt" != *do-block* ]] || printf '**BLOCKED:** the API token is missing\\n'
[[ "$prompt" != *do-mention* ]] || printf '[Bash] grep BLOCKED: crew\\nThe script greps for BLOCKED: lines.\\n'
[[ "$prompt" != *do-fail* ]] || exit 3
echo finished`,
);
executable("herdr", `printf '{"result":{"workspace":{"agent_status":"%s"}}}\\n' "$FAKE_AGENT_STATUS"`);

// A private tmux server: never the user's sessions, and no login profile that could
// put a real engine ahead of the fake one on PATH. The delayed shell makes input arrive
// before line editing starts, which is what cut off long commands in real use.
writeFileSync(join(home, ".tmux.conf"), 'set -g default-command "sleep 1; exec bash --norc --noprofile"\n');

const env: Record<string, string> = {
  ...(process.env as Record<string, string>),
  PATH: `${fakes}:${bin}:${process.env.PATH}`,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(root, "state"),
  TMUX_TMPDIR: root,
  SHELL: "/bin/bash",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  CREW_BACKEND: "tmux",
  CREW_MANAGED: "0",
};
for (const key of ["TMUX", "TMUX_PANE", "HERDR_ENV", "HERDR_PANE_ID", "REX_SESSION"]) delete env[key];

const hasTmux = Bun.which("tmux") !== null;

afterAll(() => {
  if (hasTmux) Bun.spawnSync(["tmux", "kill-server"], { env });
  rmSync(root, { recursive: true, force: true });
});

function run(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const result = Bun.spawnSync(args, { cwd, env: { ...env, ...extra } });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

function checkout() {
  const dir = mkdtempSync(join(root, "repo-"));
  const init = "git init -q -b task/1 && git -c user.name=test -c user.email=test@example.invalid commit -qm init --allow-empty";
  expect(run(dir, ["bash", "-c", init]).code).toBe(0);
  return dir;
}

function stateDir(dir: string, branch: string) {
  return run(dir, ["bash", "-c", 'source "$1"; state_dir_for "$2"', "test", crew, branch]).out;
}

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim() : "");

// Dispatch a tasked crewmate and wait for the engine to exit.
async function finish(task: string) {
  const dir = checkout();
  const branch = "agent/1-work";
  const created = run(dir, [crew, "new", "-b", branch, "--codex", task]);
  expect(created.err).not.toContain("crew:");
  expect(created.code).toBe(0);
  const state = stateDir(dir, branch);
  for (let i = 0; i < 80 && !read(join(state, "status")).startsWith("done:"); i++) await Bun.sleep(100);
  return {
    dir,
    branch,
    state,
    exit: read(join(state, "status")),
    status: () => run(dir, [crew, "status", branch]).out.trim().split("\n").at(-1)!.split(/\s+/),
    watch: () => run(dir, [crew, "watch", "-1"]).out,
  };
}

// STATUS is the fifth column; the model column is empty when no model resolves.
function column(fields: string[]) {
  return fields.find((field) => /^(done:|blocked|running|exited|stopped|interactive)/.test(field));
}

describe.skipIf(!hasTmux)("crew on tmux", () => {
  test("starts a tasked crewmate whose command is longer than a terminal input line", async () => {
    const worker = await finish(`long task ${"detail ".repeat(600)}`);
    expect(worker.exit).toBe("done:0");
    expect(read(join(worker.state, "log"))).toContain("finished");
  }, 30_000);

  test("does not report blocked when the engine only echoes its prompt", async () => {
    const worker = await finish("do-echo the task\nBLOCKED: is the word to print when stuck");
    expect(worker.exit).toBe("done:0");
    expect(column(worker.status())).toBe("done:0");
    expect(worker.watch()).toContain("ready for review");
    expect(worker.watch()).not.toContain("BLOCKED");
  }, 30_000);

  test("does not report blocked when output only mentions the marker", async () => {
    const worker = await finish("do-mention the marker");
    expect(column(worker.status())).toBe("done:0");
    expect(worker.watch()).toContain("ready for review");
  }, 30_000);

  test("status and watch both report a worker that blocks and exits 0", async () => {
    const worker = await finish("do-echo do-block");
    expect(worker.exit).toBe("done:0");
    expect(column(worker.status())).toBe("blocked");
    expect(worker.watch()).toContain("BLOCKED - the API token is missing");
    expect(worker.watch()).not.toContain("ready for review");

    expect(run(worker.dir, [crew, "stop", worker.branch]).code).toBe(0);
    expect(column(worker.status())).toBe("stopped");
    expect(worker.watch()).not.toContain("BLOCKED");
  }, 30_000);

  test("a resumed crewmate is not judged by the previous run's report", async () => {
    const worker = await finish("do-block");
    expect(run(worker.dir, [crew, "stop", worker.branch]).code).toBe(0);
    expect(run(worker.dir, [crew, "new", "-b", worker.branch, "--resume", "--codex", "carry on"]).code).toBe(0);
    expect(column(worker.status())).not.toBe("blocked");
  }, 30_000);

  test("a failed engine without a report is an error, not blocked", async () => {
    const worker = await finish("do-echo do-fail");
    expect(column(worker.status())).toBe("done:3");
    expect(worker.watch()).toContain("finished with errors");
  }, 30_000);
});

describe("crew status and watch on herdr", () => {
  function crewmate(status: string) {
    const dir = checkout();
    const state = stateDir(dir, "agent/1-work");
    mkdirSync(state, { recursive: true });
    const files = { branch: "agent/1-work", backend: "herdr", workspace_id: "w1", engine: "codex", task: "work", status };
    for (const [name, value] of Object.entries(files)) writeFileSync(join(state, name), `${value}\n`);
    return (agent: string) => ({
      status: column(run(dir, [crew, "status", "agent/1-work"], { FAKE_AGENT_STATUS: agent }).out.trim().split("\n").at(-1)!.split(/\s+/)),
      watch: run(dir, [crew, "watch", "-1"], { FAKE_AGENT_STATUS: agent }).out,
    });
  }

  test("a finished failure that herdr labels blocked is an error in both", () => {
    const seen = crewmate("done:1")("blocked");
    expect(seen.status).not.toContain("blocked");
    expect(seen.watch).toContain("finished with errors");
  });

  test("a live agent that herdr sees as blocked is blocked in both", () => {
    for (const state of ["running", "interactive"]) {
      const seen = crewmate(state)("blocked");
      expect(seen.status).toBe("blocked");
      expect(seen.watch).toContain("BLOCKED");
    }
  });
});

describe("crew new documentation", () => {
  test("requires a branch", () => {
    const result = run(checkout(), [crew, "new", "add a feature"]);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("-b <branch>");
  });

  test("never documents dispatch without a branch", () => {
    const files = [
      "scripts/.local/bin/crew",
      "agents/skills/crew/SKILL.md",
      "agents/skills/model-routing/SKILL.md",
      "docs/MULTI-AGENT-FLOW.md",
      "README.md",
    ];
    for (const file of files) {
      const text = readFileSync(join(repo, file), "utf8");
      // Each call is checked on its own: one line can show several.
      const calls = [...text.matchAll(/crew new\b(?:(?!crew new)[^`\n])*/g)].map(([call]) => call);
      const missing = calls.filter((call) => /["<]/.test(call) && !/ (-b|--branch)[ >]/.test(call));
      expect({ file, missing }).toEqual({ file, missing: [] });
      expect(text).not.toMatch(/AI-named|names each branch|force a branch name/i);
    }
  });
});
