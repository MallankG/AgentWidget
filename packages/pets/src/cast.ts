// The garden cast: original characters, one per agent. Plain shapes only.
// Drawn on a 128 x 128 board. Feet stand on y = 112.
// Colours come from CSS variables set per pet in pets.css, through the classes
// a (main), b (second), c (light), d (detail). Class "l" is an unfilled ink line.
import type { AgentKind } from "@agentwidget/protocol";

export interface Rig {
  /** Big shapes behind the body. They also get the white sticker edge. */
  back: string;
  body: string;
  /** Patterns on top of the body, no sticker edge. */
  marks: string;
  /** Drawn over the face: nose, beak, fangs. */
  nose?: string;
  /** Middle of the character. Props line up with it. */
  cx: number;
  eyeY: number;
  /** Distance from the middle to each eye. */
  eyeGap: number;
  mouthY: number;
  /** Shoulders. */
  armL: readonly [number, number];
  armR: readonly [number, number];
  feet: boolean;
  /** Arm colour class. */
  limb: "a" | "b" | "c";
  /** Top of the head, where stars, z's and question marks float. */
  top: number;
}

const spikes = (() => {
  // Hedgehog coat: a ring of soft spikes, open at the bottom.
  const n = 13, from = 152, to = 388, cx = 64, cy = 75;
  const at = (deg: number, r: number) => {
    const t = (deg * Math.PI) / 180;
    return `${(cx + r * Math.cos(t)).toFixed(1)} ${(cy + r * Math.sin(t)).toFixed(1)}`;
  };
  const step = (to - from) / n;
  let d = `M${at(from, 37)}`;
  for (let i = 0; i < n; i++) {
    d += `L${at(from + step * (i + 0.5), 51)}L${at(from + step * (i + 1), 39)}`;
  }
  return `${d}L88 108H40Z`;
})();

