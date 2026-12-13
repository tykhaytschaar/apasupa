// Az adatok egy helyen: a közös dalkészlet és az összes lista (GET /api/library, belépés nélkül
// is), a tagek, és belépve a profil. Ami „saját”, azt a böngésző számolja a munkamenet
// felhasználójából. Az utolsó letöltés a localStorage-ban marad, így az oldal azonnal
// megjelenik, a friss adat a háttérben érkezik.
// A nézetek a subscribe()-bal iratkoznak fel, és minden változás után újrarajzolnak.

import { api, publicApi, getSession } from "./client.js";
import { busy } from "./dom.js";

const CACHE_KEY = "flupster.library";

export const state = {
  profile: null, // { email, nickname } – csak belépve
  library: null, // { songs, lists } a szerverről, nyersen (null: még nincs adat)
  // A library-ből számolva (derive):
  songs: [], // { id, spotifyId, title, artist, releaseYear, yearSource, tags, owner, mine, usedByOthers, listIds, … }
  allLists: [], // { id, slug, name, owner, ownerId, mine, songIds, createdAt, updatedAt }
  lists: [], // a saját listák (allLists, mine)
  tags: [], // { name, count } – a közös szókincs
};

const subscribers = new Set();
export const subscribe = (fn) => subscribers.add(fn);
export const notify = () => subscribers.forEach((fn) => fn(state));

let songIndex = new Map();
export const songById = (id) => songIndex.get(id);
export const listById = (id) => state.allLists.find((l) => l.id === id);
export const tagNames = () => state.tags.map((t) => t.name);
export const myId = () => getSession()?.user?.id ?? null;

/** A library-ből a nézetek adatai: mi a saját, melyik saját listán van, használja-e más. */
function derive() {
  const uid = myId();
  const lib = state.library ?? { songs: [], lists: [] };
  const myListsBySong = new Map();
  const usedByOthers = new Set();
  for (const l of lib.lists) {
    for (const id of l.songIds) {
      if (uid && l.ownerId === uid) myListsBySong.set(id, [...(myListsBySong.get(id) ?? []), l.id]);
      else usedByOthers.add(id);
    }
  }
  state.songs = lib.songs.map((s) => ({
    ...s,
    mine: Boolean(uid) && s.ownerId === uid,
    usedByOthers: usedByOthers.has(s.id),
    listIds: myListsBySong.get(s.id) ?? [],
  }));
  songIndex = new Map(state.songs.map((s) => [s.id, s]));
  state.allLists = lib.lists.map((l) => ({ ...l, mine: Boolean(uid) && l.ownerId === uid }));
  state.lists = state.allLists.filter((l) => l.mine);
}

export function refresh() {
  derive();
  notify();
}

// ---- Betöltés --------------------------------------------------------------------------

let requested = 0; // a legutóbb indított letöltés sorszáma
let applied = 0; // a legutóbb alkalmazotté: régebbi válasz nem írhatja felül az újabbat

function cacheRead() {
  try {
    const data = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    return data && Array.isArray(data.songs) && Array.isArray(data.lists) ? data : null;
  } catch {
    return null;
  }
}

function cacheWrite(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    // tele a tároló: legközelebb a hálózatról jön
  }
}

/** Induláskor: a legutóbbi adat a gyorsítótárból (ha van). true, ha volt mit megjeleníteni. */
export function loadCached() {
  const data = cacheRead();
  if (!data) return false;
  state.library = data;
  refresh();
  return true;
}

/** A közös adat letöltése (belépés nélkül is). */
export async function loadLibrary() {
  const n = ++requested;
  const data = await publicApi("/api/library");
  if (n < applied) return;
  applied = n;
  state.library = data;
  cacheWrite(data);
  refresh();
}

export async function reloadTags() {
  state.tags = (await publicApi("/api/tags")).tags;
  notify();
}

/** Belépés után: a profil (a közös adat ilyenkor már jön vagy megvan). */
export async function loadProfile() {
  state.profile = (await api("/api/me")).profile;
  refresh();
}

/** Módosítás után: a közös adat és a tagek frissítése. */
export async function reloadSongsAndLists() {
  await busy(() => Promise.all([loadLibrary(), reloadTags()]), "Frissítés…");
}

/** Egy saját lista helyi frissítése a szerver válaszából (újratöltés nélkül). */
export function applyList(list) {
  const lib = state.library ?? (state.library = { songs: [], lists: [] });
  const old = lib.lists.find((l) => l.id === list.id);
  const next = {
    id: list.id, slug: list.slug, name: list.name, songIds: [...list.songIds],
    createdAt: list.createdAt, updatedAt: list.updatedAt,
    ownerId: myId(), owner: state.profile?.nickname ?? null,
  };
  lib.lists = old ? lib.lists.map((l) => (l.id === list.id ? next : l)) : [...lib.lists, next];
  refresh();
}

/** Egy saját lista helyi törlése. */
export function removeList(id) {
  if (!state.library) return;
  state.library.lists = state.library.lists.filter((l) => l.id !== id);
  refresh();
}

/** A saját becenév változott: a dalokon és listákon is (újratöltés nélkül). */
export function applyNickname(nickname) {
  const uid = myId();
  if (state.profile) state.profile.nickname = nickname;
  for (const x of [...(state.library?.songs ?? []), ...(state.library?.lists ?? [])]) {
    if (x.ownerId === uid) x.owner = nickname;
  }
  refresh();
}

/** Kilépés: a közös adat marad, csak a „saját” szűnik meg. */
export function reset() {
  state.profile = null;
  refresh();
}
