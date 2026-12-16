// Show plan quota for the current model's provider in Pi's footer, using `ai-usage --json`.
//   openai-codex -> Codex quota    anthropic -> Claude quota    other providers -> nothing
// For openai-codex it also records Pi's remaining quota for herdr-worker's budget check.
// Claude is display only: ai-usage may serve it from a cache that is hours old, and Pi can bill
// Claude requests as extra usage rather than plan quota.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REFRESH_MS = 3 * 60_000;
const AGENTS: Record<string, string> = { "openai-codex": "Codex", anthropic: "Claude" };

export type Window = { limit: string; used: number };
type Pool = { agent: string; pool: string; usageIncomplete?: boolean; rows: { limit: string; used: number | null }[] };

// The quota windows for a provider. With several accounts, the most used figure of each window wins,
// because the extension cannot tell which account Pi signed in with.
export function windowsFor(pools: Pool[], provider: string): { agent: string; windows: Window[]; complete: boolean } | undefined {
  const agent = AGENTS[provider];
  if (!agent) return undefined;
  const mine = pools.filter((p) => p.agent === agent && p.pool === "default");
  const worst = new Map<string, number>();
  let complete = mine.length > 0;
  for (const p of mine) {
    if (p.usageIncomplete) complete = false;
    for (const r of p.rows) {
      if (typeof r.used !== "number") { complete = false; continue; }
      worst.set(r.limit, Math.max(worst.get(r.limit) ?? 0, r.used));
    }
  }
  const windows = ["5h", "7d"].filter((l) => worst.has(l)).map((limit) => ({ limit, used: worst.get(limit)! }));
  return windows.length ? { agent, windows, complete } : undefined;
}

export function bar(used: number, width = 10): string {
  const filled = Math.min(width, Math.max(0, Math.round((used / 100) * width)));
  return "▓".repeat(filled) + "░".repeat(width - filled);
}

export const level = (used: number): "error" | "warning" | "dim" => (used >= 90 ? "error" : used >= 70 ? "warning" : "dim");

// Set or remove the `pi` entry, keeping every other provider's entry in the file.
export function writeUsage(file: string, remaining: number | undefined, now = new Date()): void {
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  if (remaining === undefined) {
    if (!("pi" in data)) return;
    delete data.pi;
  } else data.pi = { remaining_pct: remaining, observed_at: now.toISOString() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

export default function (pi: ExtensionAPI) {
  // herdr-worker reads this variable; commands Pi runs inherit it.
  const file = process.env.DEVBOX_USAGE_FILE || path.join(os.homedir(), ".local/state/devbox/usage.json");
  process.env.DEVBOX_USAGE_FILE = file;

  let timer: ReturnType<typeof setInterval> | undefined;
  let latest = 0; // only the newest refresh may update the footer

  async function refresh(ctx: ExtensionContext) {
    const run = ++latest;
    const provider = ctx.model?.provider ?? "";
    if (!AGENTS[provider]) {
      ctx.ui.setStatus("usage", undefined);
      writeUsage(file, undefined);
      return;
    }
    const result = await pi.exec("ai-usage", ["--json"], { timeout: 60_000 });
    if (run !== latest) return;
    let found: ReturnType<typeof windowsFor>;
    try { found = result.code === 0 ? windowsFor(JSON.parse(result.stdout), provider) : undefined; } catch {}
    if (!found) { ctx.ui.setStatus("usage", undefined); return; }
    const theme = ctx.ui.theme;
    const parts = found.windows.map((w) => theme.fg(level(w.used), `${w.limit} ${bar(w.used)} ${Math.round(w.used)}%`));
    ctx.ui.setStatus("usage", `${theme.fg("dim", found.agent)}  ${parts.join("   ")}`);
    const live = provider === "openai-codex" && found.complete;
    writeUsage(file, live ? Math.round(100 - Math.max(...found.windows.map((w) => w.used))) : undefined);
  }

  // Never await: ai-usage takes seconds, and Pi must stay responsive. A failed refresh is not an error.
  const update = (ctx: ExtensionContext) => { if (ctx.hasUI) void refresh(ctx).catch(() => {}); };

  pi.on("session_start", async (_event, ctx) => {
    clearInterval(timer);
    timer = setInterval(() => update(ctx), REFRESH_MS);
    update(ctx);
  });
  pi.on("model_select", async (_event, ctx) => update(ctx));
  pi.on("agent_settled", async (_event, ctx) => update(ctx));
  pi.on("session_shutdown", async () => { clearInterval(timer); latest++; });
}
