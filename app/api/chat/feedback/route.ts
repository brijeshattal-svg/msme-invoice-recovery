import { crossSite, readJson } from "@/lib/http";
import { z } from "zod";
import { sanitizeReply } from "@/lib/blockers/validate";
import { ipFrom, rateLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 15;

const HEADERS = { "Cache-Control": "no-store" };
const MAX_BODY_BYTES = 12_000;

// Public settings: the table only accepts inserts (row-level security), like contact_messages.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const text = (max: number) => z.string().max(max * 2).transform((s) => sanitizeReply(s).slice(0, max)).pipe(z.string().min(1));
const Feedback = z.object({ question: text(1000), answer: text(4000), helpful: z.boolean() });

// CLAUDE.md rule 3: outcome and timing only; never the question or the answer.
function respond(started: number, status: number, body: unknown, extra = ""): Response {
  console.info(`chat_feedback status=${status} ms=${Date.now() - started}${extra}`);
  return Response.json(body, { status, headers: HEADERS });
}

/** A thumbs up or down on a chatbot answer, sent only when the visitor clicks it. */
export async function POST(req: Request) {
  const started = Date.now();
  if (crossSite(req)) return respond(started, 403, { error: "forbidden" });
  if (!SUPABASE_URL || !SUPABASE_KEY) return respond(started, 503, { error: "feedback_off" });
  if (!rateLimit(`chatfb:${ipFrom(req)}`)) return respond(started, 429, { error: "rate_limited" });
  const body = await readJson(req, MAX_BODY_BYTES);
  if (!body.ok) return respond(started, body.status, { error: body.error });
  const json = body.value;
  const parsed = Feedback.safeParse(json);
  if (!parsed.success) return respond(started, 400, { error: "invalid_input" });
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/chat_feedback`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(parsed.data),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return respond(started, 502, { error: "save_failed" }, ` db=${res.status}`);
  } catch {
    return respond(started, 502, { error: "save_failed" });
  }
  return respond(started, 200, { ok: true }, ` helpful=${parsed.data.helpful}`);
}
