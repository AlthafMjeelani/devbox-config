import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkPlan, milestoneStates, type Crewmate, type Plan, type RunRecord } from "../scripts/.local/bin/crew-run";

const bin = resolve(import.meta.dir, "../scripts/.local/bin");
const crew = join(bin, "crew");
const root = mkdtempSync(join(tmpdir(), "crew-run-"));
const fakes = join(root, "bin");
mkdirSync(fakes);
// Live crewmates are faked on the herdr backend, so no terminal server is needed.
writeFileSync(
  join(fakes, "herdr"),
  `#!/usr/bin/env bash\nprintf '{"result":{"workspace":{"agent_status":"%s"}}}\\n' "\${FAKE_AGENT_STATUS:-working}"\n`,
);
chmodSync(join(fakes, "herdr"), 0o755);

const env: Record<string, string> = {
  ...(process.env as Record<string, string>),
  PATH: `${fakes}:${bin}:${process.env.PATH}`,
  XDG_STATE_HOME: join(root, "state"),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
for (const key of Object.keys(env)) if (/^(HC_|HERDR_|REX_|TMUX$|TMUX_PANE$)/.test(key)) delete env[key];

afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(cwd: string, args: string[]) {
  const result = Bun.spawnSync(args, { cwd, env });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

function checkout() {
  const dir = mkdtempSync(join(root, "repo-"));
  const init = "git init -q -b task/1 && git -c user.name=test -c user.email=test@example.invalid commit -qm init --allow-empty";
  expect(run(dir, ["bash", "-c", init]).code).toBe(0);
  return dir;
}

function milestone(id: string, extra: Record<string, unknown> = {}) {
  return { id, brief: `build ${id}`, tier: "standard", why: "needed", branch: `feat/x-${id}`, files: [`src/${id}/`], verify: "true", ...extra };
}

const plan = (...milestones: object[]) => ({ run: "demo", milestones });

function problems(input: unknown) {
  return checkPlan(input).problems.join("\n");
}

describe("check", () => {
  test("accepts a minimal plan and fills the defaults", () => {
    const result = checkPlan(plan(milestone("api")));
    expect(result.problems).toEqual([]);
    expect(result.plan!.concurrency).toBe(3);
    expect(result.plan!.milestones[0]).toMatchObject({ needs: [], engine: "opencode", hold: false });
  });

  test("orders dependencies first and keeps plan order otherwise", () => {
    const result = checkPlan(plan(milestone("ui", { needs: ["api"] }), milestone("docs"), milestone("api")));
    expect(result.order).toEqual(["docs", "api", "ui"]);
  });

  test("rejects a plan that is not an object or has no milestones", () => {
    expect(problems([])).toContain("plan must be an object");
    expect(problems({ run: "demo" })).toContain("missing field 'milestones'");
    expect(problems({ run: "demo", milestones: [] })).toContain("'milestones' must be a non-empty array");
    expect(problems({ run: "demo", milestones: ["api"] })).toContain("milestone 1 must be an object");
  });

  test("reports every missing required field", () => {
    const found = problems({ milestones: [{}] });
    for (const field of ["run", "id", "brief", "tier", "why", "branch", "files", "verify"]) {
      expect(found).toContain(`missing field '${field}'`);
    }
  });

  test("rejects unknown fields at both levels", () => {
    const found = problems({ ...plan(milestone("api", { need: [] })), parallel: 2 });
    expect(found).toContain("unknown field 'parallel'");
    expect(found).toContain("milestone 'api': unknown field 'need'");
  });

  test("rejects bad types", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ brief: 1 }, "'brief' must be a non-empty string"],
      [{ why: " " }, "'why' must be a non-empty string"],
      [{ verify: [] }, "'verify' must be a non-empty string"],
      [{ files: "src/" }, "'files' must be a non-empty array of strings"],
      [{ files: [] }, "'files' must be a non-empty array of strings"],
      [{ needs: "api" }, "'needs' must be an array of strings"],
      [{ hold: "yes" }, "'hold' must be true or false"],
    ];
    for (const [extra, message] of cases) expect(problems(plan(milestone("api", extra)))).toContain(message);
    for (const concurrency of [0, 1.5, "3"]) {
      expect(problems({ ...plan(milestone("api")), concurrency })).toContain("'concurrency' must be a positive integer");
    }
  });

  test("rejects a run id or milestone id that is not a safe name", () => {
    for (const id of ["../x", "a b", ".hidden"]) {
      expect(problems({ ...plan(milestone("api")), run: id })).toContain("'run' must use only");
      expect(problems(plan(milestone("api", { id })))).toContain("'id' must use only");
    }
  });

  test("rejects duplicate ids and branches", () => {
    const found = problems(plan(milestone("api"), milestone("api", { files: ["other/"] })));
    expect(found).toContain("duplicate id 'api'");
    expect(found).toContain("duplicate branch 'feat/x-api'");
  });

  test("rejects branches that would share crew state or a worktree", () => {
    for (const other of ["feat_x-api", "feat-x-api"]) {
      expect(problems(plan(milestone("api"), milestone("ui", { branch: other })))).toContain("collide");
    }
  });

  test("rejects protected and invalid branches", () => {
    for (const branch of ["main", "master", "dev", "develop", "staging", "trunk"]) {
      expect(problems(plan(milestone("api", { branch })))).toContain(`protected branch '${branch}'`);
    }
    for (const branch of ["feat/a..b", "has space", "-x", "HEAD", "feat/"]) {
      expect(problems(plan(milestone("api", { branch })))).toContain(`invalid branch '${branch}'`);
    }
  });

  test("rejects unknown engines and tiers", () => {
    const found = problems(plan(milestone("api", { engine: "gpt", tier: "huge" })));
    expect(found).toContain("unknown engine 'gpt'");
    expect(found).toContain("unknown tier 'huge'");
    for (const engine of ["opencode", "claude", "codex", "kimi", "amp", "commandcode", "antigravity"]) {
      expect(problems(plan(milestone("api", { engine })))).toBe("");
    }
    for (const tier of ["fast", "standard", "deep"]) expect(problems(plan(milestone("api", { tier })))).toBe("");
  });

  test("rejects unknown and circular needs", () => {
    expect(problems(plan(milestone("api", { needs: ["db"] })))).toContain("needs unknown milestone 'db'");
    expect(problems(plan(milestone("api", { needs: ["api"] })))).toContain("circular needs: api -> api");
    const cycle = plan(milestone("a", { needs: ["c"] }), milestone("b", { needs: ["a"] }), milestone("c", { needs: ["b"] }));
    expect(problems(cycle)).toContain("circular needs: a -> c -> b -> a");
    expect(checkPlan(cycle).order).toEqual([]);
  });

  test("rejects overlapping files between milestones that could run in parallel", () => {
    const pairs: [string, string][] = [
      ["src/api/", "src/api/"],
      ["src/api/", "src/api/routes.ts"],
      ["./src/api", "src/api/"],
      ["src/", "src/api/"],
      [".", "docs/a.md"],
      ["src/*.ts", "src/main.ts"],
      ["**/*.ts", "lib/a.ts"],
    ];
    for (const [a, b] of pairs) {
      expect(problems(plan(milestone("a", { files: [a] }), milestone("b", { files: [b] })))).toContain("'a' and 'b' overlap");
    }
    expect(problems(plan(milestone("a", { files: ["src/api"] }), milestone("b", { files: ["src/api-client"] })))).toBe("");
  });

  test("allows shared files along a dependency chain only", () => {
    const shared = { files: ["src/"] };
    const chain = plan(milestone("a", shared), milestone("b", { ...shared, needs: ["a"] }), milestone("c", { ...shared, needs: ["b"] }));
    expect(problems(chain)).toBe("");
    const siblings = plan(milestone("a"), milestone("b", { ...shared, needs: ["a"] }), milestone("c", { ...shared, needs: ["a"] }));
    expect(problems(siblings)).toContain("'b' and 'c' overlap");
  });

  test("rejects files outside the repository", () => {
    for (const file of ["/etc/hosts", "../other", "src/../../x"]) {
      expect(problems(plan(milestone("api", { files: [file] })))).toContain("inside the repository");
    }
  });

  test("reports all problems at once", () => {
    const found = checkPlan(plan(milestone("api", { branch: "main", tier: "huge" }), milestone("ui", { needs: ["db"], hold: 1 })));
    expect(found.problems.length).toBe(4);
    expect(found.plan).toBeUndefined();
  });
});

