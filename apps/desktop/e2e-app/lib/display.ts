// One virtual screen with a window manager and a compositor (for see-through windows).
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { appBinary } from "./paths.ts";
import { until } from "./wait.ts";

export default async function setup(project: TestProject) {
  if (process.platform !== "linux") throw new Error("These tests need Linux.");
  if (!existsSync(appBinary())) throw new Error(`No app at ${appBinary()}. Run: npm run tauri:build -- --no-bundle`);
  const display = `:${90 + (process.pid % 400)}`;
  const children: ChildProcess[] = [];
  const start = (file: string, args: string[]) => {
    const child = spawn(file, args, { env: { ...process.env, DISPLAY: display }, stdio: "ignore" });
    child.on("error", (e) => { console.error(`${file}: ${e.message}`); });
    children.push(child);
  };
  start("Xvfb", [display, "-screen", "0", "1280x800x24", "-nolisten", "tcp"]);
  await until("the display", () => existsSync(`/tmp/.X11-unix/X${display.slice(1)}`));
  start("openbox", []);
  start("picom", ["--backend", "xrender"]);
  project.provide("display", display);
  return () => { for (const child of children.reverse()) child.kill(); };
}

declare module "vitest" {
  export interface ProvidedContext { display: string }
}
