// node build.mjs         -> dist/ (load unpacked) and release/agentwidget-extension-<version>.zip
// node build.mjs --test  -> dist-test/, for the browser tests only. A test cannot click the
//   browser's permission prompt, so this build has the optional permissions already granted.
//   Everything else is the same code. test/manifest.test.ts checks that dist/ never gets this.
import { build } from "esbuild";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = fileURLToPath(new URL(".", import.meta.url));
const forTest = process.argv.includes("--test");
const out = join(root, forTest ? "dist-test" : "dist");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: {
    background: "src/background.ts", content: "src/content.ts",
    "popup/popup": "src/popup/popup.ts", "options/options": "src/options/options.ts",
    "popup/popup-css": "src/popup/popup.css", "options/options-css": "src/options/options.css",
  },
  entryNames: "[dir]/[name]",
  outdir: out,
  bundle: true, format: "iife", target: "chrome120", charset: "utf8", legalComments: "none", logLevel: "warning",
});
for (const page of ["popup", "options"]) {
  cpSync(join(root, `src/${page}/${page}.html`), join(out, page, `${page}.html`));
  cpSync(join(out, page, `${page}-css.css`), join(out, page, `${page}.css`));
  rmSync(join(out, page, `${page}-css.css`));
}
cpSync(join(root, "icons"), join(out, "icons"), { recursive: true });

const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
if (forTest) {
  manifest.name += " (test build)";
  manifest.permissions.push(...manifest.optional_permissions);
  manifest.host_permissions = manifest.optional_host_permissions;
  delete manifest.optional_permissions;
  delete manifest.optional_host_permissions;
}
writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

if (!forTest) {
  const file = join(root, "release", `agentwidget-extension-${manifest.version}.zip`);
  rmSync(join(root, "release"), { recursive: true, force: true });
  mkdirSync(join(root, "release"));
  writeFileSync(file, zip(out));
  console.log(`Built ${relative(root, out)}/ and ${relative(root, file)}`);
}

/** A plain zip. Fixed dates and order, so the same source gives the same file. */
function zip(dir) {
  const names = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).replaceAll("\\", "/"))
    .sort();
  const files = [], index = [];
  let offset = 0;
  for (const name of names) {
    const raw = readFileSync(join(dir, name)), data = deflateRawSync(raw, { level: 9 }), nameBytes = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2); // UTF-8 names
    common.writeUInt16LE(8, 4); // deflate
    common.writeUInt16LE(0x21, 8); // 1980-01-01
    common.writeUInt32LE(crc32(raw), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, nameBytes, data]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    index.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, nameBytes]));
    files.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}
