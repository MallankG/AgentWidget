import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

export const REPO = resolve(import.meta.dirname, "../../../..");

let found: string | undefined;
export function appBinary(): string {
  if (process.env.AW_APP) return resolve(process.env.AW_APP);
  found ??= (JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], { cwd: REPO, encoding: "utf8", maxBuffer: 1e8 })) as { target_directory: string }).target_directory;
  return join(found, "release/agentwidget");
}
