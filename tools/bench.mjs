// Builds the physics benchmark (bench/main.ts) as an app of its own, app.mrlunev.sand_tilt_bench, into
// dist/app.mrlunev.sand_tilt_bench.tgz.
//
//   node tools/bench.mjs
//
// The project is copied to a temporary folder with bench/main.ts as its entry point and the benchmark's id in the
// manifest, and built there with the project's own busy-cli. Building outside the project also keeps busy-cli off
// filesystems such as exFAT, where it packs a broken archive.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ID = "app.mrlunev.sand_tilt_bench";
const work = mkdtempSync(path.join(os.tmpdir(), "sand-tilt-bench-"));
try {
  for (const entry of ["src", "shared", "types", "package.json", "package-lock.json", "tsconfig.json"]) {
    cpSync(path.join(ROOT, entry), path.join(work, entry), { recursive: true, filter: (f) => !path.basename(f).startsWith("._") });
  }
  symlinkSync(path.join(ROOT, "node_modules"), path.join(work, "node_modules"), "dir");
  cpSync(path.join(ROOT, "bench", "main.ts"), path.join(work, "src", "main.ts"));
  const manifestPath = path.join(work, "src", "appmeta", "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.id = ID;
  manifest.name = "Sand Tilt Bench";
  manifest.description = "Times Sand Tilt's physics on this bar";
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["busy-cli", "build"], {
    cwd: work,
    stdio: "inherit",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  mkdirSync(path.join(ROOT, "dist"), { recursive: true });
  cpSync(path.join(work, "dist", `${ID}.tgz`), path.join(ROOT, "dist", `${ID}.tgz`));
  console.log(`dist/${ID}.tgz`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
