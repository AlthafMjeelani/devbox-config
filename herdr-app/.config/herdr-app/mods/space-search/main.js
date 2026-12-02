// Ctrl+F: fuzzy-search project folders in a Herdr dialog and switch to (or create) a space.
// Mirrors ~/.config/zsh/herdr-sessionizer.sh without running fzf inside a terminal pane.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { checking, closeOverlay, exec, home, notify, props, run, spaces, theme } from "herdr";

const CACHE_KEY = "__spaceSearchFoldersV2";
const ROW_H = 48;
const ROW_GAP = 2;

const SCAN_SCRIPT = [
  "import os",
  "roots = [r for r in ['/Volumes/PortableSSD/dev', os.path.expanduser('~/dev')] if os.path.isdir(r)]",
  "if not roots: roots = [os.path.expanduser('~')]",
  "skip = {'node_modules', 'Pods', 'build', 'dist'}",
  "seen = {}",
  "for root in roots:",
  "    stack = [(root, 0)]",
  "    while stack:",
  "        cur, d = stack.pop()",
  "        real = os.path.realpath(cur)",
  "        if real not in seen or (cur.startswith('/Volumes/') and not seen[real].startswith('/Volumes/')) or len(cur) < len(seen[real]):",
  "            seen[real] = cur",
  "        if d >= 5: continue",
  "        try:",
  "            with os.scandir(cur) as it:",
  "                for e in it:",
  "                    if e.is_dir(follow_symlinks=False) and not e.name.startswith('.') and e.name not in skip:",
  "                        stack.append((e.path, d + 1))",
  "        except OSError:",
  "            pass",
  "for p in sorted(seen.values()):",
  "    print(p)",
].join("\n");

const normalizePath = (p) => (!p || p === "/" ? p || "" : p.replace(/\/+$/, ""));

const baseName = (p) => {
  const clean = normalizePath(p);
  if (!clean || clean === "/") return clean || "/";
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(idx + 1) : clean;
};

const displayPath = (p, userHome) => {
  if (!p) return "";
  if (userHome && (p === userHome || p.startsWith(`${userHome}/`))) return `~${p.slice(userHome.length)}`;
  return p;
};

function relativeLabel(path, userHome) {
  const prefixes = ["/Volumes/PortableSSD/dev", userHome ? `${userHome}/dev` : null, userHome].filter(Boolean);
  for (const prefix of prefixes) {
    if (path === prefix) return displayPath(path, userHome);
    if (path.startsWith(`${prefix}/`)) return path.slice(prefix.length + 1);
  }
  return path;
}

function makeItem(path, userHome) {
  const name = baseName(path);
  const label = relativeLabel(path, userHome);
  const depth = label.includes("/") ? label.split("/").length : label === displayPath(path, userHome) ? 0 : 1;
  return {
    path,
    name,
    nameLower: name.toLowerCase(),
    label,
    labelLower: label.toLowerCase(),
    depth,
  };
}

function scoreString(text, lower, q, isBasename) {
  const subIdx = lower.indexOf(q);
  if (subIdx >= 0) {
    let score = isBasename ? 950 : 600;
    if (isBasename && subIdx === 0) score += 250;
    if (isBasename && lower === q) score += 300;
    if (subIdx === 0 || "/-_.".includes(lower[subIdx - 1])) score += 120;
    return score - subIdx * 0.5;
  }

  let qi = 0;
  let score = isBasename ? 220 : 80;
  let prevMatch = -2;
  for (let i = 0; i < lower.length && qi < q.length; i++) {
    if (lower[i] === q[qi]) {
      score += 12;
      if (i === prevMatch + 1) score += 26;
      if (i === 0 || "/-_.".includes(lower[i - 1])) score += 30;
      else if (text[i] >= "A" && text[i] <= "Z") score += 18;
      prevMatch = i;
      qi++;
    }
  }
  if (qi < q.length) return null;
  return score - lower.length * 0.1;
}

// Score a query token against both the folder's basename and its relative path.
function scoreToken(item, token) {
  if (!token) return 0;
  const q = token.toLowerCase();
  const nameScore = scoreString(item.name, item.nameLower, q, true);
  const labelScore = scoreString(item.label, item.labelLower, q, false);
  if (nameScore === null && labelScore === null) return null;
  return Math.max(nameScore ?? -Infinity, labelScore ?? -Infinity);
}

function matchFolder(item, tokens) {
  if (!tokens.length) return 0;
  let total = 0;
  for (const token of tokens) {
    const s = scoreToken(item, token);
    if (s === null) return null;
    total += s;
  }
  const worktreePenalty = item.nameLower.endsWith(".worktrees") ? 120 : 0;
  return total - item.depth * 280 - item.label.length * 0.25 - worktreePenalty;
}

