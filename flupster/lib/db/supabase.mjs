// Supabase-es adatréteg (a felület ugyanaz, mint a memory.mjs-é). A felhasználó műveletei a
// saját tokenjével futnak, így az adatbázis RLS-szabályai (supabase/schema.sql) is érvényesek.

import { createClient } from "@supabase/supabase-js";
import { DbError } from "./errors.mjs";

const PAGE = 1000; // a Supabase PostgREST alapból legfeljebb 1000 sort ad egy kérésre
const CHUNK = 200; // ennyi elem megy egy írásba / egy `in (...)` szűrőbe

const chunks = (arr, n = CHUNK) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

/** PostgREST/Postgres hiba → DbError (az ismeretlen hiba sima Error marad, 500 lesz belőle). */
function fail(error) {
  switch (error?.code) {
    case "23505":
      throw new DbError("conflict", "Már létezik.");
    case "42501":
    case "23503":
    case "23514":
      throw new DbError("invalid", "Az adat nem menthető (jogosultság vagy formátum).");
    case "P0002":
      throw new DbError("not_found", "Nincs ilyen elem.");
    default:
      throw new Error(`Supabase: ${error?.message ?? error}`);
  }
}

async function run(query) {
  const { data, error } = await query;
  if (error) fail(error);
  return data;
}

/** Az összes sor lapozva (a builder minden hívásra új lekérdezést ad, stabil rendezéssel). */
async function fetchAll(builder) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const page = await run(builder().range(from, from + PAGE - 1));
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.url  Supabase Project URL
 * @param {string} opts.key  publishable (anon) kulcs: szerveroldalon marad, a böngésző nem kapja meg
 */
