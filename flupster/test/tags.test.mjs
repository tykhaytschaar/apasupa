import test from "node:test";
import assert from "node:assert/strict";
import { findSimilarTags, normalizeTag, parseTags, validateTag } from "../public/lib/tags.js";
import { cleanSpotifyTitle, compareWithSpotify, coreTitle, splitArtists } from "../public/lib/match.js";

test("normalizeTag, validateTag, parseTags", () => {
  assert.equal(normalizeTag("  Hip   Hop "), "hip hop");
  assert.ok(validateTag("").error);
  assert.ok(validateTag("!!!").error);
  assert.deepEqual(validateTag("Magyar Rock"), { tag: "magyar rock" });
  assert.deepEqual(parseTags("rock; Pop, rock,,"), { tags: ["rock", "pop"], errors: [] });
  assert.deepEqual(parseTags(["a", "b"]).tags, ["a", "b"]);
  assert.equal(parseTags([1]).errors.length, 1);
  assert.match(parseTags(Array.from({ length: 11 }, (_, i) => `t${i}`)).errors[0], /Legfeljebb 10/);
});

test("findSimilarTags: írásjel, ékezet, elírás; a rövid tageknél csak a pontos kulcs", () => {
  const existing = ["hip-hop", "elektronikus", "metál", "rock", "pop", "rock and roll", "disco"];
  assert.deepEqual(findSimilarTags("HipHop", existing), ["hip-hop"]);
  assert.deepEqual(findSimilarTags("elektronika", existing), ["elektronikus"]);
  assert.deepEqual(findSimilarTags("metal", existing), ["metál"]);
  assert.deepEqual(findSimilarTags("rocks", existing), ["rock"]);
  assert.deepEqual(findSimilarTags("hop", existing), []);
  assert.deepEqual(findSimilarTags("rock", existing), [], "a pontosan egyező nem „hasonló”");
  assert.deepEqual(findSimilarTags("jazz", existing), []);
});

test("cleanSpotifyTitle és coreTitle", () => {
  assert.equal(cleanSpotifyTitle("Bohemian Rhapsody - Remastered 2011"), "Bohemian Rhapsody");
  assert.equal(cleanSpotifyTitle("Heroes - 2017 Remaster"), "Heroes");
  assert.equal(cleanSpotifyTitle("Song (Remastered 2009)"), "Song");
  assert.equal(cleanSpotifyTitle("Despacito - Remix"), "Despacito - Remix");
  assert.equal(coreTitle("Despacito - Remix"), "despacito");
  assert.equal(coreTitle("Hoztam virágot (Live) feat. X"), "hoztam viragot");
});

test("splitArtists és compareWithSpotify", () => {
  assert.deepEqual(splitArtists("Luis Fonsi, Daddy Yankee & Justin Bieber feat. X"), ["luis fonsi", "daddy yankee", "justin bieber", "x"]);
  const sp = { title: "Despacito - Remix", artist: "Luis Fonsi, Daddy Yankee, Justin Bieber" };
  assert.deepEqual(compareWithSpotify({ title: "Despacito", artist: "Luis Fonsi" }, sp), { title: true, artist: true });
  assert.deepEqual(compareWithSpotify({ title: "Despacitó", artist: "Fonsi" }, sp), { title: true, artist: false });
  assert.deepEqual(compareWithSpotify({ title: "Bohemian Rhapsody", artist: "The Queen" }, { title: "Bohemian Rhapsody - Remastered 2011", artist: "Queen" }), { title: true, artist: true });
  assert.deepEqual(compareWithSpotify({ title: "Never Gonna Give You Up", artist: "Rick Astley" }, { title: "Take On Me", artist: "a-ha" }), { title: false, artist: false });
  assert.equal(compareWithSpotify({ title: "Earth Wind and Fire", artist: "Earth, Wind & Fire" }, { title: "x", artist: "Earth, Wind & Fire" }).artist, true);
});
