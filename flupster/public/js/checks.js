// Tömeges ellenőrzés: a Spotify-link címe/előadója és az eredeti megjelenési év
// (MusicBrainz, ha nincs: Discogs). Az eltéréseket táblázatban mutatja, és a felhasználó
// dönti el, melyik javaslatot veszi át. A dalokat nem módosítja, csak visszaadja a döntést.

import { el, modal, fill } from "./dom.js";
import { api } from "./client.js";
import { compareWithSpotify } from "../lib/match.js";
import { withTimeout } from "../lib/timeout.js";

const SPOTIFY_CONCURRENCY = 4;
const SOURCE_LABEL = { musicbrainz: "MusicBrainz", discogs: "Discogs" };
export const sourceLabel = (s) => SOURCE_LABEL[s] ?? "kézi";

const LOOKUP_TIMEOUT_MS = 5000; // a dal űrlapján ennyit várunk egy lekérdezésre

const lookupSpotify = (url, signal) =>
  api(`/api/lookup/spotify?url=${encodeURIComponent(url)}`, { signal });
const lookupYear = (artist, title, signal) =>
  api(`/api/lookup/year?${new URLSearchParams({ artist, title })}`, { signal });

// Az űrlap lekérdezései időkorláttal. A quick jelzi a szervernek, hogy ebbe a Discogsnak is bele
// kell férnie. A tömeges ellenőrzés (runChecks) korlát nélkül megy, ott az alaposság a fontosabb.
export const quickLookupSpotify = (url) => withTimeout((signal) => lookupSpotify(url, signal), LOOKUP_TIMEOUT_MS);
export const quickLookupYear = (artist, title) =>
  withTimeout((signal) => api(`/api/lookup/year?${new URLSearchParams({ artist, title, quick: "1" })}`, { signal }), LOOKUP_TIMEOUT_MS);

export const lookupPlaylist = (url) =>
  withTimeout((signal) => api(`/api/lookup/playlist?url=${encodeURIComponent(url)}`, { signal }), 9000);

/**
 * Az import lekérdezései (lib/verify.js). Az évet alaposan keresi; ha az egyszer nem sikerül (pl.
 * a MusicBrainz túlterhelt), onnantól gyors keresésre vált, amiben a Discogs is sorra kerül.
 */
export function importLookups() {
  let quick = false;
  return {
    spotify: quickLookupSpotify,
    async year(artist, title) {
      if (!quick) {
        try {
          return await withTimeout((signal) => lookupYear(artist, title, signal), 9000);
        } catch {
          quick = true;
        }
      }
      return quickLookupYear(artist, title);
    },
  };
}

/**
 * @param {Array<{ key, url, title, artist, releaseYear }>} items
 * @param {{ spotify?: boolean, year?: boolean, title?: string }} opts
 * @returns {Promise<Map<key, { title?, artist?, releaseYear?, yearSource? }> | null>}
 */
