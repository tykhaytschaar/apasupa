import test from "node:test";
import assert from "node:assert/strict";
import { withTimeout, TimeoutError } from "../public/lib/timeout.js";
import { createLookup, parsePlaylistEmbed, earliestDiscogsYear, earliestMusicBrainzYear, parseSpotifyPage, searchTitle } from "../lib/lookup.mjs";

const PAGE = `<html><head>
<meta property="og:title" content="Despacito - Remix"/>
<meta property="og:description" content="Luis Fonsi, Daddy Yankee, Justin Bieber · Despacito Feat. Justin Bieber (Remix) · Song · 2017"/>
<meta name="music:release_date" content="2017-04-17"/>
<meta name="music:musician_description" content="Luis Fonsi, Daddy Yankee, Justin Bieber"/>
</head></html>`;

test("parseSpotifyPage: cím, előadók, album, év; HTML-entitások", () => {
  assert.deepEqual(parseSpotifyPage(PAGE), {
    title: "Despacito - Remix",
    artist: "Luis Fonsi, Daddy Yankee, Justin Bieber",
    album: "Despacito Feat. Justin Bieber (Remix)",
    albumYear: 2017,
  });
  const ent = parseSpotifyPage('<meta property="og:title" content="Rock &amp; Roll &#x27;69&#39;"/><meta property="og:description" content="AC&#x2F;DC · Album · Song · 1980"/>');
  assert.deepEqual(ent, { title: "Rock & Roll '69'", artist: "AC/DC", album: "Album", albumYear: 1980 });
  assert.equal(parseSpotifyPage("<html></html>"), null);
});

test("searchTitle", () => {
  assert.equal(searchTitle("Bohemian Rhapsody - Remastered 2011"), "Bohemian Rhapsody");
  assert.equal(searchTitle("Song (Live) [Edit]"), "Song");
  assert.equal(searchTitle("(Untitled)"), "(Untitled)");
});

const rec = (title, artist, date, extra = {}) => ({ title, "artist-credit": [{ name: artist }], "first-release-date": date, ...extra });

test("earliestMusicBrainzYear: a cím és az előadó egyezik, a legkorábbi év; videó, feldolgozás, remix kimarad", () => {
  const recordings = [
    rec("Bohemian Rhapsody", "Queen", "1985-07-13"),
    rec("Bohemian Rhapsody", "Queen", "1975-11-21"),
    rec("Bohemian Rhapsody", "Queen", "1974", { video: true }),
    rec("Bohemian Rhapsody", "Panic! at the Disco", "1970"),
    rec("Bohemian Rhapsody (remix)", "Queen", "1972"),
    rec("Intro: Bohemian Rhapsody", "Queen", "1976-04-04"),
    rec("Bohemian Rhapsody", "Queen", undefined),
  ];
  assert.equal(earliestMusicBrainzYear(recordings, { artist: "Queen", title: "Bohemian Rhapsody" }).year, 1975);
  assert.equal(earliestMusicBrainzYear(recordings, { artist: "ABBA", title: "Bohemian Rhapsody" }), null);
});

test("earliestDiscogsYear: előadó egyezése a „Előadó - Cím” alakból, sorszámos előadónév", () => {
  const results = [
    { title: "Republic (3) - Hoztam Virágot", year: "1996" },
    { title: "Republic (3) - Best Of", year: "2004" },
    { title: "Valaki Más - Hoztam Virágot", year: "1990" },
    { title: "Republic (3) - X", year: "" },
  ];
  assert.equal(earliestDiscogsYear(results, { artist: "Republic" }).year, 1996);
});

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers ?? {} });
    for (const [re, respond] of routes) if (re.test(String(url))) return respond(String(url), calls.length);
    return new Response("nincs", { status: 500 });
  };
  return { impl, calls };
}

test("spotifyTrack: oldal → adatok, 404 → notFound, gyorstár", async () => {
  const { impl, calls } = fakeFetch([
    [/track\/4uLU6hMCjMI75M1A2tKUQC/, () => new Response(PAGE)],
    [/track\/0{22}/, () => new Response("", { status: 404 })],
  ]);
  const l = createLookup({ fetchImpl: impl });
  const r = await l.spotifyTrack("4uLU6hMCjMI75M1A2tKUQC");
  assert.equal(r.artist, "Luis Fonsi, Daddy Yankee, Justin Bieber");
  assert.equal(r.cleanTitle, "Despacito - Remix");
  await l.spotifyTrack("4uLU6hMCjMI75M1A2tKUQC");
  assert.equal(calls.length, 1, "másodszor a gyorstárból");
  assert.deepEqual(await l.spotifyTrack("0".repeat(22)), { notFound: true });
});

