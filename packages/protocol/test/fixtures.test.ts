// The Rust tests parse the same files, so a rename on one side fails here or there.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fixture = (name: string) => readFileSync(here(`../../../fixtures/protocol/${name}.json`), "utf8");

/** Type checks each JSON text as a literal, so wrong, missing and extra fields all fail. */
function typeErrors(cases: [type: string, json: string][]): string {
  const dir = mkdtempSync(join(tmpdir(), "aw-types-"));
  try {
    const file = join(dir, "check.ts");
    const source = here("../src/index.ts");
    writeFileSync(file, `import type * as P from ${JSON.stringify(source)};\n` +
      cases.map(([type, json], i) => `export const c${i}: ${type} = ${json};`).join("\n"));
    const run = spawnSync(process.execPath, [
      here("../../../node_modules/typescript/bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck",
      "--module", "esnext", "--moduleResolution", "bundler", "--target", "es2022", "--types", "", "--allowImportingTsExtensions", file,
    ], { encoding: "utf8", cwd: dir });
    return run.status === 0 ? "" : run.stdout + run.stderr || `exit ${run.status}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("fixtures", () => {
  it("match the TypeScript types", () => {
    const client = (JSON.parse(fixture("client-messages")) as { kind: string }[]).filter((m) => m.kind.startsWith("web_"));
    const server = (JSON.parse(fixture("server-messages")) as { kind: string }[]).filter((m) => m.kind !== "reply");
    expect(client.length).toBeGreaterThan(0);
    expect(server.length).toBeGreaterThan(0);
    expect(typeErrors([
      ["P.Snapshot", fixture("snapshot")],
      ["P.Settings", fixture("settings")],
      ["P.Answer[]", fixture("answers")],
      ["P.NativeOut[]", JSON.stringify(client)],
      ["P.NativeIn[]", JSON.stringify(server)],
    ])).toBe("");
  }, 60_000);

  it("would catch a renamed field", () => {
    const renamed = fixture("settings").replace("petsVisible", "pets_visible");
    expect(typeErrors([["P.Settings", renamed]])).toContain("pets_visible");
  }, 60_000);
});
