import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** Builds dist/, and dist-test/: the same code with the optional permissions already granted. See build.mjs. */
export default function build(): void {
  for (const args of [[], ["--test"]]) {
    execFileSync(process.execPath, ["build.mjs", ...args], { cwd: join(import.meta.dirname, ".."), stdio: "inherit" });
  }
}
