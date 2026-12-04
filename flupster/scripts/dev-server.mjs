// Helyi fejlesztői szerver függőség nélkül: kiszolgálja a public/ mappát és az
// API-t memóriabeli tárral. Alapból a Cloudflare Turnstile teszt-kulcsait
// használja (a captcha mindig sikeres). Indítás: npm run dev
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { createListsHandler, verifyTurnstile } from "../lib/api.mjs";
import { memoryStore } from "../test/helpers.mjs";

const PORT = Number(process.env.PORT || 8888);
const SITE_KEY = process.env.TURNSTILE_SITE_KEY || "1x00000000000000000000AA";
const SECRET = process.env.TURNSTILE_SECRET_KEY || "1x0000000000000000000000000000000AA";
const ROOT = new URL("../public/", import.meta.url).pathname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".csv": "text/csv" };

const store = memoryStore();
const lists = createListsHandler({
  store: () => store,
  verifyCaptcha: (token, ip) => verifyTurnstile(token, ip, { secret: SECRET }),
});

async function handle(req) {
  const url = new URL(req.url);
  if (url.pathname === "/api/config") return Response.json({ turnstileSiteKey: SITE_KEY });
  const m = /^\/api\/lists(?:\/([^/]+))?\/?$/.exec(url.pathname);
  if (m) return lists(req, { params: m[1] ? { slug: decodeURIComponent(m[1]) } : {}, ip: "127.0.0.1" });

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
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(PORT, () => console.log(`Flupster dev: http://localhost:${PORT}`));
