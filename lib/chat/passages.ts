// Help passages from the Pinecone knowledge base, and the code checks on every chatbot answer.
// Pure: no network, so all of it is unit-tested.

export type Passage = { id: string; text: string; score: number };

/** Removes HTML comments and "# " page titles that the uploaded chunks may contain, caps length. */
export function cleanPassage(text: string, max = 2500): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^# .*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{Nd}]+/gu) ?? [];

/** Every token containing a digit, without trailing punctuation ("45", "16,", "2006." -> "2006"). */
export function numberTokens(text: string): string[] {
  return [...text.matchAll(/[^\s]*\p{Nd}[^\s]*/gu)].map((m) => m[0].replace(/^[("'“‘]+|[)"'”’.,;:!?]+$/g, ""));
}

/**
 * The chatbot may only repeat numbers that the help text it was given contains, so it can never
 * invent an interest figure, a date or a rate (CLAUDE.md rule 1: AI never does arithmetic).
 * Returns the offending tokens; an empty list means the answer passes.
 */
export function inventedNumbers(answer: string, passages: Passage[]): string[] {
  const source = passages.map((p) => p.text).join("\n");
  return [...new Set(numberTokens(answer).filter((t) => t && !source.includes(t)))];
}

// Never threaten or promise money on the founder's behalf.
const FORBIDDEN = /\b(guarantee[ds]?|definitely owed|you will win|sue|suing|legal notice|court order)\b/i;

export type AnswerCheck = { ok: boolean; invented: string[]; badSources: string[]; forbidden: boolean };

/** All code checks on a model answer: numbers from the passages only, real sources, no threats. */
export function checkAnswer(answer: string, sources: string[], passages: Passage[]): AnswerCheck {
  const ids = new Set(passages.map((p) => p.id));
  const invented = inventedNumbers(answer, passages);
  const badSources = sources.filter((s) => !ids.has(s));
  const forbidden = FORBIDDEN.test(answer);
  return { ok: answer.trim().length > 0 && invented.length === 0 && badSources.length === 0 && !forbidden, invented, badSources, forbidden };
}

export type Section = { passageId: string; heading: string; body: string };

/** The whole "## " sections inside passages. Text before a chunk's first heading is the tail of a
 * section cut off by chunking, so it is dropped: shown alone it could answer a different question. */
export function sections(passages: Passage[]): Section[] {
  return passages.flatMap((p) =>
    p.text
      .split(/^## /m)
      .slice(1)
      .map((part) => {
        const [heading, ...body] = part.split("\n");
        return { passageId: p.id, heading: heading.trim(), body: body.join("\n").trim() };
      })
      .filter((s) => s.heading && s.body),
  );
}

const STOP = new Set("a an and are as at be but by can do does for from how i if in is it me my of on or so the this to was what when which who why will with you your".split(" "));
const contentWords = (s: string) => words(s).filter((w) => w.length > 1 && !STOP.has(w) && w !== "understand");
const content = (s: string) => new Set(contentWords(s));
const trigrams = (w: string[]) => w.slice(0, Math.max(0, w.length - 2)).map((_, i) => w.slice(i, i + 3).join(" "));

/**
 * The help section that best fits the question: question words in its heading count double, then
 * in its text; ties go to the higher-ranked passage. Null when no section shares a word.
 */
export function bestSection(question: string, passages: Passage[]): Section | null {
  const q = content(question);
  let best: Section | null = null;
  let bestScore = 0;
  for (const s of sections(passages)) {
    const h = content(s.heading);
    const b = content(s.body);
    let score = 0;
    for (const w of q) score += (h.has(w) ? 2 : 0) + (b.has(w) ? 1 : 0);
    if (score > bestScore) [best, bestScore] = [s, score];
  }
  return best;
}

/** A match this close, and this far ahead of the next one, is the question itself (live 8 Dec 2026:
 * direct questions scored 0.48-0.60 with the runner-up 0.12-0.25 behind; mixed ones stayed below). */
export const DIRECT_MIN_SCORE = 0.45;
export const DIRECT_MARGIN = 0.1;

/**
 * When one help answer clearly matches the question, it is shown as it is, without the AI: instant,
 * reviewed text, and no Gemini quota spent. Null when the question needs the AI to combine passages.
 */
export function directAnswer(passages: Passage[]): { answer: string; heading: string; passageId: string } | null {
  const [top, next] = passages;
  if (!top || top.score < DIRECT_MIN_SCORE || (next && top.score - next.score < DIRECT_MARGIN)) return null;
  const all = sections([top]);
  if (all.length !== 1) return null; // a multi-question chunk is not one answer
  return { answer: all[0].body, heading: all[0].heading, passageId: top.id };
}

/**
 * When the AI is unavailable or its answer fails the checks twice: the best-fitting help section
 * itself, word for word, so the chat never dead-ends and never shows unchecked text.
 */
export function fallbackAnswer(passages: Passage[], question = ""): { answer: string; passageId: string | null } {
  const s = bestSection(question, passages) ?? sections(passages)[0];
  if (!s) return { answer: "", passageId: null };
  return { answer: `${s.heading}\n${s.body}`.slice(0, 1200), passageId: s.passageId };
}

/**
 * The help sections an answer draws on, by heading. A Pinecone chunk can hold several sections, so
 * one counts only if it shares a run of three meaningful words with the answer; if none does (a
 * paraphrase), every section in the cited chunks is listed.
 */
export function sourceHeadings(answer: string, passages: Passage[], ids: string[], max = 3): string[] {
  const grams = new Set(trigrams(contentWords(answer)));
  const cited = sections(passages.filter((p) => ids.includes(p.id)));
  const matched = cited.filter((s) => trigrams(contentWords(s.body)).some((g) => grams.has(g)));
  return [...new Set((matched.length ? matched : cited).map((s) => s.heading))].slice(0, max);
}
