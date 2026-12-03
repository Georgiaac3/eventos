// Runs a program from the project's Python virtualenv, e.g. `node scripts/venv.mjs alembic upgrade head`.
// The venv keeps its programs in .venv/bin on Mac/Linux and in .venv\Scripts on Windows.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";

export function venvTool(name) {
  const win = process.platform === "win32";
  const file = resolve(".venv", win ? "Scripts" : "bin", win ? `${name}.exe` : name);
  if (!existsSync(file)) {
    console.error(`Can't find ${file}. Set up the Python environment first: see "Run locally" in README.md.`);
    process.exit(1);
  }
  return file;
}

if (basename(process.argv[1] ?? "") === "venv.mjs") {
  const [name, ...args] = process.argv.slice(2);
  const r = spawnSync(venvTool(name), args, { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
