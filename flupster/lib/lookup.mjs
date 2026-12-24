// Külső adatforrások a feltöltő felülethez (csak szerveroldalon, belépett felhasználónak):
// - Spotify: a dal linkjéhez tartozó cím és előadó, a dal nyilvános oldalának meta tagjeiből
//   (kulcs nélkül), és egy nyilvános lista első 100 dala a beágyazott oldalából (a Web API
//   2026 óta Premium fiókhoz és engedélyezett felhasználókhoz kötött).
// - Eredeti megjelenési év: MusicBrainz (kulcs nélkül, másodpercenként 1 kérés), ha nincs
//   találat vagy nem elérhető, Discogs (személyes token kell: DISCOGS_TOKEN).

import { DbError } from "./db/errors.mjs";
import { coreTitle, splitArtists, cleanSpotifyTitle, primaryArtist } from "../public/lib/match.js";
import { spotifyTrackId } from "../public/lib/songs.js";
import { fold, similarity } from "../public/lib/text.js";
import { withTimeout } from "../public/lib/timeout.js";

export const USER_AGENT = "FlupsterImporter/2.0 ( https://flupster.apasupa.com )";
const MB_INTERVAL_MS = 1100;
const MB_QUICK_MS = 2800; // gyors keresésnél ennyi jut a MusicBrainzre, hogy a Discogs is beleférjen 5 mp-be
const MB_PAGE = 100;
const MB_MAX_PAGES = 3;
const PLAYLIST_EMBED_MAX = 100;
const CACHE_TTL_MS = 24 * 3600 * 1000;
const CACHE_MAX = 2000;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeHtml = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** A <meta property|name="key" content="..."> értéke a HTML-ből. */
export function metaContent(html, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<meta[^>]+(?:property|name)="${esc}"[^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  const content = tag && /content="([^"]*)"/i.exec(tag)?.[1];
  return content == null ? null : decodeHtml(content);
}

/**
 * A Spotify dal-oldal meta tagjeiből: { title, artist, album, albumYear }.
 * og:description: „Előadó(k) · Album · Song · Év”.
 */
export function parseSpotifyPage(html) {
  const title = metaContent(html, "og:title");
  if (!title) return null;
  const parts = (metaContent(html, "og:description") ?? "").split(" · ");
  const artist = metaContent(html, "music:musician_description") ?? (parts.length >= 4 ? parts[0] : null);
  const date = metaContent(html, "music:release_date");
  const year = Number.parseInt(date?.slice(0, 4) ?? (parts.length >= 4 ? parts[parts.length - 1] : ""), 10);
  return {
    title,
    artist: artist || null,
    album: parts.length >= 4 ? parts.slice(1, -2).join(" · ") : null,
    albumYear: Number.isInteger(year) ? year : null,
  };
}

/**
 * A Spotify beágyazott listaoldalából: { name, tracks: [{ spotifyId, title, artist }], skipped } vagy
 * null (nincs ilyen, vagy nem nyilvános). skipped: a nem Spotify-dalok (podcast, helyi fájl) száma.
 * Az oldal legfeljebb az első 100 dalt tartalmazza.
 */
export function parsePlaylistEmbed(html) {
  const json = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!json) throw new DbError("unavailable", "A Spotify-lista nem olvasható.");
  const props = JSON.parse(json).props?.pageProps ?? {};
  if (props.status === 404) return null;
  const entity = props.state?.data?.entity;
  if (!Array.isArray(entity?.trackList)) throw new DbError("unavailable", "A Spotify-lista nem olvasható.");
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const tracks = [];
  for (const t of entity.trackList) {
    const spotifyId = spotifyTrackId(t.uri);
    if (spotifyId) tracks.push({ spotifyId, title: cleanSpotifyTitle(clean(t.title)), artist: clean(t.subtitle) });
  }
  return { name: clean(entity.name), tracks, skipped: entity.trackList.length - tracks.length };
}

/** A cím a kereséshez: a „ - …” toldalék és a zárójeles részek nélkül. */
export function searchTitle(title) {
  const t = String(title).replace(/\s+-\s+.*$/, "").replace(/[([{][^)\]}]*[)\]}]/g, " ").replace(/\s+/g, " ").trim();
  return t || String(title).trim();
}

const lucene = (s) => `"${String(s).replace(/(["\\])/g, "\\$1")}"`;

function artistMatches(given, credit) {
  const a = splitArtists(given);
  const b = splitArtists(credit);
  return a.some((x) => b.includes(x) || b.some((y) => similarity(x, y) >= 0.85));
}

