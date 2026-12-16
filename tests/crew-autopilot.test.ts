import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPlan, milestoneStates, type RunRecord } from "../scripts/.local/bin/crew-run";

const bin = resolve(import.meta.dir, "../scripts/.local/bin");
const crew = join(bin, "crew");
const root = mkdtempSync(join(tmpdir(), "crew-auto-"));
const fakes = join(root, "bin");
const home = join(root, "home");
for (const dir of [fakes, home]) mkdirSync(dir);

function executable(name: string, body: string) {
  writeFileSync(join(fakes, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(fakes, name), 0o755);
}

// The fake engine: markers in the brief pick its behaviour. Files shared with the test live
// in the repository's git directory, which every worktree can reach.
executable(
  "codex",
  `prompt="\${@: -1}"
common=$(git rev-parse --path-format=absolute --git-common-dir)
branch=$(git symbolic-ref --short HEAD)
name="\${branch##*-}"
echo "$name" >> "$common/launches"
printf '%s\\n' "$prompt" > "$common/prompt-$name"
if [[ "$prompt" == *do-wait* ]]; then
  # Bounded, so an engine orphaned by an interrupted test run still exits.
  while [ ! -e "$common/go-$name" ] && [ -d "$common" ] && [ "$SECONDS" -lt 90 ]; do sleep 0.1; done
fi
if [[ "$prompt" == *do-block* && "$prompt" != *now-unblocked* ]]; then echo "BLOCKED: need a key"; exit 0; fi
if [[ "$prompt" == *do-fail* && "$prompt" != *now-unblocked* ]]; then exit 3; fi
[[ "$prompt" != *do-nocommit* ]] || exit 0
file="$name.txt"
[[ "$prompt" != *do-shared* ]] || file=shared.txt
echo "$name" >> "$file"
git add "$file" && git commit -qm "feat: $name"
if [[ "$prompt" == *do-halfway* && "$prompt" != *now-unblocked* ]]; then echo "BLOCKED: half done"; fi`,
);
// crew refuses to launch amp without its settings file, so this never runs.
executable("amp", "exit 9");
// Stands in for hc: records its arguments and runs the command detached.
executable(
  "hc",
  `printf '%s\\n' "$*" >> "$FAKE_HC_LOG"
while [ $# -gt 0 ] && [ "$1" != bash ]; do shift; done
nohup "$@" >/dev/null 2>&1 &`,
);

writeFileSync(join(home, ".tmux.conf"), 'set -g default-command "exec bash --norc --noprofile"\n');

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
  CREW_RUN_INTERVAL: "0.2",
  FAKE_HC_LOG: join(root, "hc.log"),
};
// Nothing here may reach the user's tmux, hc, herdr or Rex.
for (const key of Object.keys(env)) if (/^(HC_|HERDR_|REX_|TMUX$|TMUX_PANE$)/.test(key)) delete env[key];

const hasTmux = Bun.which("tmux") !== null;
const repos: string[] = [];
const children: ReturnType<typeof Bun.spawn>[] = [];
// Every test has this hard limit, and every command a shorter one: Bun cannot interrupt
// a test that is stuck inside spawnSync.
const LIMIT = 60_000;
const COMMAND_LIMIT = 20_000;

/** Kill what this file started: its own autopilots, children and private tmux server. */
function cleanup() {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of repos.splice(0)) {
    // A pid is only trusted while it is still an autopilot working inside this test's directory.
    const stateDir = run(dir, [crew, "state-dir"]).out;
    const pidFile = join(stateDir, ".runs/demo/autopilot.pid");
    if (!stateDir.startsWith(root) || !existsSync(pidFile)) continue;
    const pid = Number(readFileSync(pidFile, "utf8"));
    const info = run(dir, ["ps", "-o", "command=", "-p", String(pid)]).out;
    if (!info.includes(`${join(bin, "crew-run")} autopilot demo`)) continue;
    // Killing it also takes a running verification down.
    process.kill(pid, "SIGKILL");
  }
  // TMUX is unset and TMUX_TMPDIR is this test's directory, so this is only the private server.
  if (hasTmux) Bun.spawnSync(["tmux", "kill-server"], { env, timeout: COMMAND_LIMIT });
}
function remove() {
  cleanup();
  rmSync(root, { recursive: true, force: true });
}
afterEach(cleanup, LIMIT);
afterAll(remove, LIMIT);
// An interrupted run skips the hooks above.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => { remove(); process.exit(130); });

