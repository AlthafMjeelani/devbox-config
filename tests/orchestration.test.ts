import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const bin = path.resolve(import.meta.dir, "../scripts/.local/bin");
const fixture = path.resolve(import.meta.dir, "fixtures/tiers.json");
const savedTiers = process.env.AGENT_TIERS;
process.env.AGENT_TIERS = fixture;

const { loadPolicy, validatePolicy, classifyRisk, selectMode, budgetDecision } = await import(path.join(bin, "orch-policy"));
const { strictLookup, ModelError } = await import(path.join(bin, "agent-model"));
const { route, decide } = await import(path.join(bin, "agent-route"));
const worker = await import(path.join(bin, "herdr-worker"));

const policy = loadPolicy();
let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orch-test-")); process.env.AGENT_TIERS = fixture; });
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  if (savedTiers === undefined) delete process.env.AGENT_TIERS; else process.env.AGENT_TIERS = savedTiers;
});

describe("orchestration policy", () => {
  test("the shipped policy is valid and allows claude, codex, agy and pi", () => {
    expect(validatePolicy(policy)).toEqual([]);
    expect(policy.allowed_providers).toEqual(["codex", "claude", "agy", "pi"]);
  });

  test("unknown keys and unsafe switches are rejected", () => {
    expect(validatePolicy({ ...policy, auto_push: true })).toContain("auto_push must be false");
    expect(validatePolicy({ ...policy, max_nested_depth: 1 })).toContain("max_nested_depth must be an integer 0-0");
    expect(validatePolicy({ ...policy, auto_merg: false })).toContain("unknown key: auto_merg");
    expect(validatePolicy({ ...policy, allowed_providers: ["gemini"] })).toEqual(expect.arrayContaining([expect.stringContaining("allowed_providers")]));
  });

  test("reserve must sit below the optional threshold", () => {
    const bad = { ...policy, budget: { optional_min_remaining_pct: 20, reserve_remaining_pct: 25 } };
    expect(validatePolicy(bad)).toContain("budget.reserve_remaining_pct must be below optional_min_remaining_pct");
  });

  test("loadPolicy throws with every error on a broken file", () => {
    const f = path.join(tmp, "p.json");
    fs.writeFileSync(f, JSON.stringify({ ...policy, auto_deploy: true }));
    expect(() => loadPolicy(f)).toThrow(/auto_deploy must be false/);
    fs.writeFileSync(f, "{not json");
    expect(() => loadPolicy(f)).toThrow(/not JSON/);
  });
});

describe("risk and mode", () => {
  test("high-signal terms are never lowered by simple wording", () => {
    expect(classifyRisk("fix typo in the security docs")).toBe("high");
    expect(classifyRisk("rename a variable")).toBe("low");
    expect(classifyRisk("refactor the router")).toBe("medium");
  });

  test("a low-complexity task with high risk still gets a deep tier and at least medium effort", () => {
    const r = route("fix typo in payment refund code");
    expect(r.risk).toBe("high");
    expect(r.tier).toBe("deep");
    expect(r.effort).not.toBe("low");
  });

  test("SOLO requested for high risk is escalated to ASSISTED, not honored", () => {
    const m = selectMode({ requested: "solo", risk: "high", independentUnits: 1, policy });
    expect(m.mode).toBe("assisted");
    expect(m.reasons[0]).toContain("escalated");
  });

  test("auto chooses MULTI only for two or more independent units at non-high risk", () => {
    expect(selectMode({ requested: "auto", risk: "low", independentUnits: 3, policy }).mode).toBe("multi");
    expect(selectMode({ requested: "auto", risk: "high", independentUnits: 3, policy }).mode).toBe("assisted");
    expect(selectMode({ requested: "auto", risk: "low", independentUnits: 1, policy }).mode).toBe("solo");
  });

  test("MULTI without two independent units falls back to ASSISTED", () => {
    expect(selectMode({ requested: "multi", risk: "low", independentUnits: 1, policy }).mode).toBe("assisted");
  });

  test("decide returns the execution plan with verification and limits", () => {
    const d = decide("migrate payment schema", { files: 12, independent: 1, mode: "solo", policy });
    expect(d.mode).toBe("assisted");
    expect(d.verification.join(" ")).toContain("security review");
    expect(d.limits.max_nested_depth).toBe(0);
  });
});

