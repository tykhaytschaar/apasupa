// „Dalaim”: a felhasználó dalai szűrővel, rendezéssel, tömeges műveletekkel, és a dal
// szerkesztő/felvevő ablaka (Spotify-egyeztetés, évkeresés, tagek, listák).

import { el, modal, confirmDialog, promptDialog, toast } from "./dom.js";
import { api } from "./client.js";
import { state, subscribe, reloadSongsAndLists, songById } from "./store.js";
import { tagPicker, tagChips } from "./tagpicker.js";
import { lookupSpotify, lookupYear, runChecks, sourceLabel } from "./checks.js";
import { filterSongs, sortSongs, NO_TAG, NO_LIST } from "../lib/filter.js";
import { spotifyTrackId, validateName, validateSong } from "../lib/songs.js";
import { compareWithSpotify } from "../lib/match.js";

const view = {
  filter: { q: "", from: "", to: "", tag: "", listId: "" },
  sort: { key: "createdAt", dir: -1 },
  selected: new Set(),
};

const trackUrl = (s) => `https://open.spotify.com/track/${s.spotifyId}`;

// ---- Nézet -------------------------------------------------------------------------------

export function renderSongs(container) {
  const q = el("input", { type: "search", placeholder: "Cím vagy előadó…", "aria-label": "Keresés címre vagy előadóra" });
  const from = el("input", { type: "text", inputmode: "numeric", maxlength: 4, placeholder: "től", class: "year-input", "aria-label": "Évtől" });
  const to = el("input", { type: "text", inputmode: "numeric", maxlength: 4, placeholder: "ig", class: "year-input", "aria-label": "Évig" });
  const tag = el("select", { "aria-label": "Tag" });
  const list = el("select", { "aria-label": "Lista" });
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
  bindFilter(tag, "tag");
  bindFilter(list, "listId");

  container.replaceChildren(
    el("div", { class: "toolbar" },
      el("button", { class: "btn", type: "button", onclick: () => openSongEditor() }, "+ Új dal"),
      q,
      el("span", { class: "year-range" }, "Év:", from, "–", to),
      tag,
      list,
      el("button", { class: "btn secondary", type: "button", onclick: clearFilters }, "Szűrők törlése"),
    ),
    summary,
    bulk,
    el("div", { class: "table-scroll" },
      el("table", { class: "songs" },
        el("thead", {}, el("tr", {},
          el("th", { class: "pick" }, allBox),
          headers.map((h) => h.th),
          el("th", {}, "Tagek"),
          el("th", {}, "Listák"),
          el("th", {}, el("span", { class: "sr-only" }, "Műveletek")),
        )),
        tbody,
      ),
    ),
  );

  function clearFilters() {
    view.filter = { q: "", from: "", to: "", tag: "", listId: "" };
    for (const i of [q, from, to, tag, list]) i.value = "";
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
    tag.replaceChildren(
      el("option", { value: "" }, "Minden tag"),
      el("option", { value: NO_TAG }, "Tag nélkül"),
      usedTags.map((t) => el("option", { value: t }, t)),
    );
    tag.value = usedTags.includes(view.filter.tag) || view.filter.tag === NO_TAG ? view.filter.tag : "";
    list.replaceChildren(
      el("option", { value: "" }, "Minden lista"),
      el("option", { value: NO_LIST }, "Egyik listán sem"),
      state.lists.map((l) => el("option", { value: l.id }, l.name)),
    );
    list.value = state.lists.some((l) => l.id === view.filter.listId) || view.filter.listId === NO_LIST ? view.filter.listId : "";
    view.filter.tag = tag.value;
    view.filter.listId = list.value;
  }

  function render() {
    // A kijelölésből kiesnek a törölt dalok.
    for (const id of view.selected) if (!songById(id)) view.selected.delete(id);
    const rows = currentRows();
    for (const h of headers) {
      const active = view.sort.key === h.key;
      h.th.setAttribute("aria-sort", active ? (view.sort.dir > 0 ? "ascending" : "descending") : "none");
      h.btn.dataset.dir = active ? (view.sort.dir > 0 ? "↑" : "↓") : "";
    }
    const listName = new Map(state.lists.map((l) => [l.id, l.name]));
    summary.textContent = state.songs.length
      ? `${rows.length} / ${state.songs.length} dal`
      : "Még nincs dalod. Vegyél fel egyet az „Új dal” gombbal, vagy importálj táblázatból.";
    tbody.replaceChildren(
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
          el("td", {}, el("button", { type: "button", class: "btn secondary", onclick: () => openSongEditor(s) }, "Szerkesztés")),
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
    bulk.replaceChildren(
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
    await fn();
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
  const onLists = ids.filter((id) => songById(id)?.listIds.length).length;
  const ok = await confirmDialog(
    `${ids.length} dal törlése.${onLists ? ` Ebből ${onLists} listán is szerepel, onnan is lekerül.` : ""} Nem vonható vissza.`,
    { okLabel: "Törlés", danger: true },
  );
  if (!ok) return;
  await withBusy(() => api("/api/songs/delete", { method: "POST", body: { ids } }), `${ids.length} dal törölve.`);
  for (const id of ids) view.selected.delete(id);
}

async function bulkCheck(ids) {
  const songs = ids.map(songById).filter(Boolean);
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
  const input = (props) => el("input", { type: "text", autocomplete: "off", ...props });
  const url = input({ type: "url", value: song ? trackUrl(song) : "", disabled: !isNew, placeholder: "https://open.spotify.com/track/…" });
  const title = input({ value: song?.title ?? "", maxlength: 300 });
  const artist = input({ value: song?.artist ?? "", maxlength: 300 });
  const year = input({ value: song ? String(song.releaseYear) : "", inputmode: "numeric", maxlength: 4, class: "year-input" });
  const spotifyBox = el("div", { class: "lookup", "aria-live": "polite" });
  const yearBox = el("div", { class: "lookup", "aria-live": "polite" });
  const picker = tagPicker({ value: song?.tags ?? [] });
  const listBoxes = state.lists.map((l) => el("input", { type: "checkbox", value: l.id, checked: Boolean(song?.listIds.includes(l.id)) }));
  let dialogRef;

  let yearSource = song?.yearSource ?? "manual";
  let spotify = null; // a link Spotify-adatai
  let keepMine = false; // eltérésnél a felhasználó a saját adatát választotta

  const set = (box, kind, ...content) => box.replaceChildren(content.length ? el("div", { class: `box ${kind}` }, content) : "");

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
    if (!year.value.trim()) findYear();
  }

  let urlTimer;
  async function checkUrl() {
    spotify = null;
    keepMine = false;
    const value = url.value.trim();
    if (!value) return set(spotifyBox);
    const id = spotifyTrackId(value);
    if (!id) return set(spotifyBox, "error", el("p", {}, "Ez nem Spotify dal linkje. A Spotifyban: Megosztás → Dal linkjének másolása (https://open.spotify.com/track/…)."));
    const existing = isNew && state.songs.find((s) => s.spotifyId === id);
    if (existing) {
      return set(spotifyBox, "warn",
        el("p", {}, `Ez a dal már megvan a dalaid között: „${existing.title}” – ${existing.artist} (${existing.releaseYear}).`),
        el("button", { type: "button", class: "btn secondary", onclick: () => { dialogRef?.close(); openSongEditor(existing); } }, "Megnyitás"),
      );
    }
    set(spotifyBox, "info", el("p", {}, "Spotify-adatok lekérése…"));
    try {
      const r = await lookupSpotify(value);
      if (url.value.trim() !== value) return; // közben átírták
      spotify = r;
      if (isNew && !title.value.trim()) title.value = r.cleanTitle;
      if (isNew && !artist.value.trim() && r.artist) artist.value = r.artist;
      renderSpotify();
      if (isNew && !year.value.trim() && title.value.trim() && artist.value.trim()) findYear();
    } catch (err) {
      if (url.value.trim() !== value) return;
      set(spotifyBox, err.status === 404 ? "error" : "info", el("p", {}, err.status === 404 ? err.message : `A Spotify-adatok most nem érhetők el (${err.message}). Mentheted így is.`));
    }
  }

  async function findYear() {
    const t = title.value.trim();
    const a = artist.value.trim();
    if (!t || !a) return set(yearBox, "info", el("p", {}, "Az évkereséshez add meg a címet és az előadót."));
    set(yearBox, "info", el("p", {}, "Eredeti megjelenési év keresése (MusicBrainz, Discogs)…"));
    try {
      const r = await lookupYear(a, t);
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
      set(yearBox, "info", el("p", {}, `Az évkeresés most nem sikerült (${err.message}).`));
    }
  }

  if (isNew) {
    url.addEventListener("input", () => {
      clearTimeout(urlTimer);
      urlTimer = setTimeout(checkUrl, 400);
    });
  }
  for (const f of [title, artist]) f.addEventListener("input", () => {
    keepMine = false;
    renderSpotify();
  });
  year.addEventListener("input", () => {
    yearSource = "manual";
    set(yearBox);
  });

  const body = [
    el("label", { class: "field" }, el("span", {}, "Spotify link"), url),
    spotifyBox,
    el("div", { class: "grid2" },
      el("label", { class: "field" }, el("span", {}, "Cím"), title),
      el("label", { class: "field" }, el("span", {}, "Előadó"), artist),
    ),
    el("div", { class: "field" },
      el("label", { for: "song-year" }, el("strong", {}, "Megjelenés éve")),
      el("div", { class: "copy-row" },
        Object.assign(year, { id: "song-year" }),
        el("button", { type: "button", class: "btn secondary", onclick: findYear }, "Eredeti év keresése"),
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
    title: isNew ? "Új dal" : "Dal szerkesztése",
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
      (isNew ? url : title).focus();
      if (!isNew) checkUrl();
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
      if (res.skipped) throw new Error("Ez a dal már megvan a dalaid között.");
      id = res.idBySpotifyId[valid.spotifyId];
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
