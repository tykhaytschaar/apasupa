// „Listák”: mindenki listája egy helyen (amit az app is lát), szűrhetően; a sajátok
// szerkeszthetők. Egy lista saját nézetben nyílik (#lists/<id>): bal oldalt a listán lévő dalok,
// jobb oldalt a közös dalkészlet keresője. A változás a „Mentés”-sel egyben megy fel.
// Más listája csak olvasható.

import { el, confirmDialog, promptDialog, toast, formatTime, fill, busy } from "./dom.js";
import { api } from "./client.js";
import { state, subscribe, reloadSongsAndLists, songById, listById, applyList, removeList } from "./store.js";
import { tagChips } from "./tagpicker.js";
import { filterBar, tagFilter } from "./filters.js";
import { filterSongs, filterLists, sortSongs, NO_OWNER, NO_TAG } from "../lib/filter.js";
import { validateName } from "../lib/songs.js";

const MAX_RESULTS = 100;

/** A lista dalainak leggyakoribb tagjei (a nyilvános katalógus is így számolja). */
export function topTags(songIds, limit = 8) {
  const counts = new Map();
  for (const id of songIds) for (const t of songById(id)?.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([t]) => t);
}

const ownerLabel = (l) => (l.mine ? `${l.owner ?? "(nincs beceneved)"} (te)` : l.owner ?? "(becenév nélkül)");
const listHref = (id) => `#lists/${id}`;

/**
 * @param {HTMLElement} container
 * @param {{ loggedIn: () => boolean }} opts
 * @returns {{ show(id: string|null): void, canLeave(): Promise<boolean> }}
 */
