import { crossSite, readJson } from "@/lib/http";
import { z } from "zod";
import { sanitizeReply } from "@/lib/blockers/validate";
import { answerQuestion } from "@/lib/chat/answer";
import { directAnswer, sourceHeadings } from "@/lib/chat/passages";
import { chatEnabled, retrievePassages } from "@/lib/chat/retrieve";
import { ipFrom, rateLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

const HEADERS = { "Cache-Control": "no-store" };
const MAX_BODY_BYTES = 16_000;
const MAX_QUESTION_CHARS = 1000;
const MAX_TURN_CHARS = 1500;

// The question and the history come from the browser: untrusted. Clean (control characters out),
// then cap, before any of it reaches a prompt (CLAUDE.md rule 6).
const clean = (max: number) => z.string().max(max * 2).transform(sanitizeReply).pipe(z.string().min(1).max(max));
const ChatRequest = z.object({
  question: clean(MAX_QUESTION_CHARS),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(MAX_TURN_CHARS * 2).transform((s) => sanitizeReply(s).slice(0, MAX_TURN_CHARS)) }))
    .max(20)
    .default([])
    .transform((h) => h.filter((t) => t.text).slice(-6)),
});

// CLAUDE.md rule 3: status, timing, model and counts only; never the question or the answer.
function respond(started: number, status: number, body: unknown, extra = ""): Response {
  console.info(`chat status=${status} ms=${Date.now() - started}${extra}`);
  return Response.json(body, { status, headers: HEADERS });
}

/** Help chatbot: search the Pinecone help index, let Gemini answer from it, check the answer in code. */
export async function POST(req: Request) {
  const started = Date.now();
  if (crossSite(req)) return respond(started, 403, { error: "forbidden" });
  if (!chatEnabled()) return respond(started, 503, { error: "chat_off" });
  if (!rateLimit(`chat:${ipFrom(req)}`)) return respond(started, 429, { error: "rate_limited" });
  const body = await readJson(req, MAX_BODY_BYTES);
  if (!body.ok) return respond(started, body.status, { error: body.error });
  const json = body.value;
  const parsed = ChatRequest.safeParse(json);
  if (!parsed.success) return respond(started, 400, { error: "invalid_input" });
  const { question, history } = parsed.data;

  let passages;
  try {
    passages = await retrievePassages(question);
  } catch (e) {
    return respond(started, 502, { error: "search_failed" }, ` search_error=${e instanceof Error ? e.name : "unknown"}`);
  }
  if (passages.length === 0) {
    return respond(started, 200, { answer: null, status: "not_in_help", sources: [] }, " hits=0");
  }

  // One clear match: show that reviewed help answer straight away, no AI call (fast, no quota).
  const direct = directAnswer(passages);
  if (direct) {
    return respond(started, 200, { answer: direct.answer, status: "answered", sources: [direct.heading] }, ` hits=${passages.length} outcome=direct`);
  }

  const result = await answerQuestion(question, passages, history);
  if (!result.answer) {
    return respond(started, 200, { answer: null, status: "not_in_help", sources: [] }, ` hits=${passages.length} outcome=empty`);
  }
  const used = result.status === "answered" || result.status === "fallback" ? result.sources : [];
  const sources = sourceHeadings(result.answer, passages, used);
  return respond(
    started,
    200,
    { answer: result.answer, status: result.status, sources },
    ` hits=${passages.length} outcome=${result.status} model=${result.model ?? "none"}`,
  );
}
