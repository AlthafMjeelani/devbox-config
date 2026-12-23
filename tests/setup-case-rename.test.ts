import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SETUP = path.resolve(import.meta.dir, "../setup.sh");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "setup-case-"));
fs.writeFileSync(path.join(tmp, "Probe"), "");
const ignoresCase = fs.existsSync(path.join(tmp, "probe"));

// Runs only step 2 of setup.sh, against a throwaway repo and home folder.
const runStep2 = (repo: string, home: string, dry: number) => {
  const src = fs.readFileSync(SETUP, "utf8");
  const helpers = src.slice(src.indexOf("if [ -t 1 ]"), src.indexOf('OS="$(uname -s)"'));
  const step2 = src.slice(src.indexOf("# ---- 2."), src.indexOf("# ---- 3."));
  const script = `set -euo pipefail\nREPO="${repo}"; PKGS=pkg; DRY=${dry}\n${helpers}\n${step2}`;
  const r = Bun.spawnSync(["bash", "-c", script], { env: { ...process.env, HOME: home } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
};
const stow = (repo: string, home: string) =>
  Bun.spawnSync(["stow", "-d", repo, "-t", home, "--no-folding", "-S", "pkg"]).exitCode;

test.skipIf(!Bun.which("stow") || !ignoresCase)("a case-only rename does not block Stow", () => {
  const repo = path.join(tmp, "repo");
  const home = path.join(tmp, "home");
  const dir = path.join(repo, "pkg/docs");
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(dir, "forms.md"), "content");
  expect(stow(repo, home)).toBe(0);
  fs.renameSync(path.join(dir, "forms.md"), path.join(dir, "FORMS.md"));
  expect(stow(repo, home)).not.toBe(0);

  expect(runStep2(repo, home, 1).code).toBe(0);
  expect(fs.readdirSync(path.join(home, "docs"))).toEqual(["forms.md"]);

  const r = runStep2(repo, home, 0);
  expect(r.out).toContain("removed old link ~/docs/FORMS.md");
  expect(r.code).toBe(0);
  expect(stow(repo, home)).toBe(0);
  expect(fs.readdirSync(path.join(home, "docs"))).toEqual(["FORMS.md"]);
  expect(fs.readFileSync(path.join(dir, "FORMS.md"), "utf8")).toBe("content");
});
