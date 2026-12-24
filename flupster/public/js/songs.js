// „Dalok”: a közös dalkészlet szűrővel, rendezéssel, tömeges műveletekkel, és a dal
// szerkesztő/felvevő ablaka (Spotify-egyeztetés, évkeresés, tagek, listák). Egy dal adatait
// (cím, előadó, év) csak a feltöltője módosíthatja; tagelni és listára tenni bárki bármelyiket.

import { el, modal, confirmDialog, promptDialog, toast, fill, busy } from "./dom.js";
import { api } from "./client.js";
import { state, subscribe, reloadSongsAndLists, songById } from "./store.js";
import { tagPicker, tagChips } from "./tagpicker.js";
import { filterBar, tagFilter } from "./filters.js";
import { quickLookupSpotify, quickLookupYear, runChecks, sourceLabel } from "./checks.js";
import { filterSongs, sortSongs, NO_TAG, NO_LIST } from "../lib/filter.js";
import { spotifyTrackId, validateName, validateSong } from "../lib/songs.js";
import { compareWithSpotify, songKey } from "../lib/match.js";

const view = {
  filter: { q: "", from: "", to: "", tags: [], listId: "", mine: false },
  sort: { key: "createdAt", dir: -1 },
  selected: new Set(),
};

const trackUrl = (s) => `https://open.spotify.com/track/${s.spotifyId}`;
const uploader = (s) => (s.mine ? "te" : s.owner ?? "(becenév nélkül)");
// Törölni csak a saját, más listáján nem szereplő dalt lehet (az adatbázis is így engedi).
const deletable = (s) => s.mine && !s.usedByOthers;

// ---- Nézet -------------------------------------------------------------------------------

