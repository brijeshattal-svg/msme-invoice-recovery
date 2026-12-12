// Best-effort per-IP limiter: 10 requests / 10 minutes. State lives in one server instance's
// memory, so on serverless (separate warm instances) it only slows abuse; it does not stop it.
// The real backstop is a spend limit on the Gemini API key.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 10;
const hits = new Map<string, number[]>();

export function ipFrom(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/** Returns true if the request is allowed (and records it). */
export function rateLimit(ip: string, now: number = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    hits.set(ip, recent);
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => now - t >= WINDOW_MS)) hits.delete(k);
  return true;
}

const windows = new Map<string, number[]>();

/** Like rateLimit, with its own limit and window (e.g. at most 2 per hour). Best-effort, per instance. */
export function rateLimitWindow(key: string, max: number, windowMs: number, now: number = Date.now()): boolean {
  const recent = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    windows.set(key, recent);
    return false;
  }
  recent.push(now);
  windows.set(key, recent);
  if (windows.size > 5000) for (const [k, v] of windows) if (v.every((t) => now - t >= windowMs)) windows.delete(k);
  return true;
}