export const RIGS: Record<AgentKind, Rig> = {
  // Fig, an axolotl.
  "claude-code": {
    back:
      `<g class="aw-sway"><path class="b" d="M38 62C28 56 20 42 12 40C6 40 7 49 12 55C18 63 28 70 36 72Z"/>` +
      `<path class="b" d="M34 70C24 66 14 62 6 66C2 70 6 76 13 78C21 80 30 80 35 78Z"/>` +
      `<path class="b" d="M34 78C26 80 16 84 13 91C12 97 19 98 25 95C32 92 37 88 39 84Z"/>` +
      `<path class="b" d="M90 62C100 56 108 42 116 40C122 40 121 49 116 55C110 63 100 70 92 72Z"/>` +
      `<path class="b" d="M94 70C104 66 114 62 122 66C126 70 122 76 115 78C107 80 98 80 93 78Z"/>` +
      `<path class="b" d="M94 78C102 80 112 84 115 91C116 97 109 98 103 95C96 92 91 88 89 84Z"/></g>`,
    body: `<path class="a" d="M64 40C86 40 99 52 99 68C99 78 92 84 89 90C87 104 78 110 64 110C50 110 41 104 39 90C36 84 29 78 29 68C29 52 42 40 64 40Z"/>`,
    marks:
      `<ellipse class="c n" cx="64" cy="100" rx="14" ry="8"/>` +
      `<circle class="d n" cx="55" cy="49" r="2.4"/><circle class="d n" cx="64" cy="46.5" r="2.4"/><circle class="d n" cx="73" cy="49" r="2.4"/>`,
    cx: 64, eyeY: 65, eyeGap: 18, mouthY: 72,
    armL: [42, 88], armR: [86, 88], feet: true, limb: "a", top: 38,
  },
  // Tuck, a snail.
  codex: {
    back:
      `<path class="l thick" d="M37 50Q36 38 29 31"/><path class="l thick" d="M53 50Q55 38 62 31"/>` +
      `<circle class="c" cx="28" cy="29" r="5.5"/><circle class="c" cx="63" cy="29" r="5.5"/>` +
      `<circle class="a" cx="84" cy="74" r="31"/>`,
    body: `<path class="c" d="M45 44C58 44 65 53 65 66C65 78 63 86 68 92C76 99 98 97 108 100C117 103 116 111 107 111L38 111C27 111 25 102 26 92C27 82 25 76 25 66C25 53 32 44 45 44Z"/>`,
    marks:
      `<path class="l swirl" d="M69 86C64 70 72 56 86 56C98 56 104 65 103 74C102 83 94 87 87 85C80 83 79 74 85 72C89 71 92 74 91 77"/>` +
      `<path class="l soft" d="M31 103H60"/>`,
    cx: 45, eyeY: 64, eyeGap: 10.5, mouthY: 72,
    armL: [28, 88], armR: [63, 88], feet: false, limb: "c", top: 40,
  },
  // Juno, a rabbit with one folded ear.
  "gemini-cli": {
    back:
      `<g class="aw-sway"><path class="a" d="M46 58C36 44 33 14 43 10C54 7 60 32 59 54Z"/>` +
      `<path class="a" d="M69 54C68 34 72 13 84 12C96 11 108 24 108 34C108 42 100 42 95 37C90 32 87 32 85 38C83 46 82 52 80 58Z"/></g>`,
    body: `<path class="a" d="M64 46C84 46 93 58 92 70C91 78 88 82 89 90C90 104 80 110 64 110C48 110 38 104 39 90C40 82 37 78 36 70C35 58 44 46 64 46Z"/>`,
    marks:
      `<path class="b n" d="M48 46C43 36 41 20 45 17C50 16 54 32 54 45Z"/>` +
      `<ellipse class="c n" cx="64" cy="98" rx="14" ry="9.5"/>`,
    nose: `<path class="d n" d="M60.5 70.500H67.500L64 74.500Z"/>`,
    cx: 64, eyeY: 65, eyeGap: 14, mouthY: 75,
    armL: [42, 87], armR: [86, 87], feet: true, limb: "a", top: 44,
  },
  // Dew, a frog.
  "copilot-cli": {
    back: `<circle class="a" cx="42" cy="50" r="15"/><circle class="a" cx="86" cy="50" r="15"/>`,
    body: `<path class="a" d="M64 52C94 52 108 66 107 82C106 101 90 110 64 110C38 110 22 101 21 82C20 66 34 52 64 52Z"/>`,
    marks:
      `<path class="a n" d="M33 49H51V62H33ZM77 49H95V62H77Z"/>` +
      `<path class="c n" d="M64 88C80 88 88 94 86 101C83 107 74 108.2 64 108.200C54 108.2 45 107 42 101C40 94 48 88 64 88Z"/>` +
      `<circle class="d n" cx="28" cy="80" r="2.6"/><circle class="d n" cx="33" cy="88" r="2"/><circle class="d n" cx="100" cy="80" r="2.6"/><circle class="d n" cx="95" cy="88" r="2"/>`,
    cx: 64, eyeY: 50, eyeGap: 22, mouthY: 69,
    armL: [30, 90], armR: [98, 90], feet: true, limb: "a", top: 36,
  },
  // Button, a mushroom.
  cursor: {
    back: "",
    body:
      `<path class="c" d="M43 48H85C86 62 84 70 87 84C91 102 82 110 64 110C46 110 37 102 41 84C44 70 42 62 43 48Z"/>` +
      `<path class="a" d="M12 47C12 25 36 12 64 12C92 12 116 25 116 47C116 58 100 56 84 55C72 54 56 54 44 55C28 56 12 58 12 47Z"/>`,
    marks:
      `<path class="b n" d="M30 34C36 25 46 20 57 18.500C60 18 61 22 58 23.500C48 27 41 32 36 38C32 42 27 39 30 34Z"/>` +
      `<path class="b n" d="M80 34C86 31 95 34 97 40C98 45 90 46 85 44C79 42 76 37 80 34Z"/>` +
      `<path class="l soft" d="M52 61V58M64 60V57M76 61V58"/>`,
    cx: 64, eyeY: 71, eyeGap: 12, mouthY: 78,
    armL: [42, 89], armR: [86, 89], feet: true, limb: "c", top: 10,
  },
  // Pip, a hedgehog.
  "chatgpt-web": {
    back: `<path class="a" d="${spikes}"/>`,
    body:
      `<circle class="c" cx="41" cy="57" r="7.5"/><circle class="c" cx="87" cy="57" r="7.5"/>` +
      `<path class="c" d="M64 60C72 50 94 56 93 76C93 84 90 88 89 94C87 106 78 110 64 110C50 110 41 106 39 94C38 88 35 84 35 76C34 56 56 50 64 60Z"/>`,
    marks: `<path class="l soft" d="M43 41L46 47M64 35V42M85 41L82 47"/>`,
    nose: `<ellipse class="ink" cx="64" cy="75" rx="5" ry="3.8"/>`,
    cx: 64, eyeY: 69, eyeGap: 14.5, mouthY: 80,
    armL: [42, 91], armR: [86, 91], feet: true, limb: "c", top: 28,
  },
  // Dusk, a bat.
  "claude-web": {
    back:
      `<g class="aw-sway"><path class="b" d="M44 74C32 58 18 54 4 56C10 64 10 72 8 82C15 79 20 81 23 88C28 83 36 84 42 92Z"/>` +
      `<path class="b" d="M84 74C96 58 110 54 124 56C118 64 118 72 120 82C113 79 108 81 105 88C100 83 92 84 86 92Z"/></g>` +
      `<path class="a" d="M40 60C32 44 32 28 36 20C46 24 56 36 60 50Z"/><path class="a" d="M88 60C96 44 96 28 92 20C82 24 72 36 68 50Z"/>`,
    body: `<path class="a" d="M64 44C84 44 94 56 93 70C92 90 84 110 64 110C44 110 36 90 35 70C34 56 44 44 64 44Z"/>`,
    marks:
      `<path class="d n" d="M41 46C38 38 38 32 39 28C44 31 48 37 51 43Z"/><path class="d n" d="M87 46C90 38 90 32 89 28C84 31 80 37 77 43Z"/>` +
      `<path class="c n" d="M64 60C68 53 86 53 87 68C87 82 76 84 64 84C52 84 41 82 41 68C42 53 60 53 64 60Z"/>`,
    cx: 64, eyeY: 67, eyeGap: 12, mouthY: 74,
    armL: [41, 90], armR: [87, 90], feet: true, limb: "a", top: 40,
  },
  // Perry, a pear.
  "gemini-web": {
    back:
      `<path class="l thick" d="M64 38C64 30 65 24 69 18"/>` +
      `<g class="aw-sway"><path class="b" d="M66 28C74 14 90 10 102 15C98 28 82 35 66 28Z"/></g>`,
    body: `<path class="a" d="M64 34C78 34 83 44 85 55C88 67 101 75 100 90C99 104 84 110 64 110C44 110 29 104 28 90C27 75 40 67 43 55C45 44 50 34 64 34Z"/>`,
    marks:
      `<path class="c n" d="M54 41C49 45 49 54 46 60C44 63 48 65 50 62C54 55 54 49 58 44C60 41 57 39 54 41Z"/>` +
      `<circle class="d n" cx="40" cy="98" r="1.8"/><circle class="d n" cx="48" cy="103" r="1.8"/><circle class="d n" cx="88" cy="98" r="1.8"/><circle class="d n" cx="80" cy="103" r="1.8"/>`,
    cx: 64, eyeY: 72, eyeGap: 14, mouthY: 79,
    armL: [33, 88], armR: [95, 88], feet: true, limb: "a", top: 30,
  },
};
