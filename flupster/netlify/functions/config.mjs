// GET /api/config: a böngészőnek szükséges nyilvános beállítások (Turnstile site key).
export default async () => {
  const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY;
  if (!turnstileSiteKey) {
    return Response.json({ error: "TURNSTILE_SITE_KEY nincs beállítva." }, { status: 500 });
  }
  return Response.json(
    { turnstileSiteKey },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
};

export const config = { path: "/api/config" };