describe("budget", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const fresh = (pct: number, provider = "codex") => ({ provider, remaining_pct: pct, observed_at: "2026-12-04T11:55:00Z" });

  test("unknown usage refuses optional workers but allows mandatory roles", () => {
    expect(budgetDecision({ role: "worker", provider: "codex", usage: undefined, now, policy }).allowed).toBe(false);
    expect(budgetDecision({ role: "reviewer", provider: "codex", usage: undefined, now, policy }).allowed).toBe(true);
  });

  test("below 30 percent optional workers stop, reviewers continue", () => {
    expect(budgetDecision({ role: "worker", provider: "codex", usage: fresh(25), now, policy }).allowed).toBe(false);
    expect(budgetDecision({ role: "reviewer", provider: "codex", usage: fresh(25), now, policy }).allowed).toBe(true);
  });

  test("below the 15 percent reserve only verification runs", () => {
    expect(budgetDecision({ role: "reviewer", provider: "codex", usage: fresh(10), now, policy }).allowed).toBe(false);
    expect(budgetDecision({ role: "verifier", provider: "codex", usage: fresh(10), now, policy }).allowed).toBe(true);
  });

  test("stale usage is treated as unknown; each provider is judged on its own record", () => {
    const old = { provider: "codex", remaining_pct: 90, observed_at: "2026-12-04T08:00:00Z" };
    expect(budgetDecision({ role: "worker", provider: "codex", usage: old, now, policy }).allowed).toBe(false);
    expect(budgetDecision({ role: "worker", provider: "claude", usage: fresh(90), now, policy }).allowed).toBe(false);
  });
});

describe("strict model resolution", () => {
  test("returns the configured model and rejects unknown engine or tier", () => {
    expect(strictLookup("claude", "fast", "model")).toBe("test-claude-fast");
    expect(() => strictLookup("gemini", "fast", "model")).toThrow(ModelError);
    expect(() => strictLookup("claude", "ultra", "model")).toThrow(ModelError);
  });

  test("an empty model is refused unless the caller allows the engine default", () => {
    const f = path.join(tmp, "tiers.json");
    fs.writeFileSync(f, JSON.stringify({ engines: { codex: { fast: { model: "" } } } }));
    process.env.AGENT_TIERS = f;
    const err = (() => { try { strictLookup("codex", "fast", "model"); } catch (e) { return e as InstanceType<typeof ModelError>; } })();
    expect(err).toBeInstanceOf(ModelError);
    expect(err?.code).toBe(3);
    expect(strictLookup("codex", "fast", "model", true)).toBe("");
  });

  test("a malformed registry is an error, not an empty config", () => {
    const f = path.join(tmp, "tiers.json");
    fs.writeFileSync(f, "{broken");
    process.env.AGENT_TIERS = f;
    expect(() => strictLookup("claude", "fast", "model")).toThrow(/malformed model registry/);
  });

  test("agy maps to the antigravity registry entry", () => {
    expect(strictLookup("agy", "standard", "model")).toBe("test-antigravity-standard");
  });

  test("an invalid effort value is refused", () => {
    process.env.AGENT_MODEL_CLAUDE_DEEP_EFFORT = "extreme";
    try { expect(() => strictLookup("claude", "deep", "effort")).toThrow(/use low, medium or high/); }
    finally { delete process.env.AGENT_MODEL_CLAUDE_DEEP_EFFORT; }
  });
});

