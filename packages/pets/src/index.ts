import type { AgentKind, SessionState } from "@agentwidget/protocol";
import { RIGS, type Rig } from "./cast.ts";

export interface Pet { id: string; name: string; agent: AgentKind; accent: string }

/** Returns trusted inline SVG markup for a pet in a state. Contains no user data. */
export type RenderPet = (agent: AgentKind, state: SessionState) => string;

/** One original character per agent, in the order they are shown. */
export const PETS: Record<AgentKind, Pet> = {
  "claude-code": { id: "axolotl", name: "Fig", agent: "claude-code", accent: "#c2416e" },
  codex: { id: "snail", name: "Tuck", agent: "codex", accent: "#17807c" },
  "gemini-cli": { id: "rabbit", name: "Juno", agent: "gemini-cli", accent: "#7a63c4" },
  "copilot-cli": { id: "frog", name: "Dew", agent: "copilot-cli", accent: "#437f24" },
  cursor: { id: "mushroom", name: "Button", agent: "cursor", accent: "#3b63b5" },
  "chatgpt-web": { id: "hedgehog", name: "Pip", agent: "chatgpt-web", accent: "#8a5a37" },
  "claude-web": { id: "bat", name: "Dusk", agent: "claude-web", accent: "#5a5690" },
  "gemini-web": { id: "pear", name: "Perry", agent: "gemini-web", accent: "#8f6a00" },
};

const g = (cls: string, inner: string) => `<g class="${cls}">${inner}</g>`;
const at = (x: number, y: number, inner: string, extra = "") =>
  `<g transform="translate(${x} ${y})${extra}">${inner}</g>`;

type ArmPose = "rest" | "up" | "type" | "droop" | "lap" | "shrug";
// Drawn for the right side from the shoulder at 0,0. The left arm is mirrored.
const ARM: Record<ArmPose, string> = {
  rest: "M0 0Q8 5 6 14",
  up: "M0 0Q16 -5 18 -27",
  type: "M0 0Q9 4 2 11",
  droop: "M0 0Q5 7 4 14",
  lap: "M0 2Q3 11 -9 12",
  shrug: "M0 0Q8 7 19 -3",
};

/** One arm: ink line, then a thinner coloured line on top. */
function arm(rig: Rig, side: 1 | -1, pose: ArmPose, held = ""): string {
  const [x, y] = side === 1 ? rig.armR : rig.armL;
  const d = ARM[pose];
  const move = side === 1 ? "aw-arm aw-arm-r" : "aw-arm aw-arm-l";
  return at(x, y,
    g(move, `${held}<path class="limb-ink" d="${d}"/><path class="limb ${rig.limb}s" d="${d}"/>`),
    side === 1 ? "" : " scale(-1 1)");
}

type Eyes = "open" | "wide" | "down" | "happy" | "shut" | "spiral" | "side";
const EYE: Record<Eyes, string> = {
  open: `<ellipse class="ink" rx="4.2" ry="5.2"/><circle class="w" cx="1.4" cy="-1.8" r="1.5"/>`,
  wide: `<ellipse class="ink" rx="5.2" ry="6.4"/><circle class="w" cx="1.7" cy="-2.3" r="2"/><circle class="w" cx="-1.5" cy="2.5" r="1"/>`,
  down: `<ellipse class="ink" cy="1" rx="4.4" ry="5"/><circle class="w" cx="-1" cy="3.6" r="1.5"/>`,
  happy: `<path class="l face" d="M-5 2Q0 -6 5 2"/>`,
  shut: `<path class="l face" d="M-5 0Q0 4.5 5 0"/>`,
  spiral: `<circle class="w" r="6.2"/><path class="l face thin" d="M0 0C1.5 -1.5 3 .5 1.5 2C-.5 4 -4 2 -3.5 -1.500C-3 -5 3 -6 5 -2C6.5 2 4 5.5 0 6"/>`,
  side: `<ellipse class="ink" rx="3" ry="3.6"/>`,
};
type Mouth = "smile" | "open" | "small" | "wobble" | "flat" | "sleep";
const MOUTH: Record<Mouth, string> = {
  smile: `<path class="l face" d="M-5 0Q0 5 5 0"/>`,
  open: `<path class="mouth" d="M-6 -1H6Q5 8 0 8Q-5 8 -6 -1Z"/>`,
  small: `<path class="l face" d="M-3 1Q0 3 3 1"/>`,
  wobble: `<path class="l face" d="M-7 3Q-4.5 -2 -2 2T3 2T7 1"/>`,
  flat: `<path class="l face" d="M-4 2H4"/>`,
  sleep: `<ellipse class="ink" cy="2.5" rx="2.2" ry="2.6"/>`,
};

