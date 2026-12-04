// A /api/lists végpontok logikája. A tárolót (Netlify Blobs) és a captcha-
// ellenőrzést kívülről kapja, így a tesztek memóriabeli tárral futnak.

import { slugify, validateList } from "../public/lib/songs.js";

export const MAX_BODY_BYTES = 1_000_000;
const MAX_TOKEN_LENGTH = 2048;

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });

// A listák felülírhatók, ezért a válaszokat nem cache-eljük: az app mindig a friss
// feltöltési időt lássa.
const publicRead = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-cache",
};

/** A lista feltöltési ideje (verzió). A felülírás előtti listáknál a létrehozás ideje. */
const uploadedAtOf = (meta) => meta?.uploadedAt ?? meta?.createdAt ?? null;

/**
 * @param {object} deps
 * @param {() => object} deps.store  Netlify Blobs-kompatibilis tár (get, getWithMetadata, getMetadata, setJSON, list)
 * @param {(token: string, ip?: string) => Promise<{ success: boolean, errors?: string[] }>} deps.verifyCaptcha
 * @param {() => Date} [deps.now]
 */
export function createListsHandler({ store, verifyCaptcha, now = () => new Date() }) {
  const listUrl = (req, slug) => new URL(`/api/lists/${slug}`, req.url).href;

  async function getAll(req) {
    const s = store();
    const { blobs } = await s.list();
    const items = await Promise.all(
      blobs.map(async ({ key }) => {
        const meta = (await s.getMetadata(key))?.metadata ?? {};
        return {
          slug: key,
          name: meta.name ?? key,
          count: meta.count ?? null,
          uploadedAt: uploadedAtOf(meta),
          createdAt: meta.createdAt ?? null,
          url: listUrl(req, key),
        };
      }),
    );
    items.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
    return json(200, { lists: items }, publicRead);
  }

  async function getOne(slug) {
    const entry = /^[a-z0-9-]{1,60}$/.test(slug)
      ? await store().getWithMetadata(slug, { type: "json" })
      : null;
    if (!entry?.data) return json(404, { error: "Nincs ilyen lista." }, { "Access-Control-Allow-Origin": "*" });
    const { name, songs } = entry.data;
    return json(200, { name, uploadedAt: uploadedAtOf(entry.metadata), songs }, publicRead);
  }

  /**
   * Új lista vagy (overwrite: true esetén) meglévő felülírása. A sorrend szándékos:
   * a formátumhiba és a névütközés a captcha ellenőrzése előtt derül ki, így a
   * captcha token nem fogy el, és a felülírás megerősítése után újra felhasználható.
   */
  async function create(req, ip) {
    const length = Number(req.headers.get("content-length") || 0);
    if (length > MAX_BODY_BYTES) return json(413, { error: "A lista túl nagy." });
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: "A lista túl nagy." });

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: "A kérés nem érvényes JSON." });
    }

    const token = typeof body?.captchaToken === "string" ? body.captchaToken : "";
    if (!token || token.length > MAX_TOKEN_LENGTH) {
      return json(403, { error: "Hiányzik a captcha. Töltsd ki újra." });
    }

    const { list, errors } = validateList({ name: body.name, songs: body.songs });
    if (errors) return json(422, { error: "A lista nem felel meg a formátumnak.", details: errors });

    const slug = slugify(list.name);
    const s = store();
    const existing = (await s.getMetadata(slug))?.metadata ?? null;
    if (existing && body.overwrite !== true) {
      return json(409, {
        error: `Már van lista ezzel a névvel: „${existing.name ?? slug}”.`,
        code: "exists",
        existing: {
          slug,
          name: existing.name ?? slug,
          count: existing.count ?? null,
          uploadedAt: uploadedAtOf(existing),
        },
      });
    }

    const captcha = await verifyCaptcha(token, ip);
    if (!captcha.success) {
      return json(403, { error: "A captcha ellenőrzése nem sikerült, vagy lejárt. Töltsd ki újra." });
    }

    const uploadedAt = now().toISOString();
    await s.setJSON(slug, list, {
      metadata: {
        name: list.name,
        count: list.songs.length,
        createdAt: existing?.createdAt ?? uploadedAt,
        uploadedAt,
      },
    });
    return json(existing ? 200 : 201, {
      slug,
      name: list.name,
      count: list.songs.length,
      uploadedAt,
      updated: Boolean(existing),
      url: listUrl(req, slug),
    });
  }

  return async function handler(req, context = {}) {
    const slug = context.params?.slug;
    try {
      if (req.method === "GET" || req.method === "HEAD") {
        return slug ? await getOne(slug) : await getAll(req);
      }
      if (req.method === "POST" && !slug) return await create(req, context.ip);
      return json(405, { error: "Nem támogatott metódus." }, { Allow: slug ? "GET" : "GET, POST" });
    } catch (err) {
      console.error(err);
      return json(500, { error: "Szerverhiba. Próbáld újra később." });
    }
  };
}

/** Cloudflare Turnstile token ellenőrzése a szerveren. */
export async function verifyTurnstile(token, ip, { secret, fetchImpl = fetch } = {}) {
  if (!secret) throw new Error("TURNSTILE_SECRET_KEY nincs beállítva");
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set("remoteip", ip);
  const res = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
  });
  if (!res.ok) return { success: false, errors: [`siteverify HTTP ${res.status}`] };
  const data = await res.json();
  return { success: data.success === true, errors: data["error-codes"] ?? [] };
}