function run(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const result = Bun.spawnSync(args, { cwd, env: { ...env, ...extra }, timeout: COMMAND_LIMIT, killSignal: "SIGKILL" });
  if (result.exitedDueToTimeout) throw new Error(`timed out after ${COMMAND_LIMIT}ms: ${args.join(" ")}`);
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

function sh(cwd: string, script: string) {
  const result = run(cwd, ["bash", "-c", script]);
  expect(result.err + (result.code === 0 ? "" : `exit ${result.code}`)).not.toContain("exit ");
  return result.out.trim();
}

function milestone(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, brief: `build ${id}`, tier: "standard", why: "needed", engine: "codex",
    branch: `feat/x-${id}`, files: [`${id}.txt`], verify: `test -f ${id}.txt`, ...extra,
  };
}

function setup(milestones: object[], extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(root, "repo-"));
  sh(dir, "git init -q -b task/1 && git config user.name test && git config user.email test@example.invalid && git commit -qm init --allow-empty");
  const plan = join(dir, ".git/plan.json");
  writeFileSync(plan, JSON.stringify({ run: "demo", milestones, ...extra }));
  repos.push(dir);
  const runDir = () => join(run(dir, [crew, "state-dir"]).out, ".runs/demo");
  const common = (name: string) => join(dir, ".git", name);
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  return {
    dir,
    plan,
    runDir,
    start: (more: Record<string, string> = {}) => run(dir, [crew, "run", "start", plan], more),
    cli: (...args: string[]) => run(dir, [crew, ...args]),
    launches: () => read(common("launches")).split("\n").filter(Boolean),
    prompt: (id: string) => read(common(`prompt-${id}`)),
    go: (id: string) => writeFileSync(common(`go-${id}`), ""),
    record: () => JSON.parse(read(join(runDir(), "state.json"))) as RunRecord & { base: string },
    events: () => read(join(runDir(), "events.jsonl")).split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    log: () => read(join(runDir(), "autopilot.log")),
    states: () =>
      Object.fromEntries(
        run(dir, [crew, "run", "status", plan]).out.trim().split("\n").slice(1)
          .map((line) => line.split(/\s+/)).map(([id, state]) => [id, state]),
      ),
    pid: () => Number(read(join(runDir(), "autopilot.pid"))),
    tip: (branch: string) => sh(dir, `git rev-parse ${branch}`),
    worktree: (id: string) => sh(dir, `git wt path feat/x-${id}`),
  };
}
type Repo = ReturnType<typeof setup>;

async function until(what: string, condition: () => boolean, repo?: Repo, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) {
      const detail = repo ? `\nstate: ${JSON.stringify(repo.states())}\nlog:\n${repo.log()}` : "";
      throw new Error(`timed out waiting for ${what}${detail}`);
    }
    await Bun.sleep(150);
  }
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const has = (repo: Repo, type: string, id?: string) => repo.events().some((e) => e.type === type && (!id || e.id === id));
const finished = (repo: Repo) => until("a finished event", () => has(repo, "finished"), repo);
const exited = (repo: Repo) => {
  const pid = repo.pid();
  return until("the autopilot to exit", () => !alive(pid), repo);
};

describe("run record", () => {
  const plan = checkPlan({ run: "demo", milestones: [milestone("api", { hold: true })] }).plan!;
  const state = (record: RunRecord["milestones"][string], crewmate?: string) =>
    milestoneStates(plan, { milestones: { api: record } }, crewmate ? { api: { state: crewmate, ahead: "1", reason: "", tip: "abc" } } : {})[0];

  test("a release lifts a plan hold", () => {
    expect(state({}).state).toBe("held");
    expect(state({ released: true }).state).toBe("ready");
  }, LIMIT);

  test("a recorded hold or dispatch error wins", () => {
    expect(state({ released: true, hold: "merge conflict" })).toMatchObject({ state: "held", detail: "merge conflict" });
    expect(state({ error: "no engine" }, "?")).toMatchObject({ state: "failed", detail: "no engine" });
  }, LIMIT);

  test("a dispatch in progress is running and a requested retry is ready", () => {
    expect(state({ dispatch: { token: "t" } }, "stopped").state).toBe("running");
    expect(state({ retry: { note: "" } }, "blocked").state).toBe("ready");
  }, LIMIT);
});

