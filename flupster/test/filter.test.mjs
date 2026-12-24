import test from "node:test";
import assert from "node:assert/strict";
import { filterSongs, filterLists, NO_TAG, NO_LIST } from "../public/lib/filter.js";

const songs = [
  { title: "Hoztam virágot", artist: "Republic", releaseYear: 1990, tags: ["magyar"], listIds: ["l1"], mine: true },
  { title: "Jolene", artist: "Dolly Parton", releaseYear: 1973, tags: [], listIds: [], mine: false },
  { title: "Take On Me", artist: "a-ha", releaseYear: 1985, tags: ["80s"], listIds: [], mine: false },
];
const titles = (f) => filterSongs(songs, f).map((s) => s.title);

test("filterSongs: szöveg (ékezet nélkül is), év, tag, lista, saját feltöltés", () => {
  assert.deepEqual(titles({ q: "viragot republic" }), ["Hoztam virágot"]);
  assert.deepEqual(titles({ from: "1980", to: "1989" }), ["Take On Me"]);
  assert.deepEqual(titles({ tags: [NO_TAG] }), ["Jolene"]);
  assert.deepEqual(titles({ listId: NO_LIST }), ["Jolene", "Take On Me"]);
  assert.deepEqual(titles({ mine: true }), ["Hoztam virágot"]);
  assert.deepEqual(titles({ mine: false }), ["Hoztam virágot", "Jolene", "Take On Me"]);
});

test("tagszűrő: több tag között VAGY kapcsolat, a „tag nélkül” is kombinálható; üres: nem szűr", () => {
  assert.deepEqual(titles({ tags: ["magyar"] }), ["Hoztam virágot"]);
  assert.deepEqual(titles({ tags: ["magyar", "80s"] }), ["Hoztam virágot", "Take On Me"]);
  assert.deepEqual(titles({ tags: ["80s", NO_TAG] }), ["Jolene", "Take On Me"]);
  assert.deepEqual(titles({ tags: ["magyar", "80s"], from: "1988" }), ["Hoztam virágot"]);
  assert.equal(titles({ tags: [] }).length, 3);
  const lists = [{ name: "A", tags: ["rock"] }, { name: "B", tags: ["pop", "80s"] }, { name: "C", tags: [] }];
  assert.deepEqual(filterLists(lists, { tags: ["rock", "80s"] }).map((l) => l.name), ["A", "B"]);
  assert.equal(filterLists(lists, { tags: [] }).length, 3);
});
