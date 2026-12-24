import test from "node:test";
import assert from "node:assert/strict";
import { matchHeader, slugify, spotifyPlaylistId, spotifyTrackId, tableToSongs, validateSongs, validateName } from "../public/lib/songs.js";

const ID = "4uLU6hMCjMI75M1A2tKUQC";
const rows = (...r) => r.map((cells, i) => ({ line: i + 1, cells }));

test("spotifyTrackId: link, intl, si paraméter, URI", () => {
  assert.equal(spotifyTrackId(`https://open.spotify.com/track/${ID}`), ID);
  assert.equal(spotifyTrackId(`https://open.spotify.com/intl-hu/track/${ID}?si=abc`), ID);
  assert.equal(spotifyTrackId(` spotify:track:${ID} `), ID);
  assert.equal(spotifyTrackId(`https://open.spotify.com/album/${ID}`), null);
  assert.equal(spotifyTrackId("https://example.com/track/x"), null);
});

test("slugify: ékezet, írásjel, üres", () => {
  assert.equal(slugify("80-as évek  slágerei!"), "80-as-evek-slagerei");
  assert.equal(slugify("Árvíztűrő tükörfúrógép"), "arvizturo-tukorfurogep");
  assert.equal(slugify("🎵🎵"), "");
});

test("validateName", () => {
  assert.equal(validateName("  Buli   lista ").name, "Buli lista");
  assert.ok(validateName("").error);
  assert.ok(validateName("x".repeat(81)).error);
  assert.ok(validateName("!!!").error);
});

test("matchHeader: sorrend és kis/nagybetű mindegy", () => {
  const { columns, errors } = matchHeader(["Title", " ARTIST ", "releaseyear", "﻿url", ""]);
  assert.deepEqual(errors, []);
  assert.deepEqual(columns, { title: 0, artist: 1, releaseYear: 2, url: 3 });
});

test("matchHeader: hiányzó, ismeretlen, duplikált oszlop", () => {
  const { errors } = matchHeader(["url", "title", "cím", "url"]);
  assert.equal(errors.length, 3);
  assert.match(errors.join(" "), /többször/);
  assert.match(errors.join(" "), /Hiányzó oszlop: „artist”, „releaseYear”/);
  assert.match(errors.join(" "), /Ismeretlen oszlop: „cím”/);
});

test("tableToSongs: érvényes sorok, üres sor kimarad, év szövegként is", () => {
  const r = tableToSongs(
    rows(
      [],
      ["url", "title", "artist", "releaseYear"],
      [`https://open.spotify.com/intl-hu/track/${ID}?si=x`, " Never  Gonna ", "Rick Astley", "1987"],
      ["", "", "", ""],
      [`spotify:track:${ID}`, "B", "C", 1999],
    ),
  );
  assert.deepEqual(r.headerErrors, []);
  assert.deepEqual(r.rowErrors, []);
  assert.deepEqual(r.songs[0], {
    url: `https://open.spotify.com/track/${ID}`,
    spotifyId: ID,
    title: "Never Gonna",
    artist: "Rick Astley",
    releaseYear: 1987,
    tags: [],
    line: 3,
  });
  assert.equal(r.songs.length, 1, "ugyanaz a dal másodszor nem kerül be");
  assert.deepEqual(r.duplicates, [{ line: 5, firstLine: 3 }]);
});

test("tableToSongs: hibás sorok sorszámmal", () => {
  const r = tableToSongs(
    rows(
      ["url", "title", "artist", "releaseYear"],
      ["https://example.com", "A", "B", "1984"],
      [`https://open.spotify.com/track/${ID}`, "", "B", "84"],
      [`https://open.spotify.com/track/${ID}`, "A", "B", "1984"],
    ),
  );
  assert.equal(r.songs.length, 1);
  assert.equal(r.duplicates.length, 0);
  assert.deepEqual(r.rowErrors.map((e) => e.line), [2, 3]);
  assert.match(r.rowErrors[0].errors[0], /nem Spotify dal/);
  assert.equal(r.rowErrors[1].errors.length, 1, "az üres cím nem hiba, a rossz év igen");
});

