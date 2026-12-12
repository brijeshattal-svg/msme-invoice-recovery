// Request guards shared by every POST route (security review, 12 Dec 2026).

/**
 * True when a browser says the request comes from another website. These routes are called only by
 * our own pages, so a cross-site page cannot use a visitor's browser to spend our AI quota or post
 * to the contact form. Requests with neither header (curl, scripts) can't be told apart and pass:
 * the per-IP limit and body caps are what apply to them.
 */
export function crossSite(req: Request): boolean {
  if (req.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host !== host;
  } catch {
    return true; // an Origin that isn't a URL ("null", garbage) is not ours
  }
}

/**
 * Reads the body but gives up as soon as it passes `max` bytes. The Content-Length header can be
 * missing (chunked uploads) or wrong, so it can't be the only size check. Null = too large.
 */
export async function readLimited(req: Request, max: number): Promise<Uint8Array | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) return null; // stop reading; the unread rest is dropped with the response
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export type JsonBody = { ok: true; value: unknown } | { ok: false; status: 400 | 413; error: "invalid_input" | "too_large" };

/** A size-limited JSON body. */
export async function readJson(req: Request, max: number): Promise<JsonBody> {
  const raw = await readLimited(req, max);
  if (raw === null) return { ok: false, status: 413, error: "too_large" };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(raw)) };
  } catch {
    return { ok: false, status: 400, error: "invalid_input" };
  }
}
