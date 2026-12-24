// A dalok és listák formátuma és validációja. A böngészős felület és a szerveroldali API
// is ezt használja, hogy a két oldal ugyanazt tekintse érvényesnek.

import { parseTags } from "./tags.js";

/** A kötelező oszlopok; a neve egyben a JSON objektum kulcsa, ebben a sorrendben. */
export const COLUMNS = ["url", "title", "artist", "releaseYear"];
/** Nem kötelező oszlop: vesszővel vagy pontosvesszővel elválasztott tagek. */
export const OPTIONAL_COLUMNS = ["tags"];
export const MAX_SONGS = 2000;
export const MAX_NAME_LENGTH = 80;
export const MAX_TEXT_LENGTH = 300;
export const MIN_YEAR = 1000;
export const MAX_YEAR = 2100;

const TRACK_URL_RE =
  /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?track\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i;
const TRACK_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/;

/** Spotify track ID a linkből vagy URI-ból, különben null. */
export function spotifyTrackId(value) {
  if (typeof value !== "string") return null;
  const s = value.trim();
  const m = TRACK_URL_RE.exec(s) || TRACK_URI_RE.exec(s);
  return m ? m[1] : null;
}

const PLAYLIST_RE =
  /^(?:https?:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?playlist\/([A-Za-z0-9]{22})(?:[/?#].*)?|spotify:playlist:([A-Za-z0-9]{22}))$/i;

/** Spotify-lista (playlist) azonosítója a linkből vagy URI-ból, különben null. */
export function spotifyPlaylistId(value) {
  const m = typeof value === "string" ? PLAYLIST_RE.exec(value.trim()) : null;
  return m ? m[1] ?? m[2] : null;
}

/** Ékezetmentes, kisbetűs, kötőjeles azonosító a lista nevéből (üres, ha nincs benne betű/szám). */
export function slugify(name) {
  return String(name)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

/** A lista nevének ellenőrzése. Visszaad: { name } vagy { error }. */
export function validateName(raw) {
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!name) return { error: "Add meg a lista nevét." };
  if (name.length > MAX_NAME_LENGTH) {
    return { error: `A lista neve legfeljebb ${MAX_NAME_LENGTH} karakter lehet.` };
  }
  if (!slugify(name)) return { error: "A lista nevében legyen legalább egy betű vagy szám." };
  return { name };
}

const normHeader = (h) => String(h ?? "").replace(/^﻿/, "").trim().toLowerCase();
const ALL_COLUMNS = [...COLUMNS, ...OPTIONAL_COLUMNS];

/**
 * A fejléc egyeztetése az elvárt oszlopokkal (kis/nagybetű és szóköz nem számít,
 * a sorrend tetszőleges). Visszaad: { columns: {kulcs: oszlopindex}, errors: [szöveg] }.
 */
export function matchHeader(header) {
  const columns = {};
  const errors = [];
  const unknown = [];
  header.forEach((cell, index) => {
    const h = normHeader(cell);
    if (!h) return;
    const key = ALL_COLUMNS.find((c) => c.toLowerCase() === h);
    if (!key) unknown.push(String(cell).trim());
    else if (key in columns) errors.push(`A(z) „${key}” oszlop többször szerepel.`);
    else columns[key] = index;
  });
  const missing = COLUMNS.filter((c) => !(c in columns));
  if (missing.length) errors.push(`Hiányzó oszlop: ${missing.map((c) => `„${c}”`).join(", ")}.`);
  if (unknown.length) errors.push(`Ismeretlen oszlop: ${unknown.map((c) => `„${c}”`).join(", ")}.`);
  return { columns, errors };
}

function parseYear(value) {
  if (typeof value === "number") return Number.isInteger(value) ? value : NaN;
  const s = String(value ?? "").trim();
  if (/^\d+(?:\.0+)?$/.test(s)) return Number.parseInt(s, 10);
  return NaN;
}

function cleanText(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ");
}

/** Szöveges mező ellenőrzése; hibánál a hibaüzenetet adja, különben null. */
function textError(value, key) {
  if (!value) return `üres a ${key}`;
  if (value.length > MAX_TEXT_LENGTH) return `a ${key} túl hosszú (max. ${MAX_TEXT_LENGTH})`;
  return null;
}

/** Évszám ellenőrzése. Visszaad: { year } vagy { error }. */
export function validateYear(raw) {
  if (cleanText(raw) === "") return { error: "üres a releaseYear" };
  const year = parseYear(raw);
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    return { error: `a releaseYear nem évszám (${MIN_YEAR}–${MAX_YEAR}): „${cleanText(raw)}”` };
  }
  return { year };
}

/**
 * Egy dal ellenőrzése és normalizálása. Visszaad: { song } vagy { errors: [szöveg] }.
 * A link kanonikus formára alakul: https://open.spotify.com/track/<ID>; a song.spotifyId
 * a track azonosítója. A tags nem kötelező (cella szövege vagy tömb).
 * allowEmpty: az üres cím, előadó és év nem hiba (""/null marad), importnál később kitölthető.
 */
export function validateSong(raw, { allowEmpty = false } = {}) {
  const errors = [];
  const id = spotifyTrackId(raw.url);
  if (!cleanText(raw.url)) errors.push("üres az url");
  else if (!id) errors.push("az url nem Spotify dal linkje (https://open.spotify.com/track/…)");

  const title = cleanText(raw.title);
  const artist = cleanText(raw.artist);
  for (const [value, key] of [[title, "title"], [artist, "artist"]]) {
    const e = allowEmpty && !value ? null : textError(value, key);
    if (e) errors.push(e);
  }

  const { year = null, error: yearError } =
    allowEmpty && cleanText(raw.releaseYear) === "" ? {} : validateYear(raw.releaseYear);
  if (yearError) errors.push(yearError);

  const { tags, errors: tagErrors } = parseTags(raw.tags ?? []);
  errors.push(...tagErrors);

  if (errors.length) return { errors };
  return {
    song: { url: `https://open.spotify.com/track/${id}`, spotifyId: id, title, artist, releaseYear: year, tags },
  };
}

const isBlankRow = (cells) => cells.every((c) => cleanText(c) === "");

/**
 * Táblázatból dalok. Az első nem üres sor a fejléc, az üres sorok kimaradnak; ugyanaz a
 * dal másodszor nem kerül be (duplicates: a kihagyott sor és az első előfordulás sorszáma).
 * Visszaad: { headerErrors, rowErrors: [{ line, errors }], duplicates: [{ line, firstLine }], songs }.
 * A songs elemei a validateSong alakjában, plusz line (a táblázat sora); a cím, az előadó és az
 * év lehet üres (""/null), ezeket az import ellenőrzése tölti ki.
 */
export function tableToSongs(rows) {
  const nonEmpty = rows.filter((r) => !isBlankRow(r.cells));
  if (!nonEmpty.length) {
    return { headerErrors: ["A fájl üres."], rowErrors: [], duplicates: [], songs: [] };
  }
  const [headerRow, ...dataRows] = nonEmpty;
  const { columns, errors: headerErrors } = matchHeader(headerRow.cells);
  if (headerErrors.length) return { headerErrors, rowErrors: [], duplicates: [], songs: [] };

  const songs = [];
  const rowErrors = [];
  const duplicates = [];
  const seen = new Map(); // spotifyId → sor
  for (const row of dataRows) {
    const raw = Object.fromEntries(
      ALL_COLUMNS.filter((k) => k in columns).map((k) => [k, row.cells[columns[k]] ?? ""]),
    );
    const result = validateSong(raw, { allowEmpty: true });
    if (!result.song) {
      rowErrors.push({ line: row.line, errors: result.errors });
    } else if (seen.has(result.song.spotifyId)) {
      duplicates.push({ line: row.line, firstLine: seen.get(result.song.spotifyId) });
    } else {
      seen.set(result.song.spotifyId, row.line);
      songs.push({ ...result.song, line: row.line });
    }
  }
  if (!songs.length && !rowErrors.length) headerErrors.push("A fejléc alatt nincs egy dal sem.");
  if (songs.length + rowErrors.length > MAX_SONGS) {
    headerErrors.push(`Legfeljebb ${MAX_SONGS} dal lehet egy feltöltésben.`);
  }
  return { headerErrors, rowErrors, duplicates, songs };
}

const SONG_KEYS = [...COLUMNS, "tags", "yearSource"];
export const YEAR_SOURCES = ["manual", "musicbrainz", "discogs"];

/**
 * Szerveroldali ellenőrzés beküldött dalokra (tömb). Ismétlődő dal nem lehet benne.
 * Visszaad: { songs } (validateSong alak + yearSource) vagy { errors: [szöveg] } (legfeljebb 50).
 */
export function validateSongs(items) {
  if (!Array.isArray(items) || items.length === 0) return { errors: ["Nincs dal a kérésben."] };
  if (items.length > MAX_SONGS) return { errors: [`Legfeljebb ${MAX_SONGS} dal lehet egy kérésben.`] };
  const errors = [];
  const songs = [];
  const seen = new Set();
  items.forEach((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`${i + 1}. dal: nem objektum.`);
      return;
    }
    const extra = Object.keys(item).filter((k) => !SONG_KEYS.includes(k));
    if (extra.length) errors.push(`${i + 1}. dal: ismeretlen kulcs: ${extra.join(", ")}.`);
    const yearSource = item.yearSource ?? "manual";
    if (!YEAR_SOURCES.includes(yearSource)) errors.push(`${i + 1}. dal: ismeretlen yearSource.`);
    const result = validateSong(item);
    if (!result.song) {
      errors.push(`${i + 1}. dal: ${result.errors.join("; ")}.`);
    } else if (seen.has(result.song.spotifyId)) {
      errors.push(`${i + 1}. dal: ez a Spotify dal már szerepel a kérésben.`);
    } else {
      seen.add(result.song.spotifyId);
      songs.push({ ...result.song, yearSource });
    }
  });
  if (errors.length) return { errors: errors.slice(0, 50) };
  return { songs };
}
