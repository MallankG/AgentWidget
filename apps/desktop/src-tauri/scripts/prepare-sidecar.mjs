// Builds the hook helper and puts it where Tauri looks for it:
// binaries/agentwidget-hook-<target triple>. Runs before every `tauri dev` and `tauri build`.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../..");
const out = resolve(import.meta.dirname, "../binaries");
const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });

const host = run("rustc", ["-vV"]).match(/^host: (.+)$/m)[1];
const target = process.env.TAURI_ENV_TARGET_TRIPLE || process.argv[2] || host;
const exe = target.includes("windows") ? ".exe" : "";
const targetDir = JSON.parse(run("cargo", ["metadata", "--format-version", "1", "--no-deps"])).target_directory;

function build(triple) {
  const cross = triple !== host;
  run("cargo", ["build", "--release", "-p", "aw-helper", ...(cross ? ["--target", triple] : [])]);
  return join(targetDir, cross ? triple : "", "release", `agentwidget-hook${exe}`);
}

mkdirSync(out, { recursive: true });
const name = (triple) => join(out, `agentwidget-hook-${triple}${exe}`);
if (target === "universal-apple-darwin") {
  // Tauri compiles each half on its own, so it wants those two files as well.
  const halves = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
  for (const half of halves) copyFileSync(build(half), name(half));
  run("lipo", ["-create", "-output", name(target), ...halves.map(name)]);
} else {
  copyFileSync(build(target), name(target));
}
console.log(`Helper ready: ${name(target)}`);
