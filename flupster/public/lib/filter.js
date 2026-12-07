// Szűrés és rendezés (a feltöltő felület dal- és listanézete). Tiszta függvények, tesztelhetők.

import { fold } from "./text.js";

export const NO_TAG = "\u0000nincs-tag";
export const NO_LIST = "\u0000nincs-lista";
export const NO_OWNER = "\u0000nincs-becenev";

/**
 * @param {Array} songs  { title, artist, releaseYear, tags, listIds, mine }
 * @param {object} f  { q, from, to, tag, listId, mine } – az üres mező nem szűr; mine: csak a saját feltöltések
 *   q: cím vagy előadó részlete (ékezet és kis/nagybetű nem számít), több szó: mindegyik
 *   tag: tagnév vagy NO_TAG; listId: lista azonosító vagy NO_LIST
 */
export function filterSongs(songs, f = {}) {
  const words = fold(f.q ?? "").split(" ").filter(Boolean);
  const from = Number.parseInt(f.from, 10);
  const to = Number.parseInt(f.to, 10);
  return songs.filter((s) => {
    if (words.length) {
      const hay = fold(`${s.title} ${s.artist}`);
      if (!words.every((w) => hay.includes(w))) return false;
    }
    if (Number.isInteger(from) && s.releaseYear < from) return false;
    if (Number.isInteger(to) && s.releaseYear > to) return false;
    if (f.tag === NO_TAG ? s.tags.length > 0 : f.tag && !s.tags.includes(f.tag)) return false;
    if (f.listId === NO_LIST ? s.listIds.length > 0 : f.listId && !s.listIds.includes(f.listId)) return false;
    if (f.mine && !s.mine) return false;
    return true;
  });
}

const collator = new Intl.Collator("hu", { sensitivity: "base", numeric: true });

/** Rendezés kulcs szerint (title, artist, releaseYear, createdAt); dir: 1 növekvő, -1 csökkenő. */
export function sortSongs(songs, key = "createdAt", dir = 1) {
  const cmp = {
    title: (a, b) => collator.compare(a.title, b.title) || collator.compare(a.artist, b.artist),
    artist: (a, b) => collator.compare(a.artist, b.artist) || collator.compare(a.title, b.title),
    releaseYear: (a, b) => a.releaseYear - b.releaseYear || collator.compare(a.artist, b.artist),
    createdAt: (a, b) => String(a.createdAt).localeCompare(String(b.createdAt)),
  }[key] ?? (() => 0);
  return [...songs].sort((a, b) => dir * cmp(a, b));
}

/** Listák (a nyilvános katalógus) szűrése készítőre (NO_OWNER: becenév nélküli) és tagre, valamint névrészletre. */
export function filterLists(lists, { q, owner, tag } = {}) {
  const words = fold(q ?? "").split(" ").filter(Boolean);
  return lists.filter((l) => {
    if (owner === NO_OWNER ? l.owner != null : owner && l.owner !== owner) return false;
    if (tag && !(l.tags ?? []).includes(tag)) return false;
    if (words.length && !words.every((w) => fold(`${l.name} ${l.owner ?? ""}`).includes(w))) return false;
    return true;
  });
}
