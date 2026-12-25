import { spawnSync } from "node:child_process";
import { join } from "node:path";
import buildExtension from "./build.ts";
import { REPO, TARGET } from "./real.ts";

export default function build(): void {
  cargo("-p", "aw-helper");
  cargo("--manifest-path", join(REPO, "e2e/driver/Cargo.toml"));
  buildExtension();
}

function cargo(...args: string[]): void {
  const { error, status } = spawnSync("cargo", ["build", "--quiet", ...args], {
    cwd: REPO, env: { ...process.env, CARGO_TARGET_DIR: TARGET }, stdio: "inherit",
  });
  if (error) throw new Error(`These tests need Rust: could not run cargo (${error.message}). See https://rustup.rs`);
  if (status !== 0) throw new Error(`cargo build ${args.join(" ")} failed`);
}
