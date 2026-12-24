import test from "node:test";
import assert from "node:assert/strict";
import { verifySongs, statusOf, missingFields } from "../public/lib/verify.js";

const sp = (title, artist) => ({ title, cleanTitle: title, artist });
const item = (key, title, artist, releaseYear, extra = {}) => ({ key, url: key, title, artist, releaseYear, ...extra });
const down = async () => { throw new Error("nem válaszol"); };

test("verifySongs: egyezik, eltér, kitölt; az évet a Spotify szerinti adattal keresi", async () => {
  const asked = [];
  const r = await verifySongs(
    [item("a", "Song", "Artist", 1980), item("b", "Rossz", "Valaki", 1980), item("c", "", "", null)],
    {
      spotify: async () => sp("Song", "Artist"),
      year: async (artist, title) => { asked.push([artist, title]); return { year: 1981, source: "musicbrainz" }; },
    },
  );
  assert.deepEqual(asked, Array(3).fill(["Artist", "Song"]));
  assert.equal(statusOf(r.get("a")), "diff");
  assert.deepEqual(r.get("a").suggest, { year: { releaseYear: 1981, yearSource: "musicbrainz" } });
  assert.deepEqual(r.get("b").suggest.spotify, { title: "Song", artist: "Artist" });
  assert.equal(r.get("b").values.title, "Rossz", "a javaslat nem íródik be magától");
  assert.equal(statusOf(r.get("c")), "ok");
  assert.deepEqual(r.get("c").values, { title: "Song", artist: "Artist", releaseYear: 1981, yearSource: "musicbrainz" });
  assert.deepEqual(r.get("c").filled, ["title", "artist", "releaseYear"]);
});

test("verifySongs: nem ellenőrizhető és hiányos külön; 404, nincs év, hiba", async () => {
  const r = await verifySongs(
    [item("nf", "A", "B", 1980), item("ok", "Song", "Artist", 1980), item("blank", "Song", "Artist", null), item("nfblank", "", "", 1980)],
    {
      spotify: async (url) => { if (url.startsWith("nf")) throw Object.assign(new Error(), { status: 404 }); return sp("Song", "Artist"); },
      year: async () => ({ year: null }),
    },
  );
  assert.equal(statusOf(r.get("nf")), "unverified");
  assert.match(r.get("nf").problems[0], /nem ismer/);
  assert.equal(statusOf(r.get("ok")), "unverified");
  assert.equal(statusOf(r.get("blank")), "missing");
  assert.deepEqual(missingFields(r.get("nfblank").values), ["title", "artist"]);
});

test("verifySongs: trusted dalnál nincs Spotify-kérés; 3 hiba után nem kérdez tovább; leállítás", async () => {
  let years = 0;
  const items = Array.from({ length: 6 }, (_, i) => item(i, "S", "A", null, { trusted: true }));
  const r = await verifySongs(items, { spotify: () => assert.fail("nem kellene"), year: () => { years++; return down(); } });
  assert.equal(years, 3);
  assert.ok([...r.values()].every((x) => statusOf(x) === "missing" && x.problems.length === 1));
  const s = await verifySongs([item("a", "S", "A", 1980)], { spotify: down, year: down, stopped: () => true });
  assert.equal(statusOf(s.get("a")), "unverified");
  assert.match(s.get("a").problems[0], /leállítva/);
});
