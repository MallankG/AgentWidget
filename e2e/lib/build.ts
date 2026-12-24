// Vitest global setup: builds the real helper and the driver around the real core.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { REPO } from "./sandbox.ts";

const TARGET = process.env.AW_E2E_TARGET ?? join(REPO, "e2e/driver/target");
const exe = process.platform === "win32" ? ".exe" : "";
export const HELPER = join(TARGET, "debug", `agentwidget-hook${exe}`);
export const DRIVER = join(TARGET, "debug", `aw-e2e-driver${exe}`);

export default function setup() {
  const env = { ...process.env, CARGO_TARGET_DIR: TARGET };
  const cargo = (...args: string[]) => execFileSync("cargo", ["build", "--quiet", ...args], { cwd: REPO, env, stdio: "inherit" });
  cargo("-p", "aw-helper");
  cargo("--manifest-path", join(REPO, "e2e/driver/Cargo.toml"));
}