export function renderLists(container, { loggedIn }) {
  const overview = el("div", {});
  const detail = el("div", { class: "list-detail", hidden: true });
  fill(container, overview, detail);

  // ---- Áttekintés ------------------------------------------------------------------------

  const q = el("input", { type: "search", placeholder: "Lista vagy készítő…", "aria-label": "Lista keresése" });
  const owner = el("select", { "aria-label": "Készítő" });
  const tags = tagFilter({ onChange: () => renderOverview() });
  const mineOnly = el("input", { type: "checkbox" });
  const newBtn = el("button", { class: "btn", type: "button", onclick: createList }, "+ Új lista");
  const mineLabel = el("label", { class: "check toggle" }, mineOnly, "Csak a sajátjaim");
  const ul = el("ul", { class: "cards" });
  const actions = el("div", { class: "actions" }, newBtn);
  const bar = filterBar({
    search: q,
    fields: [el("div", { class: "toolbar" }, owner, mineLabel), tags.node],
    onClear: () => {
      q.value = "";
      owner.value = "";
      mineOnly.checked = false;
      tags.clear();
      renderOverview();
    },
  });
  fill(overview,
    actions,
    bar.node,
    el("p", { class: "hint list-hint" }, "A listák nyilvánosak: az appban bárki letöltheti őket. Üres lista csak a készítőjének látszik."),
    ul,
  );
  for (const i of [q, owner, mineOnly]) i.addEventListener("input", renderOverview);

  function visibleLists() {
    return state.allLists
      .filter((l) => l.songIds.length || l.mine)
      .map((l) => ({ ...l, tags: topTags(l.songIds) }))
      .sort((a, b) => Number(b.mine) - Number(a.mine) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function renderSelects(lists) {
    const owners = [...new Set(lists.map((l) => l.owner ?? NO_OWNER))].sort((a, b) => a.localeCompare(b, "hu"));
    const usedTags = [...new Set(lists.flatMap((l) => l.tags))].sort((a, b) => a.localeCompare(b, "hu"));
    const keep = (sel, values) => (values.includes(sel.value) ? sel.value : "");
    const o = keep(owner, owners);
    fill(owner, el("option", { value: "" }, "Minden készítő"), owners.map((n) => el("option", { value: n }, n === NO_OWNER ? "(becenév nélkül)" : n)));
    tags.setOptions(usedTags.map((t) => ({ value: t, label: t })));
    owner.value = o;
  }

  function renderOverview() {
    const in_ = loggedIn();
    actions.hidden = !in_;
    mineLabel.hidden = !in_;
    if (!state.library) {
      fill(ul, el("li", { class: "loading", role: "status" }, el("span", { class: "busy-disc small", "aria-hidden": "true" }), "Listák betöltése…"));
      return;
    }
    const all = visibleLists();
    renderSelects(all);
    bar.setCount([owner.value, in_ && mineOnly.checked].filter(Boolean).length + tags.value.length);
    const shown = filterLists(all, { q: q.value, owner: owner.value || null, tags: tags.value })
      .filter((l) => !(in_ && mineOnly.checked) || l.mine);
    fill(ul,
      ...(shown.length
        ? shown.map((l) =>
            el("li", { class: `card${l.mine ? " mine" : ""}` },
              el("div", { class: "card-main" },
                el("h3", {}, el("a", { href: listHref(l.id) }, l.name)),
                el("p", { class: "meta" }, `${l.songIds.length} dal · készítő: ${ownerLabel(l)} · módosítva: ${formatTime(l.updatedAt)}`),
                tagChips(l.tags),
              ),
              el("div", { class: "card-actions" },
                l.mine
                  ? [
                      el("a", { class: "btn secondary", href: listHref(l.id) }, "Szerkesztés"),
                      el("button", { class: "btn secondary danger-text", type: "button", onclick: () => deleteList(l) }, "Törlés"),
                    ]
                  : el("a", { class: "btn secondary", href: listHref(l.id) }, "Megnyitás"),
              ),
            ),
          )
        : [el("li", { class: "hint" }, all.length ? "Nincs a szűrőnek megfelelő lista." : "Még nincs lista.")]),
    );
  }

  // ---- Egy lista ---------------------------------------------------------------------------

  let current = null; // a megnyitott lista azonosítója
  let draft = null; // { name, songIds } – a mentetlen állapot (csak a saját listán)
  const emptySearch = () => ({ q: "", tags: [], from: "", to: "", open: false });
  const searchState = emptySearch();

  const listFields = (l) => ({ name: l.name, songIds: [...l.songIds] });
  const isDirty = () => {
    const l = current && listById(current);
    if (!l || !l.mine || !draft) return false;
    return draft.name.trim().replace(/\s+/g, " ") !== l.name || draft.songIds.join() !== l.songIds.join();
  };

  window.addEventListener("beforeunload", (e) => {
    if (isDirty()) e.preventDefault();
  });

  function renderDetail() {
    const l = current && listById(current);
    if (!l) {
      fill(detail,
        backLink(),
        state.library ? el("p", { class: "hint" }, "Nincs ilyen lista (talán törölték).") : el("p", { class: "loading" }, el("span", { class: "busy-disc small", "aria-hidden": "true" }), "Betöltés…"),
      );
      return;
    }
    if (!l.mine) return renderReadOnly(l);
    if (!draft) draft = listFields(l);
    renderEditor(l);
  }

  function backLink() {
    return el("a", { class: "back-link", href: "#lists" }, "← Listák");
  }

  const songLine = (s, action) =>
    el("li", {},
      el("span", { class: "pick-title" },
        el("strong", {}, s.title), " – ", s.artist, el("span", { class: "meta" }, ` (${s.releaseYear})`),
      ),
      action,
    );

  function renderReadOnly(l) {
    const songs = sortSongs(l.songIds.map(songById).filter(Boolean), "title", 1);
    fill(detail,
      backLink(),
      el("div", { class: "detail-head" },
        el("div", {},
          el("h2", { class: "detail-title" }, l.name),
          el("p", { class: "meta" }, `${songs.length} dal · készítő: ${ownerLabel(l)} · módosítva: ${formatTime(l.updatedAt)}`),
          tagChips(topTags(l.songIds)),
        ),
      ),
      el("section", { class: "panel-box" },
        el("ul", { class: "pick-list tall" }, songs.length ? songs.map((s) => songLine(s, null)) : el("li", { class: "hint" }, "A lista üres.")),
      ),
    );
  }

  function renderEditor(l) {
    const name = el("input", {
      type: "text", class: "detail-title-input", value: draft.name, maxlength: 80, autocomplete: "off", "aria-label": "A lista neve",
      oninput: (e) => { draft.name = e.target.value; renderBar(); },
    });
    const onList = el("ul", { class: "pick-list tall" });
    const count = el("span", { class: "meta" });
    const results = el("ul", { class: "pick-list tall" });
    const resultInfo = el("p", { class: "hint result-info" });
    const bar = el("div", { class: "save-bar", role: "region", "aria-label": "Mentés" });

    const sq = el("input", { type: "search", placeholder: "Cím vagy előadó…", "aria-label": "Dal keresése az összes dal között", value: searchState.q });
    const stags = tagFilter({ value: searchState.tags, onChange: (value) => { searchState.tags = value; renderSongs(); } });
    stags.setOptions([...state.tags.map((t) => ({ value: t.name, label: t.name })), { value: NO_TAG, label: "Tag nélkül" }]);
    searchState.tags = stags.value;
    const from = el("input", { type: "text", inputmode: "numeric", maxlength: 4, placeholder: "től", class: "year-input", "aria-label": "Évtől", value: searchState.from });
    const to = el("input", { type: "text", inputmode: "numeric", maxlength: 4, placeholder: "ig", class: "year-input", "aria-label": "Évig", value: searchState.to });
    for (const [i, k] of [[sq, "q"], [from, "from"], [to, "to"]]) {
      i.addEventListener("input", () => { searchState[k] = i.value; renderSongs(); });
    }

    const searchBar = filterBar({
      search: sq,
      fields: [el("span", { class: "year-range" }, "Év:", from, "–", to), stags.node],
      open: searchState.open,
      onToggle: (open) => { searchState.open = open; },
      onClear: () => {
        for (const i of [sq, from, to]) i.value = "";
        stags.clear();
        Object.assign(searchState, { q: "", tags: [], from: "", to: "" });
        renderSongs();
      },
    });

    function renderSongs() {
      searchBar.setCount((searchState.from || searchState.to ? 1 : 0) + searchState.tags.length);
      const songs = sortSongs(draft.songIds.map(songById).filter(Boolean), "title", 1);
      count.textContent = `${songs.length} dal`;
      fill(onList,
        ...(songs.length
          ? songs.map((s) => songLine(s, el("button", {
              type: "button", class: "btn secondary", "aria-label": `${s.title} levétele`,
              onclick: () => { draft.songIds = draft.songIds.filter((x) => x !== s.id); renderSongs(); },
            }, "Levétel")))
          : [el("li", { class: "hint" }, "A lista még üres. Jobb oldalt keress dalt, és tedd rá.")]),
      );
      const on = new Set(draft.songIds);
      const found = sortSongs(filterSongs(state.songs.filter((s) => !on.has(s.id)), searchState), "title", 1);
      resultInfo.textContent = found.length > MAX_RESULTS
        ? `${found.length} dal, az első ${MAX_RESULTS} látszik. Szűkíts a keresésen.`
        : found.length ? `${found.length} dal` : "";
      fill(results,
        ...found.slice(0, MAX_RESULTS).map((s) => songLine(s, el("button", {
          type: "button", class: "btn secondary", "aria-label": `${s.title} hozzáadása`,
          onclick: () => { draft.songIds.push(s.id); renderSongs(); },
        }, "Hozzáadás"))),
        found.length ? null : el("li", { class: "hint" }, "Nincs találat (a listán lévők nem jelennek meg)."),
      );
      renderBar();
    }

    function renderBar() {
      const dirty = isDirty();
      bar.classList.toggle("visible", dirty);
      fill(bar,
        el("span", {}, dirty ? "Mentetlen változások" : ""),
        el("button", { type: "button", class: "btn secondary", onclick: discard, disabled: !dirty }, "Elvetés"),
        el("button", { type: "button", class: "btn", onclick: save, disabled: !dirty }, "Mentés"),
      );
    }

    fill(detail,
      backLink(),
      el("div", { class: "detail-head" },
        el("div", { class: "detail-name" },
          name,
          el("p", { class: "meta" }, `készítő: ${ownerLabel(l)} · módosítva: ${formatTime(l.updatedAt)}`),
        ),
        el("button", { class: "btn secondary danger-text", type: "button", onclick: () => deleteList(l) }, "Lista törlése"),
      ),
      el("div", { class: "list-columns" },
        el("section", { class: "panel-box", "aria-labelledby": "on-list-h" },
          el("h3", { id: "on-list-h" }, "A listán ", count),
          onList,
        ),
        el("section", { class: "panel-box", "aria-labelledby": "add-h" },
          el("h3", { id: "add-h" }, "Dal hozzáadása"),
          searchBar.node,
          resultInfo,
          results,
        ),
      ),
      bar,
    );
    renderSongs();
  }

  function discard() {
    const l = listById(current);
    if (l) draft = listFields(l);
    renderDetail();
  }

  async function save() {
    const l = listById(current);
    const { error } = validateName(draft.name);
    if (error) return toast(error, "error");
    const body = {};
    if (draft.name.trim().replace(/\s+/g, " ") !== l.name) body.name = draft.name;
    if (draft.songIds.join() !== l.songIds.join()) body.songIds = draft.songIds;
    if (!Object.keys(body).length) return;
    try {
      const { list } = await busy(() => api(`/api/my/lists/${l.id}`, { method: "PATCH", body }), "Mentés…");
      draft = listFields(list);
      applyList(list); // helyben frissít, újratöltés nélkül
      toast("Lista mentve.");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // ---- Műveletek -------------------------------------------------------------------------

  async function createList() {
    const name = await promptDialog("Új lista", {
      label: "A lista neve", placeholder: "pl. 80-as évek slágerei", maxlength: 80, okLabel: "Létrehozás",
      validate: (v) => validateName(v).error,
    });
    if (name == null) return;
    try {
      const { list } = await busy(() => api("/api/my/lists", { method: "POST", body: { name, songIds: [] } }), "Lista létrehozása…");
      applyList(list);
      location.hash = listHref(list.id);
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function deleteList(l) {
    const ok = await confirmDialog(
      `A(z) „${l.name}” lista törlése. A dalok megmaradnak a közös dalok között; akik az appban letöltötték, azoknál a helyi másolat megmarad, de frissíteni már nem tudják.`,
      { okLabel: "Törlés", danger: true },
    );
    if (!ok) return;
    try {
      await busy(() => api(`/api/my/lists/${l.id}`, { method: "DELETE" }), "Törlés…");
      if (current === l.id) {
        draft = null;
        current = null;
        location.hash = "#lists";
      }
      removeList(l.id);
      toast("Lista törölve.");
      reloadSongsAndLists().catch(() => {}); // a tagszámok miatt; a lista már eltűnt
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // ---- Váltás a két nézet között -------------------------------------------------------------

  function render() {
    if (current) renderDetail();
    else renderOverview();
  }

  subscribe(() => {
    // Friss adat jött: a mentetlen szerkesztés megmarad, különben a draft a friss listát követi.
    if (current && !isDirty()) draft = null;
    // Gépelés közben ne rajzoljuk újra a szerkesztőt (elveszne a fókusz); a mentés sávja frissül.
    if (current && detail.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
    render();
  });

  return {
    show(id) {
      if (id !== current) {
        draft = null;
        Object.assign(searchState, emptySearch());
      }
      current = id;
      overview.hidden = Boolean(id);
      detail.hidden = !id;
      render();
      if (id) window.scrollTo({ top: 0 });
    },
    /** Elhagyható-e a megnyitott lista (mentetlen változásnál rákérdez). */
    async canLeave() {
      if (!isDirty()) return true;
      const ok = await confirmDialog("A listán mentetlen változások vannak. Elveted őket?", { okLabel: "Elvetés", danger: true, title: "Mentetlen változások" });
      if (ok) draft = null;
      return ok;
    },
  };
}
