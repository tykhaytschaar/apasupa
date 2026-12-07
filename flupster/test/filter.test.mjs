import test from "node:test";
import assert from "node:assert/strict";
import { filterSongs, NO_TAG, NO_LIST } from "../public/lib/filter.js";

const songs = [
  { title: "Hoztam virágot", artist: "Republic", releaseYear: 1990, tags: ["magyar"], listIds: ["l1"], mine: true },
  { title: "Jolene", artist: "Dolly Parton", releaseYear: 1973, tags: [], listIds: [], mine: false },
  { title: "Take On Me", artist: "a-ha", releaseYear: 1985, tags: ["80s"], listIds: [], mine: false },
];
const titles = (f) => filterSongs(songs, f).map((s) => s.title);

test("filterSongs: szöveg (ékezet nélkül is), év, tag, lista, saját feltöltés", () => {
  assert.deepEqual(titles({ q: "viragot republic" }), ["Hoztam virágot"]);
  assert.deepEqual(titles({ from: "1980", to: "1989" }), ["Take On Me"]);
  assert.deepEqual(titles({ tag: NO_TAG }), ["Jolene"]);
  assert.deepEqual(titles({ listId: NO_LIST }), ["Jolene", "Take On Me"]);
  assert.deepEqual(titles({ mine: true }), ["Hoztam virágot"]);
  assert.deepEqual(titles({ mine: false }), ["Hoztam virágot", "Jolene", "Take On Me"]);
});