async function resolveRealpath(paths) {
  if (!paths.length) return new Map();
  const r = await exec("python3", [
    "-c",
    "import json, os, sys\nprint(json.dumps({p: os.path.realpath(p) for p in sys.argv[1:]}))",
    ...paths,
  ]);
  if (r.code !== 0) return new Map();
  try {
    return new Map(Object.entries(JSON.parse(r.stdout)));
  } catch {
    return new Map();
  }
}

export default class SpaceSearch extends View {
  init(_props, cx) {
    this.userHome = home();
    this.query = "";
    this.at = 0;
    this.scroll = VirtualListScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Search project folders…" });
    this.inputFocused = true;
    this.loading = false;
    this.opening = false;
    this.error = null;
    this.folders = globalThis[CACHE_KEY] ?? [];
    this.spaceRealpaths = new Map();

    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.at = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.openSelected(cx));
    this.input.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });

    this.input.focus();
    if (checking()) return;

    cx.timer.after(40, () => {
      if (!this.released) this.input.focus();
    });

    this.loading = this.folders.length === 0;
    this.load(cx);
  }

  async close() {
    this.released = true;
    this.input?.release();
    this.scroll?.release();
  }

  dismiss() {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const spaceFolders = spaces().filter((s) => !s.machine && s.folder).map((s) => s.folder);
        const [scanRes, realMap] = await Promise.all([
          exec("python3", ["-c", SCAN_SCRIPT]),
          resolveRealpath(spaceFolders),
        ]);
        if (this.released) return;
        this.spaceRealpaths = realMap;
        if (scanRes.code !== 0) {
          this.error = scanRes.stderr?.trim() || `Folder scan exited ${scanRes.code}`;
        } else {
          const parsed = scanRes.stdout
            .split("\n")
            .map((line) => normalizePath(line.trim()))
            .filter(Boolean)
            .map((path) => makeItem(path, this.userHome));
          this.folders = parsed;
          globalThis[CACHE_KEY] = parsed;
          this.error = null;
        }
      } catch (err) {
        if (!this.released) this.error = String(err);
      } finally {
        if (!this.released) {
          this.loading = false;
          cx.notify();
        }
      }
    });
  }

  spaceIndexByFolder() {
    const byNorm = new Map();
    const byReal = new Map();
    for (const s of spaces()) {
      if (s.machine || !s.folder) continue;
      const norm = normalizePath(s.folder);
      if (!byNorm.has(norm)) byNorm.set(norm, s);
      const real = this.spaceRealpaths.get(s.folder);
      if (real && !byReal.has(real)) byReal.set(real, s);
    }
    return { byNorm, byReal };
  }

  filteredRows() {
    const { byNorm, byReal } = this.spaceIndexByFolder();
    const tokens = this.query.trim().split(/\s+/).filter(Boolean);
    const findSpace = (path) => byNorm.get(path) ?? byReal.get(path) ?? null;

    if (!tokens.length) {
      const open = [];
      const rest = [];
      for (const item of this.folders) {
        const space = findSpace(item.path);
        if (space) open.push({ ...item, space });
        else rest.push({ ...item, space: null });
      }
      open.sort((a, b) => Number(b.space.active) - Number(a.space.active) || a.path.localeCompare(b.path));
      return [...open, ...rest];
    }

    const scored = [];
    for (const item of this.folders) {
      const score = matchFolder(item, tokens);
      if (score === null) continue;
      const space = findSpace(item.path);
      scored.push({ ...item, space, score: score + (space ? 35 : 0) });
    }
    scored.sort((a, b) => b.score - a.score || a.depth - b.depth || a.label.localeCompare(b.label));
    return scored;
  }

  openPath(dir, cx) {
    if (!dir || this.opening) return;
    this.opening = true;
    const cleanDir = normalizePath(dir);
    const localSpaces = spaces().filter((s) => !s.machine);
    const direct = localSpaces.find((s) => s.folder && normalizePath(s.folder) === cleanDir);
    if (direct) {
      this.dismiss();
      run("space.select", { id: direct.id });
      return;
    }

    cx.spawn(async () => {
      try {
        const spaceFolders = localSpaces.map((s) => s.folder).filter(Boolean);
        const realMap = await resolveRealpath([cleanDir, ...spaceFolders]);
        const targetReal = realMap.get(cleanDir) ?? cleanDir;
        const match = localSpaces.find((s) => s.folder && (realMap.get(s.folder) ?? normalizePath(s.folder)) === targetReal);
        this.dismiss();
        if (match) {
          run("space.select", { id: match.id });
        } else {
          run("space.new", { name: baseName(cleanDir), folder: cleanDir });
        }
      } catch (err) {
        this.opening = false;
        notify({ title: "Search spaces", body: String(err), level: "error" });
      }
    });
  }

  openSelected(cx) {
    const rows = this.filteredRows();
    const chosen = rows[this.at] ?? rows[0];
    if (chosen) this.openPath(chosen.path, cx);
  }

  move(delta, rows, cx) {
    if (!rows.length) return;
    this.at = (this.at + delta + rows.length * 100) % rows.length;
    const itemTop = this.at * (ROW_H + ROW_GAP);
    const itemBottom = itemTop + ROW_H;
    const offsetY = this.scroll.offset()?.y ?? 0;
    const viewH = this.scroll.viewport_size()?.height ?? 0;
    if (viewH <= 0 || itemTop < offsetY) {
      this.scroll.scroll_to_item(this.at, "top");
    } else if (itemBottom > offsetY + viewH) {
      this.scroll.scroll_to_item(this.at, "center");
    }
    cx.notify();
  }

  key(e, rows, cx) {
    const k = e.key;
    if (k === "escape" || (k === "f" && e.modifiers.control)) {
      cx.stop_propagation();
      this.dismiss();
      return;
    }
    if (k === "enter") {
      cx.stop_propagation();
      this.openSelected(cx);
      return;
    }
    if (k === "down" || (e.modifiers.control && (k === "n" || k === "j"))) {
      cx.stop_propagation();
      this.move(1, rows, cx);
      return;
    }
    if (k === "up" || (e.modifiers.control && (k === "p" || k === "k"))) {
      cx.stop_propagation();
      this.move(-1, rows, cx);
      return;
    }
    if (k === "pagedown") {
      cx.stop_propagation();
      this.move(8, rows, cx);
      return;
    }
    if (k === "pageup") {
      cx.stop_propagation();
      this.move(-8, rows, cx);
    }
  }

  renderRow(t, item, selected) {
    const s = item.space;
    const isActive = Boolean(s?.active);
    const badge = isActive ? "active" : s ? "open" : null;
    const shownPath = displayPath(item.path, this.userHome);

    return v_flex()
      .id(`ss-${item.path}`)
      .w_full()
      .h(ROW_H)
      .flex_none()
      .px(10)
      .justify_center()
      .gap(2)
      .rounded(7)
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((st) => st.bg(t.hover)))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .min_w(0)
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(13).text_color(t.foreground).child(item.label))
          .when(Boolean(badge), (el) =>
            el.child(
              div()
                .flex_none()
                .px(6)
                .py(1)
                .rounded(4)
                .bg(isActive ? t.accent : t.surface)
                .text_size(10.5)
                .text_color(isActive ? (t.accent_foreground ?? "#ffffff") : t.accent)
                .child(badge),
            ),
          ),
      )
      .child(div().truncate().text_size(11.5).text_color(t.dim).child(shownPath));
  }

  render() {
    const t = theme();
    this.query = this.input.value();
    const rows = this.filteredRows();
    this.at = rows.length ? Math.max(0, Math.min(this.at, rows.length - 1)) : 0;

    const countText = this.loading
      ? "Scanning folders…"
      : this.query.trim()
        ? `${rows.length} / ${this.folders.length} folders`
        : `${this.folders.length} folders`;

    return v_flex()
      .id("space-search")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, rows, cx))
      .size_full()
      .min_h(0)
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Open space"))
          .child(div().text_size(11).text_color(t.dim).child(countText))
          .child(
            div()
              .id("space-search-esc")
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.dismiss())
              .child("Esc"),
          ),
      )
      .child(
        h_flex()
          .h(36)
          .flex_none()
          .px(10)
          .gap(8)
          .items_center()
          .rounded(8)
          .border_1()
          .border_color(this.inputFocused ? t.accent : t.input)
          .bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none().text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)),
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().px(4).text_size(12).text_color(t.blocked).child(this.error)),
      )
      .child(
        div()
          .relative()
          .flex_1()
          .min_h(0)
          .when(rows.length === 0, (el) =>
            el.child(
              div()
                .p(12)
                .text_size(12.5)
                .text_color(t.dim)
                .child(this.loading ? "Scanning project folders…" : "No matching folders."),
            ),
          )
          .when(rows.length > 0, (el) =>
            el
              .child(
                v_virtual_list(
                  "ss-list",
                  rows.length,
                  ROW_H + ROW_GAP,
                  (i) => rows[i].path,
                  ({ start, end }) =>
                    rows
                      .slice(start, end)
                      .map((item, offset) =>
                        div()
                          .w_full()
                          .pb(ROW_GAP)
                          .child(this.renderRow(t, item, start + offset === this.at)),
                      ),
                )
                  .size_full()
                  .track_scroll(this.scroll)
                  .on_item_click((key, _e, cx) => this.openPath(key, cx)),
              )
              .child(Scrollbar.vertical("ss-list").viewport_from_layout().absolute().inset_0()),
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .pt(8)
          .border_t(1)
          .border_color(t.border)
          .justify_between()
          .text_size(11)
          .text_color(t.dim)
          .child("↑↓ / Ctrl+N,P choose · ↵ open or switch space")
          .child("Esc / Ctrl+F close"),
      );
  }
}