/**
 * A MusicBrainz-találatokból a legkorábbi év, ha a cím és az előadó egyezik. Elsőként a pontosan
 * (írásjeltől függetlenül) egyező címűek számítanak; ha ilyen nincs, a toldalék nélküli címmag
 * (pl. „Song (Live)”) egyezése is elég.
 */
export function earliestMusicBrainzYear(recordings, { artist, title }) {
  const exact = fold(title);
  const core = coreTitle(title);
  const best = { exact: null, core: null };
  for (const r of recordings) {
    if (r.video) continue;
    const date = r["first-release-date"];
    const year = Number.parseInt(date?.slice(0, 4) ?? "", 10);
    if (!Number.isInteger(year)) continue;
    const kind = fold(r.title) === exact ? "exact" : coreTitle(r.title) === core ? "core" : null;
    if (!kind) continue;
    const credit = (r["artist-credit"] ?? []).map((c) => (c.name ?? c.artist?.name ?? "") + (c.joinphrase ?? "")).join("");
    if (!artistMatches(artist, credit)) continue;
    if (!best[kind] || year < best[kind].year) best[kind] = { year, title: r.title, artist: credit, date, id: r.id };
  }
  return best.exact ?? best.core;
}

/** A Discogs-találatokból a legkorábbi év (a master a lemez első kiadásának évét adja). */
export function earliestDiscogsYear(results, { artist }) {
  let best = null;
  for (const r of results) {
    const year = Number.parseInt(r.year ?? "", 10);
    if (!Number.isInteger(year) || year < 1000) continue;
    const credit = String(r.title ?? "").split(" - ")[0];
    if (!artistMatches(artist, credit.replace(/\s*\(\d+\)$/, ""))) continue;
    if (!best || year < best.year) best = { year, title: r.title, id: r.id };
  }
  return best;
}

/**
 * @param {object} [opts]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {string} [opts.discogsToken]
 * @param {(ms: number) => Promise<void>} [opts.sleep]
 * @param {() => number} [opts.clock]  ezredmásodperc
 */
