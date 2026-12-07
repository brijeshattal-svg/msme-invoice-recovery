import { Pinecone } from "@pinecone-database/pinecone";
import { cleanPassage, type Passage } from "./passages";

// The help knowledge base the owner uploaded to Pinecone: a document-schema index whose `text`
// field is embedded by Pinecone itself (llama-text-embed-v2), so questions are sent as text.
// Server-only: PINECONE_API_KEY is a secret and is never sent to the browser.
const INDEX = process.env.PINECONE_INDEX || "towering-palm";
const NAMESPACE = process.env.PINECONE_NAMESPACE || "__default__";
const TOP_K = 4;
/**
 * Matches below this similarity are not about the question. Calibrated live on 7 Dec 2026:
 * help questions scored 0.25-0.51 on their best chunk, off-topic ones ("capital of France",
 * "pizza recipe") 0.05-0.08.
 */
export const MIN_SCORE = Number(process.env.PINECONE_MIN_SCORE || 0.2);

export const chatEnabled = (): boolean => Boolean(process.env.PINECONE_API_KEY && process.env.GEMINI_API_KEY);

let client: Pinecone | null = null;

/** The closest help passages to the question, best first, or [] when nothing relevant is found. */
export async function retrievePassages(question: string): Promise<Passage[]> {
  client ??= new Pinecone({ apiKey: process.env.PINECONE_API_KEY! });
  const index = client.index({ name: INDEX, namespace: NAMESPACE });
  const res = await index.documents.search({
    scoreBy: [{ type: "embed", field: "text", query: question }],
    topK: TOP_K,
    includeFields: ["text"],
  });
  // A match carries its id and score plus the requested fields at the top level.
  return (res.matches ?? [])
    .map((m) => ({ id: String(m._id), score: Number(m._score ?? 0), text: cleanPassage(typeof m.text === "string" ? m.text : "") }))
    .filter((p) => p.id && p.text && p.score >= MIN_SCORE);
}