describe("states", () => {
  const parsed = (...milestones: object[]) => checkPlan(plan(...milestones)).plan!;
  const mate = (state: string, extra: Partial<Crewmate> = {}): Crewmate => ({ state, ahead: "1", reason: "", tip: "abc", ...extra });
  const passed: RunRecord = { milestones: { api: { verify: "passed", commit: "abc" } } };

  function stateOf(crewmate?: Crewmate, record: RunRecord = { milestones: {} }, p: Plan = parsed(milestone("api"))) {
    return milestoneStates(p, record, crewmate ? { api: crewmate } : {})[0];
  }

  test("ready without dependencies, waiting until they are done", () => {
    const p = parsed(milestone("api"), milestone("ui", { needs: ["api"] }));
    const before = milestoneStates(p, { milestones: {} }, {});
    expect(before.map((m) => m.state)).toEqual(["ready", "waiting"]);
    expect(before[1].detail).toBe("needs api");
    expect(milestoneStates(p, passed, { api: mate("done:0") }).map((m) => m.state)).toEqual(["done", "ready"]);
  });

  test("dependents of a blocked or failed milestone wait while others continue", () => {
    const p = parsed(milestone("api"), milestone("ui", { needs: ["api"] }), milestone("docs"));
    for (const state of ["blocked", "done:1"]) {
      expect(milestoneStates(p, { milestones: {} }, { api: mate(state) }).slice(1).map((m) => m.state)).toEqual(["waiting", "ready"]);
    }
  });

  test("hold applies once the dependencies are done", () => {
    const p = parsed(milestone("api"), milestone("ui", { needs: ["api"], hold: true }));
    expect(milestoneStates(p, { milestones: {} }, {})[1].state).toBe("waiting");
    expect(milestoneStates(p, passed, { api: mate("done:0") })[1].state).toBe("held");
  });

  test("a dispatched crewmate is judged by its own state, even with hold set", () => {
    const p = parsed(milestone("api", { hold: true }));
    expect(stateOf(mate("running"), undefined, p).state).toBe("running");
  });

  test("running and interactive crewmates are running", () => {
    for (const state of ["running", "interactive"]) expect(stateOf(mate(state), passed).state).toBe("running");
  });

  test("blocked keeps the reason", () => {
    expect(stateOf(mate("blocked", { reason: "no token" }), passed)).toMatchObject({ state: "blocked", detail: "no token" });
  });

  test("non-zero exit, a lost session and failed verification are failed", () => {
    expect(stateOf(mate("done:3"), passed).state).toBe("failed");
    expect(stateOf(mate("exited"), passed).state).toBe("failed");
    expect(stateOf(mate("done:0"), { milestones: { api: { verify: "failed", commit: "abc" } } }).state).toBe("failed");
  });

  test("a finished but unverified milestone is held", () => {
    expect(stateOf(mate("done:0"))).toMatchObject({ state: "held", detail: "finished, not verified" });
  });

  test("verification of an older commit does not count", () => {
    expect(stateOf(mate("done:0", { tip: "def" }), passed).state).toBe("held");
    const failed: RunRecord = { milestones: { api: { verify: "failed", commit: "abc" } } };
    expect(stateOf(mate("done:0", { tip: "def" }), failed).state).toBe("held");
  });

  test("done needs a commit", () => {
    expect(stateOf(mate("done:0", { ahead: "0" }), passed)).toMatchObject({ state: "held", detail: "finished without a commit" });
  });

  test("verified work stays done after stop and cleanup", () => {
    expect(stateOf(mate("done:0"), passed).state).toBe("done");
    expect(stateOf(mate("stopped"), passed).state).toBe("done");
    expect(stateOf(mate("cleaned", { tip: "", ahead: "?" }), passed).state).toBe("done");
    expect(stateOf(undefined, passed).state).toBe("done");
  });

  test("unverified stopped, cleaned or unreadable crewmates are held", () => {
    for (const state of ["stopped", "cleaned", "?"]) expect(stateOf(mate(state)).state).toBe("held");
  });
});