export async function runChecks(items, { spotify = true, year = true, title = "Ellenőrzés" } = {}) {
  const progress = el("p", { class: "hint", role: "status" });
  const summary = el("div", { class: "check-summary" });
  const tbody = el("tbody");
  const table = el("div", { class: "table-scroll" },
    el("table", { class: "checks" },
      el("thead", {}, el("tr", {}, el("th", {}, "Dal"), el("th", {}, "Eltérés"), el("th", {}, "Átveszem"))),
      tbody,
    ),
  );
  const selectAll = el("button", { type: "button", class: "btn secondary", hidden: true, onclick: () => {
    for (const c of tbody.querySelectorAll("input[type=checkbox]")) c.checked = true;
  } }, "Minden javaslat kijelölése");

  const rows = new Map(); // key → { checks: { spotify?: input, year?: input }, data }
  const counts = { spotifyDone: 0, yearDone: 0, notFound: 0, yearMissing: 0, errors: 0 };
  let stopped = false;

  const renderProgress = () => {
    const parts = [];
    if (spotify) parts.push(`Spotify: ${counts.spotifyDone}/${items.length}`);
    if (year) parts.push(`év: ${counts.yearDone}/${items.length}`);
    progress.textContent = `${parts.join(" · ")}${stopped ? " (leállítva)" : ""}`;
    const notes = [];
    if (counts.notFound) notes.push(`${counts.notFound} link nem létező Spotify dalra mutat`);
    if (counts.yearMissing) notes.push(`${counts.yearMissing} dalnál nem találtam évet`);
    if (counts.errors) notes.push(`${counts.errors} ellenőrzés nem sikerült (a szolgáltatás nem válaszolt)`);
    fill(summary, ...notes.map((n) => el("p", { class: "hint" }, n)));
    selectAll.hidden = !tbody.querySelector("input[type=checkbox]");
  };

  function addRow(item, kind, text, data) {
    let row = rows.get(item.key);
    if (!row) {
      row = { checks: {}, data: {}, cell: el("td"), pick: el("td") };
      rows.set(item.key, row);
      tbody.append(el("tr", {}, el("td", {}, el("strong", {}, item.title), el("br"), el("span", { class: "meta" }, `${item.artist} · ${item.releaseYear}`)), row.cell, row.pick));
    }
    row.cell.append(el("div", {}, text));
    if (data) {
      const input = el("input", { type: "checkbox", "aria-label": `${kind === "spotify" ? "Spotify-adatok" : "Év"} átvétele: ${item.title}` });
      row.checks[kind] = input;
      row.data[kind] = data;
      row.pick.append(el("label", { class: "check" }, input, kind === "spotify" ? "cím, előadó" : "év"));
    }
  }

  async function checkSpotify(item) {
    try {
      const r = await lookupSpotify(item.url);
      const cmp = compareWithSpotify(item, { title: r.title, artist: r.artist ?? item.artist });
      if (!cmp.title || !cmp.artist) {
        addRow(item, "spotify", `Spotify: „${r.cleanTitle}” – ${r.artist ?? "?"}`, {
          title: r.cleanTitle,
          ...(r.artist ? { artist: r.artist } : {}),
        });
      }
    } catch (err) {
      if (err.status === 404) {
        counts.notFound++;
        addRow(item, "spotify", "A Spotify nem ismer ilyen dalt: ellenőrizd a linket.");
      } else counts.errors++;
    }
    counts.spotifyDone++;
    renderProgress();
  }

  async function checkYear(item) {
    try {
      const r = await lookupYear(item.artist, item.title);
      if (r.year == null) counts.yearMissing++;
      else if (r.year !== item.releaseYear) {
        addRow(item, "year", `${sourceLabel(r.source)}: ${r.year} (megadva: ${item.releaseYear})`, { releaseYear: r.year, yearSource: r.source });
      }
    } catch {
      counts.errors++;
    }
    counts.yearDone++;
    renderProgress();
  }

  async function runAll() {
    if (spotify) {
      const queue = [...items];
      await Promise.all(Array.from({ length: SPOTIFY_CONCURRENCY }, async () => {
        while (queue.length && !stopped) await checkSpotify(queue.shift());
      }));
    }
    // Az évkeresés sorban megy: a MusicBrainz másodpercenként egy kérést enged.
    if (year) for (const item of items) {
      if (stopped) break;
      await checkYear(item);
    }
    stopBtn.hidden = true;
    progress.textContent += stopped ? "" : " – kész.";
    if (!rows.size) tbody.append(el("tr", {}, el("td", { colspan: 3 }, "Nincs eltérés.")));
  }

  const stopBtn = el("button", { type: "button", class: "btn secondary", onclick: () => {
    stopped = true;
    renderProgress();
  } }, "Leállítás");

  renderProgress();
  const run = runAll();
  const answer = await modal({
    title,
    wide: true,
    body: [
      el("p", {}, year ? "Az évkeresés dalonként kb. egy másodperc (a MusicBrainz korlátja miatt). Közben nyugodtan várhatsz, vagy leállíthatod." : ""),
      el("div", { class: "copy-row" }, progress, stopBtn),
      summary,
      table,
      selectAll,
    ],
    buttons: [
      { label: "Mégse", value: "cancel", kind: "secondary" },
      { label: "Kijelöltek átvétele", value: "ok", submit: true },
    ],
  });
  stopped = true;
  await run.catch(() => {});
  if (answer !== "ok") return null;
  const decisions = new Map();
  for (const [key, row] of rows) {
    const patch = {};
    for (const [kind, input] of Object.entries(row.checks)) if (input.checked) Object.assign(patch, row.data[kind]);
    if (Object.keys(patch).length) decisions.set(key, patch);
  }
  return decisions;
}
