// „Listáim”: a felhasználó listái (név, link, dalszám, tagek), létrehozás, átnevezés,
// dalok hozzáadása (a közös dalkészletből, bárki feltöltéséből) és levétele, törlés.

import { el, modal, confirmDialog, promptDialog, toast, formatTime, fill, busy } from "./dom.js";
import { api } from "./client.js";
import { state, subscribe, reloadSongsAndLists, songById, applyList } from "./store.js";
import { tagChips } from "./tagpicker.js";
import { filterSongs, sortSongs } from "../lib/filter.js";
import { validateName } from "../lib/songs.js";

/** A lista dalainak leggyakoribb tagjei (a nyilvános katalógus is így számolja). */
export function topTags(songIds, limit = 8) {
  const counts = new Map();
  for (const id of songIds) for (const t of songById(id)?.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([t]) => t);
}

export function renderLists(container) {
  const ul = el("ul", { class: "cards" });
  fill(container,
    el("div", { class: "toolbar" },
      el("button", { class: "btn", type: "button", onclick: createList }, "+ Új lista"),
      el("p", { class: "hint" }, "A listák nyilvánosak: az appban bárki letöltheti őket, a beceneveddel mint készítővel. Üres lista nem jelenik meg."),
    ),
    ul,
  );

  function render() {
    if (!state.lists.length) {
      fill(ul, el("li", { class: "hint" }, "Még nincs listád. Hozz létre egyet, vagy a Dalok nézetben jelölj ki dalokat, és „Új lista ezekből”."));
      return;
    }
    const lists = [...state.lists].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    fill(ul,
      ...lists.map((l) =>
        el("li", { class: "card" },
          el("div", { class: "card-main" },
            el("h3", {}, l.name),
            el("p", { class: "meta" },
              `${l.songIds.length} dal · készítő: ${state.profile?.nickname ?? "(nincs beceneved)"} · módosítva: ${formatTime(l.updatedAt)}`,
            ),
            tagChips(topTags(l.songIds)),
            el("div", { class: "copy-row" },
              el("code", {}, l.url),
              el("button", { class: "btn secondary", type: "button", onclick: (e) => copy(l.url, e.currentTarget) }, "Link másolása"),
            ),
          ),
          el("div", { class: "card-actions" },
            el("button", { class: "btn secondary", type: "button", onclick: () => openListEditor(l) }, "Szerkesztés"),
            el("button", { class: "btn secondary danger-text", type: "button", onclick: () => deleteList(l) }, "Törlés"),
          ),
        ),
      ),
    );
  }
  subscribe(render);
  render();
}

async function copy(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Másolva";
  } catch {
    button.textContent = "Nem sikerült";
  }
  setTimeout(() => (button.textContent = "Link másolása"), 1500);
}

async function createList() {
  const name = await promptDialog("Új lista", {
    label: "A lista neve", placeholder: "pl. 80-as évek slágerei", maxlength: 80, okLabel: "Létrehozás",
    validate: (v) => validateName(v).error,
  });
  if (name == null) return;
  try {
    // Az új (üres) lista nem érint dalt: nem kell mindent újratölteni, a szerkesztő azonnal nyílhat.
    const { list } = await busy(() => api("/api/my/lists", { method: "POST", body: { name, songIds: [] } }), "Lista létrehozása…");
    applyList(list);
    openListEditor(list);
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
    await reloadSongsAndLists();
    toast("Lista törölve.");
  } catch (err) {
    toast(err.message, "error");
  }
}

/** A lista szerkesztése: név és dalok. A változás mentéskor egyben megy fel. */
export async function openListEditor(list) {
  const name = el("input", { type: "text", value: list.name, maxlength: 80, autocomplete: "off" });
  let songIds = [...list.songIds];
  let saved = null; // a szerver válasza mentés után
  const onList = el("ul", { class: "pick-list" });
  const count = el("span", { class: "meta" });
  const q = el("input", { type: "search", placeholder: "Cím vagy előadó…", "aria-label": "Dal keresése az összes dal között" });
  const candidates = el("ul", { class: "pick-list results" });

  const line = (s, action) =>
    el("li", {},
      el("span", { class: "pick-title" }, el("strong", {}, s.title), " – ", s.artist, el("span", { class: "meta" }, ` (${s.releaseYear})`)),
      action,
    );

  function render() {
    const songs = sortSongs(songIds.map(songById).filter(Boolean), "title", 1); // ABC-sorrend dalcím szerint
    count.textContent = `${songs.length} dal`;
    fill(onList,
      ...(songs.length
        ? songs.map((s) => line(s, el("button", { type: "button", class: "btn secondary", "aria-label": `${s.title} levétele`, onclick: () => { songIds = songIds.filter((x) => x !== s.id); render(); } }, "Levétel")))
        : [el("li", { class: "hint" }, "A lista még üres. Fent keress dalt, és tedd rá.")]),
    );
    const set = new Set(songIds);
    const found = q.value.trim() ? sortSongs(filterSongs(state.songs.filter((s) => !set.has(s.id)), { q: q.value }), "title", 1) : [];
    fill(candidates,
      ...found.slice(0, 30).map((s) => line(s, el("button", { type: "button", class: "btn secondary", "aria-label": `${s.title} hozzáadása`, onclick: () => { songIds.push(s.id); render(); } }, "Hozzáadás"))),
      found.length > 30 ? el("li", { class: "hint" }, `…és még ${found.length - 30}. Pontosíts a keresésen.`) : null,
      q.value.trim() && !found.length ? el("li", { class: "hint" }, "Nincs találat (a listán lévők nem jelennek meg).") : null,
    );
  }
  q.addEventListener("input", render);
  render();

  const r = await modal({
    title: "Lista szerkesztése",
    wide: true,
    body: [
      el("label", { class: "field" }, el("span", {}, "Név"), name),
      el("div", { class: "field" },
        el("label", { for: "list-song-search" }, el("strong", {}, "Dal hozzáadása az összes dal közül")),
        Object.assign(q, { id: "list-song-search" }),
      ),
      candidates,
      el("h4", {}, "A listán ", count),
      onList,
      el("p", { class: "hint" }, "Több dalt egyszerre a Dalok nézetben tehetsz fel: szűrj, jelöld ki őket, és „Listára tesz”."),
    ],
    buttons: [
      { label: "Mégse", value: "cancel", kind: "secondary" },
      { label: "Mentés", value: "ok", submit: true },
    ],
    validate: async (v) => {
      if (v !== "ok") return null;
      const { error } = validateName(name.value);
      if (error) return error;
      try {
        const body = {};
        if (name.value.trim().replace(/\s+/g, " ") !== list.name) body.name = name.value;
        if (songIds.join() !== list.songIds.join()) body.songIds = songIds;
        if (Object.keys(body).length) saved = (await api(`/api/my/lists/${list.id}`, { method: "PATCH", body })).list;
        return null;
      } catch (err) {
        return err.message;
      }
    },
    onOpen: () => q.focus(),
  });
  if (r === "ok") {
    if (saved) applyList(saved); // helyben frissít, újratöltés nélkül
    toast(saved ? "Lista mentve." : "Nem változott semmi.");
  }
}