export function renderSongs(container) {
  const q = el("input", { type: "search", placeholder: "Cím vagy előadó…", "aria-label": "Keresés címre vagy előadóra" });
  const from = el("input", { type: "text", inputmode: "numeric", maxlength: 4, placeholder: "től", class: "year-input", "aria-label": "Évtől" });
  const to = el("input", { type: "text", inputmode: "numeric", maxlength: 4, placeholder: "ig", class: "year-input", "aria-label": "Évig" });
  const tags = tagFilter({
    onChange: (value) => {
      view.filter.tags = value;
      render();
    },
  });
  const list = el("select", { "aria-label": "Lista" });
  const mineBox = el("input", { type: "checkbox" });
  mineBox.addEventListener("change", () => {
    view.filter.mine = mineBox.checked;
    render();
  });
  const summary = el("p", { class: "hint", role: "status" });
  const bulk = el("div", { class: "bulk", hidden: true });
  const tbody = el("tbody");
  const allBox = el("input", { type: "checkbox", "aria-label": "Mind kijelölése" });
  const headers = [
    ["title", "Cím"], ["artist", "Előadó"], ["releaseYear", "Év"],
  ].map(([key, label]) => {
    const btn = el("button", { type: "button", class: "sort", onclick: () => setSort(key) }, label);
    return { key, th: el("th", { "aria-sort": "none" }, btn), btn };
  });

  const bindFilter = (input, key) => input.addEventListener("input", () => {
    view.filter[key] = input.value;
    render();
  });
  bindFilter(q, "q");
  bindFilter(from, "from");
  bindFilter(to, "to");
  bindFilter(list, "listId");

  const bar = filterBar({
    search: q,
    fields: [
      el("div", { class: "toolbar" },
        el("span", { class: "year-range" }, "Év:", from, "–", to),
        list,
        el("label", { class: "check toggle" }, mineBox, "Csak a saját feltöltéseim"),
      ),
      tags.node,
    ],
    onClear: clearFilters,
  });

  fill(container,
    el("div", { class: "actions" },
      el("button", { class: "btn", type: "button", onclick: () => openSongEditor() }, "+ Új dal"),
    ),
    bar.node,
    summary,
    bulk,
    el("div", { class: "table-scroll" },
      el("table", { class: "songs" },
        el("thead", {}, el("tr", {},
          el("th", { class: "pick" }, allBox),
          headers.map((h) => h.th),
          el("th", {}, "Tagek"),
          el("th", {}, "Listáim"),
          el("th", {}, "Feltöltő"),
          el("th", {}, el("span", { class: "sr-only" }, "Műveletek")),
        )),
        tbody,
      ),
    ),
  );

  function clearFilters() {
    view.filter = { q: "", from: "", to: "", tags: [], listId: "", mine: false };
    for (const i of [q, from, to, list]) i.value = "";
    tags.clear();
    mineBox.checked = false;
    render();
  }

  function setSort(key) {
    view.sort = view.sort.key === key ? { key, dir: -view.sort.dir } : { key, dir: 1 };
    render();
  }

  allBox.addEventListener("change", () => {
    const visible = currentRows();
    for (const s of visible) allBox.checked ? view.selected.add(s.id) : view.selected.delete(s.id);
    render();
  });

  const currentRows = () => sortSongs(filterSongs(state.songs, view.filter), view.sort.key, view.sort.dir);

  function renderSelects() {
    const usedTags = [...new Set(state.songs.flatMap((s) => s.tags))].sort((a, b) => a.localeCompare(b, "hu"));
    tags.setOptions([...usedTags.map((t) => ({ value: t, label: t })), { value: NO_TAG, label: "Tag nélkül" }]);
    fill(list,
      el("option", { value: "" }, "Minden lista"),
      el("option", { value: NO_LIST }, "Egyik listán sem"),
      state.lists.map((l) => el("option", { value: l.id }, l.name)),
    );
    list.value = state.lists.some((l) => l.id === view.filter.listId) || view.filter.listId === NO_LIST ? view.filter.listId : "";
    view.filter.tags = tags.value;
    view.filter.listId = list.value;
  }

  function render() {
    // A kijelölésből kiesnek a törölt dalok.
    for (const id of view.selected) if (!songById(id)) view.selected.delete(id);
    const rows = currentRows();
    const f = view.filter;
    bar.setCount([f.from || f.to, f.listId, f.mine].filter(Boolean).length + f.tags.length);
    for (const h of headers) {
      const active = view.sort.key === h.key;
      h.th.setAttribute("aria-sort", active ? (view.sort.dir > 0 ? "ascending" : "descending") : "none");
      h.btn.dataset.dir = active ? (view.sort.dir > 0 ? "↑" : "↓") : "";
    }
    const listName = new Map(state.lists.map((l) => [l.id, l.name]));
    summary.textContent = state.songs.length
      ? `${rows.length} / ${state.songs.length} dal`
      : "Még nincs dal. Vegyél fel egyet az „Új dal” gombbal, vagy importálj táblázatból.";
    fill(tbody,
      ...rows.map((s) =>
        el("tr", { class: view.selected.has(s.id) ? "selected" : "" },
          el("td", { class: "pick" },
            el("input", {
              type: "checkbox",
              checked: view.selected.has(s.id),
              "aria-label": `${s.title} kijelölése`,
              onchange: (e) => {
                e.target.checked ? view.selected.add(s.id) : view.selected.delete(s.id);
                render();
              },
            }),
          ),
          el("td", {}, el("a", { href: trackUrl(s), target: "_blank", rel: "noopener" }, s.title)),
          el("td", {}, s.artist),
          el("td", { class: "year" }, String(s.releaseYear), s.yearSource !== "manual" ? el("span", { class: "badge", title: `Forrás: ${sourceLabel(s.yearSource)}` }, s.yearSource === "musicbrainz" ? "MB" : "DC") : null),
          el("td", {}, tagChips(s.tags)),
          el("td", { class: "meta" }, s.listIds.map((id) => listName.get(id)).filter(Boolean).join(", ")),
          el("td", { class: "meta" }, uploader(s)),
          el("td", {}, el("button", { type: "button", class: "btn secondary", onclick: () => openSongEditor(s) }, s.mine ? "Szerkesztés" : "Megnyitás")),
        ),
      ),
    );
    const visibleSelected = rows.filter((s) => view.selected.has(s.id)).length;
    allBox.checked = rows.length > 0 && visibleSelected === rows.length;
    allBox.indeterminate = visibleSelected > 0 && visibleSelected < rows.length;
    renderBulk();
  }

  function renderBulk() {
    const ids = [...view.selected];
    bulk.hidden = ids.length === 0;
    if (!ids.length) return;
    fill(bulk,
      el("strong", {}, `${ids.length} kijelölve`),
      el("button", { type: "button", class: "btn secondary", onclick: () => bulkAddTags(ids) }, "Tag hozzáadása"),
      el("button", { type: "button", class: "btn secondary", onclick: () => bulkRemoveTags(ids) }, "Tag levétele"),
      el("button", { type: "button", class: "btn secondary", onclick: () => bulkAddToList(ids) }, "Listára tesz"),
      el("button", { type: "button", class: "btn secondary", onclick: () => bulkNewList(ids) }, "Új lista ezekből"),
      el("button", { type: "button", class: "btn secondary", onclick: () => bulkCheck(ids) }, "Ellenőrzés (Spotify, év)"),
      el("button", { type: "button", class: "btn secondary danger-text", onclick: () => bulkDelete(ids) }, "Törlés"),
      el("button", { type: "button", class: "btn secondary ghost", onclick: () => { view.selected.clear(); render(); } }, "Kijelölés megszüntetése"),
    );
  }

  subscribe(() => {
    renderSelects();
    render();
  });
  renderSelects();
  render();
}

