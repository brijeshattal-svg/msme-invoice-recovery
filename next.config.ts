import type { NextConfig } from "next";

// cacheComponents / partialPrefetching are left off on purpose: this app is a
// client-side wizard with two stateless POST routes and nothing worth caching,
// and Cache Components would forbid the `runtime` export the routes use.
// Content-Security-Policy (security review, 12 Dec 2026). Everything is self-hosted: fonts come from
// next/font at build time and there are no third-party scripts or images. The only other place the
// browser talks to is our Supabase project (sign-in and saved lists). 'unsafe-inline' stays for
// scripts and styles because Next injects inline bootstrap scripts into statically built pages,
// which a nonce can't cover; the rest of the policy (no other origins, no plugins, no framing, no
// foreign form targets) is what limits what injected script could do. Not sent in `next dev`,
// whose hot reload needs eval.
const supabaseOrigin = (() => {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin : "";
  } catch {
    return "";
  }
})();
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${supabaseOrigin ? ` ${supabaseOrigin}` : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        // Every response: no indexing, no sniffing, no framing, no referrer leak, no device APIs.
        // (No CSP: Next injects inline scripts, and a wrong policy would break the app.)
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          ...(process.env.NODE_ENV === "production" ? [{ key: "Content-Security-Policy", value: csp }] : []),
        ],
      },
      {
        // API responses carry invoice details and email drafts: never cache them anywhere.
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default nextConfig;