export function createLookup({
  fetchImpl = fetch,
  discogsToken,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  clock = () => Date.now(),
} = {}) {
  const cache = new Map();
  let mbNext = 0; // a következő MusicBrainz-kérés legkorábbi ideje (egy példányon belül)

  /** Gyorstár példányonként; a keep(érték) hamis eredményt (pl. részleges hiba) nem tárolja. */
  async function cached(key, fn, keep = () => true) {
    const hit = cache.get(key);
    if (hit && hit.until > clock()) return hit.value;
    const value = await fn();
    if (!keep(value)) return value;
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { value, until: clock() + CACHE_TTL_MS });
    return value;
  }

  async function spotifyTrack(id) {
    return cached(`sp:${id}`, async () => {
      const res = await fetchImpl(`https://open.spotify.com/track/${id}`, {
        headers: { "Accept-Language": "en", "User-Agent": USER_AGENT },
      });
      if (res.status === 404 || res.status === 400) return { notFound: true };
      if (!res.ok) throw new DbError("unavailable", `A Spotify nem válaszolt (HTTP ${res.status}).`);
      const parsed = parseSpotifyPage(await res.text());
      if (parsed) return { ...parsed, cleanTitle: cleanSpotifyTitle(parsed.title) };
      // Tartalék: az oEmbed csak a címet adja.
      const o = await fetchImpl(`https://open.spotify.com/oembed?url=https://open.spotify.com/track/${id}`);
      if (!o.ok) throw new DbError("unavailable", "A Spotify-adatok nem olvashatók.");
      const { title } = await o.json();
      return { title, cleanTitle: cleanSpotifyTitle(title), artist: null, album: null, albumYear: null };
    });
  }

  /** Egy nyilvános Spotify-lista dalai (legfeljebb 100) és a lista teljes hossza (total, ha ismert). */
  async function spotifyPlaylist(id) {
    const headers = { "Accept-Language": "en", "User-Agent": USER_AGENT };
    const res = await fetchImpl(`https://open.spotify.com/embed/playlist/${id}`, { headers });
    if (res.status === 404 || res.status === 400) return { notFound: true };
    if (!res.ok) throw new DbError("unavailable", `A Spotify nem válaszolt (HTTP ${res.status}).`);
    const list = parsePlaylistEmbed(await res.text());
    if (!list) return { notFound: true };
    const got = list.tracks.length + list.skipped;
    let total = got;
    if (got >= PLAYLIST_EMBED_MAX) {
      // Lehet, hogy hosszabb: a teljes dalszám a lista rendes oldalán van.
      total = null;
      try {
        const page = await fetchImpl(`https://open.spotify.com/playlist/${id}`, { headers });
        const n = page.ok ? Number.parseInt(metaContent(await page.text(), "music:song_count") ?? "", 10) : NaN;
        if (Number.isInteger(n)) total = n;
      } catch {
        // a dalszám csak tájékoztató
      }
    }
    return { ...list, total };
  }

  async function musicBrainzPage(query, offset, signal) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = mbNext - clock();
      if (wait > 0) await sleep(wait);
      signal?.throwIfAborted(); // lejárt az idő: ne terheljük tovább
      mbNext = clock() + MB_INTERVAL_MS;
      const url = `https://musicbrainz.org/ws/2/recording?fmt=json&limit=${MB_PAGE}&offset=${offset}&query=${encodeURIComponent(query)}`;
      const res = await fetchImpl(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal });
      if (res.ok) return res.json();
      if (res.status !== 503 && res.status !== 429) break;
      mbNext = clock() + MB_INTERVAL_MS * (attempt + 2); // túlterhelés: lassítunk
    }
    throw new DbError("unavailable", "A MusicBrainz most nem érhető el.");
  }

  async function musicBrainzYear({ artist, title }, signal) {
    // A fő előadóra keresünk: a többes előadó a MusicBrainzen más alakban szerepelhet
    // („A, B, C” ↔ „A & B feat. C”); az egyezést utána bármelyik előadó adhatja.
    const query = `recording:${lucene(searchTitle(title))} AND artist:${lucene(primaryArtist(artist))}`;
    const recordings = [];
    for (let page = 0; page < MB_MAX_PAGES; page++) {
      const data = await musicBrainzPage(query, page * MB_PAGE, signal);
      const got = data.recordings ?? [];
      recordings.push(...got);
      // A találatok pontszám szerint jönnek; a gyengébbek közt már nem lesz egyező cím.
      const more = (page + 1) * MB_PAGE < (data.count ?? 0) && (got.at(-1)?.score ?? 0) >= 90;
      if (!more) break;
    }
    return earliestMusicBrainzYear(recordings, { artist, title: searchTitle(title) });
  }

  async function discogsYear({ artist, title }) {
    for (const type of ["master", "release"]) {
      const params = new URLSearchParams({ type, artist: primaryArtist(artist), track: searchTitle(title), per_page: "50" });
      const res = await fetchImpl(`https://api.discogs.com/database/search?${params}`, {
        headers: { "User-Agent": USER_AGENT, Authorization: `Discogs token=${discogsToken}` },
      });
      if (!res.ok) throw new DbError("unavailable", `A Discogs nem válaszolt (HTTP ${res.status}).`);
      const best = earliestDiscogsYear((await res.json()).results ?? [], { artist });
      if (best) return best;
    }
    return null;
  }

  /**
   * Az eredeti megjelenési év. Visszaad: { year, source, match } vagy { year: null, tried, errors }.
   * quick: ha van Discogs is, a lassú MusicBrainzre csak MB_QUICK_MS-ig vár.
   */
  async function originalYear({ artist, title }, { quick = false } = {}) {
    const key = `y:${coreTitle(title)}|${splitArtists(artist).join(",")}`;
    return cached(key, async () => {
      const tried = [];
      const errors = [];
      try {
        tried.push("musicbrainz");
        const mb = quick && discogsToken
          ? await withTimeout((signal) => musicBrainzYear({ artist, title }, signal), MB_QUICK_MS, "A MusicBrainz nem válaszolt időben.")
          : await musicBrainzYear({ artist, title });
        if (mb) return { year: mb.year, source: "musicbrainz", match: mb };
      } catch (err) {
        errors.push(err.message);
      }
      if (discogsToken) {
        try {
          tried.push("discogs");
          const dc = await discogsYear({ artist, title });
          if (dc) return { year: dc.year, source: "discogs", match: dc };
        } catch (err) {
          errors.push(err.message);
        }
      }
      if (errors.length === tried.length) throw new DbError("unavailable", errors.join(" "));
      return { year: null, tried, errors };
    }, (v) => !v.errors?.length);
  }

  return { spotifyTrack, spotifyPlaylist, originalYear };
}