describe.skipIf(!hasTmux)("autopilot", () => {
  test("runs a success chain, stacking each milestone on its parent", async () => {
    const repo = setup([milestone("api"), milestone("ui", { needs: ["api"], verify: "test -f api.txt && test -f ui.txt" })]);
    const base = repo.tip("HEAD");
    const started = repo.start();
    expect(started.err).toBe("");
    expect(started.code).toBe(0);
    await finished(repo);
    await exited(repo);

    expect(repo.states()).toEqual({ api: "done", ui: "done" });
    expect(repo.launches()).toEqual(["api", "ui"]);
    expect(repo.record().base).toBe(base);
    for (const id of ["api", "ui"]) {
      expect(repo.record().milestones[id]).toMatchObject({ verify: "passed", commit: repo.tip(`feat/x-${id}`) });
    }
    expect(sh(repo.dir, "git rev-parse feat/x-ui~1")).toBe(repo.tip("feat/x-api"));
    expect(sh(repo.dir, "git rev-parse feat/x-api~1")).toBe(base);
    expect(repo.events().map((e) => e.type)).toEqual(["finished"]);
    expect(repo.prompt("api")).toContain("build api");
  }, LIMIT);

  test("starts from the commit recorded at start, not a later HEAD", async () => {
    const repo = setup([milestone("api", { brief: "do-wait build api" }), milestone("docs", { needs: [] })], { concurrency: 1 });
    const base = repo.tip("HEAD");
    expect(repo.start().code).toBe(0);
    await until("api to launch", () => repo.launches().includes("api"), repo);
    sh(repo.dir, "git commit -qm later --allow-empty");
    repo.go("api");
    await finished(repo);
    expect(sh(repo.dir, "git rev-parse feat/x-docs~1")).toBe(base);
  }, LIMIT);

  test("merges several parents and does not count the merge as the worker's commit", async () => {
    const repo = setup([
      milestone("a"),
      milestone("b"),
      milestone("both", { needs: ["a", "b"], verify: "test -f a.txt && test -f b.txt && test -f both.txt" }),
      milestone("idle", { needs: ["a", "b"], brief: "do-nocommit" }),
    ]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.states()).toEqual({ a: "done", b: "done", both: "done", idle: "held" });
    // `idle` only holds the merge commit, which must not look like its own work.
    expect(sh(repo.dir, "git log --merges --format=%H feat/x-idle")).not.toBe("");
    expect(repo.events().find((e) => e.id === "idle")).toMatchObject({ type: "held", message: "finished without a commit" });
  }, LIMIT);

  test("holds a merge conflict until the user resolves it and releases", async () => {
    const shared = { brief: "do-shared", files: ["shared.txt"], verify: "test -f shared.txt" };
    // `left` and `right` write the same file, so merging them conflicts.
    const repo = setup([
      milestone("seed"),
      milestone("left", { ...shared, needs: ["seed"], files: ["left/"] }),
      milestone("right", { ...shared, needs: ["seed"], files: ["right/"] }),
      milestone("join", { needs: ["left", "right"] }),
      milestone("other", { needs: ["seed"] }),
    ]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.states()).toMatchObject({ join: "held", other: "done" });
    const held = repo.events().find((e) => e.type === "held" && e.id === "join");
    expect(held.message).toContain("merge conflict");
    expect(held.message).toContain("crew run release demo join");
    expect(repo.launches()).not.toContain("join");
    const wt = repo.worktree("join");
    expect(sh(wt, "git status --porcelain")).toBe("");

    sh(wt, "git merge feat/x-right >/dev/null || true; printf 'both\\n' > shared.txt; git add shared.txt; git commit -qm 'merge: right'");
    const released = repo.cli("run", "release", "demo", "join");
    expect(released.err).toBe("");
    await until("join to be done", () => repo.states().join === "done", repo);
    expect(repo.launches().filter((id) => id === "join")).toEqual(["join"]);
    await exited(repo);
  }, LIMIT);

  test("keeps a plan hold until it is released", async () => {
    const repo = setup([milestone("api", { hold: true })]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.events()[0]).toMatchObject({ type: "held", id: "api", message: "hold set by plan" });
    expect(repo.launches()).toEqual([]);
    expect(alive(repo.pid())).toBe(true);
    expect(repo.cli("run", "release", "demo", "api").code).toBe(0);
    await until("api to be done", () => repo.states().api === "done", repo);
    expect(repo.cli("run", "release", "demo", "api").err).toContain("nothing to release");
  }, LIMIT);

  test("reports blocked and failed milestones, keeps going, and retries them", async () => {
    const repo = setup([
      milestone("api", { brief: "do-block" }),
      milestone("db", { brief: "do-fail" }),
      milestone("ui", { needs: ["api"] }),
      milestone("docs"),
    ]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.states()).toEqual({ api: "blocked", db: "failed", ui: "waiting", docs: "done" });
    expect(repo.events().find((e) => e.type === "blocked")).toMatchObject({ id: "api", message: "need a key" });
    expect(repo.events().find((e) => e.type === "failed")).toMatchObject({ id: "db", message: "exit 3" });

    expect(repo.cli("run", "retry", "demo", "docs").err).toContain("only a blocked or failed milestone");
    expect(repo.cli("run", "retry", "demo", "nope").err).toContain("no milestone 'nope'");
    expect(repo.cli("run", "retry", "demo", "api", "now-unblocked: the key is set").code).toBe(0);
    expect(repo.cli("run", "retry", "demo", "db", "now-unblocked").code).toBe(0);
    await until("everything to finish", () => Object.values(repo.states()).every((s) => s === "done"), repo);
    await exited(repo);
    expect(repo.prompt("api")).toContain("do-block");
    expect(repo.prompt("api")).toContain("now-unblocked: the key is set");
    expect(repo.events().filter((e) => e.type === "finished").length).toBeGreaterThanOrEqual(2);
  }, LIMIT);

  test("a retry without a new commit does not rerun verify", async () => {
    const check = "test -f \"$(git rev-parse --git-common-dir)/allow\"";
    const repo = setup([milestone("api", { verify: check })]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.states().api).toBe("failed");
    writeFileSync(join(repo.dir, ".git/allow"), "");
    expect(repo.cli("run", "retry", "demo", "api", "do-nocommit").code).toBe(0);
    await until("the retry to run", () => repo.launches().length === 2, repo);
    await until("the second finished event", () => repo.events().filter((e) => e.type === "finished").length === 2, repo);
    // Same commit, so verify is not run again and the failure stands.
    expect(repo.states().api).toBe("failed");
    expect(repo.cli("run", "retry", "demo", "api").code).toBe(0);
    await until("api to be done", () => repo.states().api === "done", repo);
  }, LIMIT);

  test("a retry keeps the commits of the first attempt as the milestone's work", async () => {
    const repo = setup([milestone("api", { brief: "do-halfway" })]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.states().api).toBe("blocked");
    const first = repo.tip("feat/x-api");
    expect(repo.cli("run", "retry", "demo", "api", "now-unblocked do-nocommit").code).toBe(0);
    await until("api to be done", () => repo.states().api === "done", repo);
    expect(repo.tip("feat/x-api")).toBe(first);
  }, LIMIT);

  test("killing the autopilot takes a running verification down with it", async () => {
    const hang = "common=$(git rev-parse --git-common-dir); [ -e \"$common/second\" ] && exit 0; sleep 30 & echo $! > \"$common/sleeper\"; wait";
    const repo = setup([milestone("api", { verify: hang })]);
    expect(repo.start().code).toBe(0);
    const file = join(repo.dir, ".git/sleeper");
    await until("verify to start", () => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"), repo);
    const sleeper = Number(readFileSync(file, "utf8"));
    process.kill(repo.pid(), "SIGKILL");
    await until("the verify child to die", () => !alive(sleeper), repo);
    // Nothing was recorded, so the next autopilot verifies the commit again.
    expect(repo.record().milestones.api.verify).toBeUndefined();
    writeFileSync(join(repo.dir, ".git/second"), "");
    expect(repo.start().code).toBe(0);
    await until("api to be done", () => repo.states().api === "done", repo);
  }, LIMIT);

  test("fails verification, keeps its output and never reruns it for the same commit", async () => {
    const count = "echo ran >> \"$(git rev-parse --git-common-dir)/verified\"; echo the-reason; exit 1";
    const repo = setup([milestone("api", { verify: count }), milestone("ui", { needs: ["api"] })]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.states()).toEqual({ api: "failed", ui: "waiting" });
    const event = repo.events().find((e) => e.type === "failed");
    expect(event.message).toContain("verification failed");
    expect(readFileSync(join(repo.runDir(), "verify/api.log"), "utf8")).toContain("the-reason");
    expect(repo.record().milestones.api).toMatchObject({ verify: "failed", commit: repo.tip("feat/x-api") });

    const before = repo.events().length;
    expect(repo.cli("run", "stop", "demo").code).toBe(0);
    expect(repo.start().code).toBe(0);
    await Bun.sleep(1500);
    expect(readFileSync(join(repo.dir, ".git/verified"), "utf8")).toBe("ran\n");
    expect(repo.events()).toHaveLength(before);
  }, LIMIT);

  test("times a verification out and kills what it started", async () => {
    const hang = "sleep 30 & echo $! > \"$(git rev-parse --git-common-dir)/sleeper\"; wait";
    const repo = setup([milestone("api", { verify: hang })]);
    expect(repo.start({ CREW_VERIFY_TIMEOUT: "1" }).code).toBe(0);
    await finished(repo);
    expect(repo.events()[0].message).toContain("timed out");
    const sleeper = Number(readFileSync(join(repo.dir, ".git/sleeper"), "utf8"));
    await until("the verify child to die", () => !alive(sleeper), repo);
  }, LIMIT);

  test("a crew new that fails marks the milestone failed and the rest continue", async () => {
    const repo = setup([milestone("api"), milestone("docs")]);
    sh(repo.dir, "git branch feat/x-api");
    expect(repo.start().code).toBe(0);
    await finished(repo);
    expect(repo.states()).toEqual({ api: "failed", docs: "done" });
    expect(repo.events().find((e) => e.type === "failed").message).toContain("already exists");
    expect(repo.launches()).toEqual(["docs"]);

    const other = setup([milestone("api", { engine: "amp" }), milestone("docs")]);
    expect(other.start({ CREW_AMP_SETTINGS: join(root, "missing.json") }).code).toBe(0);
    await finished(other);
    expect(other.states()).toEqual({ api: "failed", docs: "done" });
    expect(other.events().find((e) => e.type === "failed").message).toContain("Amp safety settings not found");
  }, LIMIT);

  test("passes the engine and tier to crew new", async () => {
    const repo = setup([milestone("api", { tier: "deep" })]);
    expect(repo.start().code).toBe(0);
    await finished(repo);
    const state = join(run(repo.dir, [crew, "state-dir"]).out, "feat_x-api");
    expect(readFileSync(join(state, "engine"), "utf8")).toBe("codex\n");
    expect(readFileSync(join(state, "profile"), "utf8")).toBe("deep\n");
  }, LIMIT);

  test("runs at most `concurrency` milestones at once, in plan order", async () => {
    const ids = ["a", "b", "c"];
    const repo = setup(ids.map((id) => milestone(id, { brief: "do-wait" })), { concurrency: 2 });
    expect(repo.start().code).toBe(0);
    await until("two launches", () => repo.launches().length === 2, repo);
    await Bun.sleep(1500);
    expect(repo.launches().sort()).toEqual(["a", "b"]);
    expect(repo.states().c).toBe("ready");
    repo.go("a");
    await until("the third launch", () => repo.launches().includes("c"), repo);
    repo.go("b");
    repo.go("c");
    await finished(repo);
  }, LIMIT);

  test("resumes after being killed without dispatching anything twice", async () => {
    const repo = setup([milestone("api", { brief: "do-wait" }), milestone("ui", { needs: ["api"] })]);
    expect(repo.start().code).toBe(0);
    await until("api to launch", () => repo.launches().length === 1, repo);
    const first = repo.pid();
    process.kill(first, "SIGKILL");
    await until("the autopilot to die", () => !alive(first), repo);

    const resumed = repo.start();
    expect(resumed.err).toBe("");
    expect(resumed.code).toBe(0);
    expect(repo.pid()).not.toBe(first);
    await Bun.sleep(1000);
    expect(repo.launches()).toEqual(["api"]);
    repo.go("api");
    await finished(repo);
    expect(repo.launches()).toEqual(["api", "ui"]);
  }, LIMIT);

  test("recovers a dispatch that was interrupted before or after the launch", async () => {
    const repo = setup([milestone("api", { brief: "do-wait" })]);
    expect(repo.start().code).toBe(0);
    await until("api to launch", () => repo.launches().length === 1, repo);
    expect(repo.cli("run", "stop", "demo").code).toBe(0);
    const marker = join(run(repo.dir, [crew, "state-dir"]).out, "feat_x-api/dispatch");
    const token = readFileSync(marker, "utf8").trim();
    const interrupt = (value: string) => {
      const record = repo.record();
      record.milestones.api.dispatch = { token: value };
      writeFileSync(join(repo.runDir(), "state.json"), JSON.stringify(record));
    };

    // The crewmate was launched but the autopilot died before recording it.
    interrupt(token);
    expect(repo.start().code).toBe(0);
    await Bun.sleep(1500);
    expect(repo.launches()).toEqual(["api"]);

    // The autopilot and `crew new` both died before anything was launched.
    expect(repo.cli("run", "stop", "demo").code).toBe(0);
    interrupt("never-launched");
    expect(repo.start().code).toBe(0);
    await until("the relaunch", () => repo.launches().length === 2, repo);
    repo.go("api");
    await finished(repo);
    expect(repo.states().api).toBe("done");
  }, LIMIT);

  test("refuses a second instance and a changed plan, and stop leaves crewmates running", async () => {
    const repo = setup([milestone("api", { brief: "do-wait" })]);
    expect(repo.start().code).toBe(0);
    await until("api to launch", () => repo.launches().length === 1, repo);

    const second = repo.cli("run", "autopilot", "demo");
    expect(second.code).not.toBe(0);
    expect(second.err).toContain("already running");
    const again = repo.start();
    expect(again.code).toBe(0);
    expect(again.out).toContain("already running");

    const original = readFileSync(repo.plan, "utf8");
    writeFileSync(repo.plan, original.replace("do-wait", "do-other"));
    const changed = repo.start();
    expect(changed.code).toBe(1);
    expect(changed.err).toContain("differs");
    expect(changed.err).toContain("new 'run' id");
    // Formatting alone is not a different plan.
    writeFileSync(repo.plan, JSON.stringify(JSON.parse(original), null, 2));
    expect(repo.start().code).toBe(0);

    const pid = repo.pid();
    expect(repo.cli("run", "stop", "demo").code).toBe(0);
    expect(alive(pid)).toBe(false);
    expect(repo.cli("run", "stop", "demo").out).toContain("not running");
    expect(repo.states().api).toBe("running");
    repo.go("api");
    await until("the crewmate to finish on its own", () => repo.states().api === "held", repo);
  }, LIMIT);

  test("wait and events report each event once", async () => {
    const repo = setup([milestone("api", { brief: "do-wait do-block" })]);
    expect(repo.cli("events", "demo").err).toContain("no run 'demo'");
    expect(repo.start().code).toBe(0);

    const idle = repo.cli("wait", "demo", "--timeout", "1");
    expect(idle.code).toBe(124);
    expect(idle.err).toContain("no events");

    const waiting = Bun.spawn([crew, "wait", "--timeout", "30"], { cwd: repo.dir, env, stdout: "pipe" });
    children.push(waiting);
    repo.go("api");
    const text = await new Response(waiting.stdout).text();
    expect(await waiting.exited).toBe(0);
    expect(text).toMatch(/demo +blocked +api +need a key/);

    await finished(repo);
    const rest = repo.cli("events");
    expect(rest.code).toBe(0);
    expect(text + rest.out).toMatch(/finished/);
    expect(repo.cli("events", "demo").out).toBe("");

    expect(repo.cli("run", "stop", "demo").code).toBe(0);
    const stopped = repo.cli("wait", "demo");
    expect(stopped.code).toBe(1);
    expect(stopped.err).toContain("autopilot is not running");

    appendFileSync(join(repo.runDir(), "events.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), type: "failed", id: "api", message: "late", key: "x" })}\n`);
    const unread = repo.cli("wait", "demo");
    expect(unread.code).toBe(0);
    expect(unread.out).toContain("late");
  }, LIMIT);

  test("launches through hc when the captain runs in an hc terminal", async () => {
    const repo = setup([milestone("api")]);
    const started = repo.start({ HC_TERMINAL_ID: "t-test" });
    expect(started.err).toBe("");
    expect(started.code).toBe(0);
    await finished(repo);
    expect(readFileSync(env.FAKE_HC_LOG, "utf8")).toContain("run --bg --outlive-parent --no-notify");
    expect(run(repo.dir, ["tmux", "list-sessions", "-F", "#{session_name}"]).out).not.toContain("crewrun_");
  }, LIMIT);

  test("never writes to the checkout and rejects commands for unknown runs", () => {
    const repo = setup([milestone("api")]);
    for (const args of [["release", "demo", "api"], ["retry", "demo", "api"], ["autopilot", "demo"], ["stop", "demo"]]) {
      const result = repo.cli("run", ...args);
      expect(result.code).toBe(1);
      expect(result.err).toContain("no run 'demo'");
    }
    expect(repo.cli("run", "stop", "../x").err).toContain("invalid run id");
    expect(readdirSync(repo.dir)).toEqual([".git"]);
  }, LIMIT);
});
