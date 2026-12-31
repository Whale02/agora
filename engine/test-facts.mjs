// Runs the fact checks (engine/fact-checks.mjs) over every published conversation, or over the
// files and folders given, and exits 1 on any problem. No model is called.
//
//     node engine/test-facts.mjs
//     node engine/test-facts.mjs path/to/queue/
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkMessages, TRAPS } from "./fact-checks.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Negative controls: each of these must be caught, or the checks prove nothing.
const CONTROLS = [
  ["seneca", "Theophrastus once asked me whether a good man is angry."],
  ["seneca", "In On Anger, which I wrote for Lucilius, I said so."],
  ["nietzsche", "The fourth part was printed in forty-five copies."],
  ["confucius", "I sat by Zengzi when he was dying and he showed me his feet."],
  ["epicurus", "In my Critique of Pure Reason I showed the limits of knowledge."],
  ["kant", "As I wrote in my Thus Spoke Zarathustra, the overman is the meaning of the earth."],
];
let failed = 0;
for (const [speaker, content] of CONTROLS) {
  if (checkMessages([{ speaker, content }]).length === 0) {
    console.log(`FAIL control not caught: ${speaker}: ${content}`);
    failed++;
  }
}

const args = process.argv.slice(2);
const targets = args.length ? args : [path.join(ROOT, "docs", "data", "conversations")];
const files = targets.flatMap((t) => fs.statSync(t).isDirectory()
  ? fs.readdirSync(t).filter((f) => f.endsWith(".json")).map((f) => path.join(t, f)) : [t]);

let problems = 0;
for (const f of files) {
  const d = JSON.parse(fs.readFileSync(f, "utf8"));
  const messages = (d.messages ?? []).filter((m) => m.speaker && typeof m.content === "string");
  for (const p of checkMessages(messages)) {
    console.log(`FAIL ${path.basename(f)} ${p}`);
    problems++;
  }
}

console.log(`\n${files.length} conversations, ${TRAPS.length} traps, ${CONTROLS.length} controls: ` +
  `${problems} problems, ${failed} controls missed`);
process.exit(problems || failed ? 1 : 0);
