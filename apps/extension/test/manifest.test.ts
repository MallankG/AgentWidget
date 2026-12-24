import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { SITES } from "../src/sites.ts";

const root = join(import.meta.dirname, "..");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const files = (dir: string): string[] =>
  readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(root.length + 1));

describe("the build people install", () => {
  let manifest: chrome.runtime.ManifestV3;
  beforeAll(() => {
    execFileSync(process.execPath, ["build.mjs"], { cwd: root });
    manifest = JSON.parse(read("dist/manifest.json"));
  });

  it("has no site access and no static content script until the user asks", () => {
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.permissions).toEqual(["storage", "scripting", "alarms"]);
    expect(manifest.optional_permissions).toEqual(["nativeMessaging", "notifications"]);
    expect(manifest.optional_host_permissions).toEqual(SITES.map((s) => s.pattern));
    expect(manifest.externally_connectable).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
  });
  it("has the id that the desktop installer uses", () => {
    const hex = createHash("sha256").update(Buffer.from(manifest.key!, "base64")).digest("hex").slice(0, 32);
    const id = [...hex].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");
    expect(id).toBe(read("EXTENSION_ID").trim());
  });
  it("has every file it names, icons in the right size, and a zip", () => {
    for (const f of ["background.js", "content.js", "popup/popup.html", "popup/popup.js", "popup/popup.css", "options/options.html", "options/options.js", "options/options.css"]) {
      expect(existsSync(join(root, "dist", f)), f).toBe(true);
    }
    for (const [size, file] of Object.entries(manifest.icons!)) {
      expect(readFileSync(join(root, "dist", file)).readUInt32BE(16)).toBe(Number(size));
    }
    expect(readFileSync(join(root, `release/agentwidget-extension-${manifest.version}.zip`)).subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");
  });
  it("contains no network calls and no code from strings", () => {
    for (const f of files("dist").filter((f) => f.endsWith(".js"))) {
      expect(read(f), f).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|\beval\(|new Function/);
    }
  });
});

describe("source rules", () => {
  const source = files("src").filter((f) => f.endsWith(".ts"));
  it("turns strings into markup in one place only, for our own pets", () => {
    const users = source.filter((f) => /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/.test(read(f)));
    expect(users).toEqual([join("src", "pets.ts")]);
  });
  it("reads text from a page only for the name of an icon", () => {
    const inPage = source.filter((f) => f.includes("detect") || /content|monitor/.test(f));
    const uses = inPage.flatMap((f) => read(f).split("\n").filter((l) => /textContent|innerText|nodeValue|\.data\b|\.value\b/.test(l)));
    expect(uses).toHaveLength(1);
    expect(uses[0]).toContain("fonticon");
  });
  it("keeps no private key", () => {
    for (const f of files(".").filter((f) => !/node_modules|^target\/|test-results|\.png$|\.zip$|manifest\.test/.test(f))) {
      expect(read(f), f).not.toMatch(/PRIVATE KEY/);
    }
  });
});