test("tableToSongs: rossz fejléc esetén nincs soronkénti ellenőrzés", () => {
  const r = tableToSongs(rows(["link", "cim"], ["a", "b"]));
  assert.equal(r.songs.length, 0);
  assert.equal(r.rowErrors.length, 0);
  assert.ok(r.headerErrors.length >= 2);
});

test("tableToSongs: üres fájl, csak fejléc", () => {
  assert.deepEqual(tableToSongs([]).headerErrors, ["A fájl üres."]);
  assert.match(tableToSongs(rows(["url", "title", "artist", "releaseYear"])).headerErrors[0], /nincs egy dal sem/);
});

test("tableToSongs: nem kötelező tags oszlop", () => {
  const r = tableToSongs(
    rows(
      ["url", "title", "artist", "releaseYear", "Tags"],
      [`https://open.spotify.com/track/${ID}`, "A", "B", "1984", " Rock, POP ;rock;  "],
      [`https://open.spotify.com/track/2WfaOiMkCvy7F5fcp2zZ8L`, "C", "D", "1990", ""],
    ),
  );
  assert.deepEqual(r.headerErrors, []);
  assert.deepEqual(r.songs.map((s) => s.tags), [["rock", "pop"], []]);
  const long = tableToSongs(rows(["url", "title", "artist", "releaseYear", "tags"], [`spotify:track:${ID}`, "A", "B", "1984", "x".repeat(31)]));
  assert.match(long.rowErrors[0].errors[0], /legfeljebb 30/);
});

test("validateSongs: ismeretlen kulcs, rossz típus, ismétlődés, yearSource", () => {
  const ok = { url: `https://open.spotify.com/track/${ID}`, title: "A", artist: "B", releaseYear: 1990 };
  const r = validateSongs([{ ...ok, tags: ["Rock"], yearSource: "musicbrainz" }]);
  assert.deepEqual(r.songs[0], { url: ok.url, spotifyId: ID, title: "A", artist: "B", releaseYear: 1990, tags: ["rock"], yearSource: "musicbrainz" });
  const bad = validateSongs([{ ...ok, extra: 1 }, "s", { ...ok, releaseYear: 19.5 }, ok, { ...ok, url: `spotify:track:${ID}` }, { ...ok, yearSource: "x" }]);
  assert.equal(bad.errors.length, 7); // a yearSource-os elem ismétlődés is
  assert.match(bad.errors.join(" "), /már szerepel/);
  assert.ok(validateSongs([]).errors);
  assert.ok(validateSongs(null).errors);
});

test("spotifyPlaylistId", () => {
  assert.equal(spotifyPlaylistId(`https://open.spotify.com/intl-hu/playlist/${ID}?si=a`), ID);
  assert.equal(spotifyPlaylistId(`spotify:playlist:${ID}`), ID);
  assert.equal(spotifyPlaylistId(`https://open.spotify.com/track/${ID}`), null);
});

test("tableToSongs: az üres cím, előadó, év megmarad kitöltésre; a rossz év és link hiba; a szerver az üreset nem fogadja el", () => {
  const r = tableToSongs(rows(["url", "title", "artist", "releaseYear"], [`spotify:track:${ID}`, "", " ", ""], ["", "A", "B", "1984"]));
  assert.equal(r.songs.length, 1);
  assert.deepEqual([r.songs[0].title, r.songs[0].artist, r.songs[0].releaseYear], ["", "", null]);
  assert.deepEqual(r.rowErrors.map((e) => e.line), [3]);
  assert.ok(validateSongs([{ url: `spotify:track:${ID}`, title: "", artist: "B", releaseYear: null }]).errors);
});