describe("herdr-worker adapter", () => {
  const brief = () => { const b = path.join(tmp, "BRIEF.md"); fs.writeFileSync(b, "do it"); return b; };
  const baseOpts = (over: Record<string, unknown> = {}) => ({
    root: path.join(tmp, "state"), policy, runId: "run-a", name: "rev-1", role: "reviewer", engine: "claude", tier: "fast",
    cwd: tmp, brief: brief(), usage: undefined, now: new Date("2026-12-04T12:00:00Z"), allowDefault: false,
    caller: undefined, pause: () => {}, dryRun: true, ...over,
  });

  test("pi workers never stop at a trust prompt and omit an unset model", () => {
    expect(worker.engineArgv("pi", "p/m", "high")).toEqual(["pi", "--no-approve", "--model", "p/m", "--thinking", "high"]);
    expect(worker.engineArgv("pi", "", "low")).toEqual(["pi", "--no-approve", "--thinking", "low"]);
  });

  // Fake hc. A started terminal is listed (unless listed=false). `read` returns a settled screen.
  // `send` starts a turn (turn 0 -> 1) unless submitted=false; `keys enter` then starts it.
  function fakeHc(opts: { listed?: boolean; submitted?: boolean; keysSubmit?: boolean } = {}) {
    const calls: string[][] = [];
    const terms = new Map<string, { address: string; turn: number }>();
    let addr = 0;
    const hc = {
      run(args: string[]) {
        calls.push(args);
        const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
        if (args[0] === "run") {
          const n = args[args.indexOf("--name") + 1];
          terms.set(n, { address: `t${10 + addr++}`, turn: 0 });
          return ok();
        }
        if (args[0] === "ls") {
          const list = [...terms.entries()].filter(() => opts.listed !== false)
            .map(([name, t]) => ({ address: t.address, name, state: "live", turn: t.turn }));
          return ok(JSON.stringify({ terminals: list }));
        }
        if (args[0] === "read") return ok("❯ prompt\n");
        if (args[0] === "send") {
          const t = terms.get(args[1]);
          if (t && opts.submitted !== false) t.turn += 1;
          return ok();
        }
        if (args[0] === "keys") {
          const t = terms.get(args[1]);
          if (t && opts.keysSubmit !== false) t.turn += 1;
          return ok();
        }
        return ok();
      },
    };
    return { calls, hc };
  }

  test("duplicate run ids are refused: one Captain per run", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    expect(() => worker.startRun(root, "run-a")).toThrow(/already exists/);
  });

  test("the launch plan is an argument array with explicit model, effort and hc flags", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    const { plan } = worker.planLaunch(baseOpts({ root }), undefined);
    expect(plan.argv).toEqual(["claude", "--model", "test-claude-fast", "--effort", "low"]);
    expect(plan.hc.slice(0, 8)).toEqual(["hc", "run", "--bg", "--name", "rev-1", "--cwd", tmp, "--label"]);
    // No env wrapper: Herdr must identify the agent itself (a wrapper showed as "env" in the live smoke test).
    expect(plan.hc).not.toContain("env");
    expect(plan.hc.slice(-6)).toEqual(["--", ...plan.argv]);
  });

  test("a launcher run from a worker terminal is refused (nested delegation)", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    const { hc } = fakeHc();
    worker.planLaunch(baseOpts({ root, dryRun: false }), hc);
    // The worker's own terminal address is HC_TERMINAL_ID inside it.
    expect(worker.callerIsWorker(root, "t10")).toBe(true);
    expect(() => worker.planLaunch(baseOpts({ root, caller: "t10", name: "nested" }), undefined))
      .toThrow(/nested delegation refused/);
    // A captain pane is not a recorded worker, so it may launch.
    expect(worker.callerIsWorker(root, "t1")).toBe(false);
  });

  test("the Enter key is pressed once when the brief is typed but does not submit", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    const { hc, calls } = fakeHc({ submitted: false });
    worker.planLaunch(baseOpts({ root, dryRun: false }), hc);
    expect(calls.filter((c) => c[0] === "keys")).toEqual([["keys", "rev-1", "enter"]]);
  });

  test("a brief that never starts a turn stops the terminal and frees the slot", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    const { hc, calls } = fakeHc({ submitted: false, keysSubmit: false });
    expect(() => worker.planLaunch(baseOpts({ root, dryRun: false }), hc)).toThrow(/turn never started; the terminal was stopped/);
    expect(calls.some((c) => c[0] === "kill" && c[1] === "rev-1")).toBe(true);
    expect(worker.listSlots(root)).toEqual([]);
  });

  test("an inactive or unknown run cannot launch", () => {
    expect(() => worker.planLaunch(baseOpts({ runId: "nope" }), undefined)).toThrow(/not active/);
  });

  test("a worker in the main checkout is refused", () => {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo);
    Bun.spawnSync(["git", "-C", repo, "init", "-q"]);
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    expect(() => worker.planLaunch(baseOpts({ root, cwd: repo, role: "worker" }), undefined)).toThrow(/linked worktree/);
  });

  test("a full launch takes a slot, checks registration and sends the brief", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    const { hc, calls } = fakeHc();
    const res = worker.planLaunch(baseOpts({ root, dryRun: false }), hc);
    expect(res.slot).toBe(1);
    expect(res.address).toBe("t10");
    expect(calls[1].slice(0, 4)).toEqual(["run", "--bg", "--name", "rev-1"]);
    const send = calls.find((c) => c[0] === "send");
    expect(send?.[1]).toBe("rev-1");
    expect(send?.[2]).toContain("Read the assigned brief at");
    expect(calls.some((c) => c[0] === "keys")).toBe(false);
    const record = JSON.parse(fs.readFileSync(path.join(root, "agent-runs", "run-a", "workers", "rev-1.json"), "utf8"));
    expect(record.address).toBe("t10");
    expect(worker.listSlots(root).map((s: { slot: { name: string } }) => s.slot.name)).toEqual(["rev-1"]);
  });

  test("an agent that does not register is stopped and its slot is freed", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    const { hc, calls } = fakeHc({ listed: false });
    expect(() => worker.planLaunch(baseOpts({ root, dryRun: false }), hc)).toThrow(/did not register/);
    expect(calls.some((c) => c[0] === "kill")).toBe(true);
    expect(worker.listSlots(root)).toEqual([]);
  });

  test("slots are capped and reconcile drops slots whose terminal is gone", () => {
    const root = path.join(tmp, "state");
    worker.startRun(root, "run-a");
    const max = policy.max_delegated_active;
    const live = new Set<string>();
    for (let i = 0; i < max; i++) {
      live.add(`w${i}`);
      worker.acquireSlot(root, max, { name: `w${i}`, run: "run-a", role: "reviewer", cwd: tmp }, live);
    }
    expect(() => worker.acquireSlot(root, max, { name: "extra", run: "run-a", role: "reviewer", cwd: tmp }, new Set(live).add("extra"))).toThrow(/no free worker slot/);
    // With the shipped policy (max 2): only w0 is live, so w1 is reclaimed.
    expect(max).toBe(2);
    const removed = worker.reconcileSlots(root, new Set(["w0"]));
    expect(removed).toEqual(["w1"]);
    expect(worker.listSlots(root).length).toBe(1);
    expect(worker.releaseSlot(root, "w0")).toBe(true);
    expect(worker.listSlots(root)).toEqual([]);
  });

  test("hc ls output is parsed by name or address", () => {
    expect(worker.parseLive(JSON.stringify({ terminals: [{ address: "t1" }, { name: "rev", address: "t2" }] })).map((t: { name: string }) => t.name))
      .toEqual(["t1", "rev"]);
    expect(worker.parseLive("{}")).toEqual([]);
  });
});

