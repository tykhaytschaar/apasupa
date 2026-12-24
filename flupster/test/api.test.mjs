import test from "node:test";
import assert from "node:assert/strict";
import { createApi, validateNickname, verifyTurnstile } from "../lib/api.mjs";
import { memoryDb } from "../lib/db/memory.mjs";

const ID1 = "4uLU6hMCjMI75M1A2tKUQC";
const ID2 = "2WfaOiMkCvy7F5fcp2zZ8L";
const ID3 = "0vza2CsUtpjydQVV2E4TOm";
const song = (id, extra = {}) => ({ url: `https://open.spotify.com/track/${id}`, title: `T ${id.slice(0, 3)}`, artist: "A", releaseYear: 1987, ...extra });

function setup({ captchaOk = true } = {}) {
  const clock = { now: new Date("2026-12-07T10:00:00Z") };
  const db = memoryDb({ now: () => clock.now, fixedCode: "123456" });
  const captchaCalls = [];
  const lookupCalls = [];
  const handler = createApi({
    db,
    verifyCaptcha: async (token, ip) => {
      captchaCalls.push({ token, ip });
      return { success: captchaOk && token === "ok" };
    },
    lookup: {
      async spotifyTrack(id) {
        lookupCalls.push(["spotify", id]);
        return id === ID3 ? { notFound: true } : { title: "Song - 2011 Remaster", cleanTitle: "Song", artist: "Artist", album: "X", albumYear: 2011 };
      },
      async spotifyPlaylist(id) {
        return id === ID3 ? { notFound: true } : { name: "Buli", tracks: [{ spotifyId: ID1, title: "Song", artist: "Artist" }], skipped: 0, total: 1 };
      },
      async originalYear(q) {
        lookupCalls.push(["year", q]);
        return { year: 1975, source: "musicbrainz" };
      },
    },
    turnstileSiteKey: "site",
  });
  const call = async (method, path, { body, token, ip } = {}) => {
    const res = await handler(
      new Request(`https://flupster.apasupa.com${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }),
      { ip },
    );
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  const login = async (email, nickname) => {
    await call("POST", "/api/auth/code", { body: { email, captchaToken: "ok" } });
    const r = await call("POST", "/api/auth/verify", { body: { email, code: "123 456" } });
    assert.equal(r.status, 200);
    const token = r.body.session.accessToken;
    if (nickname) assert.equal((await call("PUT", "/api/me", { token, body: { nickname } })).status, 200);
    return token;
  };
  return { db, clock, call, login, captchaCalls, lookupCalls };
}

test("belépés: captcha, kód, munkamenet frissítése, profil", async () => {
  const { call, captchaCalls } = setup();
  assert.equal((await call("POST", "/api/auth/code", { body: { email: "x@y.hu" } })).status, 403);
  assert.equal((await call("POST", "/api/auth/code", { body: { email: "nem email", captchaToken: "ok" } })).status, 422);
  const sent = await call("POST", "/api/auth/code", { body: { email: " Anna@Example.com ", captchaToken: "ok" }, ip: "1.2.3.4" });
  assert.equal(sent.status, 200);
  assert.deepEqual(captchaCalls.at(-1), { token: "ok", ip: "1.2.3.4" });

  assert.equal((await call("POST", "/api/auth/verify", { body: { email: "anna@example.com", code: "000000" } })).status, 401);
  const ok = await call("POST", "/api/auth/verify", { body: { email: "anna@example.com", code: "123456" } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.profile, { email: "anna@example.com", nickname: null });

  const me = await call("GET", "/api/me", { token: ok.body.session.accessToken });
  assert.equal(me.body.profile.email, "anna@example.com");
  assert.equal((await call("GET", "/api/me")).status, 401);
  assert.equal((await call("GET", "/api/me", { token: "rossz" })).status, 401);

  const refreshed = await call("POST", "/api/auth/refresh", { body: { refreshToken: ok.body.session.refreshToken } });
  assert.equal(refreshed.status, 200);
  assert.notEqual(refreshed.body.session.accessToken, ok.body.session.accessToken);
  assert.equal((await call("POST", "/api/auth/refresh", { body: { refreshToken: ok.body.session.refreshToken } })).status, 401, "a refresh token egyszer használható");
});

test("becenév: érvényesség, egyediség (kis/nagybetű nem számít), törlés", async () => {
  const { call, login } = setup();
  const a = await login("a@x.hu", "Anna");
  const b = await login("b@x.hu");
  assert.equal((await call("PUT", "/api/me", { token: b, body: { nickname: "anna" } })).status, 409);
  assert.equal((await call("PUT", "/api/me", { token: b, body: { nickname: "x" } })).status, 422);
  assert.equal((await call("PUT", "/api/me", { token: a, body: { nickname: "  " } })).body.profile.nickname, null);
  assert.equal((await call("PUT", "/api/me", { token: b, body: { nickname: "anna" } })).status, 200);
  assert.deepEqual(validateNickname(" Kis  Pista "), { nickname: "Kis Pista" });
  assert.ok(validateNickname("<b>").error);
});

test("dalok: mentés, ismétlés kihagyása vagy frissítése, tagek, szerkesztés, törlés", async () => {
  const { call, login } = setup();
  const t = await login("a@x.hu");
  const first = await call("POST", "/api/songs", { token: t, body: { songs: [song(ID1, { tags: ["Rock"] }), song(ID2)] } });
  assert.equal(first.status, 200);
  assert.deepEqual([first.body.created, first.body.updated, first.body.skipped], [2, 0, 0]);

  const again = await call("POST", "/api/songs", { token: t, body: { songs: [song(ID1, { title: "Új cím" })] } });
  assert.deepEqual([again.body.created, again.body.skipped], [0, 1]);
  let list = (await call("GET", "/api/songs", { token: t })).body.songs;
  assert.equal(list.find((s) => s.spotifyId === ID1).title, "T 4uL", "skip: nem írja felül");

  const upd = await call("POST", "/api/songs", { token: t, body: { songs: [song(ID1, { title: "Új cím", tags: ["pop"] })], onExisting: "update" } });
  assert.equal(upd.body.updated, 1);
  list = (await call("GET", "/api/songs", { token: t })).body.songs;
  const s1 = list.find((s) => s.spotifyId === ID1);
  assert.equal(s1.title, "Új cím");
  assert.deepEqual(s1.tags, ["pop", "rock"]);

  const bad = await call("POST", "/api/songs", { token: t, body: { songs: [song(ID1, { releaseYear: "régen" })] } });
  assert.equal(bad.status, 422);
  assert.match(bad.body.details[0], /releaseYear/);

  const patch = await call("PATCH", `/api/songs/${s1.id}`, { token: t, body: { releaseYear: "1975", yearSource: "musicbrainz", tags: ["Disco"] } });
  assert.equal(patch.status, 200);
  list = (await call("GET", "/api/songs", { token: t })).body.songs;
  assert.deepEqual(
    (({ releaseYear, yearSource, tags }) => ({ releaseYear, yearSource, tags }))(list.find((s) => s.id === s1.id)),
    { releaseYear: 1975, yearSource: "musicbrainz", tags: ["disco"] },
  );
  assert.equal((await call("PATCH", `/api/songs/${s1.id}`, { token: t, body: { title: "" } })).status, 422);

  const ids = list.map((s) => s.id);
  await call("POST", "/api/songs/tags", { token: t, body: { ids, add: ["80s"], remove: ["disco"] } });
  list = (await call("GET", "/api/songs", { token: t })).body.songs;
  assert.deepEqual(list.map((s) => s.tags), [["80s"], ["80s"]]);

  const del = await call("POST", "/api/songs/delete", { token: t, body: { ids: [ids[0]] } });
  assert.equal(del.body.deleted, 1);
  assert.equal((await call("GET", "/api/songs", { token: t })).body.songs.length, 1);
});

test("közös dalkészlet: más dalát látni, tagelni, listára tenni lehet; adatát módosítani, törölni nem", async () => {
  const { call, login, clock } = setup();
  const a = await login("a@x.hu", "Anna");
  const b = await login("b@x.hu");
  await call("POST", "/api/songs", { token: a, body: { songs: [song(ID1)] } });
  const [shared] = (await call("GET", "/api/songs", { token: b })).body.songs;
  assert.deepEqual(
    (({ mine, owner, usedByOthers, listIds }) => ({ mine, owner, usedByOthers, listIds }))(shared),
    { mine: false, owner: "Anna", usedByOthers: false, listIds: [] },
  );

  const forbidden = await call("PATCH", `/api/songs/${shared.id}`, { token: b, body: { title: "X" } });
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.body.error, /feltöltője/);
  assert.equal((await call("PATCH", `/api/songs/${shared.id}`, { token: b, body: { tags: ["Rock"] } })).status, 200);
  await call("POST", "/api/songs/tags", { token: b, body: { ids: [shared.id], add: ["80s"] } });
  assert.deepEqual((await call("GET", "/api/songs", { token: a })).body.songs[0].tags, ["80s", "rock"]);

  // Ugyanaz a dal újra feltöltve: nem lesz belőle második, és a más adatát nem írja felül.
  for (const onExisting of ["skip", "update"]) {
    const r = await call("POST", "/api/songs", { token: b, body: { songs: [song(ID1, { title: "Más cím" })], onExisting } });
    assert.deepEqual([r.body.created, r.body.updated, r.body.skipped, r.body.others], [0, 0, 1, 1], onExisting);
    assert.equal(r.body.idBySpotifyId[ID1], shared.id);
  }
  assert.equal((await call("GET", "/api/songs", { token: b })).body.songs.length, 1);
  assert.equal((await call("GET", "/api/songs", { token: a })).body.songs[0].title, "T 4uL");

  const { list } = (await call("POST", "/api/my/lists", { token: b, body: { name: "Közös", songIds: [shared.id] } })).body;
  assert.ok(list);
  assert.deepEqual((await call("GET", "/api/songs", { token: b })).body.songs[0].listIds, [list.id]);
  assert.equal((await call("GET", "/api/songs", { token: a })).body.songs[0].usedByOthers, true);

  // A feltöltő javítása a más listáját is új verzióra emeli.
  clock.now = new Date(clock.now.getTime() + 60_000);
  assert.equal((await call("PATCH", `/api/songs/${shared.id}`, { token: a, body: { title: "Javított" } })).status, 200);
  const detail = (await call("GET", "/api/lists/kozos")).body;
  assert.equal(detail.uploadedAt, clock.now.toISOString());
  assert.equal(detail.songs[0].title, "Javított");

  assert.equal((await call("POST", "/api/songs/delete", { token: b, body: { ids: [shared.id] } })).body.deleted, 0, "nem a feltöltő");
  assert.equal((await call("POST", "/api/songs/delete", { token: a, body: { ids: [shared.id] } })).body.deleted, 0, "más listáján van");
  await call("PATCH", `/api/my/lists/${list.id}`, { token: b, body: { songIds: [] } });
  assert.equal((await call("POST", "/api/songs/delete", { token: a, body: { ids: [shared.id] } })).body.deleted, 1);
  assert.equal((await call("POST", "/api/my/lists", { token: b, body: { name: "Üres", songIds: [shared.id] } })).status, 422, "törölt dal");
});

test("listák: létrehozás egyedi sluggal, nyilvános katalógus készítővel, dalszámmal, tagekkel", async () => {
  const { call, login, clock } = setup();
  const a = await login("a@x.hu", "Anna");
  const b = await login("b@x.hu");
  await call("POST", "/api/songs", { token: a, body: { songs: [song(ID1, { tags: ["rock", "80s"] }), song(ID2, { tags: ["rock"] })] } });
  await call("POST", "/api/songs", { token: b, body: { songs: [song(ID3)] } });
  const aSongs = (await call("GET", "/api/songs", { token: a })).body.songs.filter((s) => s.mine);
  const bSongs = (await call("GET", "/api/songs", { token: b })).body.songs.filter((s) => s.mine);

  const la = await call("POST", "/api/my/lists", { token: a, body: { name: "80-as évek", songIds: [aSongs[1].id, aSongs[0].id] } });
  assert.equal(la.status, 201);
  assert.equal(la.body.list.slug, "80-as-evek");
  assert.equal(la.body.list.url, "https://flupster.apasupa.com/api/lists/80-as-evek");
  clock.now = new Date("2026-12-07T10:30:00Z");
  const lb = await call("POST", "/api/my/lists", { token: b, body: { name: "80-as Évek!", songIds: [bSongs[0].id] } });
  assert.equal(lb.status, 201, JSON.stringify(lb.body));
  assert.equal(lb.body.list.slug, "80-as-evek-2", "foglalt slug: sorszámot kap");
  await call("POST", "/api/my/lists", { token: b, body: { name: "Üres" } });

  const cat = await call("GET", "/api/lists");
  assert.equal(cat.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(cat.body.lists, [
    { slug: "80-as-evek-2", name: "80-as Évek!", owner: null, count: 1, tags: [], uploadedAt: "2026-12-07T10:30:00.000Z", createdAt: "2026-12-07T10:30:00.000Z", url: "https://flupster.apasupa.com/api/lists/80-as-evek-2" },
    { slug: "80-as-evek", name: "80-as évek", owner: "Anna", count: 2, tags: ["rock", "80s"], uploadedAt: "2026-12-07T10:00:00.000Z", createdAt: "2026-12-07T10:00:00.000Z", url: "https://flupster.apasupa.com/api/lists/80-as-evek" },
  ], "az üres lista nem látszik, a legutóbb változott elöl");

  const one = await call("GET", "/api/lists/80-as-evek");
  assert.equal(one.status, 200);
  assert.equal(one.headers.get("cache-control"), "no-cache");
  assert.deepEqual(one.body, {
    name: "80-as évek",
    owner: "Anna",
    uploadedAt: "2026-12-07T10:00:00.000Z",
    tags: ["rock", "80s"],
    songs: [
      { url: `https://open.spotify.com/track/${ID2}`, title: "T 2Wf", artist: "A", releaseYear: 1987, tags: ["rock"] },
      { url: `https://open.spotify.com/track/${ID1}`, title: "T 4uL", artist: "A", releaseYear: 1987, tags: ["80s", "rock"] },
    ],
  });
  // A webes felület teljes adata: belépés nélkül, minden dal és minden lista (az üres is), sorrendben.
  const lib = await call("GET", "/api/library");
  assert.equal(lib.status, 200);
  assert.equal(lib.body.songs.length, 3);
  const s1 = lib.body.songs.find((s) => s.spotifyId === ID1);
  assert.deepEqual(
    { owner: s1.owner, tags: s1.tags, title: s1.title, createdAt: s1.createdAt },
    { owner: "Anna", tags: ["80s", "rock"], title: "T 4uL", createdAt: "2026-12-07T10:00:00.000Z" },
  );
  assert.equal(s1.ownerId, lib.body.songs.find((s) => s.spotifyId === ID2).ownerId);
  assert.notEqual(s1.ownerId, lib.body.songs.find((s) => s.spotifyId === ID3).ownerId);
  const libList = lib.body.lists.find((l) => l.slug === "80-as-evek");
  assert.deepEqual(libList.songIds, [aSongs[1].id, aSongs[0].id], "a listán lévő sorrend megmarad");
  assert.equal(libList.owner, "Anna");
  assert.equal(libList.ownerId, s1.ownerId);
  assert.ok(lib.body.lists.some((l) => l.name === "Üres" && l.songIds.length === 0), "az üres lista is benne van");

  assert.equal((await call("GET", "/api/lists/nincs")).status, 404);
  assert.equal((await call("GET", "/api/lists/..%2Fx")).status, 404);
  assert.equal((await call("POST", "/api/lists", { body: {} })).status, 410);
});

