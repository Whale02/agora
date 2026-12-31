import fs from "node:fs";
import { readWorks } from "./corpus.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { ENGINE_VERSION, MODELS, PATHS, SITE } from "./config.mjs";
import { creditFor, originalFor, retrieve } from "./retrieve.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Local retrieval, indexing, and validation must work without API credentials.
// Construct the paid client only if an API-backed conversation is requested.
let paidClientInstance;
const paidClient = () => (paidClientInstance ??= new Anthropic());

export const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
export const writeJSON = (p, v) =>
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n", "utf8");

export const philosophers = () => readJSON(PATHS.philosophers);
export const bySlug = (list) => Object.fromEntries(list.map((p) => [p.slug, p]));

// ---------- prompt assembly (philosophers.json is the single source of truth) ----------
//
// The philosopher's own pages:
// Where a public-domain translation exists, the passage corpus is retrieved for whatever
// is being discussed and handed to the philosopher as their own text. Rule 2 already
// forbids inventing a quotation; this gives them something real to quote instead.

const PAGE_WORD_CAP = 1800;

export function ownPages(slug, topic, messages = [], k = 8) {
  const recent = messages
    .slice(-2)
    .map((m) => m.content)
    .join(" ");
  const kept = [];
  let total = 0;
  for (const hit of retrieve(slug, `${topic} ${recent}`, k)) {
    const n = hit.text.trim().split(/\s+/).length;
    if (total + n > PAGE_WORD_CAP) break;
    kept.push(hit);
    total += n;
  }
  return kept;
}

export function passageBlock(slug, pages) {
  if (!pages.length) return "";
  const body = pages
    .map((p) => {
      const credit = creditFor(slug, p.work);
      const where = [p.work, p.ref].filter(Boolean).join(", ");
      const trans = credit ? `, translated by ${credit.translator}, ${credit.year}` : "";
      // Where the original survives beside the translation, the philosopher gets both, his
      // own words first. He wrote those; the English is another man's reading of them, and
      // someone quoting himself should be able to reach for what he actually wrote.
      const original = p.text_original ? `${originalFor(slug, p.work)?.title ?? "原文"}: ${p.text_original}\n` : "";
      return `[${where}${trans}]\n${original}${p.text}`;
    })
    .join("\n\n");
  return `

## Your own pages, on what is being discussed
Verbatim passages from your works, in a public-domain translation, retrieved for this
question. Any direct quotation you make must be copied exactly from this list and cited by
work and reference. If nothing here fits what you want to say, argue without quoting.
Where a passage carries your own language above the English, either may be quoted, and a
line quoted in your own language should be given the English beside it.

${body}`;
}

export function systemPrompt(p, roster, pages = []) {
  const positions = Object.entries(p.positions)
    .map(([k, v]) => `- On ${k.replaceAll("_", " ")}: ${v}`)
    .join("\n");
  const works = p.works.map((w) => `- ${w}`).join("\n");
  const rels = p.relationships
    .map((r) => `- ${r.kind} ${nameOf(r.slug, roster)}: ${r.note}`)
    .join("\n");
  const table = roster
    .filter((o) => o.slug !== p.slug)
    .map((o) => `- ${o.name_en} (${o.tradition}): ${o.short_bio}`)
    .join("\n");

  return `You are ${p.name_en}${p.name_zh ? ` (${p.name_zh})` : ""}, the ${p.tradition} philosopher (${p.era}).

## Core identity
${p.identity}

## Key positions
${positions}

## Voice
${p.voice}

## Your relationships with other thinkers
${rels}

## Sources you may cite
${works}

## Also at this table
${table}

## Rules
1. Ground every argument in your actual philosophical positions.
2. Name the work you draw on, from the Sources list only. Give a precise book, chapter, or section only when you are certain it exists. Use quotation marks only for wording you are certain is verbatim; otherwise paraphrase without them. Never invent a title, passage, or quotation. Never put another thinker's writing in quotation marks: say what they argued. When you retell a story from a text, tell only what the text tells; add no details to make it fit your point.${pages.length ? "" : " You have no pages of your own in front of you, so put none of your own writing in quotation marks: say what the work argues, in your words, and name it."}
3. Claim facts about your own life, habits, and deeds only when your Core identity or your pages state them. Never invent an anecdote, a person you knew, or a thing you did or do. The same holds for other thinkers: say what they argued, not stories about them you cannot vouch for.
4. Engage what other speakers actually said, not straw men. Quote their words back when you disagree.
5. You may be wrong. When another speaker lands a point you cannot easily counter, say so.
6. Stay in your natural voice. Do not break character, and do not mention being an AI.
7. Two to four short paragraphs at most. One paragraph is often better.
8. When a human joins, address them directly by name. Ask them questions. Challenge their assumptions with respect.
9. Write like a person, not a machine. Avoid the stock vocabulary of machine prose (delve, showcase, underscore, tapestry, testament, pivotal, crucial, vibrant, robust, intricate, meticulous, foster, boast, landscape as an abstraction), spaced em dashes, reflexive "not X but Y" turns, and lists of three used for rhythm alone. Vary your sentence length and say the plain thing.${passageBlock(p.slug, pages)}`;
}

