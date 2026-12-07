// A közös tagek formátuma és a hasonló tagek keresése (pl. „hip-hop” ~ „hiphop”,
// „elektronikus” ~ „elektronika”), hogy ne szaporodjanak a majdnem azonos tagek.

import { fold, similarity } from "./text.js";

export const MAX_TAG_LENGTH = 30;
export const MAX_TAGS_PER_SONG = 10;
/** Ennél nagyobb hasonlóságnál a felület rákérdez, nem a meglévőre gondolt-e. */
export const SIMILAR_TAG_THRESHOLD = 0.75;

/** Kisbetűs, szélein vágott, egyszeres szóközös alak („” ha üres). */
export function normalizeTag(raw) {
  return String(raw ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Egy tag ellenőrzése. Visszaad: { tag } vagy { error }. */
export function validateTag(raw) {
  const tag = normalizeTag(raw);
  if (!tag) return { error: "Üres tag." };
  if (tag.length > MAX_TAG_LENGTH) return { error: `A tag legfeljebb ${MAX_TAG_LENGTH} karakter lehet: „${tag}”.` };
  if (!/[\p{L}\p{N}]/u.test(tag)) return { error: `A tagben legyen betű vagy szám: „${tag}”.` };
  return { tag };
}

/**
 * Tagek egy cellából („rock, pop; disco”) vagy tömbből. Visszaad: { tags, errors };
 * a tagek normalizálva, ismétlés nélkül, eredeti sorrendben.
 */
export function parseTags(value) {
  const parts = Array.isArray(value) ? value : String(value ?? "").split(/[,;]/);
  const tags = [];
  const errors = [];
  for (const part of parts) {
    if (typeof part !== "string") {
      errors.push("A tag nem szöveg.");
      continue;
    }
    if (normalizeTag(part) === "") continue;
    const { tag, error } = validateTag(part);
    if (error) errors.push(error);
    else if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > MAX_TAGS_PER_SONG) errors.push(`Legfeljebb ${MAX_TAGS_PER_SONG} tag lehet egy dalon.`);
  return { tags, errors };
}

/** Az összevetés kulcsa: ékezet, írásjel és szóköz nélkül. */
export const tagKey = (name) => fold(name).replace(/\s+/g, "");

/**
 * A meglévő tagek közül a `name`-hez nagyon hasonlók (a pontosan egyezőt nem adja vissza),
 * a leghasonlóbb elöl. A rövid (3 betűs) tageknél csak a kulcsegyezés számít.
 */
export function findSimilarTags(name, existing, threshold = SIMILAR_TAG_THRESHOLD) {
  const tag = normalizeTag(name);
  const key = tagKey(tag);
  if (!key) return [];
  const out = [];
  for (const other of existing) {
    if (other === tag) continue;
    const otherKey = tagKey(other);
    let score = otherKey === key ? 1 : similarity(key, otherKey);
    if (Math.min(key.length, otherKey.length) <= 3 && otherKey !== key) score = 0;
    if (score >= threshold) out.push({ tag: other, score });
  }
  return out.sort((a, b) => b.score - a.score || a.tag.localeCompare(b.tag)).map((x) => x.tag);
}