describe("worker auto-close", () => {
  // A fake hc listing one terminal with the given agent status, recording every call.
  const hcWith = (status: string | undefined, listed = true, readCode = 0) => {
    const calls: string[] = [];
    return { calls, run(args: string[]) {
      calls.push(args[0]);
      if (args[0] === "ls") return { code: 0, stderr: "", stdout: JSON.stringify({ terminals: listed ? [{ name: "w1", address: "t1", status }] : [] }) };
      return { code: args[0] === "read" ? readCode : 0, stdout: "screen text", stderr: "" };
    } };
  };
  const setup = (report?: string) => {
    const w = { root: path.join(tmp, "auto"), runId: "run-a", name: "w1", cwd: tmp };
    const files = worker.reportPaths(w.root, w.runId, w.name, w.cwd);
    fs.rmSync(files.written, { force: true });
    if (report !== undefined) fs.writeFileSync(files.written, report);
    return { w, files };
  };

  test("an idle worker without a report, or a busy one with it, stays open", () => {
    for (const [report, status] of [[undefined, "idle"], ["", "idle"], ["done", "working"], ["done", "blocked"], ["done", undefined]] as const) {
      const { w } = setup(report);
      const hc = hcWith(status);
      expect(worker.closeIfDone(hc, w)).toBe("waiting");
      expect(hc.calls).toEqual(["ls"]);
    }
  });

  test("a reported, idle worker is saved, removed and its report moved out of the worktree", () => {
    const { w, files } = setup("all done");
    const hc = hcWith("idle");
    expect(worker.closeIfDone(hc, w)).toBe("closed");
    expect(hc.calls).toEqual(["ls", "read", "kill", "rm"]);
    expect(fs.readFileSync(files.saved, "utf8")).toBe("all done");
    expect(fs.readFileSync(files.screen, "utf8")).toBe("screen text");
    expect(fs.existsSync(files.written)).toBe(false);
  });

  test("nothing is closed when the screen cannot be saved, and a vanished terminal ends the watch", () => {
    const { w } = setup("done");
    const hc = hcWith("idle", true, 1);
    expect(worker.closeIfDone(hc, w)).toBe("waiting");
    expect(hc.calls).toEqual(["ls", "read"]);
    expect(worker.closeIfDone(hcWith("idle", false), w)).toBe("gone");
  });
});

