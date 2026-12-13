// Memóriabeli adatréteg a helyi fejlesztéshez (npm run dev) és a tesztekhez. Ugyanazt a
// felületet adja, mint a Supabase-es (supabase.mjs), és ugyanúgy viselkedik: a verziózás
// (updatedAt) a supabase/schema.sql triggereit, a jogosultság az RLS-t utánozza (közös
// dalkészlet: adatot a feltöltő módosít, tagelni és listára tenni bárki bármely dalt).

import { randomBytes, randomUUID } from "node:crypto";
import { DbError } from "./errors.mjs";

const TOKEN_TTL_SEC = 3600;

/**
 * @param {object} [opts]
 * @param {() => Date} [opts.now]
 * @param {(email: string, code: string) => void} [opts.onCode]  a „kiküldött” kód (dev: konzolra írja)
 * @param {string} [opts.fixedCode]  ha meg van adva, mindig ez a kód (dev: 123456)
 */
export function memoryDb({ now = () => new Date(), onCode = () => {}, fixedCode } = {}) {
  const users = new Map(); // id → { id, email }
  const codes = new Map(); // email → kód
  const tokens = new Map(); // access token → { userId, expiresAt }
  const refreshTokens = new Map(); // refresh token → userId
  const profiles = new Map(); // userId → { nickname }
  const songs = new Map(); // id → dal
  const tags = new Map(); // név → { name, createdBy }
  const songTags = new Map(); // songId → Set(tagnév)
  const lists = new Map(); // id → { id, ownerId, slug, name, songIds, createdAt, updatedAt }

  const iso = () => now().toISOString();
  const token = () => randomBytes(24).toString("hex");

  function issueSession(userId) {
    const accessToken = token();
    const refreshToken = token();
    const expiresAt = Math.floor(now().getTime() / 1000) + TOKEN_TTL_SEC;
    tokens.set(accessToken, { userId, expiresAt });
    refreshTokens.set(refreshToken, userId);
    const u = users.get(userId);
    return { accessToken, refreshToken, expiresAt, user: { id: u.id, email: u.email } };
  }

  const touchLists = (pred) => {
    const at = iso();
    for (const l of lists.values()) if (pred(l)) l.updatedAt = at;
  };
  const touchListsOfSongs = (ids) => {
    const set = new Set(ids);
    touchLists((l) => l.songIds.some((id) => set.has(id)));
  };
  const tagsOf = (songId) => [...(songTags.get(songId) ?? [])].sort();
  const nicknameOf = (userId) => profiles.get(userId)?.nickname ?? null;

  function ensureTags(names, userId) {
    for (const name of names) if (!tags.has(name)) tags.set(name, { name, createdBy: userId });
  }

  const auth = {
    async requestCode(email) {
      const code = fixedCode ?? String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
      codes.set(email, code);
      onCode(email, code);
    },
    async verifyCode(email, code) {
      if (!codes.has(email) || codes.get(email) !== code) {
        throw new DbError("auth", "A kód hibás vagy lejárt.");
      }
      codes.delete(email);
      let user = [...users.values()].find((u) => u.email === email);
      if (!user) {
        user = { id: randomUUID(), email };
        users.set(user.id, user);
      }
      return issueSession(user.id);
    },
    async refresh(refreshToken) {
      const userId = refreshTokens.get(refreshToken);
      if (!userId) throw new DbError("auth", "A munkamenet lejárt, lépj be újra.");
      refreshTokens.delete(refreshToken);
      return issueSession(userId);
    },
    async userFromToken(accessToken) {
      const t = tokens.get(accessToken);
      if (!t || t.expiresAt * 1000 <= now().getTime()) return null;
      const u = users.get(t.userId);
      return u ? { id: u.id, email: u.email } : null;
    },
  };

  const publicData = {
    async catalog() {
      return [...lists.values()]
        .filter((l) => l.songIds.length)
        .map((l) => {
          const counts = new Map();
          for (const id of l.songIds) for (const t of tagsOf(id)) counts.set(t, (counts.get(t) ?? 0) + 1);
          const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
          return {
            slug: l.slug,
            name: l.name,
            owner: nicknameOf(l.ownerId),
            count: l.songIds.length,
            tags: top.map(([t]) => t),
            createdAt: l.createdAt,
            updatedAt: l.updatedAt,
          };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async listDetail(slug) {
      const l = [...lists.values()].find((x) => x.slug === slug);
      if (!l) return null;
      return {
        name: l.name,
        owner: nicknameOf(l.ownerId),
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
        songs: l.songIds.map((id) => {
          const s = songs.get(id);
          return { spotifyId: s.spotifyId, title: s.title, artist: s.artist, releaseYear: s.releaseYear, tags: tagsOf(id) };
        }),
      };
    },
    // A duplikátum-ellenőrzéshez: minden dal azonosítója, linkje, címe, előadója és feltöltője.
    async songKeys() {
      return [...songs.values()].map((s) => ({ id: s.id, spotifyId: s.spotifyId, title: s.title, artist: s.artist, owner: nicknameOf(s.ownerId) }));
    },
    // A teljes közös adat (minden dal és minden lista, az üresek is): a webes felület ebből dolgozik.
    async library() {
      return {
        songs: [...songs.values()].map((s) => ({
          id: s.id, ownerId: s.ownerId, owner: nicknameOf(s.ownerId), spotifyId: s.spotifyId, title: s.title,
          artist: s.artist, releaseYear: s.releaseYear, yearSource: s.yearSource, tags: tagsOf(s.id),
          createdAt: s.createdAt, updatedAt: s.updatedAt,
        })),
        lists: [...lists.values()].map((l) => ({
          id: l.id, ownerId: l.ownerId, owner: nicknameOf(l.ownerId), slug: l.slug, name: l.name,
          songIds: [...l.songIds], createdAt: l.createdAt, updatedAt: l.updatedAt,
        })),
      };
    },
    async tagUsage() {
      const counts = new Map([...tags.keys()].map((t) => [t, 0]));
      for (const set of songTags.values()) for (const t of set) counts.set(t, counts.get(t) + 1);
      return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
    },
  };

  /** A bejelentkezett felhasználó műveletei. */
  function user(session) {
    const uid = session.user.id;
    const own = (id) => {
      const s = songs.get(id);
      return s && s.ownerId === uid ? s : null;
    };
    // Más felhasználó listáján rajta van-e (akkor a feltöltő sem törölheti).
    const usedByOthers = (id) => [...lists.values()].some((l) => l.ownerId !== uid && l.songIds.includes(id));
    const ownList = (id) => {
      const l = lists.get(id);
      return l && l.ownerId === uid ? l : null;
    };
    const songView = (s) => ({
      id: s.id,
      spotifyId: s.spotifyId,
      title: s.title,
      artist: s.artist,
      releaseYear: s.releaseYear,
      yearSource: s.yearSource,
      tags: tagsOf(s.id),
      mine: s.ownerId === uid,
      owner: nicknameOf(s.ownerId),
      usedByOthers: usedByOthers(s.id),
      listIds: [...lists.values()].filter((l) => l.ownerId === uid && l.songIds.includes(s.id)).map((l) => l.id),
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    });
    const listView = (l) => ({
      id: l.id, slug: l.slug, name: l.name, songIds: [...l.songIds], createdAt: l.createdAt, updatedAt: l.updatedAt,
    });

    function addTagsTo(ids, names) {
      ensureTags(names, uid);
      const changed = [];
      for (const id of ids) {
        const set = songTags.get(id) ?? new Set();
        const before = set.size;
        for (const n of names) set.add(n);
        songTags.set(id, set);
        if (set.size !== before) changed.push(id);
      }
      touchListsOfSongs(changed);
    }

    return {
      async getProfile() {
        return { email: session.user.email, nickname: nicknameOf(uid) };
      },
      async setNickname(nickname) {
        if (nickname) {
          const taken = [...profiles].some(
            ([id, p]) => id !== uid && p.nickname?.toLowerCase() === nickname.toLowerCase(),
          );
          if (taken) throw new DbError("conflict", "Ez a becenév már foglalt.");
        }
        profiles.set(uid, { nickname: nickname || null });
        return { email: session.user.email, nickname: nickname || null };
      },
      async songs() {
        return [...songs.values()].map(songView);
      },
      async saveSongs(items, { onExisting = "skip" } = {}) {
        const result = { created: [], updated: [], skipped: [], others: [], idBySpotifyId: {} };
        const at = iso();
        for (const item of items) {
          let s = [...songs.values()].find((x) => x.spotifyId === item.spotifyId);
          if (!s) {
            s = {
              id: randomUUID(), ownerId: uid, spotifyId: item.spotifyId, title: item.title, artist: item.artist,
              releaseYear: item.releaseYear, yearSource: item.yearSource ?? "manual", createdAt: at, updatedAt: at,
            };
            songs.set(s.id, s);
            result.created.push(s.id);
          } else if (s.ownerId !== uid) {
            // Más töltötte fel: az adatait csak ő módosíthatja.
            result.skipped.push(s.id);
            result.others.push(s.id);
          } else if (onExisting === "update") {
            const changed = s.title !== item.title || s.artist !== item.artist || s.releaseYear !== item.releaseYear;
            Object.assign(s, {
              title: item.title, artist: item.artist, releaseYear: item.releaseYear,
              yearSource: item.yearSource ?? "manual", updatedAt: at,
            });
            if (changed) touchListsOfSongs([s.id]);
            result.updated.push(s.id);
          } else {
            result.skipped.push(s.id);
          }
          result.idBySpotifyId[item.spotifyId] = s.id;
          if (item.tags?.length && (onExisting === "update" || !result.skipped.includes(s.id))) {
            addTagsTo([s.id], item.tags);
          }
        }
        return result;
      },
      async updateSong(id, patch) {
        if (!songs.has(id)) return false;
        const s = own(id);
        if (!s) {
          if (Object.keys(patch).length) throw new DbError("forbidden", "Ennek a dalnak az adatait csak a feltöltője módosíthatja.");
          return true;
        }
        const changed = ["title", "artist", "releaseYear"].some((k) => k in patch && patch[k] !== s[k]);
        Object.assign(s, patch, { updatedAt: iso() });
        if (changed) touchListsOfSongs([id]);
        return true;
      },
      async deleteSongs(ids) {
        const mine = ids.filter((id) => own(id) && !usedByOthers(id));
        const set = new Set(mine);
        touchListsOfSongs(mine);
        for (const l of lists.values()) l.songIds = l.songIds.filter((id) => !set.has(id));
        for (const id of mine) {
          songs.delete(id);
          songTags.delete(id);
        }
        return mine.length;
      },
      async createTag(name) {
        if (tags.has(name)) return { created: false };
        ensureTags([name], uid);
        return { created: true };
      },
      async addTags(ids, names) {
        addTagsTo(ids.filter((id) => songs.has(id)), names);
      },
      async removeTags(ids, names) {
        const changed = [];
        for (const id of ids.filter((x) => songs.has(x))) {
          const set = songTags.get(id);
          if (!set) continue;
          const before = set.size;
          for (const n of names) set.delete(n);
          if (set.size !== before) changed.push(id);
        }
        touchListsOfSongs(changed);
      },
      async setSongTags(id, names) {
        if (!songs.has(id)) return;
        const before = tagsOf(id).join("\n");
        ensureTags(names, uid);
        songTags.set(id, new Set(names));
        if (tagsOf(id).join("\n") !== before) touchListsOfSongs([id]);
      },
      async lists() {
        return [...lists.values()].filter((l) => l.ownerId === uid).map(listView);
      },
      async slugTaken(slug) {
        return [...lists.values()].some((l) => l.slug === slug);
      },
      async createList({ name, slug, songIds }) {
        if (await this.slugTaken(slug)) throw new DbError("conflict", "A lista azonosítója foglalt.");
        if (!songIds.every((id) => songs.has(id))) throw new DbError("invalid", "Ismeretlen dal a listán.");
        const at = iso();
        const l = { id: randomUUID(), ownerId: uid, slug, name, songIds: [...songIds], createdAt: at, updatedAt: at };
        lists.set(l.id, l);
        return listView(l);
      },
      async updateList(id, { name, songIds }) {
        const l = ownList(id);
        if (!l) return null;
        if (songIds && !songIds.every((sid) => songs.has(sid))) {
          throw new DbError("invalid", "Ismeretlen dal a listán.");
        }
        if (name !== undefined && name !== l.name) {
          l.name = name;
          l.updatedAt = iso();
        }
        if (songIds) {
          l.songIds = [...songIds];
          l.updatedAt = iso();
        }
        return listView(l);
      },
      async deleteList(id) {
        if (!ownList(id)) return false;
        lists.delete(id);
        return true;
      },
    };
  }

  return { auth, public: publicData, user, _state: { users, profiles, songs, tags, lists } };
}
