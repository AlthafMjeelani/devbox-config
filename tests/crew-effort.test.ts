import { expect, test } from "bun:test";
import path from "node:path";

// Sources crew (its main() only runs when executed directly) and calls the command builders.
const crew = path.resolve(import.meta.dir, "../scripts/.local/bin/crew");
const env = { ...process.env, AGENT_TIERS: path.resolve(import.meta.dir, "fixtures/tiers.json") };

function sh(script: string): string {
  const r = Bun.spawnSync(["bash", "-c", `source "${crew}"; ${script}`], { env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`bash failed (${r.exitCode}): ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

test("manual profile: claude has no effort flag when tiers.json sets none", () => {
  expect(sh(`CREW_PROFILE=standard; CREW_EFFORT=; claude_headless_command sonnet task`)).not.toContain("--effort");
});

test("auto profile: CREW_EFFORT reaches the claude command", () => {
  expect(sh(`CREW_PROFILE=standard; CREW_EFFORT=high; claude_headless_command sonnet task`)).toContain("--effort high");
});

test("manual profile keeps the codex effort from tiers.json", () => {
  expect(sh(`CREW_PROFILE=standard; CREW_EFFORT=; codex_reasoning_flag standard`)).toBe("-c model_reasoning_effort=medium");
});

test("auto profile overrides the codex effort from tiers.json", () => {
  expect(sh(`CREW_PROFILE=standard; CREW_EFFORT=low; codex_reasoning_flag standard`)).toBe("-c model_reasoning_effort=low");
});

test("agy gets --effort from CREW_EFFORT in headless and interactive commands", () => {
  expect(sh(`CREW_PROFILE=standard; CREW_EFFORT=max; antigravity_effort_flag`)).toBe("--effort max");
  expect(sh(`CREW_PROFILE=standard; CREW_EFFORT=max; antigravity_interactive_command test-model`)).toContain("--effort max");
  expect(sh(`CREW_PROFILE=standard; CREW_EFFORT=max; antigravity_headless_command test-model 'do it'`)).toContain("--effort max");
});
