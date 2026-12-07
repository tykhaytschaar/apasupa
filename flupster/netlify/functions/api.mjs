// Az egész /api/* egy függvény (lib/api.mjs). Környezeti változók (Netlify → Site configuration →
// Environment variables): SUPABASE_URL, SUPABASE_KEY (publishable/anon kulcs, a böngésző nem
// kapja meg), TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, és nem kötelezően DISCOGS_TOKEN.
import { createApi, verifyTurnstile } from "../../lib/api.mjs";
import { supabaseDb } from "../../lib/db/supabase.mjs";
import { createLookup } from "../../lib/lookup.mjs";

let api;

function init() {
  const env = process.env;
  return createApi({
    db: supabaseDb({ url: env.SUPABASE_URL, key: env.SUPABASE_KEY }),
    verifyCaptcha: (token, ip) => verifyTurnstile(token, ip, { secret: env.TURNSTILE_SECRET_KEY }),
    lookup: createLookup({ discogsToken: env.DISCOGS_TOKEN || undefined }),
    turnstileSiteKey: env.TURNSTILE_SITE_KEY,
  });
}

export default async (req, context) => {
  api ??= init(); // a példány újrahasznosul: a lookup gyorstára és a MusicBrainz-ütemezés megmarad
  return api(req, context);
};

export const config = { path: "/api/*" };
