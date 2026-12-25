// Draws the app and tray icons from our own pet "Fig" (packages/pets). Only needed when the
// drawing changes: node scripts/make-icons.mjs, from src-tauri.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { renderPet } from "../../../../packages/pets/src/index.ts";

const here = import.meta.dirname;
const css = readFileSync(resolve(here, "../../../../packages/pets/src/pets.css"), "utf8");
const pet = renderPet("claude-code", "needs_you");
const still = "*, *::before, *::after { animation: none !important; } .aw-shadow, .aw-around { display: none; }";

/** The pet fills `share` of the picture's width. */
const page = (size, share, body, extra = "") => `<!doctype html><style>${css}${still}
  html, body { margin: 0; background: transparent; }
  .at { width: ${size}px; height: ${size}px; display: grid; place-items: center; overflow: hidden; }
  .at svg { width: ${size * share}px; height: ${size * share}px; ${extra} }</style>${body}`;

const app = page(1024, 0.86, `<div style="padding: 90px"><div class="at" style="width: 844px; height: 844px; border-radius: 190px;
  background: linear-gradient(#ffe9a8, #ffc94d)">${pet}</div></div>`, "width: 760px; height: 760px; translate: 0 26px;");
const tray = page(64, 1, `<div class="at">${pet}</div>`, "translate: 0 -4%;");
// macOS recolours template images and only looks at how solid each pixel is: keep the ink lines.
const lineArt = page(44, 1, `<div class="at">${pet}</div>`, "translate: 0 -4%;")
  .replace("</style>", `.aw-pet { --a: #fff !important; --b: #fff !important; --c: #fff !important; --d: #fff !important; --ink: #000 !important; }
    .aw-edge, .blush { display: none; } .aw-body :not(.face) { stroke-width: 6; }</style>`);

/** Runs in the page: black, as solid as the pixel was dark. */
async function ink(base64) {
  const picture = new Image();
  picture.src = `data:image/png;base64,${base64}`;
  await picture.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: picture.width, height: picture.height });
  const context = canvas.getContext("2d");
  context.drawImage(picture, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b, a] = image.data.subarray(i, i + 4);
    image.data.set([0, 0, 0, Math.round(a * (1 - (r + g + b) / 765))], i);
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1];
}

const browser = await chromium.launch();
const shoot = async (html, size, inkOnly = false) => {
  const tab = await browser.newPage({ viewport: { width: size, height: size } });
  await tab.setContent(html);
  const png = await tab.screenshot({ omitBackground: true });
  const result = inkOnly ? await tab.evaluate(ink, png.toString("base64")).then((b) => Buffer.from(b, "base64")) : png;
  await tab.close();
  return result;
};
const tmp = mkdtempSync(join(tmpdir(), "aw-icons-"));
try {
  writeFileSync(join(tmp, "app.png"), await shoot(app, 1024));
  writeFileSync(join(here, "../icons/tray.png"), await shoot(tray, 64));
  writeFileSync(join(here, "../icons/tray-template.png"), await shoot(lineArt, 44, true));
  execFileSync("npx", ["tauri", "icon", join(tmp, "app.png"), "-o", join(tmp, "out")], { cwd: resolve(here, "../.."), stdio: "inherit" });
  for (const name of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.icns", "icon.ico", "icon.png"]) {
    writeFileSync(join(here, "../icons", name), readFileSync(join(tmp, "out", name)));
  }
} finally {
  rmSync(tmp, { recursive: true });
  await browser.close();
}
