// Hook used to learn how the CLIs behave. Usage: node stub-hook.mjs <socket>
import { connect } from "node:net";
import { writeSync } from "node:fs";
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const payload = JSON.parse(Buffer.concat(chunks).toString());
const s = connect(process.argv[2]);
const say = (o) => s.write(JSON.stringify(o) + "\n");
s.on("error", () => process.exit(0));
s.on("close", () => process.exit(0));
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => s.end(JSON.stringify({ note: sig }) + "\n", () => process.exit(0)));
say({ payload, pid: process.pid, argv: process.argv.slice(2) });
let buf = "";
s.setEncoding("utf8");
s.on("data", (d) => {
  buf += d;
  if (!buf.includes("\n")) return;
  const m = JSON.parse(buf);
  if (m.stdout !== undefined) writeSync(1, JSON.stringify(m.stdout));
  process.exit(0);
});