describe("worker tabs", () => {
  const ls = JSON.stringify({ spaces: [{ id: "sp1", tabs: [{ id: "tb1", terminals: [{ terminal: "t1" }] }] }] });

  test("finds the space and tab of a terminal, and nothing outside the app", () => {
    expect(worker.locate(ls, "t1")).toEqual({ space: "sp1", tab: "tb1" });
    for (const [out, id] of [[ls, "t9"], [ls, undefined], ["", "t1"], ["{}", "t1"]] as const)
      expect(worker.locate(out, id)).toBeUndefined();
  });

  test("a launch from a space labels the worker for a tab there", () => {
    const brief = path.join(tmp, "B.md");
    fs.writeFileSync(brief, "do it");
    const root = path.join(tmp, "tabs");
    worker.startRun(root, "run-a");
    const plan = (space?: string) => worker.planLaunch({
      root, policy, runId: "run-a", name: "rev-1", role: "reviewer", engine: "claude", tier: "fast",
      cwd: tmp, brief, now: new Date(), allowDefault: false, dryRun: true, space,
    }, undefined).plan.hc;
    expect(plan("sp1")).toContain("herdr.space=sp1");
    expect(plan().join(" ")).not.toContain("herdr.space");
  });
});

describe("brief delivery", () => {
  const hcAt = (status: string) => ({ run: (args: string[]) => ({ code: 0, stderr: "",
    stdout: args[0] === "ls" ? JSON.stringify({ terminals: [{ name: "w1", address: "t1", turn: 0, status }] }) : "ready prompt" }) });

  test("a working agent counts as started even when its turn count does not move", () => {
    expect(() => worker.deliverBrief(hcAt("working"), "w1", "go", () => {})).not.toThrow();
    expect(() => worker.deliverBrief(hcAt("idle"), "w1", "go", () => {})).toThrow(/never started/);
  });
});