// ---- Tömeges műveletek -------------------------------------------------------------------

async function withBusy(fn, okMessage) {
  try {
    await busy(fn, "Mentés…");
    await reloadSongsAndLists();
    if (okMessage) toast(okMessage);
  } catch (err) {
    toast(err.message, "error");
    throw err;
  }
}

async function bulkAddTags(ids) {
  const picker = tagPicker();
  const r = await modal({
    title: `Tag hozzáadása (${ids.length} dal)`,
    body: [picker.node],
    buttons: [{ label: "Mégse", value: "cancel", kind: "secondary" }, { label: "Hozzáadás", value: "ok", submit: true }],
    validate: (v) => {
      if (v !== "ok") return null;
      picker.flush();
      if (picker.pending) return "Döntsd el, melyik tagot szeretnéd (lásd a javaslatot).";
      return picker.value.length ? null : "Adj meg legalább egy tagot.";
    },
    onOpen: (d) => d.querySelector("input")?.focus(),
  });
  if (r !== "ok") return;
  await withBusy(() => api("/api/songs/tags", { method: "POST", body: { ids, add: picker.value } }), "Tagek hozzáadva.");
}

async function bulkRemoveTags(ids) {
  const present = [...new Set(ids.flatMap((id) => songById(id)?.tags ?? []))].sort();
  if (!present.length) return toast("A kijelölt dalokon nincs tag.", "error");
  const boxes = present.map((t) => el("input", { type: "checkbox", value: t }));
  const r = await modal({
    title: `Tag levétele (${ids.length} dal)`,
    body: [el("div", { class: "check-list" }, present.map((t, i) => el("label", { class: "check" }, boxes[i], t)))],
    buttons: [{ label: "Mégse", value: "cancel", kind: "secondary" }, { label: "Levétel", value: "ok", submit: true }],
    validate: (v) => (v === "ok" && !boxes.some((b) => b.checked) ? "Jelölj ki legalább egy tagot." : null),
  });
  if (r !== "ok") return;
  const remove = boxes.filter((b) => b.checked).map((b) => b.value);
  await withBusy(() => api("/api/songs/tags", { method: "POST", body: { ids, remove } }), "Tagek levéve.");
}

async function bulkAddToList(ids) {
  if (!state.lists.length) return bulkNewList(ids);
  const select = el("select", {}, state.lists.map((l) => el("option", { value: l.id }, `${l.name} (${l.songIds.length} dal)`)));
  const r = await modal({
    title: `Listára tesz (${ids.length} dal)`,
    body: [el("label", { class: "field" }, el("span", {}, "Lista"), select), el("p", { class: "hint" }, "A listán már rajta lévő dalok nem kerülnek rá újra.")],
    buttons: [{ label: "Mégse", value: "cancel", kind: "secondary" }, { label: "Hozzáadás", value: "ok", submit: true }],
  });
  if (r !== "ok") return;
  const list = state.lists.find((l) => l.id === select.value);
  const songIds = [...new Set([...list.songIds, ...ids])];
  await withBusy(
    () => api(`/api/my/lists/${list.id}`, { method: "PATCH", body: { songIds } }),
    `${songIds.length - list.songIds.length} dal került a(z) „${list.name}” listára.`,
  );
}

async function bulkNewList(ids) {
  const name = await promptDialog(`Új lista (${ids.length} dal)`, {
    label: "A lista neve", placeholder: "pl. 80-as évek slágerei", maxlength: 80, okLabel: "Létrehozás",
    validate: (v) => validateName(v).error,
  });
  if (name == null) return;
  await withBusy(() => api("/api/my/lists", { method: "POST", body: { name, songIds: ids } }), `„${name.trim()}” létrehozva.`);
}

