// Draws the toolbar icon: a round, eared pet face looking up from a done tick badge.
// Original art, plain shapes, no dependencies. Run: node scripts/make-icons.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const INK = [43, 36, 56], BODY = [244, 162, 97], LIGHT = [255, 226, 190], EDGE = [255, 255, 255], GREEN = [47, 158, 99], WHITE = [255, 255, 255];

// Signed distances in a 128-unit square. Negative is inside.
const circle = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) - r;
const ellipse = (cx, cy, rx, ry) => (x, y) => (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * Math.min(rx, ry);
const line = (ax, ay, bx, by, w) => (x, y) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t) - w / 2;
};
const union = (...f) => (x, y) => Math.min(...f.map((g) => g(x, y)));
const grow = (f, by) => (x, y) => f(x, y) - by;

function layers(size) {
  const small = size <= 32;
  const ink = small ? 8 : 5;
  const head = union(ellipse(60, 70, 46, 41), circle(28, 34, 16), circle(92, 34, 16));
  const badge = circle(98, 98, small ? 26 : 23);
  const eye = small ? 9 : 7;
  return [
    [grow(head, ink + 3), EDGE], [grow(head, ink), INK], [head, BODY],
    [circle(28, 34, 7), LIGHT], [circle(92, 34, 7), LIGHT],
    [ellipse(60, 86, 26, 17), LIGHT],
    [ellipse(42, 66, eye, eye * 1.25), INK], [ellipse(78, 66, eye, eye * 1.25), INK],
    ...(small ? [] : [[circle(44.5, 62.5, 2.6), WHITE], [circle(80.5, 62.5, 2.6), WHITE],
      [union(line(52, 82, 60, 87, 4.5), line(60, 87, 68, 82, 4.5)), INK]]),
    [grow(badge, small ? 5 : 4), EDGE], [badge, GREEN],
    [union(line(87, 99, 95, 107, small ? 9 : 7), line(95, 107, 109, 90, small ? 9 : 7)), WHITE],
  ];
}

function png(size) {
  const shapes = layers(size), scale = 128 / size, SUB = 4;
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SUB; sy++) for (let sx = 0; sx < SUB; sx++) {
      const x = (px + (sx + 0.5) / SUB) * scale, y = (py + (sy + 0.5) / SUB) * scale;
      const top = shapes.findLast(([inside]) => inside(x, y) <= 0);
      if (top) { r += top[1][0]; g += top[1][1]; b += top[1][2]; a += 1; }
    }
    const o = py * (size * 4 + 1) + 1 + px * 4;
    if (a > 0) rows.set([Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round((a / SUB ** 2) * 255)], o);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const dir = new URL("../icons/", import.meta.url);
mkdirSync(dir, { recursive: true });
for (const size of [16, 32, 48, 128]) writeFileSync(new URL(`${size}.png`, dir), png(size));
