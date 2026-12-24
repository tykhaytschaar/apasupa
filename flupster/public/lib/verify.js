// Az import ellenőrzése: a dalok összevetése a Spotify adataival és az eredeti megjelenési évvel,
// az üres mezők kitöltése. Tiszta logika: a lekérdezéseket kívülről kapja, így tesztelhető.

import { compareWithSpotify } from "./match.js";

const SPOTIFY_CONCURRENCY = 4;
/** Ennyi egymás utáni hiba után nem próbálkozunk tovább az adott szolgáltatással. */
const MAX_FAILURES = 3;

const FIELD_LABEL = { title: "cím", artist: "előadó", releaseYear: "év" };
const isEmpty = (v) => v == null || String(v).trim() === "";
export const missingFields = (s) => Object.keys(FIELD_LABEL).filter((k) => isEmpty(s[k]));
export const fieldLabel = (k) => FIELD_LABEL[k];

/**
 * Egy dal ellenőrzésének eredménye a listák szerint, amikben megjelenik:
 *   missing: maradt üres mező · unverified: valamit nem sikerült ellenőrizni ·
 *   diff: a megadott adat eltér a talált adattól · ok
 */
export function statusOf(r) {
  if (missingFields(r.values).length) return "missing";
  if (r.problems.length) return "unverified";
  if (r.suggest.spotify || r.suggest.year) return "diff";
  return "ok";
}

/**
 * @param {Array<{ key, url, title, artist, releaseYear, trusted? }>} items  az üres mező ""/null;
 *   trusted: a cím és az előadó magától a Spotifytól jön, azt nem kell újra lekérdezni
 * @param {object} deps
 * @param {(url) => Promise<{ title, cleanTitle, artist }>} deps.spotify  404-es status: nincs ilyen dal
 * @param {(artist, title) => Promise<{ year, source }>} deps.year
 * @param {(done: { spotify, spotifyTotal, year, yearTotal }) => void} [deps.onProgress]
 * @param {() => boolean} [deps.stopped]
 * @returns {Promise<Map<key, { values, filled: string[], problems: string[], suggest: { spotify?, year? } }>>}
 *   values: a dal adatai a kitöltött mezőkkel; suggest: javaslat eltérésnél (nem íródik be magától)
 */
export async function verifySongs(items, { spotify, year, onProgress = () => {}, stopped = () => false }) {
  const results = new Map();
  const found = new Map(); // key → a Spotify adatai
  for (const i of items) {
    results.set(i.key, {
      values: { title: i.title, artist: i.artist, releaseYear: i.releaseYear, yearSource: i.yearSource ?? "manual" },
      filled: [], problems: [], suggest: {},
    });
  }
  const queue = items.filter((i) => !i.trusted);
  const done = { spotify: 0, spotifyTotal: queue.length, year: 0, yearTotal: items.length };
  onProgress(done);

  let failures = 0;
  async function checkSpotify(item) {
    const r = results.get(item.key);
    if (stopped()) return r.problems.push("a Spotify-ellenőrzés kimaradt (leállítva)");
    if (failures >= MAX_FAILURES) return r.problems.push("a Spotify nem válaszolt");
    let sp;
    try {
      sp = await spotify(item.url);
      failures = 0;
    } catch (err) {
      if (err.status === 404) {
        failures = 0;
        return r.problems.push("a Spotify nem ismer ilyen dalt, ellenőrizd a linket");
      }
      failures++;
      return r.problems.push("a Spotify nem válaszolt");
    }
    found.set(item.key, sp);
    if (isEmpty(r.values.title)) {
      r.values.title = sp.cleanTitle;
      r.filled.push("title");
    }
    if (isEmpty(r.values.artist) && sp.artist) {
      r.values.artist = sp.artist;
      r.filled.push("artist");
    }
    if (!sp.artist) r.problems.push("a Spotify nem adta meg az előadót");
    const cmp = compareWithSpotify(r.values, { title: sp.title, artist: sp.artist ?? r.values.artist });
    if (!cmp.title || !cmp.artist) r.suggest.spotify = { title: sp.cleanTitle, artist: sp.artist ?? r.values.artist };
  }
  await Promise.all(Array.from({ length: SPOTIFY_CONCURRENCY }, async () => {
    while (queue.length) {
      await checkSpotify(queue.shift());
      done.spotify++;
      onProgress(done);
    }
  }));

  // Az évkeresés sorban megy: a MusicBrainz másodpercenként egy kérést enged.
  failures = 0;
  async function checkYear(item) {
    const r = results.get(item.key);
    if (stopped()) return r.problems.push("az év ellenőrzése kimaradt (leállítva)");
    // A Spotify szerinti címmel és előadóval keresünk: a megadott lehet hibás.
    const sp = found.get(item.key);
    const title = sp?.cleanTitle || r.values.title;
    const artist = sp?.artist || r.values.artist;
    if (isEmpty(title) || isEmpty(artist)) return r.problems.push("cím és előadó nélkül az év nem kereshető");
    if (failures >= MAX_FAILURES) return r.problems.push("az évkereső nem válaszolt");
    let y;
    try {
      y = await year(artist, title);
      failures = 0;
    } catch {
      failures++;
      return r.problems.push("az évkereső nem válaszolt");
    }
    if (y.year == null) return r.problems.push("nem találtam hozzá évszámot");
    if (isEmpty(r.values.releaseYear)) {
      r.values.releaseYear = y.year;
      r.values.yearSource = y.source;
      r.filled.push("releaseYear");
    } else if (y.year !== Number(r.values.releaseYear)) {
      r.suggest.year = { releaseYear: y.year, yearSource: y.source };
    }
  }
  for (const item of items) {
    await checkYear(item);
    done.year++;
    onProgress(done);
  }
  return results;
}
