// Chosen models and a default per provider, shared by the `model-picks` command and Pi's /pick screen.
// The picks file is machine-local (this repo stores no model names). `apply` sends it to:
//   Pi     ~/.pi/agent/settings.json      enabledModels (the Ctrl+P cycle)
//   Herdr  ~/.config/agents/tiers.json    the `standard` worker model per engine
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type Provider = { models: string[]; default: string };
export type Picks = { providers: Record<string, Provider>; piProvider?: string; applied?: string[] };

// Picks provider -> herdr-worker engine in tiers.json. `agy` is not a Pi provider; it uses agy's own names.
const ENGINES: Record<string, string> = { anthropic: "claude", "openai-codex": "codex", agy: "antigravity" };
const NOT_PI = new Set(["agy"]);

const home = () => process.env.HOME || os.homedir();
export const paths = () => ({
  picks: process.env.MODEL_PICKS || path.join(home(), ".config/agents/model-picks.json"),
  settings: path.join(process.env.PI_CODING_AGENT_DIR || path.join(home(), ".pi/agent"), "settings.json"),
  tiers: process.env.AGENT_TIERS || path.join(home(), ".config/agents/tiers.json"),
});

// A missing file is empty. A broken file throws, so it is never overwritten.
function readJson(file: string): any {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
  try { return JSON.parse(text); }
  catch (e) { throw new Error(`${file} is not valid JSON (${(e as Error).message}); fix it first`); }
}

function writeJson(file: string, data: unknown) {
  // Write through a symlink rather than replacing it.
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, target);
}

export function loadPicks(file = paths().picks): Picks {
  const data = readJson(file) ?? { providers: {} };
  if (!data || typeof data.providers !== "object" || Array.isArray(data.providers)) throw new Error(`${file}: "providers" must be an object`);
  for (const [name, p] of Object.entries<any>(data.providers)) {
    if (!Array.isArray(p?.models) || !p.models.length || p.models.some((m: unknown) => typeof m !== "string" || !m))
      throw new Error(`${file}: ${name}.models must be a non-empty list of model ids`);
    if (!p.models.includes(p.default)) throw new Error(`${file}: ${name}.default must be one of its models`);
  }
  return data as Picks;
}

export const savePicks = (picks: Picks, file = paths().picks) => writeJson(file, picks);

export function addModel(picks: Picks, provider: string, model: string) {
  const p = picks.providers[provider];
  if (!p) picks.providers[provider] = { models: [model], default: model };
  else if (!p.models.includes(model)) p.models.push(model);
}

// Removing the default promotes the first remaining model. Removing the last model unrestricts the provider.
export function removeModel(picks: Picks, provider: string, model: string) {
  const p = picks.providers[provider];
  if (!p) return;
  p.models = p.models.filter((m) => m !== model);
  if (!p.models.length) delete picks.providers[provider];
  else if (p.default === model) p.default = p.models[0];
}

export function setDefault(picks: Picks, provider: string, model: string) {
  addModel(picks, provider, model);
  picks.providers[provider].default = model;
}

// enabledModels is one allow-list for all of Pi, so providers without picks are added whole.
export function piPatterns(picks: Picks, signedIn: string[]): string[] | undefined {
  const chosen = Object.entries(picks.providers).filter(([name]) => !NOT_PI.has(name));
  if (!chosen.length) return undefined;
  const listed = new Set(chosen.map(([name]) => name));
  return [
    ...chosen.flatMap(([name, p]) => p.models.map((m) => `${name}/${m}`)),
    ...[...new Set(signedIn)].filter((name) => !listed.has(name)).sort().map((name) => `${name}/**`),
  ];
}

// Every word of the query must appear in "provider/model", in any order, ignoring case.
export function filterModels<T extends { provider: string; id: string }>(models: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => words.every((w) => `${m.provider}/${m.id}`.toLowerCase().includes(w)));
}

export function apply(picks: Picks, signedIn: string[], files = paths()): string[] {
  const done: string[] = [];
  // Read everything first: one broken file must not leave the others half applied.
  const settings = readJson(files.settings) ?? {};
  const tiers = readJson(files.tiers) ?? { engines: {} };

  const patterns = piPatterns(picks, signedIn);
  if (patterns) {
    settings.enabledModels = patterns;
    writeJson(files.settings, settings);
    done.push(`Pi: Ctrl+P cycles ${patterns.length} model pattern(s), from the next Pi start`);
  } else if (picks.applied && JSON.stringify(settings.enabledModels) === JSON.stringify(picks.applied)) {
    delete settings.enabledModels; // only undo a list that this tool wrote
    writeJson(files.settings, settings);
    done.push("Pi: model restriction removed");
  }
  picks.applied = patterns;

  const standard: [string, string][] = Object.entries(picks.providers)
    .filter(([name]) => ENGINES[name]).map(([name, p]) => [ENGINES[name], p.default]);
  const viaPi = picks.piProvider ? picks.providers[picks.piProvider] : undefined;
  if (viaPi) standard.push(["pi", `${picks.piProvider}/${viaPi.default}`]);
  if (standard.length) {
    tiers.engines ??= {};
    for (const [engine, model] of standard) {
      const slot = ((tiers.engines[engine] ??= {}).standard ??= {});
      slot.model = model;
      done.push(`Herdr: ${engine} standard worker -> ${model}`);
    }
    writeJson(files.tiers, tiers);
  }
  return done;
}
