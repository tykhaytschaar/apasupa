// A flupster.apasupa.com API-ja. Az adatréteget (Supabase vagy memória), a captcha-
// ellenőrzést és a külső lookupokat kívülről kapja, így a tesztek memóriában futnak.
//
// Nyilvános (CORS-nyitott, az app használja):
//   GET  /api/lists              a nem üres listák: slug, name, owner, count, tags, uploadedAt, createdAt, url
//   GET  /api/lists/<slug>       egy lista az app formátumában (SPEC.md), owner és tags mezővel
//   GET  /api/tags               a közös tagek használati számmal
//   GET  /api/library            minden dal és minden lista (a webes felület adatai, belépés nélkül is)
//   GET  /api/config             a böngészőnek kellő nyilvános beállítások
// Belépés (e-mail + kód, jelszó nincs):
//   POST /api/auth/code          { email, captchaToken }
//   POST /api/auth/verify        { email, code } → { session, profile }
//   POST /api/auth/refresh       { refreshToken } → { session }
// Bejelentkezve (Authorization: Bearer <accessToken>):
//   GET/PUT /api/me              profil (becenév)
//   GET  /api/songs, POST /api/songs, PATCH /api/songs/<id>, POST /api/songs/delete, POST /api/songs/tags
//                                (közös dalkészlet: a GET minden dalt ad mine/owner/usedByOthers mezővel;
//                                 címet, előadót, évet a feltöltő módosít, tagelni bárki tagelhet;
//                                 duplikátum a link és az előadó + cím is, lásd songKey)
//   POST /api/tags               új közös tag
//   GET  /api/my/lists, POST /api/my/lists, PATCH|DELETE /api/my/lists/<id>
//   GET  /api/lookup/spotify?url=…, GET /api/lookup/year?artist=…&title=…[&quick=1]
//   GET  /api/lookup/playlist?url=…  egy nyilvános Spotify-lista neve és (legfeljebb 100) dala

import { slugify, spotifyPlaylistId, spotifyTrackId, validateName, validateSongs, validateYear, YEAR_SOURCES, MAX_SONGS, MAX_TEXT_LENGTH } from "../public/lib/songs.js";
import { parseTags, validateTag } from "../public/lib/tags.js";
import { songKey } from "../public/lib/match.js";
import { DbError } from "./db/errors.mjs";

export const MAX_BODY_BYTES = 1_000_000;
const MAX_TOKEN_LENGTH = 4096;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

// A listák változhatnak, ezért a nyilvános válaszokat nem cache-eljük: az app mindig a friss
// verziót (uploadedAt) lássa.
const publicRead = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-cache" };

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const bad = (message, extra) => new HttpError(422, message, extra);

const DB_STATUS = { conflict: 409, not_found: 404, forbidden: 403, invalid: 422, auth: 401, rate_limited: 429, unavailable: 503 };

const iso = (value) => (value ? new Date(value).toISOString() : null);

/** Becenév: 2–30 karakter, betű, szám, szóköz, pont, kötőjel, aláhúzás. Üres → nincs. */
export function validateNickname(raw) {
  if (raw == null) return { nickname: null };
  if (typeof raw !== "string") return { error: "A becenév nem szöveg." };
  const nickname = raw.trim().replace(/\s+/g, " ");
  if (!nickname) return { nickname: null };
  if (nickname.length < 2 || nickname.length > 30) return { error: "A becenév 2–30 karakter legyen." };
  if (!/^[\p{L}\p{N} ._-]+$/u.test(nickname)) {
    return { error: "A becenévben betű, szám, szóköz, pont, kötőjel és aláhúzás lehet." };
  }
  return { nickname };
}

function uuidList(value, what) {
  if (!Array.isArray(value)) throw bad(`Hiányzik a(z) ${what}-lista.`);
  if (value.length > MAX_SONGS) throw bad(`Legfeljebb ${MAX_SONGS} elem lehet egyszerre.`);
  if (!value.every((v) => typeof v === "string" && UUID_RE.test(v))) throw bad(`Hibás ${what}-azonosító.`);
  return [...new Set(value)];
}

