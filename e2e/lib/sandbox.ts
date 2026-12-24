// Isolated home, config folders, project and environment for one CLI run.
// Nothing here may ever point at the real ~/.claude or ~/.codex, or at a real model API.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
export const REPO = root;

/** Only these come from the machine running the tests. No ANTHROPIC_*, CLAUDE_*, OPENAI_*, CODEX_*, proxies or tokens. */
const ALLOWED = ["PATH", "LANG", "LC_ALL", "TZ", "SHELL", "USER", "LOGNAME", "SystemRoot", "ComSpec", "PATHEXT", "WINDIR"];

export interface Sandbox {
  dir: string;
  home: string;
  claudeDir: string;
  codexDir: string;
  env: Record<string, string>;
  project(name?: string): string;
  cleanup(): void;
}

export function createSandbox(): Sandbox {
  // Codex refuses some features when CODEX_HOME is below the system temp folder, and unix
  // socket paths must stay short, so AW_E2E_TMP can move it.
  const base = process.env.AW_E2E_TMP ?? tmpdir();
  const dir = realpathSync(mkdtempSync(join(base, "awe2e-")));
  const home = join(dir, "home");
  const claudeDir = join(home, ".claude");
  const codexDir = join(home, ".codex");
  for (const d of [home, claudeDir, codexDir, join(dir, "tmp")]) mkdirSync(d, { recursive: true });
  for (const d of [home, claudeDir, codexDir]) {
    if (d.startsWith(join(homedir(), ".claude")) || d.startsWith(join(homedir(), ".codex"))) throw new Error("refusing to use the real config folder");
  }
  const env: Record<string, string> = {};
  for (const k of ALLOWED) if (process.env[k]) env[k] = process.env[k]!;
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: join(dir, "tmp"),
    TERM: "xterm-256color",
    CLAUDE_CONFIG_DIR: claudeDir,
    CODEX_HOME: codexDir,
    NO_PROXY: "127.0.0.1,localhost",
    // Any request that does not go to 127.0.0.1 hits a closed port and fails.
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
  });
  return {
    dir, home, claudeDir, codexDir, env,
    project(name = "demo project") {
      const p = join(dir, name);
      mkdirSync(p, { recursive: true });
      if (!existsSync(join(p, ".git"))) execFileSync("git", ["init", "-q", p], { env });
      return p;
    },
    cleanup() {
      if (process.env.AW_E2E_KEEP) return console.log("kept", dir);
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

export function writeJson(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value, null, 2));
}

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * In cloud containers Claude Code also looks for a login under this fixed home, whatever HOME
 * says. When that home exists, start the CLI in a private mount namespace where it is covered
 * by an empty tmpfs, so the CLI cannot see it. We never list or read it, and the real files
 * are not touched. If it cannot be covered, do not run at all.
 */
const FIXED_HOME = "/home/claude";
export function isolated(file: string, args: string[]): [string, string[]] {
  if (process.platform === "win32" || !existsSync(FIXED_HOME)) return [file, args];
  const script = 'mount -t tmpfs none "$0" && grep -q " $0 .* - tmpfs " /proc/self/mountinfo || exit 97; exec "$@"';
  try {
    execFileSync("unshare", ["-m", "sh", "-c", script, FIXED_HOME, "true"]);
  } catch {
    throw new Error(`cannot hide this machine's login under ${FIXED_HOME}; refusing to run`);
  }
  return ["unshare", ["-m", "sh", "-c", script, FIXED_HOME, file, ...args]];
}