async function bulkDelete(ids) {
  const songs = ids.map(songById).filter(Boolean);
  const ok = songs.filter(deletable);
  const notMine = songs.filter((s) => !s.mine).length;
  const used = songs.filter((s) => s.mine && s.usedByOthers).length;
  const skipped = [
    notMine ? `${notMine} dalt más töltött fel` : null,
    used ? `${used} saját dalod más listáján is szerepel` : null,
  ].filter(Boolean).join(", ");
  if (!ok.length) return toast(`Ezek közül egyik sem törölhető: ${skipped}. Törölni csak a saját, más listáján nem szereplő dalt lehet.`, "error");
  const onLists = ok.filter((s) => s.listIds.length).length;
  const confirmed = await confirmDialog(
    `${ok.length} dal törlése a közös dalok közül.${onLists ? ` Ebből ${onLists} a listáidon is szerepel, onnan is lekerül.` : ""}${skipped ? ` Kimarad: ${skipped}.` : ""} Nem vonható vissza.`,
    { okLabel: "Törlés", danger: true },
  );
  if (!confirmed) return;
  const okIds = ok.map((s) => s.id);
  await withBusy(() => api("/api/songs/delete", { method: "POST", body: { ids: okIds } }), `${okIds.length} dal törölve.`);
  for (const id of okIds) view.selected.delete(id);
}

async function bulkCheck(ids) {
  const all = ids.map(songById).filter(Boolean);
  const songs = all.filter((s) => s.mine);
  if (!songs.length) return toast("A kijelöltek közül egyiket sem te töltötted fel: az adataikat csak a feltöltőjük javíthatja.", "error");
  if (songs.length < all.length) toast(`${all.length - songs.length} dalt más töltött fel, azokat kihagyom.`);
  const items = songs.map((s) => ({ key: s.id, url: trackUrl(s), title: s.title, artist: s.artist, releaseYear: s.releaseYear }));
  const decisions = await runChecks(items, { title: `Ellenőrzés (${items.length} dal)` });
  if (!decisions?.size) return;
  await withBusy(async () => {
    for (const [id, patch] of decisions) await api(`/api/songs/${id}`, { method: "PATCH", body: patch });
  }, `${decisions.size} dal frissítve.`);
}

// ---- Szerkesztő --------------------------------------------------------------------------

