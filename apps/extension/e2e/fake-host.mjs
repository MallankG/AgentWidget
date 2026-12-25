// Stands in for "agentwidget-hook native-host". Speaks the browser's native messaging format:
// a 4-byte length, then JSON. Usage: fake-host.mjs <folder>
//   <folder>/mode      "ok", "crash" to die right after starting, "closed" to say
//                      the desktop app is not running, or "silent" to say nothing
//   <folder>/log       one line per start and per message received
//   <folder>/say.json  when it changes, its messages are sent to the extension
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const log = (entry) => appendFileSync(join(dir, "log"), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
log({ start: process.pid, origin: process.argv[3] });
if (readFileSync(join(dir, "mode"), "utf8") === "crash") process.exit(3);

const send = (message) => {
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
};
let input = Buffer.alloc(0);
process.stdin.on("data", (part) => {
  input = Buffer.concat([input, part]);
  while (input.length >= 4 && input.length >= 4 + input.readUInt32LE()) {
    const end = 4 + input.readUInt32LE();
    const message = JSON.parse(input.subarray(4, end).toString());
    input = input.subarray(end);
    log({ got: message });
    if (message.kind === "web_hello" && readFileSync(join(dir, "mode"), "utf8") === "ok") send({ kind: "web_snapshot", revision: 1, sessions: [] });
  }
});
process.stdin.on("end", () => process.exit(0));

if (readFileSync(join(dir, "mode"), "utf8") === "closed") send({ kind: "desktop_closed" });

const say = join(dir, "say.json");
let said = 0;
setInterval(() => {
  if (!existsSync(say)) return;
  const changed = statSync(say).mtimeMs;
  if (changed === said) return;
  try {
    const messages = JSON.parse(readFileSync(say, "utf8"));
    said = changed;
    for (const m of messages) send(m);
  } catch { /* half written: try again next time */ }
}, 50);
