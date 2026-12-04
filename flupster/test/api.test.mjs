import test from "node:test";
import assert from "node:assert/strict";
import { createListsHandler, verifyTurnstile } from "../lib/api.mjs";
import { memoryStore } from "./helpers.mjs";

const SONG = {
  url: "https://open.spotify.com/intl-hu/track/4uLU6hMCjMI75M1A2tKUQC?si=x",
  title: "Never Gonna Give You Up",
  artist: "Rick Astley",
  releaseYear: "1987",
};

function setup({ captchaOk = true } = {}) {
  const store = memoryStore();
  const calls = [];
  const clock = { now: new Date("2026-12-04T10:00:00Z") };
  const handler = createListsHandler({
    store: () => store,
    verifyCaptcha: async (token, ip) => {
      calls.push({ token, ip });
      return { success: captchaOk && token === "ok" };
    },
    now: () => clock.now,
  });
  return { store, calls, handler, clock };
}

const post = (body) =>
  new Request("https://flupster.apasupa.com/api/lists", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (path) => new Request(`https://flupster.apasupa.com${path}`);

test("POST → GET egy lista → GET összes", async () => {
  const { handler, calls } = setup();
  const res = await handler(post({ name: "80-as évek", songs: [SONG], captchaToken: "ok" }), { ip: "1.2.3.4" });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.deepEqual(created, {
    slug: "80-as-evek",
    name: "80-as évek",
    count: 1,
    uploadedAt: "2026-12-04T10:00:00.000Z",
    updated: false,
    url: "https://flupster.apasupa.com/api/lists/80-as-evek",
  });
  assert.deepEqual(calls, [{ token: "ok", ip: "1.2.3.4" }]);

  const one = await handler(get("/api/lists/80-as-evek"), { params: { slug: "80-as-evek" } });
  assert.equal(one.status, 200);
  assert.equal(one.headers.get("access-control-allow-origin"), "*");
  assert.equal(one.headers.get("cache-control"), "no-cache");
  assert.deepEqual(await one.json(), {
    name: "80-as évek",
    uploadedAt: "2026-12-04T10:00:00.000Z",
    songs: [{ ...SONG, url: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", releaseYear: 1987 }],
  });

  const all = await handler(get("/api/lists"), {});
  assert.deepEqual((await all.json()).lists, [
    {
      slug: "80-as-evek",
      name: "80-as évek",
      count: 1,
      uploadedAt: "2026-12-04T10:00:00.000Z",
      createdAt: "2026-12-04T10:00:00.000Z",
      url: "https://flupster.apasupa.com/api/lists/80-as-evek",
    },
  ]);
});

test("captcha nélkül vagy rossz captchával 403, és nem ment", async () => {
  const { handler, store } = setup({ captchaOk: false });
  assert.equal((await handler(post({ name: "a", songs: [SONG] }), {})).status, 403);
  assert.equal((await handler(post({ name: "a", songs: [SONG], captchaToken: "ok" }), {})).status, 403);
  assert.equal(store.data.size, 0);
});

test("formátumhiba 422 részletekkel", async () => {
  const { handler, store } = setup();
  const res = await handler(post({ name: "a", songs: [{ ...SONG, releaseYear: "régen" }], captchaToken: "ok" }), {});
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.match(body.details[0], /^1\. dal: .*releaseYear/);
  assert.equal(store.data.size, 0);
});

test("azonos (slug szerint) név megerősítés nélkül 409, a captcha nem fogy el", async () => {
  const { handler, store, calls } = setup();
  await handler(post({ name: "Buli", songs: [SONG], captchaToken: "ok" }), {});
  const res = await handler(post({ name: "búli!", songs: [SONG, SONG], captchaToken: "ok" }), {});
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), {
    error: "Már van lista ezzel a névvel: „Buli”.",
    code: "exists",
    existing: { slug: "buli", name: "Buli", count: 1, uploadedAt: "2026-12-04T10:00:00.000Z" },
  });
  assert.equal(calls.length, 1, "a 409 előtt nem hívja a captcha-ellenőrzést");
  assert.equal(JSON.parse(store.data.get("buli").value).songs.length, 1);
});

test("overwrite: true felülírja, új feltöltési idővel, a létrehozás ideje marad", async () => {
  const { handler, store, clock } = setup();
  await handler(post({ name: "Buli", songs: [SONG], captchaToken: "ok" }), {});
  clock.now = new Date("2026-12-05T08:30:00Z");
  const res = await handler(post({ name: "búli", songs: [SONG, { ...SONG, url: "spotify:track:2WfaOiMkCvy7F5fcp2zZ8L" }], captchaToken: "ok", overwrite: true }), {});
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.updated, true);
  assert.equal(body.uploadedAt, "2026-12-05T08:30:00.000Z");
  assert.deepEqual(store.data.get("buli").metadata, {
    name: "búli",
    count: 2,
    createdAt: "2026-12-04T10:00:00.000Z",
    uploadedAt: "2026-12-05T08:30:00.000Z",
  });
  const one = await (await handler(get("/api/lists/buli"), { params: { slug: "buli" } })).json();
  assert.equal(one.uploadedAt, "2026-12-05T08:30:00.000Z");
  assert.equal(one.songs.length, 2);
});

test("felülírásnál is kell érvényes captcha", async () => {
  const { handler, store } = setup();
  await handler(post({ name: "Buli", songs: [SONG], captchaToken: "ok" }), {});
  const res = await handler(post({ name: "Buli", songs: [SONG, SONG], captchaToken: "rossz", overwrite: true }), {});
  assert.equal(res.status, 403);
  assert.equal(store.data.get("buli").metadata.count, 1);
});

test("régi (uploadedAt nélküli) lista: a létrehozás ideje a verzió; a lista legújabb elöl", async () => {
  const { handler, store } = setup();
  const song = { url: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", title: "A", artist: "B", releaseYear: 1987 };
  store.data.set("regi", {
    value: JSON.stringify({ name: "Régi", songs: [song] }),
    metadata: { name: "Régi", count: 1, createdAt: "2026-12-01T00:00:00.000Z" },
  });
  await handler(post({ name: "Új", songs: [SONG], captchaToken: "ok" }), {});
  const { lists } = await (await handler(get("/api/lists"), {})).json();
  assert.deepEqual(lists.map((l) => [l.slug, l.uploadedAt]), [
    ["uj", "2026-12-04T10:00:00.000Z"],
    ["regi", "2026-12-01T00:00:00.000Z"],
  ]);
  const one = await (await handler(get("/api/lists/regi"), { params: { slug: "regi" } })).json();
  assert.equal(one.uploadedAt, "2026-12-01T00:00:00.000Z");
});

test("hibás JSON 400, túl nagy kérés 413, ismeretlen lista 404, rossz metódus 405", async () => {
  const { handler } = setup();
  assert.equal((await handler(post("{nem json"), {})).status, 400);
  assert.equal((await handler(post("x".repeat(1_000_001)), {})).status, 413);
  assert.equal((await handler(get("/api/lists/nincs"), { params: { slug: "nincs" } })).status, 404);
  assert.equal((await handler(get("/api/lists/../x"), { params: { slug: "../x" } })).status, 404);
  const del = await handler(new Request("https://x/api/lists", { method: "DELETE" }), {});
  assert.equal(del.status, 405);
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