test("originalYear: MusicBrainz User-Agenttel, 503 után újrapróbál; nincs találat → Discogs", async () => {
  let t = 0;
  const sleeps = [];
  const { impl, calls } = fakeFetch([
    [/musicbrainz.*Bohemian/, (_, n) => (n === 1 ? new Response("", { status: 503 }) : Response.json({ count: 2, recordings: [rec("Bohemian Rhapsody", "Queen", "1975-11-21", { score: 100 })] }))],
    [/musicbrainz/, () => Response.json({ count: 0, recordings: [] })],
    [/discogs.*type=master/, () => Response.json({ results: [{ title: "Republic (3) - Hoztam Virágot", year: "1996" }] })],
  ]);
  const l = createLookup({ fetchImpl: impl, discogsToken: "tok", clock: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
  assert.deepEqual(
    (({ year, source }) => ({ year, source }))(await l.originalYear({ artist: "Queen", title: "Bohemian Rhapsody - Remastered 2011" })),
    { year: 1975, source: "musicbrainz" },
  );
  assert.equal(calls.length, 2);
  assert.match(calls[0].headers["User-Agent"], /^FlupsterImporter\/2\.0 \( https:\/\/flupster\.apasupa\.com \)$/);
  assert.match(decodeURIComponent(calls[0].url), /recording:"Bohemian Rhapsody" AND artist:"Queen"/);
  assert.ok(sleeps.length >= 1, "a 503 után vár");

  const hu = await l.originalYear({ artist: "Republic", title: "Hoztam virágot" });
  assert.deepEqual((({ year, source }) => ({ year, source }))(hu), { year: 1996, source: "discogs" });
  assert.equal(calls.at(-1).headers.Authorization, "Discogs token=tok");
});

test("originalYear: Discogs token nélkül nincs fallback; minden forrás hibás → unavailable", async () => {
  const { impl } = fakeFetch([[/musicbrainz/, () => Response.json({ count: 0, recordings: [] })]]);
  const l = createLookup({ fetchImpl: impl, sleep: async () => {} });
  assert.deepEqual(await l.originalYear({ artist: "X", title: "Y" }), { year: null, tried: ["musicbrainz"], errors: [] });

  const down = fakeFetch([[/musicbrainz/, () => new Response("", { status: 503 })]]);
  const l2 = createLookup({ fetchImpl: down.impl, sleep: async () => {} });
  await assert.rejects(l2.originalYear({ artist: "X", title: "Y" }), (e) => e.code === "unavailable");
});

test("withTimeout: időben kész → eredmény; lejár → TimeoutError és megszakított signal", async () => {
  assert.equal(await withTimeout(async () => 5, 50), 5);
  let signal;
  await assert.rejects(withTimeout((s) => { signal = s; return new Promise(() => {}); }, 10), TimeoutError);
  assert.equal(signal.aborted, true);
  await assert.rejects(withTimeout(async () => { throw new Error("saját hiba"); }, 50), /saját hiba/);
});

test("originalYear quick: a beragadt MusicBrainz után még a Discogs is sorra kerül 5 mp-en belül", async () => {
  const { impl } = fakeFetch([
    [/musicbrainz/, () => new Promise(() => {})],
    [/discogs/, () => Response.json({ results: [{ title: "Republic (3) - Hoztam Virágot", year: "1996" }] })],
  ]);
  const l = createLookup({ fetchImpl: impl, discogsToken: "tok" });
  const start = Date.now();
  const r = await l.originalYear({ artist: "Republic", title: "Hoztam virágot" }, { quick: true });
  assert.equal(r.year, 1996);
  assert.equal(r.source, "discogs");
  assert.ok(Date.now() - start < 4500);
});

const embed = (pageProps) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></html>`;
const track = (uri, title, subtitle) => ({ uri, title, subtitle, entityType: "track" });

test("parsePlaylistEmbed: dalok tisztított címmel, a nem dal elemek kimaradnak, 404 → null", () => {
  const r = parsePlaylistEmbed(embed({ state: { data: { entity: { name: "Buli", trackList: [
    track("spotify:track:4uLU6hMCjMI75M1A2tKUQC", "Song - 2009 Remaster", "A,\u00a0B"),
    track("spotify:episode:4uLU6hMCjMI75M1A2tKUQC", "Podcast", "X"),
  ] } } } }));
  assert.deepEqual(r, { name: "Buli", tracks: [{ spotifyId: "4uLU6hMCjMI75M1A2tKUQC", title: "Song", artist: "A, B" }], skipped: 1 });
  assert.equal(parsePlaylistEmbed(embed({ status: 404 })), null);
  assert.throws(() => parsePlaylistEmbed("<html></html>"), (e) => e.code === "unavailable");
});

test("spotifyPlaylist: 100 dalnál a teljes dalszámot is megnézi", async () => {
  const id = "37i9dQZF1DX4UtSsGT1Sbe";
  const many = Array.from({ length: 100 }, () => track("spotify:track:4uLU6hMCjMI75M1A2tKUQC", "S", "A"));
  const { impl, calls } = fakeFetch([
    [/embed\/playlist\/37i9/, () => new Response(embed({ state: { data: { entity: { name: "L", trackList: many } } } }))],
    [/embed\/playlist/, () => new Response(embed({ status: 404 }))],
    [/open\.spotify\.com\/playlist/, () => new Response('<meta name="music:song_count" content="150"/>')],
  ]);
  const l = createLookup({ fetchImpl: impl });
  const r = await l.spotifyPlaylist(id);
  assert.equal(r.total, 150);
  assert.equal(r.tracks.length, 100);
  assert.equal(calls.length, 2);
  assert.deepEqual(await l.spotifyPlaylist("0".repeat(22)), { notFound: true });
});
