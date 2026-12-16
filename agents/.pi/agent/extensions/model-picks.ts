// /pick          choose models per provider: Space adds or removes, d sets the provider's default,
//                Enter switches to the highlighted model now (and adds it), Esc saves and closes.
//                / searches: type part of a name, Enter keeps the results, Esc clears the search.
// /provider <p>  switch to that provider's default model.
// Selecting a model you did not choose only warns: Tab in Pi's /model still reaches every signed-in model.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, Key, matchesKey } from "@earendil-works/pi-tui";
import { addModel, apply, filterModels, loadPicks, removeModel, savePicks, setDefault, type Picks } from "../lib/model-picks";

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
      let query = "";
      let typing = false;
      let use: (typeof models)[number] | undefined;
      await ctx.ui.custom<void>((tui, theme, keybindings, done) => ({
        render(width: number) {
          const shown = filterModels(models, query);
          const start = Math.max(0, Math.min(index - ROWS / 2, shown.length - ROWS));
          const rows = shown.slice(start, start + ROWS).map((m, i) => {
            const chosen = picks.providers[m.provider];
            const mark = chosen?.default === m.id ? "★" : chosen?.models.includes(m.id) ? "✓" : " ";
            const here = start + i === index;
            const text = `${here ? "›" : " "} [${mark}] ${m.provider}/${m.id}`.slice(0, width);
            return here ? theme.fg("accent", text) : text;
          });
          const keys = typing
            ? "[Enter] keep results  [Space] add/remove  [Esc] clear"
            : "[/] search  [Space] add/remove  [d] default  [Enter] use now  [Esc] " + (query ? "clear" : "save");
          return [
            theme.fg("accent", theme.bold("Models  ✓ chosen  ★ default")),
            ...(typing || query ? [`Search: ${query}${typing ? "▌" : ""}`.slice(0, width)] : []),
            ...(rows.length ? rows : ["  no matching models"]),
            theme.fg("dim", `${rows.length ? index + 1 : 0}/${shown.length}  ${keys}`.slice(0, width)),
          ];
        },
        handleInput(data: string) {
          const shown = filterModels(models, query);
          const m = shown[index];
          const typed = decodePrintableKey(data) ?? (data.length === 1 && data > " " && data <= "~" ? data : undefined);
          const search = (next: string) => { query = next; index = 0; };
          if (keybindings.matches(data, "tui.select.up")) index = (index + shown.length - 1) % (shown.length || 1);
          else if (keybindings.matches(data, "tui.select.down")) index = (index + 1) % (shown.length || 1);
          else if (matchesKey(data, Key.space)) {
            if (!m) return;
            (picks.providers[m.provider]?.models.includes(m.id) ? removeModel : addModel)(picks, m.provider, m.id);
            changed = true;
          } else if (keybindings.matches(data, "tui.select.cancel")) {
            // Esc clears a search first, so it never closes the screen by surprise.
            if (!typing && !query) return done();
            typing = false;
            search("");
          } else if (typing) {
            if (matchesKey(data, Key.backspace)) search(query.slice(0, -1));
            else if (keybindings.matches(data, "tui.select.confirm")) typing = false;
            else if (typed) search(query + typed);
          } else if (matchesKey(data, "/")) typing = true;
          else if (matchesKey(data, "d")) { if (m) { setDefault(picks, m.provider, m.id); changed = true; } }
          else if (keybindings.matches(data, "tui.select.confirm")) {
            if (!m) return;
            // Using a model also chooses it, so switching never triggers the "not chosen" warning.
            if (!picks.providers[m.provider]?.models.includes(m.id)) { addModel(picks, m.provider, m.id); changed = true; }
            use = m;
            return done();
          }
          tui.requestRender();
        },
        invalidate() {},
      }));

      if (changed) {
        try {
          const lines = apply(picks, models.map((m) => m.provider));
          savePicks(picks);
          // Pi reads its model list only at startup, and an extension cannot refresh it.
          ctx.ui.notify(["Model picks saved", ...lines, "Restart pi to update Ctrl+L and Ctrl+P: /quit, then pi"].join("\n"), "info");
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
