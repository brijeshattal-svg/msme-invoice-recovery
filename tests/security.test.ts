import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as contact } from "@/app/api/contact/route";
import { POST as draft } from "@/app/api/draft/route";
import { POST as extract } from "@/app/api/extract/route";
import { GET as health } from "@/app/api/health/route";
import { crossSite, readJson, readLimited } from "@/lib/http";
import { rateLimitWindow } from "@/lib/ratelimit";

// Security review of 12 Dec 2026: each test pins one fix.

const req = (headers: Record<string, string>, body?: BodyInit | null) =>
  new Request("https://msme-invoice-recovery.vercel.app/api/x", { method: "POST", headers, body });

/** A body with no Content-Length: what a chunked upload looks like. */
function chunked(totalBytes: number, headers: Record<string, string> = {}): Request {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) return controller.close();
      const n = Math.min(64 * 1024, totalBytes - sent);
      sent += n;
      controller.enqueue(new Uint8Array(n));
    },
  });
  return new Request("https://msme-invoice-recovery.vercel.app/api/x", { method: "POST", headers, body: stream, duplex: "half" } as RequestInit);
}

describe("cross-site requests are refused", () => {
  const host = { host: "msme-invoice-recovery.vercel.app" };
  it("flags another site's Origin, Sec-Fetch-Site: cross-site and a garbage Origin", () => {
    expect(crossSite(req({ ...host, origin: "https://evil.example" }))).toBe(true);
    expect(crossSite(req({ ...host, "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(crossSite(req({ ...host, origin: "null" }))).toBe(true);
  });
  it("lets our own pages through, and requests that send neither header", () => {
    expect(crossSite(req({ ...host, origin: "https://msme-invoice-recovery.vercel.app", "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(crossSite(req({ ...host, origin: "http://localhost:3100", "x-forwarded-host": "localhost:3100" }))).toBe(false);
    expect(crossSite(req({}))).toBe(false);
  });
  it("every public POST route answers 403 to a cross-site request, before doing any work", async () => {
    const evil = { origin: "https://evil.example", host: "msme-invoice-recovery.vercel.app", "content-type": "application/json" };
    for (const route of [contact, draft, extract]) {
      const res = await route(req(evil, "{}"));
      expect(res.status).toBe(403);
    }
  });
});

describe("body size is enforced while reading, not only from Content-Length", () => {
  it("readLimited stops a chunked body at the limit", async () => {
    expect(await readLimited(chunked(300_000), 100_000)).toBeNull();
    expect((await readLimited(chunked(50_000), 100_000))?.byteLength).toBe(50_000);
    expect(await readLimited(req({ "content-length": "999999" }, "x"), 100)).toBeNull();
  });
  it("readJson tells too large from not JSON", async () => {
    expect(await readJson(chunked(50_000), 1_000)).toMatchObject({ ok: false, status: 413 });
    expect(await readJson(req({}, "not json"), 1_000)).toMatchObject({ ok: false, status: 400 });
    expect(await readJson(req({}, '{"a":1}'), 1_000)).toEqual({ ok: true, value: { a: 1 } });
  });
  it("a chunked 20 MB upload to /api/extract is refused with 413", async () => {
    const res = await extract(chunked(20 * 1024 * 1024, { "content-type": "multipart/form-data; boundary=x" }));
    expect(res.status).toBe(413);
  });
  it("a chunked oversized JSON body to /api/draft is refused with 413", async () => {
    const res = await draft(chunked(200_000, { "content-type": "application/json", "x-forwarded-for": "10.9.0.1" }));
    expect(res.status).toBe(413);
  });
});

describe("the contact auto-reply cannot be used to mail-bomb someone", () => {
  it("rateLimitWindow allows 2 per hour per address, then refuses, and forgets after the hour", () => {
    const hour = 3_600_000;
    const t = 1_000_000;
    expect(rateLimitWindow("ack:a@example.com", 2, hour, t)).toBe(true);
    expect(rateLimitWindow("ack:a@example.com", 2, hour, t + 1)).toBe(true);
    expect(rateLimitWindow("ack:a@example.com", 2, hour, t + 2)).toBe(false);
    expect(rateLimitWindow("ack:b@example.com", 2, hour, t + 2)).toBe(true);
    expect(rateLimitWindow("ack:a@example.com", 2, hour, t + hour + 5)).toBe(true);
  });
});

describe("small disclosures", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("/api/health no longer says whether an AI key is set", async () => {
    vi.stubEnv("GEMINI_API_KEY", "x");
    expect(await (await health()).json()).toEqual({ ok: true });
  });
  it("production responses carry a Content-Security-Policy with no foreign origins, no plugins, no framing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abc.supabase.co/");
    vi.resetModules();
    const config = (await import("../next.config")).default;
    const all = (await config.headers!()).find((h) => h.source === "/:path*")!.headers;
    const csp = all.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self' https://abc.supabase.co;");
    for (const d of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"]) expect(csp).toContain(d);
    expect(csp).not.toMatch(/\*|http:\/\/|unsafe-eval/);
  });
});
