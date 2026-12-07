// A bejelentkezett felhasználó adatai (profil, dalok, listák) és a közös tagek, egy helyen.
// A nézetek a subscribe()-bal iratkoznak fel, és minden változás után újrarajzolnak.

import { api, publicApi } from "./client.js";
import { busy } from "./dom.js";

export const state = {
  profile: null, // { email, nickname }
  songs: [], // { id, spotifyId, title, artist, releaseYear, yearSource, tags, listIds, createdAt, updatedAt }
  lists: [], // { id, slug, name, songIds, createdAt, updatedAt, url }
  tags: [], // { name, count } – a közös szókincs
  loaded: false,
};

const subscribers = new Set();
export const subscribe = (fn) => subscribers.add(fn);
export const notify = () => subscribers.forEach((fn) => fn(state));

export const songById = (id) => state.songs.find((s) => s.id === id);
export const listById = (id) => state.lists.find((l) => l.id === id);
export const tagNames = () => state.tags.map((t) => t.name);

export async function reloadTags() {
  state.tags = (await publicApi("/api/tags")).tags;
}

/** Minden újratöltése (belépés után és nagyobb módosításoknál). */
export async function reloadAll() {
  const [{ profile }, { songs }, { lists }] = await busy(() => Promise.all([
    api("/api/me"),
    api("/api/songs"),
    api("/api/my/lists"),
    reloadTags(),
  ]), "Betöltés…");
  Object.assign(state, { profile, songs, lists, loaded: true });
  notify();
}

export async function reloadSongsAndLists() {
  const [{ songs }, { lists }] = await busy(
    () => Promise.all([api("/api/songs"), api("/api/my/lists"), reloadTags()]),
    "Frissítés…",
  );
  Object.assign(state, { songs, lists });
  notify();
}

/** Egy lista helyi frissítése a szerver válaszából (újratöltés nélkül): a lista és a dalok listIds-e. */
export function applyList(list) {
  const i = state.lists.findIndex((l) => l.id === list.id);
  if (i >= 0) state.lists[i] = list;
  else state.lists.push(list);
  const on = new Set(list.songIds);
  for (const s of state.songs) {
    const has = s.listIds.includes(list.id);
    if (on.has(s.id) && !has) s.listIds = [...s.listIds, list.id];
    else if (!on.has(s.id) && has) s.listIds = s.listIds.filter((x) => x !== list.id);
  }
  notify();
}

export function reset() {
  Object.assign(state, { profile: null, songs: [], lists: [], loaded: false });
  notify();
}