export function supabaseDb({ url, key }) {
  if (!url || !key) throw new Error("SUPABASE_URL és SUPABASE_KEY kell");
  const client = (headers = {}) =>
    createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers },
    });
  const anon = client();

  const sessionOut = (s) => ({
    accessToken: s.access_token,
    refreshToken: s.refresh_token,
    expiresAt: s.expires_at,
    user: { id: s.user.id, email: s.user.email },
  });

  const auth = {
    async requestCode(email) {
      const { error } = await anon.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
      if (!error) return;
      if (error.status === 429) throw new DbError("rate_limited", "Túl sok kódkérés. Várj egy kicsit, és próbáld újra.");
      if (error.status === 400 || error.status === 422) throw new DbError("invalid", "Erre a címre nem tudunk kódot küldeni.");
      throw new DbError("unavailable", `A kód küldése nem sikerült (${error.message}).`);
    },
    async verifyCode(email, code) {
      const { data, error } = await anon.auth.verifyOtp({ email, token: code, type: "email" });
      if (error?.status === 429) throw new DbError("rate_limited", "Túl sok próbálkozás. Várj egy kicsit.");
      if (error || !data?.session) throw new DbError("auth", "A kód hibás vagy lejárt.");
      return sessionOut(data.session);
    },
    async refresh(refreshToken) {
      const { data, error } = await anon.auth.refreshSession({ refresh_token: refreshToken });
      if (error || !data?.session) throw new DbError("auth", "A munkamenet lejárt, lépj be újra.");
      return sessionOut(data.session);
    },
    async userFromToken(accessToken) {
      const { data, error } = await anon.auth.getUser(accessToken);
      if (error || !data?.user) return null;
      return { id: data.user.id, email: data.user.email };
    },
  };

  const publicData = {
    async catalog() {
      const rows = await run(anon.rpc("catalog"));
      return rows.map((r) => ({
        slug: r.slug,
        name: r.name,
        owner: r.owner,
        count: r.song_count,
        tags: r.tags ?? [],
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
    },
    async listDetail(slug) {
      return (await run(anon.rpc("list_detail", { p_slug: slug }))) ?? null;
    },
    // A duplikátum-ellenőrzéshez: minden dal azonosítója, linkje, címe, előadója és feltöltője.
    async songKeys() {
      const [songs, profiles] = await Promise.all([
        fetchAll(() => anon.from("songs").select("id, owner_id, spotify_id, title, artist").order("id")),
        fetchAll(() => anon.from("profiles").select("id, nickname").order("id")),
      ]);
      const nickname = new Map(profiles.map((p) => [p.id, p.nickname]));
      return songs.map((s) => ({ id: s.id, spotifyId: s.spotify_id, title: s.title, artist: s.artist, owner: nickname.get(s.owner_id) ?? null }));
    },
    // A teljes közös adat (minden dal és minden lista, az üresek is): a webes felület ebből dolgozik.
    // Mind nyilvánosan olvasható tábla (RLS: public read), az anon kulccsal megy.
    async library() {
      const [songs, tagRows, lists, listRows, profiles] = await Promise.all([
        fetchAll(() =>
          anon.from("songs")
            .select("id, owner_id, spotify_id, title, artist, release_year, year_source, created_at, updated_at")
            .order("created_at").order("id"),
        ),
        fetchAll(() => anon.from("song_tags").select("song_id, tags(name)").order("song_id").order("tag_id")),
        fetchAll(() => anon.from("lists").select("id, owner_id, slug, name, created_at, updated_at").order("id")),
        fetchAll(() => anon.from("list_songs").select("list_id, song_id").order("list_id").order("position").order("song_id")),
        fetchAll(() => anon.from("profiles").select("id, nickname").order("id")),
      ]);
      const nickname = new Map(profiles.map((p) => [p.id, p.nickname]));
      const tagsBySong = new Map();
      for (const r of tagRows) tagsBySong.set(r.song_id, [...(tagsBySong.get(r.song_id) ?? []), r.tags.name]);
      const songsByList = new Map();
      for (const r of listRows) songsByList.set(r.list_id, [...(songsByList.get(r.list_id) ?? []), r.song_id]);
      return {
        songs: songs.map((s) => ({
          id: s.id, ownerId: s.owner_id, owner: nickname.get(s.owner_id) ?? null, spotifyId: s.spotify_id,
          title: s.title, artist: s.artist, releaseYear: s.release_year, yearSource: s.year_source,
          tags: (tagsBySong.get(s.id) ?? []).sort(), createdAt: s.created_at, updatedAt: s.updated_at,
        })),
        lists: lists.map((l) => ({
          id: l.id, ownerId: l.owner_id, owner: nickname.get(l.owner_id) ?? null, slug: l.slug, name: l.name,
          songIds: songsByList.get(l.id) ?? [], createdAt: l.created_at, updatedAt: l.updated_at,
        })),
      };
    },
    async tagUsage() {
      const rows = await run(anon.rpc("tag_usage"));
      return rows.map((r) => ({ name: r.name, count: r.song_count }));
    },
  };

  function user(session) {
    const db = client({ Authorization: `Bearer ${session.accessToken}` });
    const uid = session.user.id;

    /** Tagnév → id; a hiányzókat létrehozza. */
    async function ensureTags(names) {
      const ids = new Map();
      if (!names.length) return ids;
      const load = async () => {
        for (const part of chunks(names)) {
          for (const t of await run(db.from("tags").select("id, name").in("name", part))) ids.set(t.name, t.id);
        }
      };
      await load();
      const missing = names.filter((n) => !ids.has(n));
      if (missing.length) {
        await run(
          db.from("tags").upsert(missing.map((name) => ({ name, created_by: uid })), { onConflict: "name", ignoreDuplicates: true }),
        );
        await load();
      }
      return ids;
    }

    async function addSongTags(pairs) {
      for (const part of chunks(pairs, 500)) {
        await run(db.from("song_tags").upsert(part, { onConflict: "song_id,tag_id", ignoreDuplicates: true }));
      }
    }

    async function listView(id) {
      const l = await run(db.from("lists").select("id, slug, name, created_at, updated_at").eq("id", id).eq("owner_id", uid).maybeSingle());
      if (!l) return null;
      const rows = await fetchAll(() => db.from("list_songs").select("song_id, position").eq("list_id", id).order("position"));
      return { id: l.id, slug: l.slug, name: l.name, songIds: rows.map((r) => r.song_id), createdAt: l.created_at, updatedAt: l.updated_at };
    }

    return {
      async getProfile() {
        const p = await run(db.from("profiles").select("nickname").eq("id", uid).maybeSingle());
        return { email: session.user.email, nickname: p?.nickname ?? null };
      },
      async setNickname(nickname) {
        try {
          await run(db.from("profiles").upsert({ id: uid, nickname: nickname || null }, { onConflict: "id" }));
        } catch (err) {
          if (err.code === "conflict") throw new DbError("conflict", "Ez a becenév már foglalt.");
          throw err;
        }
        return { email: session.user.email, nickname: nickname || null };
      },

      // A közös dalkészlet egésze; listIds csak a saját listák, usedByOthers: más listáján is rajta van.
      async songs() {
        const [songs, tagRows, listRows, profiles] = await Promise.all([
          fetchAll(() =>
            db.from("songs")
              .select("id, owner_id, spotify_id, title, artist, release_year, year_source, created_at, updated_at")
              .order("created_at").order("id"),
          ),
          fetchAll(() => db.from("song_tags").select("song_id, tags(name)").order("song_id").order("tag_id")),
          fetchAll(() => db.from("list_songs").select("song_id, list_id, lists!inner(owner_id)").order("list_id").order("song_id")),
          fetchAll(() => db.from("profiles").select("id, nickname").order("id")),
        ]);
        const tagsBySong = new Map();
        for (const r of tagRows) tagsBySong.set(r.song_id, [...(tagsBySong.get(r.song_id) ?? []), r.tags.name]);
        const listsBySong = new Map();
        const usedByOthers = new Set();
        for (const r of listRows) {
          if (r.lists.owner_id === uid) listsBySong.set(r.song_id, [...(listsBySong.get(r.song_id) ?? []), r.list_id]);
          else usedByOthers.add(r.song_id);
        }
        const nickname = new Map(profiles.map((p) => [p.id, p.nickname]));
        return songs.map((s) => ({
          id: s.id,
          spotifyId: s.spotify_id,
          title: s.title,
          artist: s.artist,
          releaseYear: s.release_year,
          yearSource: s.year_source,
          tags: (tagsBySong.get(s.id) ?? []).sort(),
          mine: s.owner_id === uid,
          owner: nickname.get(s.owner_id) ?? null,
          usedByOthers: usedByOthers.has(s.id),
          listIds: listsBySong.get(s.id) ?? [],
          createdAt: s.created_at,
          updatedAt: s.updated_at,
        }));
      },

      // A közös készletben már meglévő dalt csak a feltöltője írhatja felül (onExisting: update).
      async saveSongs(items, { onExisting = "skip" } = {}) {
        const existing = new Map();
        for (const part of chunks([...new Set(items.map((i) => i.spotifyId))])) {
          for (const r of await run(db.from("songs").select("id, spotify_id, owner_id").in("spotify_id", part))) existing.set(r.spotify_id, r);
        }
        const update = onExisting === "update";
        const isOthers = (i) => existing.has(i.spotifyId) && existing.get(i.spotifyId).owner_id !== uid;
        const toWrite = items.filter((i) => !existing.has(i.spotifyId) || (update && !isOthers(i)));
        const idBySpotifyId = Object.fromEntries(items.filter((i) => existing.has(i.spotifyId)).map((i) => [i.spotifyId, existing.get(i.spotifyId).id]));
        for (const part of chunks(toWrite, 500)) {
          const rows = part.map((i) => ({
            owner_id: uid,
            spotify_id: i.spotifyId,
            title: i.title,
            artist: i.artist,
            release_year: i.releaseYear,
            year_source: i.yearSource ?? "manual",
          }));
          const written = await run(
            db.from("songs").upsert(rows, { onConflict: "spotify_id", ignoreDuplicates: !update }).select("id, spotify_id"),
          );
          for (const r of written) idBySpotifyId[r.spotify_id] = r.id;
        }
        const tagged = toWrite.filter((i) => i.tags?.length && idBySpotifyId[i.spotifyId]);
        const tagIds = await ensureTags([...new Set(tagged.flatMap((i) => i.tags))]);
        await addSongTags(tagged.flatMap((i) => i.tags.map((t) => ({ song_id: idBySpotifyId[i.spotifyId], tag_id: tagIds.get(t) }))));

        const ids = (pred) => items.filter(pred).map((i) => idBySpotifyId[i.spotifyId]).filter(Boolean);
        const mineExisting = (i) => existing.has(i.spotifyId) && !isOthers(i);
        return {
          created: ids((i) => !existing.has(i.spotifyId)),
          updated: update ? ids(mineExisting) : [],
          skipped: ids((i) => isOthers(i) || (!update && mineExisting(i))),
          others: ids(isOthers),
          idBySpotifyId,
        };
      },

      async updateSong(id, patch) {
        const row = {};
        if ("title" in patch) row.title = patch.title;
        if ("artist" in patch) row.artist = patch.artist;
        if ("releaseYear" in patch) row.release_year = patch.releaseYear;
        if ("yearSource" in patch) row.year_source = patch.yearSource;
        const found = await run(db.from("songs").select("id, owner_id").eq("id", id).maybeSingle());
        if (!found) return false;
        if (!Object.keys(row).length) return true; // csak tagek: bárki
        if (found.owner_id !== uid) throw new DbError("forbidden", "Ennek a dalnak az adatait csak a feltöltője módosíthatja.");
        return (await run(db.from("songs").update(row).eq("id", id).eq("owner_id", uid).select("id"))).length > 0;
      },

      // Az RLS csak a saját, más listáján nem szereplő dalt engedi törölni; a többi kimarad.
      async deleteSongs(ids) {
        let n = 0;
        for (const part of chunks(ids)) {
          n += (await run(db.from("songs").delete().in("id", part).eq("owner_id", uid).select("id"))).length;
        }
        return n;
      },

      async createTag(name) {
        const rows = await run(
          db.from("tags").upsert({ name, created_by: uid }, { onConflict: "name", ignoreDuplicates: true }).select("id"),
        );
        return { created: rows.length > 0 };
      },
      async addTags(ids, names) {
        const tagIds = await ensureTags(names);
        await addSongTags(ids.flatMap((song_id) => names.map((n) => ({ song_id, tag_id: tagIds.get(n) }))));
      },
      async removeTags(ids, names) {
        const tagIds = [];
        for (const part of chunks(names)) {
          for (const t of await run(db.from("tags").select("id").in("name", part))) tagIds.push(t.id);
        }
        if (!tagIds.length) return;
        for (const part of chunks(ids)) {
          await run(db.from("song_tags").delete().in("song_id", part).in("tag_id", tagIds));
        }
      },
      async setSongTags(id, names) {
        const tagIds = await ensureTags(names);
        const keep = [...tagIds.values()];
        let del = db.from("song_tags").delete().eq("song_id", id);
        if (keep.length) del = del.not("tag_id", "in", `(${keep.join(",")})`);
        await run(del);
        await addSongTags(keep.map((tag_id) => ({ song_id: id, tag_id })));
      },

      async lists() {
        const lists = await fetchAll(() =>
          db.from("lists").select("id, slug, name, created_at, updated_at").eq("owner_id", uid).order("created_at").order("id"),
        );
        const rows = await fetchAll(() =>
          db.from("list_songs").select("list_id, song_id, position, lists!inner(owner_id)")
            .eq("lists.owner_id", uid).order("list_id").order("position"),
        );
        const byList = new Map();
        for (const r of rows) byList.set(r.list_id, [...(byList.get(r.list_id) ?? []), r.song_id]);
        return lists.map((l) => ({
          id: l.id, slug: l.slug, name: l.name, songIds: byList.get(l.id) ?? [], createdAt: l.created_at, updatedAt: l.updated_at,
        }));
      },
      async slugTaken(slug) {
        return Boolean(await run(db.from("lists").select("id").eq("slug", slug).maybeSingle()));
      },
      async createList({ name, slug, songIds }) {
        let created;
        try {
          created = await run(db.from("lists").insert({ owner_id: uid, slug, name }).select("id").single());
        } catch (err) {
          if (err.code === "conflict") throw new DbError("conflict", "A lista azonosítója foglalt.");
          throw err;
        }
        try {
          await run(db.rpc("set_list_songs", { p_list: created.id, p_songs: songIds }));
        } catch (err) {
          await db.from("lists").delete().eq("id", created.id);
          if (err.code === "invalid") throw new DbError("invalid", "Ismeretlen dal a listán.");
          throw err;
        }
        return listView(created.id);
      },
      async updateList(id, { name, songIds }) {
        const exists = await run(db.from("lists").select("id").eq("id", id).eq("owner_id", uid).maybeSingle());
        if (!exists) return null;
        if (name !== undefined) await run(db.from("lists").update({ name }).eq("id", id).eq("owner_id", uid));
        if (songIds) {
          try {
            await run(db.rpc("set_list_songs", { p_list: id, p_songs: songIds }));
          } catch (err) {
            if (err.code === "invalid") throw new DbError("invalid", "Ismeretlen dal a listán.");
            throw err;
          }
        }
        return listView(id);
      },
      async deleteList(id) {
        return (await run(db.from("lists").delete().eq("id", id).eq("owner_id", uid).select("id"))).length > 0;
      },
    };
  }

  return { auth, public: publicData, user };
}