function tagList(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw bad("A tagek listája hibás.");
  const { tags, errors } = parseTags(value);
  if (errors.length) throw bad(errors[0]);
  return tags;
}

/**
 * @param {object} deps
 * @param {object} deps.db  adatréteg (lib/db/memory.mjs vagy lib/db/supabase.mjs)
 * @param {(token: string, ip?: string) => Promise<{ success: boolean }>} deps.verifyCaptcha
 * @param {object} deps.lookup  lib/lookup.mjs createLookup()
 * @param {string} [deps.turnstileSiteKey]
 */
export function createApi({ db, verifyCaptcha, lookup, turnstileSiteKey }) {
  const listUrl = (req, slug) => new URL(`/api/lists/${slug}`, req.url).href;

  async function readBody(req) {
    const length = Number(req.headers.get("content-length") || 0);
    if (length > MAX_BODY_BYTES) throw new HttpError(413, "A kérés túl nagy.");
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) throw new HttpError(413, "A kérés túl nagy.");
    try {
      const body = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("nem objektum");
      return body;
    } catch {
      throw new HttpError(400, "A kérés nem érvényes JSON.");
    }
  }

  async function sessionOf(req) {
    const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    const user = token && token.length <= MAX_TOKEN_LENGTH ? await db.auth.userFromToken(token) : null;
    if (!user) throw new HttpError(401, "Lépj be újra.", { code: "auth" });
    return { accessToken: token, user };
  }

  // ---- Nyilvános -------------------------------------------------------------------------

  async function catalog(req) {
    const lists = await db.public.catalog();
    return json(200, {
      lists: lists.map((l) => ({
        slug: l.slug,
        name: l.name,
        owner: l.owner ?? null,
        count: l.count,
        tags: l.tags,
        uploadedAt: iso(l.updatedAt),
        createdAt: iso(l.createdAt),
        url: listUrl(req, l.slug),
      })),
    }, publicRead);
  }

  async function listDetail(slug) {
    const l = /^[a-z0-9-]{1,60}$/.test(slug) ? await db.public.listDetail(slug) : null;
    if (!l) return json(404, { error: "Nincs ilyen lista." }, { "Access-Control-Allow-Origin": "*" });
    const counts = new Map();
    for (const s of l.songs) for (const t of s.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return json(200, {
      name: l.name,
      owner: l.owner ?? null,
      uploadedAt: iso(l.updatedAt),
      tags: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([t]) => t),
      songs: l.songs.map((s) => ({
        url: `https://open.spotify.com/track/${s.spotifyId}`,
        title: s.title,
        artist: s.artist,
        releaseYear: s.releaseYear,
        tags: s.tags,
      })),
    }, publicRead);
  }

  // ---- Belépés ---------------------------------------------------------------------------

  async function requestCode(req, ip) {
    const body = await readBody(req);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!EMAIL_RE.test(email) || email.length > 254) throw bad("Adj meg egy érvényes e-mail címet.");
    const token = typeof body.captchaToken === "string" ? body.captchaToken : "";
    if (!token || token.length > MAX_TOKEN_LENGTH) throw new HttpError(403, "Hiányzik a captcha. Töltsd ki újra.");
    const captcha = await verifyCaptcha(token, ip);
    if (!captcha.success) throw new HttpError(403, "A captcha ellenőrzése nem sikerült, vagy lejárt. Töltsd ki újra.");
    await db.auth.requestCode(email);
    return json(200, { ok: true });
  }

  async function verifyCode(req) {
    const body = await readBody(req);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
    if (!EMAIL_RE.test(email) || !/^\d{6,10}$/.test(code)) throw bad("A kód a levélben kapott számsor.");
    const session = await db.auth.verifyCode(email, code);
    const profile = await db.user(session).getProfile();
    return json(200, { session, profile });
  }

  async function refresh(req) {
    const body = await readBody(req);
    const token = body.refreshToken;
    if (typeof token !== "string" || !token || token.length > MAX_TOKEN_LENGTH) {
      throw new HttpError(401, "Lépj be újra.", { code: "auth" });
    }
    return json(200, { session: await db.auth.refresh(token) });
  }

  // ---- Profil ----------------------------------------------------------------------------

  async function setProfile(req, u) {
    const { nickname, error } = validateNickname((await readBody(req)).nickname);
    if (error) throw bad(error);
    return json(200, { profile: await u.setNickname(nickname) });
  }

  // ---- Dalok -----------------------------------------------------------------------------

  async function saveSongs(req, u) {
    const body = await readBody(req);
    const onExisting = body.onExisting ?? "skip";
    if (!["skip", "update"].includes(onExisting)) throw bad("Az onExisting értéke skip vagy update lehet.");
    const { songs, errors } = validateSongs(body.songs);
    if (errors) throw bad("A dalok nem felelnek meg a formátumnak.", { details: errors });

    // Duplikátum előadó + cím szerint is (más linkkel): az ilyen dal nem kerül fel, a
    // meglévőre mutat (így a belőle készülő lista a meglévőt kapja). A kérésen belüli
    // ismétlésből az első marad.
    const known = await db.public.songKeys();
    const byKey = new Map(known.map((s) => [songKey(s), s]));
    const firstInBatch = new Map();
    const keep = [];
    const duplicates = []; // { spotifyId, title, artist, existing: { id?, title, artist, owner } | null }
    for (const s of songs) {
      const key = songKey(s);
      const hit = byKey.get(key);
      if (hit && hit.spotifyId !== s.spotifyId) {
        duplicates.push({ spotifyId: s.spotifyId, title: s.title, artist: s.artist, existing: { id: hit.id, title: hit.title, artist: hit.artist, owner: hit.owner } });
        continue;
      }
      const first = firstInBatch.get(key);
      if (first && first.spotifyId !== s.spotifyId) {
        duplicates.push({ spotifyId: s.spotifyId, title: s.title, artist: s.artist, existing: { title: first.title, artist: first.artist, sameUpload: true }, of: first.spotifyId });
        continue;
      }
      firstInBatch.set(key, s);
      keep.push(s);
    }
    const r = keep.length
      ? await u.saveSongs(keep, { onExisting })
      : { created: [], updated: [], skipped: [], others: [], idBySpotifyId: {} };
    const idBySpotifyId = { ...r.idBySpotifyId };
    for (const d of duplicates) {
      const id = d.existing.id ?? idBySpotifyId[d.of];
      if (id) idBySpotifyId[d.spotifyId] = id;
    }
    return json(200, {
      created: r.created.length,
      updated: r.updated.length,
      skipped: r.skipped.length,
      // A kihagyottakból ennyit más töltött fel (az adatait nem írhatjuk felül).
      others: r.others.length,
      // Más linkkel, de ugyanaz az előadó + cím: nem került fel.
      duplicates: duplicates.map(({ title, artist, existing }) => ({ title, artist, existing })),
      idBySpotifyId,
    });
  }

  async function updateSong(req, u, id) {
    const body = await readBody(req);
    const patch = {};
    for (const key of ["title", "artist"]) {
      if (!(key in body)) continue;
      const v = typeof body[key] === "string" ? body[key].trim().replace(/\s+/g, " ") : "";
      if (!v || v.length > MAX_TEXT_LENGTH) throw bad(`Hibás ${key}: üres vagy túl hosszú.`);
      patch[key] = v;
    }
    if ("releaseYear" in body) {
      const { year, error } = validateYear(body.releaseYear);
      if (error) throw bad(error);
      patch.releaseYear = year;
      patch.yearSource = body.yearSource ?? "manual";
      if (!YEAR_SOURCES.includes(patch.yearSource)) throw bad("Ismeretlen yearSource.");
    }
    const tags = "tags" in body ? tagList(body.tags) : null;
    if ("title" in patch || "artist" in patch) {
      // Az átnevezés sem hozhat létre duplikátumot (előadó + cím).
      const known = await db.public.songKeys();
      const current = known.find((s) => s.id === id);
      if (current) {
        const key = songKey({ ...current, ...patch });
        const hit = known.find((s) => s.id !== id && songKey(s) === key);
        if (hit) {
          throw new HttpError(409, `Ez a dal már megvan: „${hit.title}” – ${hit.artist}${hit.owner ? ` (feltöltötte: ${hit.owner})` : ""}.`, { code: "duplicate", existingId: hit.id });
        }
      }
    }
    if (!(await u.updateSong(id, patch))) throw new HttpError(404, "Nincs ilyen dal.");
    if (tags) await u.setSongTags(id, tags);
    return json(200, { ok: true, patch, tags });
  }

  async function deleteSongs(req, u) {
    const ids = uuidList((await readBody(req)).ids, "dal");
    return json(200, { deleted: await u.deleteSongs(ids) });
  }

  async function tagSongs(req, u) {
    const body = await readBody(req);
    const ids = uuidList(body.ids, "dal");
    const add = tagList(body.add);
    const remove = tagList(body.remove);
    if (add.length) await u.addTags(ids, add);
    if (remove.length) await u.removeTags(ids, remove);
    return json(200, { ok: true });
  }

  async function createTag(req, u) {
    const { tag, error } = validateTag((await readBody(req)).name);
    if (error) throw bad(error);
    const { created } = await u.createTag(tag);
    return json(created ? 201 : 200, { name: tag, created });
  }

  // ---- Listák ----------------------------------------------------------------------------

  const listOut = (req, l) => ({ ...l, url: listUrl(req, l.slug) });

  async function createList(req, u) {
    const body = await readBody(req);
    const { name, error } = validateName(body.name);
    if (error) throw bad(error);
    const songIds = uuidList(body.songIds ?? [], "dal");
    const base = slugify(name);
    for (let i = 1; i <= 50; i++) {
      const slug = i === 1 ? base : `${base.slice(0, 56).replace(/-+$/, "")}-${i}`;
      if (await u.slugTaken(slug)) continue;
      try {
        return json(201, { list: listOut(req, await u.createList({ name, slug, songIds })) });
      } catch (err) {
        if (!(err instanceof DbError && err.code === "conflict")) throw err; // közben elvitték: a következő
      }
    }
    throw new HttpError(409, "Nem sikerült szabad azonosítót találni, adj más nevet.");
  }

  async function updateList(req, u, id) {
    const body = await readBody(req);
    const patch = {};
    if ("name" in body) {
      const { name, error } = validateName(body.name);
      if (error) throw bad(error);
      patch.name = name;
    }
    if ("songIds" in body) patch.songIds = uuidList(body.songIds, "dal");
    const list = await u.updateList(id, patch);
    if (!list) throw new HttpError(404, "Nincs ilyen lista.");
    return json(200, { list: listOut(req, list) });
  }

  async function deleteList(u, id) {
    if (!(await u.deleteList(id))) throw new HttpError(404, "Nincs ilyen lista.");
    return json(200, { ok: true });
  }

  // ---- Lookup ----------------------------------------------------------------------------

  async function lookupSpotify(url) {
    const id = spotifyTrackId(url.searchParams.get("url") ?? "");
    if (!id) throw bad("Ez nem Spotify dal linkje (https://open.spotify.com/track/…).");
    const track = await lookup.spotifyTrack(id);
    if (track.notFound) throw new HttpError(404, "A Spotify nem ismer ilyen dalt. Ellenőrizd a linket.");
    return json(200, { spotifyId: id, ...track });
  }

  async function lookupPlaylist(url) {
    const id = spotifyPlaylistId(url.searchParams.get("url") ?? "");
    if (!id) throw bad("Ez nem Spotify-lista linkje (https://open.spotify.com/playlist/…).");
    const list = await lookup.spotifyPlaylist(id);
    if (list.notFound) throw new HttpError(404, "Nincs ilyen Spotify-lista, vagy nem nyilvános.");
    return json(200, list);
  }

  async function lookupYear(url) {
    const title = (url.searchParams.get("title") ?? "").trim();
    const artist = (url.searchParams.get("artist") ?? "").trim();
    if (!title || !artist || title.length > MAX_TEXT_LENGTH || artist.length > MAX_TEXT_LENGTH) {
      throw bad("Add meg a címet és az előadót.");
    }
    return json(200, await lookup.originalYear({ artist, title }, { quick: url.searchParams.get("quick") === "1" }));
  }

  // ---- Útválasztás -----------------------------------------------------------------------

  async function route(req, ip) {
    const url = new URL(req.url);
    const method = req.method === "HEAD" ? "GET" : req.method;
    let seg;
    try {
      seg = url.pathname.replace(/\/+$/, "").split("/").slice(2).map(decodeURIComponent); // /api/<seg0>/…
    } catch {
      throw new HttpError(404, "Nincs ilyen végpont.");
    }

    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "86400" },
      });
    }

    // Nyilvános
    if (seg[0] === "config" && seg.length === 1 && method === "GET") {
      if (!turnstileSiteKey) throw new HttpError(500, "TURNSTILE_SITE_KEY nincs beállítva.");
      return json(200, { turnstileSiteKey }, { "Cache-Control": "public, max-age=300" });
    }
    if (seg[0] === "lists") {
      if (seg.length === 1 && method === "GET") return catalog(req);
      if (seg.length === 2 && method === "GET") return listDetail(seg[1]);
      if (seg.length === 1 && method === "POST") {
        throw new HttpError(410, "A feltöltés mostantól belépéssel, a https://flupster.apasupa.com oldalon működik.");
      }
      throw new HttpError(405, "Nem támogatott metódus.");
    }
    if (seg[0] === "library" && seg.length === 1 && method === "GET") {
      const { songs, lists } = await db.public.library();
      return json(200, {
        songs: songs.map((s) => ({ ...s, createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt) })),
        lists: lists.map((l) => ({ ...l, createdAt: iso(l.createdAt), updatedAt: iso(l.updatedAt) })),
      });
    }
    if (seg[0] === "tags" && seg.length === 1 && method === "GET") {
      return json(200, { tags: await db.public.tagUsage() }, publicRead);
    }
    if (seg[0] === "auth" && seg.length === 2 && method === "POST") {
      if (seg[1] === "code") return requestCode(req, ip);
      if (seg[1] === "verify") return verifyCode(req);
      if (seg[1] === "refresh") return refresh(req);
    }

    // Bejelentkezve
    if (!["me", "songs", "tags", "my", "lookup"].includes(seg[0])) throw new HttpError(404, "Nincs ilyen végpont.");
    const u = db.user(await sessionOf(req));
    const id = seg.length > 1 && UUID_RE.test(seg.at(-1)) ? seg.at(-1) : null;
    const key = `${method} ${(id ? [...seg.slice(0, -1), ":id"] : seg).join("/")}`;
    switch (key) {
      case "GET me": return json(200, { profile: await u.getProfile() });
      case "PUT me": return setProfile(req, u);
      case "GET songs": return json(200, { songs: await u.songs() });
      case "POST songs": return saveSongs(req, u);
      case "POST songs/delete": return deleteSongs(req, u);
      case "POST songs/tags": return tagSongs(req, u);
      case "PATCH songs/:id": return updateSong(req, u, id);
      case "POST tags": return createTag(req, u);
      case "GET my/lists": return json(200, { lists: (await u.lists()).map((l) => listOut(req, l)) });
      case "POST my/lists": return createList(req, u);
      case "PATCH my/lists/:id": return updateList(req, u, id);
      case "DELETE my/lists/:id": return deleteList(u, id);
      case "GET lookup/spotify": return lookupSpotify(url);
      case "GET lookup/playlist": return lookupPlaylist(url);
      case "GET lookup/year": return lookupYear(url);
      default: throw new HttpError(404, "Nincs ilyen végpont.");
    }
  }

  return async function handler(req, context = {}) {
    try {
      return await route(req, context.ip);
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.message, ...err.extra });
      if (err instanceof DbError) return json(DB_STATUS[err.code] ?? 500, { error: err.message, code: err.code });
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