test("duplikátum: előadó + cím szerint is (más linkkel), írásmódtól függetlenül", async () => {
  const { call, login } = setup();
  const a = await login("a@x.hu", "Anna");
  const b = await login("b@x.hu");
  await call("POST", "/api/songs", { token: a, body: { songs: [song(ID1, { title: "Hey Jude", artist: "The Beatles" })] } });
  const [jude] = (await call("GET", "/api/songs", { token: a })).body.songs;

  // Más link, ugyanaz a dal más írásmóddal; és a kérésen belüli ismétlés.
  const r = await call("POST", "/api/songs", {
    token: b,
    body: {
      songs: [
        song(ID2, { title: "hey jude - 2015 Remaster", artist: "Beatles" }),
        song(ID3, { title: "Új dal", artist: "B" }),
        song("1aaaaaaaaaaaaaaaaaaaaa", { title: "Új  dal!", artist: "b" }),
      ],
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.created, 1);
  assert.deepEqual(r.body.duplicates.map((d) => [d.title, d.existing.title, d.existing.owner ?? null]), [
    ["hey jude - 2015 Remaster", "Hey Jude", "Anna"],
    ["Új dal!", "Új dal", null],
  ]);
  assert.equal(r.body.idBySpotifyId[ID2], jude.id, "a duplikátum a meglévőre mutat");
  assert.equal(r.body.idBySpotifyId["1aaaaaaaaaaaaaaaaaaaaa"], r.body.idBySpotifyId[ID3]);
  assert.equal((await call("GET", "/api/library")).body.songs.length, 2);

  // Lista a duplikátumokból: a meglévő dalok kerülnek rá.
  const list = await call("POST", "/api/my/lists", { token: b, body: { name: "B", songIds: [...new Set(Object.values(r.body.idBySpotifyId))] } });
  assert.equal(list.status, 201);
  assert.equal(list.body.list.songIds.length, 2);

  // Átnevezéssel sem lehet duplikátumot csinálni; a saját címét viszont megtarthatja.
  const mine = (await call("GET", "/api/songs", { token: b })).body.songs.find((s) => s.mine);
  const clash = await call("PATCH", `/api/songs/${mine.id}`, { token: b, body: { title: "Hey Jude", artist: "the beatles" } });
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /Hey Jude.*Anna/);
  assert.equal((await call("PATCH", `/api/songs/${mine.id}`, { token: b, body: { title: "Új dal", releaseYear: 1990 } })).status, 200);
});

test("verzió: a lista uploadedAt-ja nő a dal, a tag, a sorrend és a név változásával, máskor nem", async () => {
  const { call, login, clock } = setup();
  const t = await login("a@x.hu");
  await call("POST", "/api/songs", { token: t, body: { songs: [song(ID1), song(ID2)] } });
  const [s1, s2] = (await call("GET", "/api/songs", { token: t })).body.songs;
  const { list } = (await call("POST", "/api/my/lists", { token: t, body: { name: "L", songIds: [s1.id] } })).body;
  const version = async () => (await call("GET", "/api/lists/l")).body.uploadedAt;
  const step = async (label, fn, changes) => {
    clock.now = new Date(clock.now.getTime() + 60_000);
    const before = await version();
    await fn();
    const after = await version();
    if (changes) assert.equal(after, clock.now.toISOString(), `${label}: új verzió`);
    else assert.equal(after, before, `${label}: marad a verzió`);
  };
  await step("listán nem lévő dal változik", () => call("PATCH", `/api/songs/${s2.id}`, { token: t, body: { title: "Más" } }), false);
  await step("listán lévő dal címe", () => call("PATCH", `/api/songs/${s1.id}`, { token: t, body: { title: "Másik" } }), true);
  await step("tag a listán lévő dalon", () => call("POST", "/api/songs/tags", { token: t, body: { ids: [s1.id], add: ["x"] } }), true);
  await step("dalok cseréje", () => call("PATCH", `/api/my/lists/${list.id}`, { token: t, body: { songIds: [s2.id, s1.id] } }), true);
  await step("átnevezés (a slug marad)", () => call("PATCH", `/api/my/lists/${list.id}`, { token: t, body: { name: "Új név" } }), true);
  assert.equal((await call("GET", "/api/lists/l")).body.name, "Új név");
  await step("dal törlése a listáról (dal törlésével)", () => call("POST", "/api/songs/delete", { token: t, body: { ids: [s2.id] } }), true);
  assert.equal((await call("GET", "/api/lists/l")).body.songs.length, 1);
});

test("listák: saját listák, törlés, idegen lista", async () => {
  const { call, login } = setup();
  const a = await login("a@x.hu");
  const b = await login("b@x.hu");
  const { list } = (await call("POST", "/api/my/lists", { token: a, body: { name: "Mienk" } })).body;
  assert.deepEqual((await call("GET", "/api/my/lists", { token: a })).body.lists.map((l) => l.name), ["Mienk"]);
  assert.deepEqual((await call("GET", "/api/my/lists", { token: b })).body.lists, []);
  assert.equal((await call("PATCH", `/api/my/lists/${list.id}`, { token: b, body: { name: "Övék" } })).status, 404);
  assert.equal((await call("DELETE", `/api/my/lists/${list.id}`, { token: b })).status, 404);
  assert.equal((await call("POST", "/api/my/lists", { token: a, body: { name: "!!!" } })).status, 422);
  assert.equal((await call("DELETE", `/api/my/lists/${list.id}`, { token: a })).status, 200);
  assert.deepEqual((await call("GET", "/api/my/lists", { token: a })).body.lists, []);
});

test("közös tagek: új tag, ismétlés, nyilvános lista használati számmal", async () => {
  const { call, login } = setup();
  const t = await login("a@x.hu");
  assert.equal((await call("POST", "/api/tags", { token: t, body: { name: " Magyar  Rock " } })).status, 201);
  const again = await call("POST", "/api/tags", { token: t, body: { name: "magyar rock" } });
  assert.deepEqual([again.status, again.body], [200, { name: "magyar rock", created: false }]);
  assert.equal((await call("POST", "/api/tags", { token: t, body: { name: "" } })).status, 422);
  assert.equal((await call("POST", "/api/tags", { body: { name: "x" } })).status, 401);
  await call("POST", "/api/songs", { token: t, body: { songs: [song(ID1, { tags: ["pop"] })] } });
  assert.deepEqual((await call("GET", "/api/tags")).body.tags, [{ name: "magyar rock", count: 0 }, { name: "pop", count: 1 }]);
});

test("lookup: belépés kell, Spotify-adatok, ismeretlen dal, év", async () => {
  const { call, login, lookupCalls } = setup();
  assert.equal((await call("GET", `/api/lookup/spotify?url=spotify:track:${ID1}`)).status, 401);
  const t = await login("a@x.hu");
  const sp = await call("GET", `/api/lookup/spotify?url=${encodeURIComponent(`https://open.spotify.com/intl-hu/track/${ID1}?si=x`)}`, { token: t });
  assert.deepEqual(sp.body, { spotifyId: ID1, title: "Song - 2011 Remaster", cleanTitle: "Song", artist: "Artist", album: "X", albumYear: 2011 });
  assert.equal((await call("GET", `/api/lookup/spotify?url=${ID3}`, { token: t })).status, 422);
  assert.equal((await call("GET", `/api/lookup/spotify?url=spotify:track:${ID3}`, { token: t })).status, 404);
  const y = await call("GET", "/api/lookup/year?artist=Queen&title=Bohemian%20Rhapsody", { token: t });
  assert.deepEqual(y.body, { year: 1975, source: "musicbrainz" });
  assert.deepEqual(lookupCalls.at(-1), ["year", { artist: "Queen", title: "Bohemian Rhapsody" }]);
  assert.equal((await call("GET", "/api/lookup/year?artist=Queen", { token: t })).status, 422);
});

test("hibás JSON 400, túl nagy kérés 413, ismeretlen végpont 404, rossz metódus 405, config", async () => {
  const { call, login } = setup();
  const t = await login("a@x.hu");
  assert.equal((await call("POST", "/api/songs", { token: t, body: "{nem json" })).status, 400);
  assert.equal((await call("POST", "/api/songs", { token: t, body: "x".repeat(1_000_001) })).status, 413);
  assert.equal((await call("GET", "/api/semmi")).status, 404);
  assert.equal((await call("GET", "/api/songs/valami", { token: t })).status, 404);
  assert.equal((await call("DELETE", "/api/lists")).status, 405);
  assert.deepEqual((await call("GET", "/api/config")).body, { turnstileSiteKey: "site" });
});

test("verifyTurnstile: a siteverify válaszát adja vissza, titok nélkül hibát dob", async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: String(init.body) };
    return Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] });
  };
  const r = await verifyTurnstile("tok", "1.2.3.4", { secret: "s3cret", fetchImpl });
  assert.deepEqual(r, { success: false, errors: ["timeout-or-duplicate"] });
  assert.equal(sent.url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
  assert.equal(sent.body, "secret=s3cret&response=tok&remoteip=1.2.3.4");
  await assert.rejects(verifyTurnstile("tok", null, { fetchImpl }), /TURNSTILE_SECRET_KEY/);
});

test("lookup/playlist: belépés kell, rossz link, ismeretlen lista", async () => {
  const { call, login } = setup();
  const path = (u) => `/api/lookup/playlist?url=${encodeURIComponent(u)}`;
  assert.equal((await call("GET", path(`spotify:playlist:${ID1}`))).status, 401);
  const token = await login("a@x.hu");
  const ok = await call("GET", path(`https://open.spotify.com/playlist/${ID1}?si=x`), { token });
  assert.equal(ok.body.name, "Buli");
  assert.equal((await call("GET", path(`https://open.spotify.com/track/${ID1}`), { token })).status, 422);
  assert.equal((await call("GET", path(`spotify:playlist:${ID3}`), { token })).status, 404);
});