function eyes(rig: Rig, kind: Eyes): string {
  const { cx, eyeY, eyeGap } = rig;
  const spin = kind === "spiral" ? " scale(-1 1)" : "";
  return at(cx - eyeGap, eyeY, EYE[kind]) + at(cx + eyeGap, eyeY, EYE[kind], spin);
}
const mouth = (rig: Rig, kind: Mouth) => at(rig.cx, rig.mouthY, MOUTH[kind]);
const blush = (rig: Rig) => {
  const gap = Math.max(rig.eyeGap + 6, 16.5);
  const y = Math.max(rig.eyeY + 8, rig.mouthY - 1);
  return `<ellipse class="blush" cx="${rig.cx - gap}" cy="${y}" rx="4.5" ry="2.8"/>` +
    `<ellipse class="blush" cx="${rig.cx + gap}" cy="${y}" rx="4.5" ry="2.8"/>`;
};

const standing = (rig: Rig) => rig.feet
  ? `<ellipse class="${rig.limb}" cx="${rig.cx - 13}" cy="110" rx="9" ry="5"/><ellipse class="${rig.limb}" cx="${rig.cx + 13}" cy="110" rx="9" ry="5"/>`
  : "";
const sitting = (rig: Rig) => rig.feet
  ? `<ellipse class="${rig.limb}" cx="${rig.cx - 17}" cy="106" rx="8" ry="8.5"/><ellipse class="${rig.limb}" cx="${rig.cx + 17}" cy="106" rx="8" ry="8.5"/>` +
    `<ellipse class="sole n" cx="${rig.cx - 17}" cy="107" rx="3.6" ry="4"/><ellipse class="sole n" cx="${rig.cx + 17}" cy="107" rx="3.6" ry="4"/>`
  : "";

const LAPTOP =
  `<path class="metal" d="M-30 107H30Q34 107 33 110Q32 113 28 113H-28Q-32 113 -33 110Q-34 107 -30 107Z"/>` +
  `<path class="lid" d="M-22 85H22Q26 85 26.5 89L28 107H-28L-26.5 89Q-26 85 -22 85Z"/>`;
const FLAG =
  `<path class="l pole" d="M18 -18V-58"/><path class="flag" d="M18 -58H42L38 -48L42 -38H18Z"/>` +
  `<path class="tick" d="M23 -48L28 -43L35 -53"/>`;
const STAR = "M0 -7L2 -2.200L7 -2L3 1.300L4.5 6.500L0 3.500L-4.5 6.500L-3 1.300L-7 -2L-2 -2.200Z";
const Z = (s: number) => ["zed-edge", "zed"].map((c) => `<path class="${c}" transform="scale(${s})" d="M-5 -5H5L-5 5H5"/>`).join("");

function confetti(): string {
  const bits: [number, number, string][] = [
    [14, 34, "k1"], [30, 14, "k2"], [50, 5, "k3"], [80, 6, "k1"], [10, 62, "k3"], [120, 70, "k2"], [24, 48, "k2"],
  ];
  return g("aw-confetti", bits.map(([x, y, k], i) =>
    at(x, y, i % 2 ? `<circle class="${k}" r="3.2"/>` : `<rect class="${k}" x="-3.5" y="-2" width="7" height="4.5" rx="1" transform="rotate(${i * 37})"/>`)).join(""));
}

interface Scene { legs: string; face: string; armL: ArmPose; armR: ArmPose; held?: string; over?: string; around?: string }

