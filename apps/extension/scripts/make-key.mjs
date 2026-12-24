// Makes the extension's public key and id. The private key is thrown away on purpose: we do not
// pack .crx files, and the browser stores sign with their own key.
// Running this again changes the id, which breaks the link to installed desktop apps.
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const at = (name) => new URL(`../${name}`, import.meta.url);
if (existsSync(at("EXTENSION_ID")) && !process.argv.includes("--force")) {
  console.error("EXTENSION_ID already exists. Use --force to replace it.");
  process.exit(1);
}
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const der = publicKey.export({ type: "spki", format: "der" });
const hex = createHash("sha256").update(der).digest("hex").slice(0, 32);
const id = [...hex].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");
const manifest = JSON.parse(readFileSync(at("manifest.json"), "utf8"));
manifest.key = der.toString("base64");
writeFileSync(at("manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(at("EXTENSION_ID"), `${id}\n`);
console.log(id);
