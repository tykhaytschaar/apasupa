// A lista formátuma és validációja. A böngészős importer és a szerveroldali API
// is ezt használja, hogy a két oldal ugyanazt tekintse érvényesnek.

/** Az oszlopok neve egyben a JSON objektum kulcsa, ebben a sorrendben. */
export const COLUMNS = ["url", "title", "artist", "releaseYear"];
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
    const key = COLUMNS.find((c) => c.toLowerCase() === h);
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

/**
 * Egy dal ellenőrzése és normalizálása. Visszaad: { song } vagy { errors: [szöveg] }.
 * A link kanonikus formára alakul: https://open.spotify.com/track/<ID>.
 */
export function validateSong(raw) {
  const errors = [];
  const id = spotifyTrackId(raw.url);
  if (!cleanText(raw.url)) errors.push("üres az url");
  else if (!id) errors.push("az url nem Spotify track link (https://open.spotify.com/track/…)");

  const title = cleanText(raw.title);
  const artist = cleanText(raw.artist);
  if (!title) errors.push("üres a title");
  else if (title.length > MAX_TEXT_LENGTH) errors.push(`a title túl hosszú (max. ${MAX_TEXT_LENGTH})`);
  if (!artist) errors.push("üres az artist");
  else if (artist.length > MAX_TEXT_LENGTH) errors.push(`az artist túl hosszú (max. ${MAX_TEXT_LENGTH})`);

  const year = parseYear(raw.releaseYear);
  if (cleanText(raw.releaseYear) === "") errors.push("üres a releaseYear");
  else if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    errors.push(`a releaseYear nem évszám (${MIN_YEAR}–${MAX_YEAR}): „${cleanText(raw.releaseYear)}”`);
  }

  if (errors.length) return { errors };
  return {
    song: { url: `https://open.spotify.com/track/${id}`, title, artist, releaseYear: year },
  };
}

const isBlankRow = (cells) => cells.every((c) => cleanText(c) === "");

/**
 * Táblázatból (sorok: { line, cells }) dallista. Az első nem üres sor a fejléc,
 * az üres sorok kimaradnak.
 * Visszaad: { headerErrors, rowErrors: [{ line, errors }], songs }.
 */
export function tableToSongs(rows) {
  const nonEmpty = rows.filter((r) => !isBlankRow(r.cells));
  if (!nonEmpty.length) {
    return { headerErrors: ["A fájl üres."], rowErrors: [], songs: [] };
  }
  const [headerRow, ...dataRows] = nonEmpty;
  const { columns, errors: headerErrors } = matchHeader(headerRow.cells);
  if (headerErrors.length) return { headerErrors, rowErrors: [], songs: [] };

  const songs = [];
  const rowErrors = [];
  for (const row of dataRows) {
    const raw = Object.fromEntries(COLUMNS.map((k) => [k, row.cells[columns[k]] ?? ""]));
    const result = validateSong(raw);
    if (result.song) songs.push(result.song);
    else rowErrors.push({ line: row.line, errors: result.errors });
  }
  if (!songs.length && !rowErrors.length) headerErrors.push("A fejléc alatt nincs egy dal sem.");
  if (songs.length + rowErrors.length > MAX_SONGS) {
    headerErrors.push(`Legfeljebb ${MAX_SONGS} dal lehet egy listában.`);
  }
  return { headerErrors, rowErrors, songs };
}

/**
 * Szerveroldali ellenőrzés a beküldött listára ({ name, songs }).
 * Visszaad: { list: { name, songs } } vagy { errors: [szöveg] }.
 */
export function validateList(body) {
  if (!body || typeof body !== "object") return { errors: ["Hibás kérés."] };
  const errors = [];
  const { name, error } = validateName(body.name);
  if (error) errors.push(error);

  if (!Array.isArray(body.songs) || body.songs.length === 0) {
    errors.push("A lista üres.");
    return { errors };
  }
  if (body.songs.length > MAX_SONGS) {
    errors.push(`Legfeljebb ${MAX_SONGS} dal lehet egy listában.`);
    return { errors };
  }
  const songs = [];
  body.songs.forEach((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`${i + 1}. dal: nem objektum.`);
      return;
    }
    const extra = Object.keys(item).filter((k) => !COLUMNS.includes(k));
    if (extra.length) errors.push(`${i + 1}. dal: ismeretlen kulcs: ${extra.join(", ")}.`);
    const result = validateSong(item);
    if (result.song) songs.push(result.song);
    else errors.push(`${i + 1}. dal: ${result.errors.join("; ")}.`);
  });
  if (errors.length) return { errors: errors.slice(0, 50) };
  return { list: { name, songs } };
}
