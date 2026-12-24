// Real hook payloads, with everything that changes between runs replaced.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookCall } from "./hook-hub.ts";
import type { Sandbox } from "./sandbox.ts";

const ROOT = join(import.meta.dirname, "../fixtures");
const slug = (s: string) => s.replace(/[^a-zA-Z0-9]/g, "-");

export function scrub(payload: unknown, sb: Sandbox): any {
  let s = JSON.stringify(payload).replaceAll(sb.dir, "/sandbox").replaceAll(slug(sb.dir), "-sandbox");
  s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "00000000-0000-0000-0000-000000000000")
    .replace(/(toolu|call)_[a-z0-9]+/g, "$1_1")
    .replace(/\/plans\/[\w-]+\.md/g, "/plans/plan.md")
    .replace(/sessions\/\d{4}\/\d\d\/\d\d\/rollout-[\dT-]+?-0000/g, "sessions/2026/01/01/rollout-2026-01-01T00-00-00-0000");
  return JSON.parse(s, (k, v) => (/_ms$|^duration/.test(k) && typeof v === "number" ? 1 : v));
}

/** Field names and types, not values. */
export function shape(v: any): any {
  if (Array.isArray(v)) return v.length ? [shape(v[0])] : [];
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k])]));
  return v === null ? "null" : typeof v;
}

/** Name: event, plus the tool when there is one. First call of each kind wins. */
export function collect(calls: HookCall[], sb: Sandbox) {
  const out: Record<string, any> = {};
  for (const c of calls) {
    const name = c.payload.tool_name ? `${c.event}.${c.payload.tool_name}` : c.event;
    out[name] ??= scrub(c.payload, sb);
  }
  return out;
}

export const UPDATE = !!process.env.AW_UPDATE_FIXTURES;
export function save(agent: string, all: Record<string, any>) {
  mkdirSync(join(ROOT, agent), { recursive: true });
  for (const [n, v] of Object.entries(all)) writeFileSync(join(ROOT, agent, `${n}.json`), JSON.stringify(v, null, 2) + "\n");
}
export function load(agent: string, name: string) {
  const p = join(ROOT, agent, `${name}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined;
}