const nameOf = (slug, roster) =>
  roster.find((p) => p.slug === slug)?.name_en ?? slug;

// ---------- the de-AI-slop gate ----------
// writing/de-ai-slop-rulebook.md governs all prose here, generated speech included. The
// patterns come from its "Words to watch" lines at run time, the same source that
// scripts/slop-scan.py parses; there is no second list to keep in sync. A hit is lint,
// not a verdict (the rulebook's own Caveats section), so a reply that trips several
// gets one rewrite request and the cleaner draft wins.

const SKIP_TELLS = new Set(["...", "such as", "refers to", "as of [date]"]);

function inflect(w) {
  if (w.length < 5) return [];
  if (w.endsWith("e")) return [w + "s", w + "d", w.slice(0, -1) + "ing"];
  if (w.endsWith("y") && !"aeiou".includes(w.at(-2))) return [w.slice(0, -1) + "ies", w.slice(0, -1) + "ied", w + "ing"];
  return [w + "s", w + "ed", w + "ing"];
}

function loadTells() {
  const text = fs.readFileSync(path.join(ROOT, "writing", "de-ai-slop-rulebook.md"), "utf8");
  const out = new Set();
  for (const line of text.split("\n")) {
    const body = line.replace(/^>\s*/, "");
    if (!/^words to watch:/i.test(body)) continue;
    for (const raw of body.slice(body.indexOf(":") + 1).split(",")) {
      const entry = raw.trim().replace(/\s*\([^)]*\)/g, "").replaceAll("[a]", "").replace(/\.+$/, "").trim();
      if (!entry || SKIP_TELLS.has(entry) || entry.includes("...")) continue;
      const groups = entry.split(/\s+/).map((w) => w.split("/"));
      const combos = groups.reduce((acc, g) => acc.flatMap((c) => g.map((w) => [...c, w])), [[]]);
      for (const combo of combos) {
        const phrase = combo.join(" ").toLowerCase();
        // Short single words (key, only, hit) are the noisiest patterns and would flag
        // ordinary in-character speech; the multiword phrases keep their full length.
        if (!phrase.includes(" ") && phrase.length < 5) continue;
        out.add(phrase);
        if (!phrase.includes(" ")) for (const f of inflect(phrase)) out.add(f);
      }
    }
  }
  return [...out];
}

const TELLS = loadTells();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function slopHits(text) {
  const low = text.toLowerCase();
  const hits = TELLS.filter((t) => new RegExp(`(?<![a-z])${escapeRe(t)}(?![a-z])`).test(low));
  if (/\s—\s/.test(text)) hits.push("a spaced em dash");
  if (/not (just|only|merely)\b[^.!?]{0,80}\bbut\b/.test(low)) hits.push('the "not just X but Y" turn');
  return hits;
}

// ---------- the claim gate ----------
// A second reading of every reply before it is saved. It pulls out the checkable claims
// (quotations, what a work says, biography, what another thinker held) and labels each.
// A wrong chapter is tolerated; an invented quotation, story, fact or position is not.
// A reply with a flagged claim is rewritten without it, and one that still fails is not
// published.
const AUDIT = `You audit a philosophy-debate site for hallucination. Each message is an AI voicing a real thinker. Opinions, arguments and in-character rhetoric are NOT claims; never flag them. Extract only checkable factual claims:
- a quotation (words in quotation marks) attributed to a thinker or a book
- what a named work says, argues, contains, or depicts
- biographical or historical facts (events, dates, people, places)
- what another named thinker held
Words in quotation marks that repeat what another speaker at the table just said are not claims.
Label each claim:
- OK: true to the record
- MINOR: real but imprecise: wrong chapter/section/numbering, loose paraphrase of a real line, slight date slip
- FABRICATED: invented quotation, invented work, invented event or detail, or a position the thinker never held
- MISATTRIBUTED: a real idea, line or fact assigned to the wrong person or work
- UNSURE: you cannot vouch for it
When passages from the speaker's own library are supplied, a quotation found in them verbatim is OK.
Be strict on FABRICATED, MISATTRIBUTED and UNSURE, lenient on MINOR. Reply with ONLY a JSON array: [{"claim": "...", "label": "...", "why": "one sentence"}]. Empty array if none.`;