/** Új dal felvétele (song nélkül) vagy meglévő szerkesztése. */
export async function openSongEditor(song = null) {
  const isNew = !song;
  // Más feltöltötte: a cím, előadó és év csak olvasható; a tagek és a listák szerkeszthetők.
  const readOnly = !isNew && !song.mine;
  const input = (props) => el("input", { type: "text", autocomplete: "off", ...props });
  const url = input({ type: "url", value: song ? trackUrl(song) : "", disabled: !isNew, placeholder: "https://open.spotify.com/track/…" });
  const title = input({ value: song?.title ?? "", maxlength: 300, disabled: readOnly });
  const artist = input({ value: song?.artist ?? "", maxlength: 300, disabled: readOnly });
  const year = input({ value: song ? String(song.releaseYear) : "", inputmode: "numeric", maxlength: 4, class: "year-input", disabled: readOnly });
  const spotifyBox = el("div", { class: "lookup", "aria-live": "polite" });
  const yearBox = el("div", { class: "lookup", "aria-live": "polite" });
  const dupBox = el("div", { class: "lookup", "aria-live": "polite" });
  const picker = tagPicker({ value: song?.tags ?? [] });
  const listBoxes = state.lists.map((l) => el("input", { type: "checkbox", value: l.id, checked: Boolean(song?.listIds.includes(l.id)) }));
  let dialogRef;

  let yearSource = song?.yearSource ?? "manual";
  let spotify = null; // a link Spotify-adatai
  let keepMine = false; // eltérésnél a felhasználó a saját adatát választotta

  const set = (box, kind, ...content) => fill(box, content.length ? el("div", { class: `box ${kind}` }, content) : "");

  function renderSpotify() {
    if (!spotify) return;
    const desc = `„${spotify.cleanTitle}” – ${spotify.artist ?? "?"}${spotify.album ? ` · ${spotify.album}` : ""}${spotify.albumYear ? ` (${spotify.albumYear})` : ""}`;
    const cmp = compareWithSpotify(
      { title: title.value, artist: artist.value },
      { title: spotify.title, artist: spotify.artist ?? artist.value },
    );
    if ((cmp.title && cmp.artist) || keepMine) {
      set(spotifyBox, "ok", el("p", {}, keepMine ? "A beírt adat marad. Spotify: " : "Spotify: ", desc));
      return;
    }
    set(spotifyBox, "warn",
      el("p", {}, el("strong", {}, "A Spotify szerint ehhez a linkhez más dal tartozik: "), desc),
      el("p", {}, `Eltér: ${[!cmp.title && "a cím", !cmp.artist && "az előadó"].filter(Boolean).join(" és ")}. Jó linket adtál meg?`),
      el("div", { class: "copy-row" },
        el("button", { type: "button", class: "btn secondary", onclick: adoptSpotify }, "Spotify-adatok átvétele"),
        el("button", { type: "button", class: "btn secondary ghost", onclick: () => { keepMine = true; renderSpotify(); } }, "A beírt adat marad"),
      ),
    );
  }

  function adoptSpotify() {
    title.value = spotify.cleanTitle;
    if (spotify.artist) artist.value = spotify.artist;
    keepMine = false;
    renderSpotify();
    checkDuplicate();
    if (!year.value.trim()) findYear();
  }

  // Duplikátum előadó + cím szerint (más linkkel is): ugyanazt a dalt ne vegyük fel kétszer.
  let duplicate = null;
  function checkDuplicate() {
    duplicate = null;
    if (readOnly || !title.value.trim() || !artist.value.trim()) return set(dupBox);
    const key = songKey({ title: title.value, artist: artist.value });
    const id = spotifyTrackId(url.value);
    duplicate = state.songs.find((s) => s.id !== song?.id && s.spotifyId !== id && songKey(s) === key) ?? null;
    if (!duplicate) return set(dupBox);
    set(dupBox, "warn",
      el("p", {}, `Ez a dal már megvan a közös dalok között (más linkkel): „${duplicate.title}” – ${duplicate.artist} (${duplicate.releaseYear}), feltöltötte: ${uploader(duplicate)}.`),
      el("p", {}, "Ugyanaz az előadó és cím nem szerepelhet kétszer. Megnyitva tagelheted és a listáidra teheted."),
      el("button", { type: "button", class: "btn secondary", onclick: () => { const d = duplicate; dialogRef?.close(); openSongEditor(d); } }, "Megnyitás"),
    );
  }

  let urlTimer;
  /**
   * A link ellenőrzése és az üres mezők kitöltése: előbb a Spotify (cím, előadó), utána az év.
   * Közben az oldal le van tiltva; silent esetén (meglévő dal megnyitása) a háttérben fut, és
   * csak az eltérést jelzi.
   */
  async function checkUrl({ silent = false } = {}) {
    clearTimeout(urlTimer);
    if (!dialogRef?.open) return; // a késleltetés alatt bezárták az ablakot
    spotify = null;
    keepMine = false;
    const value = url.value.trim();
    if (!value) return set(spotifyBox);
    const id = spotifyTrackId(value);
    if (!id) return set(spotifyBox, "error", el("p", {}, "Ez nem Spotify dal linkje. A Spotifyban: Megosztás → Dal linkjének másolása (https://open.spotify.com/track/…)."));
    const existing = isNew && state.songs.find((s) => s.spotifyId === id);
    if (existing) {
      return set(spotifyBox, "warn",
        el("p", {}, `Ez a dal már megvan a közös dalok között: „${existing.title}” – ${existing.artist} (${existing.releaseYear}), feltöltötte: ${uploader(existing)}.`),
        el("p", {}, "Megnyitva tagelheted és a listáidra teheted."),
        el("button", { type: "button", class: "btn secondary", onclick: () => { dialogRef?.close(); openSongEditor(existing); } }, "Megnyitás"),
      );
    }
    if (silent) return querySpotify(value, false);
    await busy(async () => {
      const known = await querySpotify(value, true);
      // Ha a Spotify nem válaszolt, de a cím és az előadó kézzel megvan, az év attól még kereshető.
      if (known && !year.value.trim() && title.value.trim() && artist.value.trim()) await findYear();
    }, "Spotify-adatok lekérése…");
  }

  /** Visszaad: false, ha a link biztosan rossz, vagy közben átírták. */
  async function querySpotify(value, fillEmpty) {
    set(spotifyBox, "info", el("p", {}, "Spotify-adatok lekérése…"));
    try {
      const r = await quickLookupSpotify(value);
      if (url.value.trim() !== value) return false; // közben átírták
      spotify = r;
      if (fillEmpty && !title.value.trim()) title.value = r.cleanTitle;
      if (fillEmpty && !artist.value.trim() && r.artist) artist.value = r.artist;
      renderSpotify();
      checkDuplicate();
      return true;
    } catch (err) {
      if (url.value.trim() !== value) return false;
      const notFound = err.status === 404;
      set(spotifyBox, notFound ? "error" : "info", el("p", {}, notFound
        ? err.message
        : `A Spotify-adatok most nem érhetők el (${err.message}). Próbáld újra a „Spotify-adatok lekérése” gombbal, vagy töltsd ki kézzel.`));
      return !notFound;
    }
  }

  async function findYear() {
    const t = title.value.trim();
    const a = artist.value.trim();
    if (!t || !a) return set(yearBox, "info", el("p", {}, "Az évkereséshez add meg a címet és az előadót."));
    set(yearBox, "info", el("p", {}, "Eredeti megjelenési év keresése (MusicBrainz, Discogs)…"));
    try {
      // Az idejére letiltjuk az oldalt: közben ne lehessen az év mezőbe írni vagy menteni.
      const r = await busy(() => quickLookupYear(a, t), "Kiadási év keresése…");
      const albumNote = spotify?.albumYear ? ` A Spotify-album éve ${spotify.albumYear}, de az gyakran újrakiadás vagy válogatás.` : "";
      if (r.year == null) {
        return set(yearBox, "info", el("p", {}, `Nem találtam az eredeti évet. Add meg kézzel.${albumNote}`));
      }
      const current = Number.parseInt(year.value, 10);
      if (!year.value.trim()) {
        year.value = String(r.year);
        yearSource = r.source;
        set(yearBox, "ok", el("p", {}, `${sourceLabel(r.source)} szerint: ${r.year}. Beírtam.`));
      } else if (current === r.year) {
        yearSource = yearSource === "manual" ? r.source : yearSource;
        set(yearBox, "ok", el("p", {}, `${sourceLabel(r.source)} szerint is ${r.year}. ✓`));
      } else {
        set(yearBox, "warn",
          el("p", {}, `${sourceLabel(r.source)} szerint az eredeti megjelenés: ${r.year} (megadva: ${year.value}).${albumNote}`),
          el("div", { class: "copy-row" },
            el("button", { type: "button", class: "btn secondary", onclick: () => {
              year.value = String(r.year);
              yearSource = r.source;
              set(yearBox, "ok", el("p", {}, `${sourceLabel(r.source)}: ${r.year}. Átvéve.`));
            } }, `${r.year} átvétele`),
            el("button", { type: "button", class: "btn secondary ghost", onclick: () => set(yearBox, "ok", el("p", {}, `A megadott év (${year.value}) marad.`)) }, "Az enyém marad"),
          ),
        );
      }
    } catch (err) {
      set(yearBox, "info", el("p", {}, `Az évkeresés most nem sikerült (${err.message}). Próbáld újra az „Eredeti év keresése” gombbal, vagy add meg kézzel.`));
    }
  }

  if (isNew) {
    url.addEventListener("input", (e) => {
      clearTimeout(urlTimer);
      // Beillesztésnél azonnal, gépelésnél csak a szünetben.
      urlTimer = setTimeout(checkUrl, e.inputType === "insertFromPaste" ? 0 : 400);
    });
  }
  for (const f of [title, artist]) f.addEventListener("input", () => {
    keepMine = false;
    renderSpotify();
    checkDuplicate();
  });
  year.addEventListener("input", () => {
    yearSource = "manual";
    set(yearBox);
  });

  const body = [
    readOnly
      ? el("div", { class: "box info" },
          el("p", {}, `Ezt a dalt ${song.owner ? `${song.owner} töltötte fel` : "más töltötte fel"}: a címét, előadóját és évét csak ő módosíthatja. Tagelni és a listáidra tenni te is tudod.`))
      : null,
    el("div", { class: "field" },
      el("label", { for: "song-url" }, el("strong", {}, "Spotify link")),
      el("div", { class: "copy-row" },
        Object.assign(url, { id: "song-url" }),
        el("button", { type: "button", class: "btn secondary", onclick: () => checkUrl(), disabled: readOnly }, "Spotify-adatok lekérése"),
      ),
    ),
    spotifyBox,
    el("div", { class: "grid2" },
      el("label", { class: "field" }, el("span", {}, "Cím"), title),
      el("label", { class: "field" }, el("span", {}, "Előadó"), artist),
    ),
    dupBox,
    el("div", { class: "field" },
      el("label", { for: "song-year" }, el("strong", {}, "Megjelenés éve")),
      el("div", { class: "copy-row" },
        Object.assign(year, { id: "song-year" }),
        el("button", { type: "button", class: "btn secondary", onclick: findYear, disabled: readOnly }, "Eredeti év keresése"),
      ),
    ),
    yearBox,
    el("div", { class: "field" }, el("strong", {}, "Tagek"), picker.node),
    state.lists.length
      ? el("fieldset", { class: "field" }, el("legend", {}, el("strong", {}, "Listák")),
          el("div", { class: "check-list" }, state.lists.map((l, i) => el("label", { class: "check" }, listBoxes[i], l.name))))
      : null,
  ];

  let saved = false;
  const r = await modal({
    title: isNew ? "Új dal" : readOnly ? "Dal" : "Dal szerkesztése",
    wide: true,
    body,
    buttons: [
      { label: "Mégse", value: "cancel", kind: "secondary" },
      ...(isNew ? [{ label: "Mentés és új", value: "next", kind: "secondary", submit: true }] : []),
      { label: "Mentés", value: "ok", submit: true },
    ],
    validate: async (v) => {
      if (v !== "ok" && v !== "next") return null;
      picker.flush();
      if (picker.pending) return "Döntsd el, melyik tagot szeretnéd (lásd a javaslatot a tagoknál).";
      const { song: valid, errors } = validateSong({
        url: url.value, title: title.value, artist: artist.value, releaseYear: year.value, tags: picker.value,
      });
      if (errors) return `Javítsd: ${errors.join("; ")}.`;
      checkDuplicate();
      if (duplicate) return `Ez a dal már megvan: „${duplicate.title}” – ${duplicate.artist}. Nyisd meg azt, és tedd a listádra.`;
      if (spotify && !keepMine) {
        const cmp = compareWithSpotify(valid, { title: spotify.title, artist: spotify.artist ?? valid.artist });
        if (!cmp.title || !cmp.artist) return "A cím vagy az előadó eltér a Spotify adataitól: vedd át őket, vagy jelöld, hogy a beírt adat marad.";
      }
      try {
        await save(valid);
        saved = true;
        return null;
      } catch (err) {
        return err.message;
      }
    },
    onOpen: (d) => {
      dialogRef = d;
      (isNew ? url : readOnly ? picker.node.querySelector("input") ?? title : title).focus();
      if (!isNew && !readOnly) checkUrl({ silent: true });
    },
  });

  async function save(valid) {
    const wanted = new Set(listBoxes.filter((b) => b.checked).map((b) => b.value));
    let id = song?.id;
    if (isNew) {
      const res = await api("/api/songs", {
        method: "POST",
        body: { songs: [{ url: valid.url, title: valid.title, artist: valid.artist, releaseYear: valid.releaseYear, tags: valid.tags, yearSource }] },
      });
      const dup = res.duplicates?.[0]?.existing;
      if (dup) throw new Error(`Ez a dal már megvan: „${dup.title}” – ${dup.artist}${dup.owner ? ` (feltöltötte: ${dup.owner})` : ""}.`);
      if (res.skipped) throw new Error("Ez a dal már megvan a közös dalok között.");
      id = res.idBySpotifyId[valid.spotifyId];
    } else if (readOnly) {
      await api(`/api/songs/${id}`, { method: "PATCH", body: { tags: valid.tags } });
    } else {
      await api(`/api/songs/${id}`, {
        method: "PATCH",
        body: { title: valid.title, artist: valid.artist, releaseYear: valid.releaseYear, yearSource, tags: valid.tags },
      });
    }
    for (const l of state.lists) {
      const has = l.songIds.includes(id);
      if (has === wanted.has(l.id)) continue;
      const songIds = has ? l.songIds.filter((x) => x !== id) : [...l.songIds, id];
      await api(`/api/my/lists/${l.id}`, { method: "PATCH", body: { songIds } });
    }
  }

  if (saved) {
    await reloadSongsAndLists();
    toast(isNew ? `„${title.value.trim()}” felvéve.` : "Mentve.");
  }
  if (r === "next") openSongEditor();
}
