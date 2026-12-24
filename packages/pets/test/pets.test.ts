import { readFileSync } from "node:fs";
import { STATE_PRIORITY, AGENT_LABELS, type AgentKind } from "@agentwidget/protocol";
import { describe, expect, it } from "vitest";
import { PETS, renderPet } from "../src/index.ts";

const agents = Object.keys(AGENT_LABELS) as AgentKind[];
const css = readFileSync(new URL("../src/pets.css", import.meta.url), "utf8");

describe("cast", () => {
  it("has one uniquely named pet per agent", () => {
    expect(Object.keys(PETS).sort()).toEqual([...agents].sort());
    for (const a of agents) expect(PETS[a].agent).toBe(a);
    for (const key of ["name", "id", "accent"] as const) {
      expect(new Set(agents.map((a) => PETS[a][key])).size).toBe(agents.length);
    }
  });

  it("has a palette for every pet", () => {
    for (const a of agents) expect(css).toMatch(new RegExp(`\\.aw-${a}\\s*\\{ --a:`));
  });
});

describe.each(agents)("%s", (agent) => {
  it.each(STATE_PRIORITY)("%s is safe, well formed and self contained", (state) => {
    const svg = renderPet(agent, state);
    expect(svg).toBe(renderPet(agent, state));
    // Works under a strict CSP and next to other pets.
    expect(svg).not.toMatch(/\sid=|\sstyle=|<script|<style|\son\w+=|href|url\(|NaN|undefined/);
    // Every open tag is closed, in order.
    const stack: string[] = [];
    for (const [, close, name, self] of svg.matchAll(/<(\/?)([a-z]+)[^>]*?(\/?)>/g)) {
      if (close) expect(stack.pop()).toBe(name);
      else if (!self) stack.push(name!);
    }
    expect(stack).toEqual([]);
  });

  it("differs in pose, not only in class, for every state", () => {
    const shapes = STATE_PRIORITY.map((s) => renderPet(agent, s).replace(/is-\w+/, ""));
    expect(new Set(shapes).size).toBe(STATE_PRIORITY.length);
  });
});

describe("stylesheet", () => {
  it("loads nothing and turns all motion off on request", () => {
    expect(css).not.toMatch(/url\(|@import/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.aw-pet, \.aw-pet \* \{ animation: none !important/);
  });

  it("only moves forever while working or needing the user", () => {
    for (const line of css.split("\n").filter((l) => l.includes("infinite"))) {
      expect(line).toMatch(/is-working|is-needs_you/);
    }
  });
});
