// /pick          choose models per provider: Space adds or removes, d sets the provider's default,
//                Enter switches to the highlighted model now (and adds it), Esc saves and closes.
// /provider <p>  switch to that provider's default model.
// Selecting a model you did not choose only warns: Tab in Pi's /model still reaches every signed-in model.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey } from "@earendil-works/pi-tui";
import { addModel, apply, loadPicks, removeModel, savePicks, setDefault, type Picks } from "../lib/model-picks";

const ROWS = 16;

export default function (pi: ExtensionAPI) {
  // A broken picks file is reported once and leaves Pi usable.
  const load = (ctx: ExtensionContext): Picks | undefined => {
    try { return loadPicks(); }
    catch (e) { ctx.ui.notify((e as Error).message, "error"); return undefined; }
  };

  pi.registerCommand("pick", {
    description: "Choose models and a default per provider",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return ctx.ui.notify("/pick needs the interactive screen", "error");
      const picks = load(ctx);
      if (!picks) return;
      const models = ctx.modelRegistry.getAvailable()
        .map((m) => ({ provider: m.provider, id: m.id }))
        .sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
      if (!models.length) return ctx.ui.notify("No models: sign in with /login first", "error");

      let index = 0;
      let changed = false;
      let use: (typeof models)[number] | undefined;
      await ctx.ui.custom<void>((tui, theme, keybindings, done) => ({
        render(width: number) {
          const start = Math.max(0, Math.min(index - ROWS / 2, models.length - ROWS));
          const rows = models.slice(start, start + ROWS).map((m, i) => {
            const chosen = picks.providers[m.provider];
            const mark = chosen?.default === m.id ? "★" : chosen?.models.includes(m.id) ? "✓" : " ";
            const here = start + i === index;
            const text = `${here ? "›" : " "} [${mark}] ${m.provider}/${m.id}`.slice(0, width);
            return here ? theme.fg("accent", text) : text;
          });
          return [
            theme.fg("accent", theme.bold("Models  ✓ chosen  ★ default")),
            ...rows,
            theme.fg("dim", `${index + 1}/${models.length}  [Space] add/remove  [d] default  [Enter] use now  [Esc] save`.slice(0, width)),
          ];
        },
        handleInput(data: string) {
          const m = models[index];
          if (keybindings.matches(data, "tui.select.up")) index = (index + models.length - 1) % models.length;
          else if (keybindings.matches(data, "tui.select.down")) index = (index + 1) % models.length;
          else if (matchesKey(data, Key.space)) {
            (picks.providers[m.provider]?.models.includes(m.id) ? removeModel : addModel)(picks, m.provider, m.id);
            changed = true;
          } else if (matchesKey(data, "d")) { setDefault(picks, m.provider, m.id); changed = true; }
          else if (keybindings.matches(data, "tui.select.confirm")) {
            // Using a model also chooses it, so switching never triggers the "not chosen" warning.
            if (!picks.providers[m.provider]?.models.includes(m.id)) { addModel(picks, m.provider, m.id); changed = true; }
            use = m;
            return done();
          } else if (keybindings.matches(data, "tui.select.cancel")) return done();
          tui.requestRender();
        },
        invalidate() {},
      }));

      if (changed) {
        try {
          const lines = apply(picks, models.map((m) => m.provider));
          savePicks(picks);
          ctx.ui.notify(["Model picks saved", ...lines].join("\n"), "info");
        } catch (e) { return ctx.ui.notify((e as Error).message, "error"); }
      }
      // After saving, so the switch sees the new picks.
      if (use) {
        const model = ctx.modelRegistry.find(use.provider, use.id);
        if (!model || !(await pi.setModel(model))) ctx.ui.notify(`${use.provider}/${use.id} is not available: check /login`, "error");
      }
    },
  });

  pi.registerCommand("provider", {
    description: "Switch to a provider's default model",
    handler: async (args, ctx) => {
      const picks = load(ctx);
      if (!picks) return;
      const name = args.trim();
      const chosen = picks.providers[name];
      if (!chosen) return ctx.ui.notify(`Usage: /provider <${Object.keys(picks.providers).join("|") || "run /pick first"}>`, "warning");
      const model = ctx.modelRegistry.find(name, chosen.default);
      if (!model || !(await pi.setModel(model))) ctx.ui.notify(`${name}/${chosen.default} is not available: check /login`, "error");
    },
  });

  pi.on("model_select", async (event, ctx) => {
    if (event.source === "restore") return;
    const chosen = load(ctx)?.providers[event.model.provider];
    if (chosen && !chosen.models.includes(event.model.id))
      ctx.ui.notify(`${event.model.id} is not one of your chosen models (/pick to change)`, "warning");
  });
}