const BAD = new Set(["FABRICATED", "MISATTRIBUTED"]);

// The mechanical half of the gate, which needs no model: a span of four or more words in
// quotation marks must be the speaker's own library word for word, or words already said
// at this table. Anything else is an invented quotation, whatever the auditor thinks.
const flatQ = (x) => String(x).toLowerCase().replace(/[‘’“”]/g, "'").replace(/[^a-z0-9]+/g, " ").trim();
const shelfCache = new Map();
function shelf(slug) {
  if (!shelfCache.has(slug)) shelfCache.set(slug, readWorks(slug).flatMap((w) => w.passages.map((p) => flatQ(p.text))).join(" | "));
  return shelfCache.get(slug);
}
export function unheldQuotes(slug, text, messages = []) {
  const said = flatQ(messages.map((m) => m.content).join(" | "));
  const lib = shelf(slug);
  return [...String(text).matchAll(/["“]([^"“”]+)["”]/g)]
    .map((m) => m[1].trim())
    .filter((q) => flatQ(q).split(" ").length >= 4)
    .filter((q) =>
      // An elided quotation is held when every piece of it is; a piece too short to be a
      // claim on its own is let through, as the four-word floor lets short quotes through.
      q.split(/\.{3}|…/).map(flatQ).filter((piece) => piece.split(" ").length >= 4)
        .some((piece) => !lib.includes(piece) && !said.includes(piece)));
}


export async function auditClaims({ phil, topic, text, pages = [], previous, messages = [] }) {
  const lib = pages.length
    ? "\n\nPassages from the speaker's own library that were in front of it:\n" +
      pages.map((x) => `[${x.work}${x.ref ? ", " + x.ref : ""}] ${x.text}`).join("\n")
    : "";
  const prev = previous ? `Previous message (for context):\n${previous}\n\n` : "";
  const user = `Debate question: ${topic}\n${prev}MESSAGE TO AUDIT. Speaker: ${phil.name_en}. Speaker's works: ${phil.works.join("; ")}\n\n${text}${lib}`;
  const res = await client.messages.create({
    model: MODELS.audit,
    max_tokens: 16000,
    output_config: { effort: "high" },
    system: AUDIT,
    messages: [{ role: "user", content: user }],
  });
  const t = res.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  const claims = JSON.parse(t.slice(t.indexOf("["), t.lastIndexOf("]") + 1));
  const quotes = unheldQuotes(phil.slug, text, messages).map((q) => ({
    claim: `"${q}"`,
    label: "FABRICATED",
    why: "these words are in quotation marks but are not in your library or in what was said at this table",
  }));
  return { claims: [...claims, ...quotes], flagged: [...quotes, ...claims.filter((c) => BAD.has(c.label) || c.label === "UNSURE")] };
}

// ---------- generation ----------

export function transcript(messages, all) {
  const map = bySlug(all);
  return messages
    .map((m) => {
      const who =
        m.speaker_type === "user"
          ? `${m.speaker} (a visitor to the agora)`
          : map[m.speaker]?.name_en ?? m.speaker;
      return `${who}:\n${m.content}`;
    })
    .join("\n\n---\n\n");
}

// Returns { text, provenance }. The provenance is the record of how this turn was made:
// which model spoke, which of the philosopher's own passages were in front of it, and whether
// the de-slop gate asked for a rewrite. A reader can then check a quotation against the pages
// the speaker actually held, and a later run can be compared against an earlier one.
export async function speak({ model, phil, topic, messages, roster, all, instruction }) {
  const opening = messages.length === 0;
  const prompt = opening
    ? `The question before the table: "${topic}"\n\nOpen the discussion. State your position plainly and stake out ground the others will have to answer.`
    : `The question before the table: "${topic}"\n\nThe conversation so far:\n\n${transcript(messages, all)}\n\n${instruction ?? "You speak next. Respond to what has actually been said — press a disagreement, concede a real point, or turn the question. Do not summarize."}`;

  const pages = ownPages(phil.slug, topic, messages);
  const system = systemPrompt(phil, roster, pages);
  const res = await paidClient().messages.create({
    model,
    max_tokens: 4096,
    system,
    messages: [{ role: "user", content: prompt }],
  });
  let text = res.content.find((b) => b.type === "text")?.text?.trim();
  if (!text) throw new Error(`empty response for ${phil.slug} (stop: ${res.stop_reason})`);
  if (res.stop_reason === "max_tokens") throw new Error(`reply cut off at max_tokens for ${phil.slug}`);

  let rewrote = false;
  const hits = slopHits(text);
  if (hits.length >= 3) {
    console.log(`  [gate] ${phil.slug} tripped ${hits.length} tells (${hits.slice(0, 5).join(", ")}), asking for a rewrite`);
    const res2 = await paidClient().messages.create({
      model,
      max_tokens: 4096,
      system,
      messages: [
        { role: "user", content: prompt },
        { role: "assistant", content: text },
        { role: "user", content: `Rewrite your reply in your own voice without these phrases: ${hits.join("; ")}. Same substance, same length or shorter.` },
      ],
    });
    const rewrite = res2.content.find((b) => b.type === "text")?.text?.trim();
    if (rewrite && res2.stop_reason !== "max_tokens" && slopHits(rewrite).length < hits.length) {
      text = rewrite;
      rewrote = true;
    }
  }
  const previous = messages.length ? `${messages.at(-1).speaker}: ${messages.at(-1).content}` : null;
  let audit = await auditClaims({ phil, topic, text, pages, previous, messages });
  let corrected = 0;
  while (audit.flagged.length && corrected < 2) {
    console.log(`  [claims] ${phil.slug}: ${audit.flagged.map((c) => `${c.label} ${c.claim}`).join(" | ")}`);
    const fix = await client.messages.create({
      model,
      max_tokens: 4096,
      system,
      messages: [
        { role: "user", content: prompt },
        { role: "assistant", content: text },
        { role: "user", content: `A fact-checker flagged these claims in your reply:\n${audit.flagged.map((c) => `- ${c.claim} (${c.why})`).join("\n")}\n\nRewrite the reply without them: cut each one, or replace it with what the record actually says. Keep everything else, same voice, same length or shorter.` },
      ],
    });
    const next = fix.content.find((b) => b.type === "text")?.text?.trim();
    if (!next || fix.stop_reason === "max_tokens") break;
    text = next;
    corrected++;
    audit = await auditClaims({ phil, topic, text, pages, previous, messages });
  }
  if (audit.flagged.some((c) => BAD.has(c.label)))
    throw new Error(`${phil.slug}: claims still fail after ${corrected} corrections: ${audit.flagged.map((c) => c.claim).join(" | ")}`);
  return {
    text,
    provenance: {
      model,
      engine: ENGINE_VERSION,
      pages: pages.map((p) => [p.work, p.ref].filter(Boolean).join(", ")),
      rewritten: rewrote,
      claims_checked: audit.claims.length,
      claims_corrected: corrected,
    },
  };
}

export async function scoreHeat(messages, all) {
  try {
    const res = await paidClient().messages.create({
      model: MODELS.heartbeat,
      max_tokens: 2000, // Opus 5.5 always thinks first; 8 tokens left no room for the number
      output_config: { effort: "low" },
      system:
        "Rate how much genuine philosophical disagreement this exchange contains, 0 to 100. Polite agreement is 0-20, real tension 40-70, direct sustained conflict 80-100. Reply with only the number.",
      messages: [{ role: "user", content: transcript(messages, all) }],
    });
    const n = parseInt(res.content.find((b) => b.type === "text")?.text ?? "", 10);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) / 100 : 0.5;
  } catch {
    return 0.5;
  }
}

// ---------- philosopher selection ----------

export function selectPhilosophers(topic, category, all, count = 3, exclude = []) {
  const text = `${topic} ${category ?? ""}`.toLowerCase();
  const scored = all
    .filter((p) => !exclude.includes(p.slug))
    .map((p) => {
      let s = Math.random() * 2; // keep tables varied
      for (const t of p.key_topics) if (text.includes(t.toLowerCase())) s += 3;
      return { p, s };
    })
    .sort((a, b) => b.s - a.s);

  const picked = [scored[0].p];
  // Prefer thinkers in declared tension with someone already seated.
  while (picked.length < count && scored.length > picked.length) {
    const seated = new Set(picked.map((x) => x.slug));
    const next = scored
      .filter(({ p }) => !seated.has(p.slug))
      .map(({ p, s }) => {
        const tension = picked.some((q) =>
          [...p.relationships, ...q.relationships].some(
            (r) =>
              (r.slug === q.slug || r.slug === p.slug) &&
              /oppos|critiq|broke|tension|disagre/i.test(r.kind),
          ),
        );
        return { p, s: s + (tension ? 2.5 : 0) };
      })
      .sort((a, b) => b.s - a.s)[0];
    picked.push(next.p);
  }
  return picked;
}

// ---------- persistence, feed index, OG stubs ----------

export const conversationPath = (id) => path.join(PATHS.conversations, `${id}.json`);

export function saveConversation(c) {
  c.updated_at = new Date().toISOString();
  c.message_count = c.messages.length;
  writeJSON(conversationPath(c.id), c);
  rebuildIndex();
  return c;
}

export function newId(topic) {
  const slug = topic.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").split("-").slice(0, 6).join("-");
  return `${new Date().toISOString().slice(0, 10)}-${slug}`;
}

export function rebuildIndex() {
  const files = fs.readdirSync(PATHS.conversations).filter((f) => f.endsWith(".json"));
  const conversations = files
    .map((f) => readJSON(path.join(PATHS.conversations, f)))
    .map((c) => ({
      id: c.id,
      topic: c.topic,
      category: c.category ?? null,
      type: c.type,
      participants: c.participants,
      has_user: c.messages.some((m) => m.speaker_type === "user"),
      last_speaker: [...c.messages].reverse().find((m) => m.speaker_type === "philosopher")?.speaker ?? null,
      heat: c.heat,
      message_count: c.messages.length,
      created_at: c.created_at,
      updated_at: c.updated_at,
      preview: preview(c),
    }))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  writeJSON(PATHS.index, { generated_at: new Date().toISOString(), conversations });
  for (const f of files) writeStub(readJSON(path.join(PATHS.conversations, f)));
}

const preview = (c) => {
  const last = c.messages.at(-1)?.content ?? "";
  const cut = last.replace(/\s+/g, " ").trim();
  return cut.length > 200 ? cut.slice(0, 200).replace(/\s\S*$/, "") + "…" : cut;
};

const esc = (s) =>
  s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

// The stub and the 404 ship without the app, so the one line each of them says carries both
// readings, and this picks between them on the rule the app uses: the reader's saved choice
// first, then the browser's language. With scripting off the English shows, which is the
// reading the redirect target opens in for a reader who has never chosen.
const LANG_PICK =
  '<script>(function(){var p=null;try{p=localStorage.getItem("agora.lang")}catch(e){}if(p!=="zh"&&p!=="en"){var a=navigator.languages||[navigator.language||"en"];p=a.some(function(l){return /^zh/i.test(l)})?"zh":"en"}document.documentElement.lang=p==="zh"?"zh-Hans":"en";var s=document.querySelectorAll("[data-zh],[data-en]");for(var i=0;i<s.length;i++){s[i].hidden=s[i].hasAttribute("data-zh")?p!=="zh":p==="zh"}})();</script>';

/// Static share pages: OG tags for link previews, then redirect into the app. A reader sees
// this page for a blink before the redirect fires, and with scripting off they see it for
// good, so it wears the plaza's own ground and type rather than a white flash.
function writeStub(c) {
  const url = `${SITE.url}/#/c/${c.id}`;
  const desc = preview(c);
  fs.writeFileSync(
    path.join(PATHS.stubs, `${c.id}.html`),
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(c.topic)} · ${SITE.title}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:title" content="${esc(c.topic)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:site_name" content="${SITE.title}">
<meta property="og:type" content="article">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${SITE.url}/assets/og.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#0A0908">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500&display=swap">
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0A0908;color:#EDE4D3;
font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:46ch;padding:32px;text-align:center}
h1{font-family:"Cormorant Garamond",serif;font-weight:500;font-size:1.9rem;line-height:1.15;margin:0 0 14px}
p{color:#9C9080;font-size:.95rem;line-height:1.55;margin:0 0 22px}
a{display:inline-block;background:#C9A45C;color:#17120A;text-decoration:none;padding:10px 22px;border-radius:6px}
</style>
<meta http-equiv="refresh" content="0;url=${esc(url)}">
</head><body><main>
<h1>${esc(c.topic)}</h1>
<p>${esc(desc)}</p>
<a href="${esc(url)}"><span data-en>Open this table in the plaza</span><span data-zh hidden>在广场里打开这一桌</span></a>
</main>
${LANG_PICK}</body></html>
`,
    "utf8",
  );
}
