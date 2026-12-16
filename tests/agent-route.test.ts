import { expect, test } from "bun:test";
import path from "node:path";

process.env.AGENT_TIERS = path.resolve(import.meta.dir, "fixtures/tiers.json");
import { route, command } from "../scripts/.local/bin/agent-route";

test("small mechanical tasks go fast and low", () => {
  expect(route("fix typo in README")).toMatchObject({ tier: "fast", effort: "low" });
});
test("normal feature work stays standard and low", () => {
  expect(route("add a settings page with a toggle")).toMatchObject({ tier: "standard", effort: "low" });
});
test("risky work escalates", () => {
  expect(route("debug race condition in auth token refresh").tier).toBe("deep");
  expect(route("migrate payment schema, security review", 12).effort).toBe("high");
});
test("file count escalates", () => {
  expect(route("update imports", 8).tier).toBe("standard");
  expect(route("refactor module", 20).tier).toBe("deep");
});
test("commands per engine", () => {
  expect(command("codex", "deep", "medium")).toBe("codex -m test-codex-deep -c model_reasoning_effort=medium");
  expect(command("claude", "fast", "low")).toBe("claude --model test-claude-fast --effort low");
  expect(command("agy", "standard", "high")).toBe("agy --model test-antigravity-standard --effort high");
});
test("claude and agy end with the effort flag; codex passes it as a config key", () => {
  expect(command("claude", "deep", "high")).toMatch(/--effort high$/);
  expect(command("agy", "deep", "medium")).toMatch(/--effort medium$/);
  expect(command("codex", "deep", "high")).toContain("-c model_reasoning_effort=high");
});
test("cli --effort prints only the effort", () => {
  const bin = path.resolve(import.meta.dir, "../scripts/.local/bin/agent-route");
  expect(Bun.spawnSync(["bun", bin, "--effort", "debug race condition in auth"]).stdout.toString().trim()).toBe("high");
  expect(Bun.spawnSync(["bun", bin, "--effort", "add a settings page with a toggle"]).stdout.toString().trim()).toBe("low");
  expect(Bun.spawnSync(["bun", bin, "--effort", "fix typo"]).stdout.toString().trim()).toBe("low");
});
test("default output lists only claude, codex, agy and pi", () => {
  const bin = path.resolve(import.meta.dir, "../scripts/.local/bin/agent-route");
  const lines = Bun.spawnSync(["bun", bin, "fix typo"]).stdout.toString().trim().split("\n");
  const engines = lines.slice(1).map((l) => l.trim().split(/\s+/)[0]);
  expect(engines).toEqual(["claude", "codex", "agy", "pi"]);
});
test("cli --tier", () => {
  const bin = path.resolve(import.meta.dir, "../scripts/.local/bin/agent-route");
  expect(Bun.spawnSync(["bun", bin, "--tier", "fix typo"]).stdout.toString().trim()).toBe("fast");
});
test("pi and opencode commands come from the tier file", () => {
  expect(command("pi", "standard", "low")).toBe("pi --model test-pi-standard:low");
  expect(command("opencode", "deep", "low")).toBe("opencode --model test-opencode-deep");
});
test("no model name is hard-coded in the router", () => {
  const src = require("node:fs").readFileSync(path.resolve(import.meta.dir, "../scripts/.local/bin/agent-route"), "utf8");
  expect(src).not.toMatch(/gpt-\d|gemini-\d|claude-[a-z]+-\d|deepseek|kimi-code|Qwen/);
});
