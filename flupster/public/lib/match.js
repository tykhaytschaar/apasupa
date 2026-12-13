// A felhasználó által megadott cím/előadó összevetése azzal, amit a Spotify a linkhez mutat.
// Engedékeny: a remaster-, verzió- és feat.-toldalék, a zárójeles rész, az ékezet és az
// írásjel nem számít; csak a valódi eltérésre kérdezünk rá.

import { fold, similarity } from "./text.js";

const TITLE_MATCH = 0.85;

const REMASTER_RE =
  /\s*(?:-\s*(?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+version)?(?:\s+\d{4})?|[([](?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+version)?(?:\s+\d{4})?[)\]])\s*$/i;

/** A Spotify-cím a remaster-toldalék nélkül („Song - 2011 Remaster” → „Song”). */
export function cleanSpotifyTitle(title) {
  let t = String(title ?? "").trim();
  for (let i = 0; i < 2 && REMASTER_RE.test(t); i++) t = t.replace(REMASTER_RE, "").trim();
  return t;
}

/** A cím magja: a „ - …” toldalék, a zárójeles részek és a feat. nélkül. */
export function coreTitle(title) {
  return fold(
    String(title ?? "")
      .replace(/\s+-\s+.*$/, "")
      .replace(/[([{][^)\]}]*[)\]}]/g, " ")
      .replace(/\s(?:feat|ft)\.?\s.*$/i, ""),
  );
}

const stripThe = (s) => s.replace(/^the /, "");
const ARTIST_SEP = /,|&|\s+(?:and|és|feat\.?|ft\.?|featuring|with|vs\.?|x)\s+/i;

/** Az első (fő) előadó eredeti írásmóddal („Luis Fonsi, Daddy Yankee” → „Luis Fonsi”). */
export function primaryArtist(artist) {
  const first = String(artist ?? "").split(ARTIST_SEP)[0].trim();
  return first || String(artist ?? "").trim();
}

/** Előadók listája („A, B & C feat. D” → [a, b, c, d]). */
export function splitArtists(artist) {
  return String(artist ?? "")
    .split(ARTIST_SEP)
    .map((a) => stripThe(fold(a)))
    .filter(Boolean);
}

/**
 * Egyezik-e a megadott cím és előadó a Spotify adataival?
 * Visszaad: { title: bool, artist: bool }.
 */
export function compareWithSpotify(given, spotify) {
  const a = coreTitle(given.title);
  const b = coreTitle(spotify.title);
  const title = a === b || similarity(a, b) >= TITLE_MATCH;

  const givenFull = stripThe(fold(given.artist));
  const spotifyFull = stripThe(fold(spotify.artist));
  const spotifyParts = splitArtists(spotify.artist);
  const artist =
    givenFull === spotifyFull ||
    splitArtists(given.artist).some((g) => spotifyParts.includes(g) || spotifyParts.some((s) => similarity(g, s) >= TITLE_MATCH));
  return { title, artist };
}

/**
 * Duplikátum-kulcs: ugyanaz a dal, ha az előadó és a cím megegyezik. Nem számít a kis- és
 * nagybetű, az ékezet, az írásjel, az előadó előtti „The” és a cím végi remaster-toldalék
 * („Song - 2011 Remaster”). Más Spotify-link (kislemez, album, válogatás) ugyanarra a dalra
 * így is duplikátum.
 */
export function songKey({ title, artist }) {
  return `${stripThe(fold(artist))}\u0000${fold(cleanSpotifyTitle(title))}`;
}
