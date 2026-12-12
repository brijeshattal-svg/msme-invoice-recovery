export async function GET() {
  // Liveness only. It used to say whether the AI key was set; that is nobody else's business.
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
