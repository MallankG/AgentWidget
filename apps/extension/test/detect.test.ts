import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chatgpt, STOP_GLYPH } from "../src/detect/chatgpt.ts";
import { claude } from "../src/detect/claude.ts";
import { gemini, LOST_MS, STUCK_MS } from "../src/detect/gemini.ts";
import { isStopLabel } from "../src/detect/shared.ts";
import { STILL, type Detected, type Detector } from "../src/detect/types.ts";

const FIXTURES = join(import.meta.dirname, "fixtures");
const load = (file: string): Document =>
  new DOMParser().parseFromString(readFileSync(join(FIXTURES, `${file}.html`), "utf8"), "text/html");

const CASES: Record<string, [Detector, Record<string, [Detected, string]>]> = {
  chatgpt: [chatgpt, {
    idle: ["idle", "composer"],
    working: ["working", "stop-testid"],
    "working-streaming-only": ["working", "streaming-attribute"],
    "new-layout-idle-de": ["idle", "composer"],
    "new-layout-working-de": ["working", "stop-glyph"],
    "label-only-ja": ["working", "stop-label"],
    login: ["unknown", "no-composer"],
    redesign: ["unknown", "no-composer"],
  }],
  claude: [claude, {
    idle: ["idle", "composer"],
    working: ["working", "stop-testid"],
    "working-streaming-only": ["working", "streaming-attribute"],
    "working-fr": ["working", "stop-testid"],
    "label-only-fr": ["working", "stop-label"],
    "idle-ko": ["idle", "composer"],
    login: ["unknown", "no-composer"],
    redesign: ["unknown", "no-composer"],
  }],
  gemini: [gemini, {
    idle: ["idle", "composer"],
    working: ["working", "stop-class"],
    "working-es": ["working", "stop-icon"],
    "label-only-es": ["working", "stop-label"],
    "idle-mic-ja": ["idle", "composer"],
    "stuck-stop": ["working", "stop-class"], // not quiet yet
    login: ["unknown", "no-composer"],
    redesign: ["unknown", "no-composer"],
  }],
};

for (const [site, [detector, cases]] of Object.entries(CASES)) {
  describe(site, () => {
    it("has a case for every fixture", () => {
      const files = readdirSync(join(FIXTURES, site)).map((f) => f.replace(".html", "")).sort();
      expect(Object.keys(cases).sort()).toEqual(files);
    });
    for (const [name, [state, signal]] of Object.entries(cases)) {
      it(`${name} is ${state}`, () => {
        expect(detector.detect(load(`${site}/${name}`), STILL)).toEqual({ state, signal });
      });
    }
    it("says unknown, not idle, when a reply grows without any signal we know", () => {
      expect(detector.detect(load(`${site}/idle`), { quietMs: 0, growing: true }).state).toBe("unknown");
    });
    it("ignores a stop button that is hidden", () => {
      const doc = load(`${site}/working`);
      for (const b of doc.querySelectorAll("[data-testid*=stop], .stop")) b.setAttribute("hidden", "");
      for (const s of doc.querySelectorAll('[data-is-streaming="true"]')) s.setAttribute("data-is-streaming", "false");
      expect(detector.detect(doc, STILL).state).toBe("idle");
    });
    it("is unknown on an empty page", () => {
      expect(detector.detect(document.implementation.createHTMLDocument(""), STILL).state).toBe("unknown");
    });
  });
}

describe("chatgpt markers seen live by others", () => {
  it.each([
    '<button data-stop-generating></button>',
    '<button data-testid="composer-stop-button"></button>',
    `<button><svg><path d="${STOP_GLYPH}"></path></svg></button>`,
  ])("%s", (button) => {
    const doc = load("chatgpt/new-layout-idle-de");
    doc.querySelector("form")!.insertAdjacentHTML("beforeend", button);
    expect(chatgpt.detect(doc, STILL).state).toBe("working");
  });
});

describe("gemini's stop icon can stick", () => {
  const stuck = load("gemini/stuck-stop");
  it("is idle once the reply is complete and still", () => {
    expect(gemini.detect(stuck, { quietMs: STUCK_MS - 1, growing: false }).state).toBe("working");
    expect(gemini.detect(stuck, { quietMs: STUCK_MS, growing: false }).state).toBe("idle");
  });
  it("is unknown after a long silence with no sign the reply is complete", () => {
    const doc = load("gemini/working");
    expect(gemini.detect(doc, { quietMs: LOST_MS - 1, growing: false }).state).toBe("working");
    expect(gemini.detect(doc, { quietMs: LOST_MS, growing: false }).state).toBe("unknown");
  });
  it("knows when the icon is shown", () => {
    expect(gemini.stopShown!(stuck)).toBe(true);
    expect(gemini.stopShown!(load("gemini/idle"))).toBe(false);
  });
});

describe("stop labels", () => {
  it.each([
    "Stop generating", "Stop response (Esc)", "STOP", "停止", "停止生成", "生成を停止", "응답 중지", "Antwort stoppen",
    "Arrêter la génération", "Detener", "Parar de gerar", "Interrompi risposta", "Остановить", "إيقاف الاستجابة", "Zatrzymaj",
  ])("accepts %s", (label) => expect(isStopLabel(label)).toBe(true));
  it.each([
    null, "", "Stopwatch", "Send", "Don't stop", "Stop dictation", "Stop voice mode", "Stop reading aloud", "停止朗读", "停止录音",
    "음성 중지", "Diktat beenden", "Arrêter la dictée", "Detener grabación", "Parada", "Остановить запись",
  ])("rejects %s", (label) => expect(isStopLabel(label)).toBe(false));
});
