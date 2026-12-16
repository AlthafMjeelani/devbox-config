import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { bar, level, windowsFor, writeUsage } from "../agents/.pi/agent/extensions/usage-status";

const pool = (agent: string, five: number | null, seven: number) =>
  ({ agent, pool: "default", rows: [{ limit: "7d", used: seven }, { limit: "5h", used: five }] });

describe("pi usage status", () => {
  test("picks the provider's pool and orders 5h before 7d", () => {
    const found = windowsFor([pool("Claude", 30, 34), pool("Codex", 6, 56)], "openai-codex");
    expect(found).toEqual({ agent: "Codex", windows: [{ limit: "5h", used: 6 }, { limit: "7d", used: 56 }], complete: true });
    expect(windowsFor([pool("Codex", 6, 56)], "google-ai-ultra")).toBeUndefined();
    expect(windowsFor([], "openai-codex")).toBeUndefined();
  });

  test("takes the most used figure across accounts and flags missing data", () => {
    expect(windowsFor([pool("Codex", 6, 90), pool("Codex", 40, 10)], "openai-codex")!.windows.map((w) => w.used)).toEqual([40, 90]);
    expect(windowsFor([pool("Codex", null, 10)], "openai-codex")!.complete).toBe(false);
  });

  test("draws the bar and picks a warning level", () => {
    expect(bar(56)).toBe("▓▓▓▓▓▓░░░░");
    expect(bar(120)).toBe("▓".repeat(10));
    expect([level(6), level(70), level(95)]).toEqual(["dim", "warning", "error"]);
  });

  test("writes and removes only the pi entry", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "pi-usage-"));
    const file = resolve(dir, "state/usage.json");
    try {
      writeUsage(file, 44, new Date("2026-12-16T12:00:00Z"));
      expect(JSON.parse(readFileSync(file, "utf8")).pi).toEqual({ remaining_pct: 44, observed_at: "2026-12-16T12:00:00.000Z" });
      writeFileSync(file, JSON.stringify({ codex: { remaining_pct: 1 }, pi: { remaining_pct: 2 } }));
      writeUsage(file, undefined);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ codex: { remaining_pct: 1 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
