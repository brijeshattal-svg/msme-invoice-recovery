// Uploads the help chatbot's knowledge base to Pinecone: ONE document per "## " question in
// docs/knowledge/founder-faq.md, so a search result is always a whole question and its answer
// (fixed-size chunks used to cut answers in half). Pinecone embeds the `text` field itself.
//
// Run after editing the help text:  node --env-file=.env.local scripts/index-knowledge.mjs
// It replaces everything in the chatbot's namespace (default "help-v2"), never "__default__".
import { Pinecone } from "@pinecone-database/pinecone";
import { readFileSync } from "node:fs";

const INDEX = process.env.PINECONE_INDEX || "towering-palm";
const NAMESPACE = process.env.PINECONE_NAMESPACE || "help-v2";
const SOURCE = "docs/knowledge/founder-faq.md";

if (!process.env.PINECONE_API_KEY) throw new Error("PINECONE_API_KEY is not set (use --env-file=.env.local)");
if (NAMESPACE === "__default__") throw new Error("Refusing to overwrite the __default__ namespace");

const markdown = readFileSync(SOURCE, "utf8").replace(/<!--[\s\S]*?-->/g, "");
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const sections = markdown
  .split(/^## /m)
  .slice(1)
  .map((part) => {
    const [heading, ...body] = part.split("\n");
    return { heading: heading.trim(), body: body.join("\n").trim() };
  })
  .filter((s) => s.heading && s.body);

const ids = new Set();
const documents = sections.map((s) => {
  const id = `faq-${slug(s.heading)}`;
  if (ids.has(id)) throw new Error(`Two questions make the same id: ${id}`);
  ids.add(id);
  return { _id: id, text: `## ${s.heading}\n${s.body}`, source: SOURCE, type: "faq" };
});

const index = new Pinecone({ apiKey: process.env.PINECONE_API_KEY }).index({ name: INDEX, namespace: NAMESPACE });
try {
  await index.documents.delete({ deleteAll: true });
} catch (e) {
  // A namespace that doesn't exist yet has nothing to delete.
  if (!/not ?found|404/i.test(String(e?.message ?? e))) throw e;
}
let written = 0;
for (let i = 0; i < documents.length; i += 90) {
  const res = await index.documents.upsert({ documents: documents.slice(i, i + 90) });
  written += res.upsertedCount ?? 0;
}
console.log(`index-knowledge: ${written} of ${documents.length} questions written to ${INDEX}/${NAMESPACE}`);