describe("crew run", () => {
  function setup(input: object) {
    const dir = checkout();
    const file = join(dir, "plan.json");
    writeFileSync(file, JSON.stringify(input));
    return { dir, file };
  }
  const repoState = (dir: string) => run(dir, [crew, "state-dir"]).out;

  function write(path: string, content: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  function crewmate(dir: string, id: string, status: string, extra: Record<string, string> = {}) {
    const state = join(repoState(dir), `feat_x-${id}`);
    const files = { branch: `feat/x-${id}`, backend: "herdr", workspace_id: "w1", engine: "codex", task: "work", status, ...extra };
    for (const [name, value] of Object.entries(files)) write(join(state, name), `${value}\n`);
  }

  function rows(out: string) {
    return Object.fromEntries(out.trim().split("\n").slice(1).map((line) => line.split(/\s+/)).map(([id, state]) => [id, state]));
  }

  test("check prints the dispatch order", () => {
    const { dir, file } = setup(plan(milestone("ui", { needs: ["api"] }), milestone("api")));
    const result = run(dir, [crew, "run", "check", file]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("1. api (feat/x-api)\n2. ui (feat/x-ui) after api");
  });

  test("check lists every problem and exits non-zero", () => {
    const { dir, file } = setup(plan(milestone("api", { branch: "main", tier: "huge" })));
    const result = run(dir, [crew, "run", "check", file]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("protected branch 'main'");
    expect(result.err).toContain("unknown tier 'huge'");
  });

  test("check and status report unreadable plans", () => {
    const dir = checkout();
    writeFileSync(join(dir, "bad.json"), "{");
    for (const sub of ["check", "status"]) {
      expect(run(dir, [crew, "run", sub, "bad.json"]).err).toContain("not valid JSON");
      expect(run(dir, [crew, "run", sub, "none.json"]).err).toContain("cannot read");
      expect(run(dir, [crew, "run", sub]).code).toBe(2);
    }
    expect(run(dir, [crew, "run", "nonsense", "bad.json"]).code).toBe(2);
  });

  test("status refuses an invalid plan", () => {
    const { dir, file } = setup(plan(milestone("api", { tier: "huge" })));
    const result = run(dir, [crew, "run", "status", file]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("unknown tier");
  });

  test("status combines crewmate state, run state and the plan", () => {
    const ids = ["done", "unverified", "running", "blocked", "failed", "ready", "waiting", "held"];
    const extra: Record<string, object> = { waiting: { needs: ["running"] }, held: { hold: true } };
    const { dir, file } = setup(plan(...ids.map((id) => milestone(id, extra[id]))));
    expect(run(dir, ["git", "branch", "feat/x-done"]).code).toBe(0);
    const tip = run(dir, ["git", "rev-parse", "HEAD"]).out.trim();
    crewmate(dir, "done", "done:0");
    crewmate(dir, "unverified", "done:0");
    crewmate(dir, "running", "running");
    crewmate(dir, "blocked", "done:0", { log: "BLOCKED: need a key" });
    crewmate(dir, "failed", "done:2");
    write(join(repoState(dir), ".runs/demo/state.json"), JSON.stringify({ milestones: { done: { verify: "passed", commit: tip } } }));

    const result = run(dir, [crew, "run", "status", file]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(rows(result.out)).toEqual({
      done: "done", unverified: "held", running: "running", blocked: "blocked",
      failed: "failed", ready: "ready", waiting: "waiting", held: "held",
    });
    expect(result.out).toContain("need a key");
    // Run state must not look like a crewmate, and nothing is written to the checkout.
    expect(run(dir, [crew, "status"]).out).not.toContain(".runs");
    expect(run(dir, ["git", "status", "--porcelain"]).out.trim()).toBe("?? plan.json");
  }, 30_000);

  test("status reports broken run state instead of ignoring it", () => {
    const { dir, file } = setup(plan(milestone("api")));
    write(join(repoState(dir), ".runs/demo/state.json"), "{");
    const result = run(dir, [crew, "run", "status", file]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("state.json");
  });

  test("status fails when another branch owns the crew state directory", () => {
    const { dir, file } = setup(plan(milestone("api")));
    crewmate(dir, "api", "done:0", { branch: "feat/x.api" });
    const result = run(dir, [crew, "run", "status", file]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("collides");
  });

  test("crew state reports a crewmate the way crew status does", () => {
    const dir = checkout();
    expect(run(dir, [crew, "state", "feat/x-api"]).out).toBe("none\t?\t\n");
    crewmate(dir, "api", "done:1");
    expect(run(dir, [crew, "state", "feat/x-api"]).out).toBe("done:1\t?\t\n");
  });
});