function scene(rig: Rig, state: SessionState): Scene {
  // Speech marks sit beside the head, kept inside the board.
  const sideX = Math.min(rig.cx + 46, 112);
  const topY = Math.max(rig.top, 20);
  switch (state) {
    case "working": return {
      legs: "", armL: "type", armR: "type",
      face: eyes(rig, "down") + mouth(rig, "small"),
      over: at(rig.cx, 0, LAPTOP + `<circle class="logo" cy="96" r="3.6"/>`),
      around: at(rig.cx, 0, g("aw-keys", `<path class="spark" d="M-37 92L-43 88M-38 100H-45"/><path class="spark" d="M37 92L43 88M38 100H45"/>`)),
    };
    case "needs_you": return {
      legs: standing(rig), armL: "rest", armR: "up",
      face: eyes(rig, "wide") + mouth(rig, "open"),
      around: at(17, 24, g("aw-alert", `<path class="alert" d="M0 -17C10 -17 17 -11 17 -2C17 7 10 12 2 12.500L-3 20L-5 12C-12 10 -17 5 -17 -2C-17 -11 -10 -17 0 -17Z"/><path class="alert-mark" d="M0 -10V-1"/><circle class="alert-dot" cy="6" r="2.7"/>`)),
    };
    case "done": return {
      legs: standing(rig), armL: "up", armR: "up", held: FLAG,
      face: eyes(rig, "happy") + mouth(rig, "open"), around: confetti(),
    };
    case "error": return {
      legs: standing(rig), armL: "droop", armR: "droop",
      face: eyes(rig, "spiral") + mouth(rig, "wobble"),
      around: at(rig.cx, topY - 6, g("aw-stars",
        `<path class="orbit" d="M-26 0A26 7 0 0 1 26 0"/>` +
        at(-26, 2, `<path class="star" d="${STAR}"/>`) + at(0, -8, `<path class="star" d="${STAR}"/>`) + at(26, 2, `<path class="star" d="${STAR}"/>`))),
    };
    case "idle": return {
      legs: sitting(rig), armL: "lap", armR: "lap",
      face: g("aw-awake", eyes(rig, "open") + mouth(rig, "smile")) + g("aw-asleep", eyes(rig, "shut") + mouth(rig, "sleep")),
      around: g("aw-zeds", at(sideX - 14, topY + 6, Z(0.8)) + at(sideX - 2, topY - 6, Z(1.15))),
    };
    case "unknown": return {
      legs: standing(rig), armL: "shrug", armR: "shrug",
      face: eyes(rig, "side") + mouth(rig, "flat"),
      over: at(sideX - 2, 26, `<circle class="q-disc" r="14"/><path class="q" d="M-4.5 -3.500C-4.5 -10 5 -9.5 4.5 -3.500C4 0 0 0 0 4"/><circle class="q-dot" cy="8.5" r="1.9"/>`),
    };
  }
}

/**
 * Returns trusted inline SVG for a pet. No ids, no inline styles and no scripts,
 * so many can share a page and it works under a strict CSP. Hidden from screen
 * readers: put the agent name and state next to it as text.
 */
export const renderPet: RenderPet = (agent, state) => {
  const rig = RIGS[agent];
  const s = scene(rig, state);
  const arms = arm(rig, -1, s.armL) + arm(rig, 1, s.armR, s.held);
  // While typing, the arms go behind the laptop but in front of the body.
  const shape = rig.back + s.legs + rig.body;
  const lapLegs = state === "idle" ? s.legs : "";
  const figure =
    g("aw-edge", shape + lapLegs + arms + (s.over ?? "")) +
    shape + rig.marks + lapLegs +
    g("aw-face", blush(rig) + s.face + (rig.nose ?? "")) + arms + (s.over ?? "");
  return `<svg class="aw-pet aw-${agent} is-${state}" viewBox="0 0 128 128" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">` +
    `<ellipse class="aw-shadow" cx="${rig.cx + (agent === "codex" ? 18 : 0)}" cy="114" rx="38" ry="4.5"/>` +
    g("aw-body", figure) + g("aw-around", s.around ?? "") + `</svg>`;
};
