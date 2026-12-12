import { extractInvoice, ExtractionError } from "@/lib/ai/extract";
import { crossSite, readLimited } from "@/lib/http";
import { isAllowedMime, MAX_UPLOAD_BYTES, type AllowedMime } from "@/lib/limits";
import { ipFrom, rateLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

const HEADERS = { "Cache-Control": "no-store" };

// Magic-byte check so a mislabelled file is not forwarded to the model.
function sniff(b: Buffer): AllowedMime | null {
  if (b.length >= 4 && b.subarray(0, 4).toString("latin1") === "%PDF") return "application/pdf";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}

// CLAUDE.md rule 3: log only status and duration, never file bytes, extracted fields or prompts.
function respond(started: number, status: number, body: unknown): Response {
  console.info(`extract status=${status} ms=${Date.now() - started}`);
  return Response.json(body, { status, headers: HEADERS });
}

export async function POST(req: Request) {
  const started = Date.now();
  if (crossSite(req)) return respond(started, 403, { error: "forbidden" });

  if (!rateLimit(ipFrom(req))) return respond(started, 429, { error: "rate_limited" });

  // The size is checked while reading, not only from the Content-Length header (which a chunked
  // upload leaves out), so an oversized body is dropped as soon as it passes the limit.
  const raw = await readLimited(req, MAX_UPLOAD_BYTES + 64 * 1024);
  if (raw === null) return respond(started, 413, { error: "too_large" });

  let file: FormDataEntryValue | null;
  try {
    const form = await new Response(raw as BodyInit, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
    file = form.get("file");
  } catch {
    return respond(started, 400, { error: "not_supported" });
  }
  if (!(file instanceof File)) return respond(started, 400, { error: "not_supported" });
  if (file.size === 0) return respond(started, 400, { error: "empty" });
  if (file.size > MAX_UPLOAD_BYTES) return respond(started, 413, { error: "too_large" });
  if (!isAllowedMime(file.type)) return respond(started, 400, { error: "not_supported" });

  const bytes = Buffer.from(await file.arrayBuffer());
  const sniffed = sniff(bytes);
  if (sniffed === null || sniffed !== file.type) return respond(started, 400, { error: "not_supported" });

  try {
    const data = await extractInvoice(bytes, sniffed);
    return respond(started, 200, { data });
  } catch (e) {
    if (e instanceof ExtractionError && e.kind === "rate_limited") return respond(started, 429, { error: "rate_limited" });
    return respond(started, 502, { error: "ai_failed" });
  }
}
