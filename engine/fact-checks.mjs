// Fact checks that need no model. The quotation test proves the words are in the library; it
// cannot see a true quotation set inside a false sentence. These checks cover two kinds of
// error that the December 2026 audits found again and again.
//
// 1. Traps. Each one is an error a reviewer caught in a real draft, written as a pattern, so
//    the same mistake cannot come back unnoticed. Add one whenever a review finds a new slip.
// 2. Borrowed authorship. A speaker who says "I wrote" or "my" before the title of a work
//    that belongs to someone else on the roster has claimed another thinker's book.
import { philosophers } from "./lib.mjs";

export const TRAPS = [
  { re: /Theophrastus[^.]{0,80}\b(asked|put (?:a|the|his) question to)\s+me\b/i,
    why: "Theophrastus died centuries before Seneca and cannot have asked him anything" },
  { re: /\bOn Anger\b[^.]{0,80}\bLucilius\b|\bLucilius\b[^.]{0,80}\bOn Anger\b/,
    why: "On Anger is addressed to Novatus, not Lucilius" },
  { re: /\b(?:45|forty-five) copies\b/i,
    why: "Zarathustra Part IV was printed in forty copies" },
  { re: /\bI (?:saw|watched|sat by)\b[^.]{0,80}\bZeng(?:zi| Shen)\b[^.]{0,40}\b(?:death|dying)/i,
    who: ["confucius"],
    why: "Zengzi outlived Confucius, so Confucius never saw his deathbed" },
  { re: /\bI watched\b[^.]{0,60}\b(?:books? burn|book burning|the burning)/i, who: ["arendt"],
    why: "there is no record that Arendt saw the 1933 book burning" },
  { re: /\btwice\b[^.]{0,60}\b(?:fortune|wealth)\b[^.]{0,40}\bNero\b|\bNero\b[^.]{0,60}\btwice\b[^.]{0,40}\b(?:fortune|wealth)\b/i,
    why: "Seneca offered Nero his fortune once (Tacitus, Annals 14), then asked again to withdraw" },
  { re: /\bdid not sleep for a fortnight\b/i,
    why: "Nietzsche slept about four hours a night after finding Schopenhauer, not none" },
  { re: /\bten years\b[^.]{0,40}\bphysiology\b/i,
    why: "Ecce Homo's ten wasted years are the philology years, not years of physiology" },
  { re: /\bThemista\b[^.]{0,60}\b(?:in|of) (?:the|my) Garden\b/i,
    why: "Themista lived in Lampsacus and wrote to Epicurus; she did not live in the Garden" },
  { re: /\brabbis on both sides\b/i,
    why: "Fromm came from a family of rabbis on his father's side; 'both sides' overstates it" },
  { re: /\bPannonians, Syrians, Africans\b|\baqueduct at Carnuntum\b/i,
    why: "invented colour for Marcus Aurelius with no source" },
  { re: /\bWikipedia is software\b/i, why: "Wikipedia is an encyclopedia, not software" },
  { re: /\b158 constitutions before\b/i,
    why: "the Lyceum's 158 constitutions were collected alongside the Politics, not before it" },
  { re: /\bFata volentem\b[^.]{0,80}\byou wrote\b|\byou wrote\b[^.]{0,80}\bFata volentem\b/i,
    why: "Fata volentem ducunt is Seneca's Latin for Cleanthes, not Marcus Aurelius" },
  { re: /\bnearly all of my first thirty letters\b/i,
    why: "many, not nearly all, of Seneca's first thirty letters end with Epicurus" },
  { re: /\bungrateful men sat in my own council\b/i,
    why: "undocumented claim about Marcus Aurelius's council" },
];

// Titles short or general enough to be ordinary words, or shared by several authors.
const GENERIC = new Set(["letters", "fragments", "apology", "meditations", "politics",
  "categories", "laws", "ion", "lysis", "the moment", "record of discourses", "the fall",
  "the rebel", "the plague", "the stranger", "antifragile", "sophist", "statesman", "crito"]);

const bareTitle = (w) => w.replace(/\s*\(.*?\)/g, "").split(",")[0].trim();

function titleOwners() {
  const owners = new Map();
  for (const p of philosophers()) {
    for (const w of p.works ?? []) {
      const t = bareTitle(w);
      if (t.length < 6 || GENERIC.has(t.toLowerCase()) || /^I wrote/.test(t)) continue;
      if (!owners.has(t)) owners.set(t, new Set());
      owners.get(t).add(p.slug);
    }
  }
  return owners;
}

// Plato wrote Socrates's words down, so either may call those dialogues his own.
const SHARED = { socrates: ["plato"], plato: ["socrates"] };

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function checkMessages(messages) {
  const owners = titleOwners();
  const problems = [];
  messages.forEach((m, i) => {
    const text = m.content;
    for (const t of TRAPS) {
      if (t.who && !t.who.includes(m.speaker)) continue;
      if (t.re.test(text)) problems.push(`turn ${i + 1} (${m.speaker}): ${t.why}`);
    }
    for (const [title, who] of owners) {
      if (who.has(m.speaker) || (SHARED[m.speaker] ?? []).some((s) => who.has(s))) continue;
      const claim = new RegExp(`\\b(?:I wrote|In my|in my|my)\\s+(?:the\\s+)?${escape(title)}\\b`);
      if (claim.test(text)) {
        problems.push(`turn ${i + 1} (${m.speaker}): claims ${title}, which is by ${[...who].join(", ")}`);
      }
    }
  });
  return problems;
}
