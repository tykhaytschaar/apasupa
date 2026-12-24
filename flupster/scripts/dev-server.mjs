// Helyi fejlesztői szerver: kiszolgálja a public/ mappát és az API-t.
// Alapból memóriabeli adatréteggel fut (újraindításkor kiürül): bármilyen e-mail címmel be
// lehet lépni a 123456 kóddal, és a Cloudflare Turnstile teszt-kulcsai miatt a captcha mindig
// sikeres. Ha a SUPABASE_URL és SUPABASE_KEY be van állítva, a valódi Supabase-projektet használja.
// A lookup (Spotify, MusicBrainz, Discogs) valódi hálózati kérésekkel megy.
// Indítás: npm run dev
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { createApi, verifyTurnstile } from "../lib/api.mjs";
import { memoryDb } from "../lib/db/memory.mjs";
import { createLookup } from "../lib/lookup.mjs";

const env = process.env;
const PORT = Number(env.PORT || 8888);
const SITE_KEY = env.TURNSTILE_SITE_KEY || "1x00000000000000000000AA";
const SECRET = env.TURNSTILE_SECRET_KEY || "1x0000000000000000000000000000000AA";
const ROOT = new URL("../public/", import.meta.url).pathname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".csv": "text/csv", ".png": "image/png" };

let db;
const MEMORY = !(env.SUPABASE_URL && env.SUPABASE_KEY);
if (!MEMORY) {
  const { supabaseDb } = await import("../lib/db/supabase.mjs");
  db = supabaseDb({ url: env.SUPABASE_URL, key: env.SUPABASE_KEY });
  console.log(`Supabase: ${env.SUPABASE_URL}`);
} else {
  db = memoryDb({ fixedCode: "123456", onCode: (email, code) => console.log(`Belépési kód (${email}): ${code}`) });
  console.log("Memóriabeli adatréteg: bármely e-mail címmel, a 123456 kóddal lehet belépni.");
}

const api = createApi({
  db,
  verifyCaptcha: (token, ip) => verifyTurnstile(token, ip, { secret: SECRET }),
  lookup: createLookup({ discogsToken: env.DISCOGS_TOKEN || undefined }),
  turnstileSiteKey: SITE_KEY,
});

async function handle(req) {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) return api(req, { ip: "127.0.0.1" });

  const path = normalize(join(ROOT, url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname));
  if (!path.startsWith(ROOT)) return new Response("Forbidden", { status: 403 });
  try {
    return new Response(await readFile(path), {
      headers: { "Content-Type": TYPES[extname(path)] || "application/octet-stream" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
  const response = await handle(
    new Request(`http://localhost:${PORT}${req.url}`, { method: req.method, headers: req.headers, body }),
  );
  // A seed-szkript ebből tudja, hogy memóriabeli szerverre tölt (valódi adatbázisra nem szabad).
  res.writeHead(response.status, { ...Object.fromEntries(response.headers), "X-Flupster-Db": MEMORY ? "memory" : "supabase" });
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(PORT, () => console.log(`Flupster dev: http://localhost:${PORT}`));
