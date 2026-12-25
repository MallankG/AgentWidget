import { isTauri } from "@tauri-apps/api/core";
import type { Bridge } from "./types.ts";

export * from "./types.ts";

/** The mock is a separate chunk that never loads inside the real app. */
export async function connectBridge(): Promise<Bridge> {
  if (isTauri()) return (await import("./tauri.ts")).createTauriBridge();
  return (await import("./mock.ts")).installMockBridge();
}
