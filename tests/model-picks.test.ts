import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { addModel, apply, filterModels, loadPicks, piPatterns, removeModel, setDefault, type Picks } from "../agents/.pi/agent/lib/model-picks";

let dir: string;
let files: { picks: string; settings: string; tiers: string };
const json = (f: string) => JSON.parse(readFileSync(f, "utf8"));
beforeEach(() => {
  dir = mkdtempSync(resolve(tmpdir(), "picks-"));
  files = { picks: resolve(dir, "picks.json"), settings: resolve(dir, "settings.json"), tiers: resolve(dir, "tiers.json") };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("model picks", () => {
  test("search matches every word against provider and model", () => {
    const models = [{ provider: "anthropic", id: "claude-opus-5" }, { provider: "openai-codex", id: "gpt-6-codex" }];
    expect(filterModels(models, "")).toEqual(models);
    expect(filterModels(models, "OPUS anth")).toEqual([models[0]]);
    expect(filterModels(models, "codex")).toEqual([models[1]]);
    expect(filterModels(models, "zzz")).toEqual([]);
  });

  test("the first model is the default, and removing it promotes the next", () => {
    const picks: Picks = { providers: {} };
    addModel(picks, "p", "a");
    addModel(picks, "p", "b");
    expect(picks.providers.p.default).toBe("a");
    removeModel(picks, "p", "a");
    expect(picks.providers.p).toEqual({ models: ["b"], default: "b" });
    setDefault(picks, "p", "c");
    expect(picks.providers.p).toEqual({ models: ["b", "c"], default: "c" });
    removeModel(picks, "p", "b");
    removeModel(picks, "p", "c");
    expect(picks.providers).toEqual({});
  });

  test("unlisted providers stay unrestricted and agy is not a Pi provider", () => {
    const picks: Picks = { providers: { anthropic: { models: ["m"], default: "m" }, agy: { models: ["g"], default: "g" } } };
    expect(piPatterns(picks, ["anthropic", "other", "other"])).toEqual(["anthropic/m", "other/**"]);
    expect(piPatterns({ providers: {} }, ["other"])).toBeUndefined();
  });

  test("apply keeps other keys, sets only the standard tier, and undoes its own list", () => {
    writeFileSync(files.settings, JSON.stringify({ defaultModel: "keep" }));
    writeFileSync(files.tiers, JSON.stringify({ engines: { claude: { fast: { model: "f" }, standard: { effort: "low" } } } }));
    const picks: Picks = { providers: { anthropic: { models: ["m"], default: "m" }, agy: { models: ["g"], default: "g" } }, piProvider: "anthropic" };
    apply(picks, ["anthropic"], files);
    apply(picks, ["anthropic"], files);
    expect(json(files.settings)).toEqual({ defaultModel: "keep", enabledModels: ["anthropic/m"] });
    expect(json(files.tiers).engines).toEqual({
      claude: { fast: { model: "f" }, standard: { effort: "low", model: "m" } },
      antigravity: { standard: { model: "g" } },
      pi: { standard: { model: "anthropic/m" } },
    });
    picks.providers = {};
    apply(picks, [], files);
    expect(json(files.settings)).toEqual({ defaultModel: "keep" });
  });

  test("broken files are reported and left alone", () => {
    writeFileSync(files.picks, "{oops");
    expect(() => loadPicks(files.picks)).toThrow(/not valid JSON/);
    writeFileSync(files.picks, JSON.stringify({ providers: { p: { models: ["a"], default: "b" } } }));
    expect(() => loadPicks(files.picks)).toThrow(/must be one of its models/);
    writeFileSync(files.tiers, "{oops");
    expect(() => apply({ providers: { anthropic: { models: ["m"], default: "m" } } }, [], files)).toThrow(/not valid JSON/);
    expect(() => readFileSync(files.settings)).toThrow();
  });
});
