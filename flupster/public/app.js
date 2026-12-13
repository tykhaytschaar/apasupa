// A feltöltő felület belépési pontja: belépés, fülek, fiók (becenév, kilépés).

import { $, el, toast, fill, busy } from "./js/dom.js";
import { api, getSession, logout, onLogout } from "./js/client.js";
import { state, subscribe, reset, refresh, loadCached, loadLibrary, loadProfile, reloadTags, applyNickname } from "./js/store.js";
import { renderLogin, editNickname } from "./js/login.js";
import { renderSongs } from "./js/songs.js";
import { renderLists } from "./js/lists.js";
import { renderImport } from "./js/import.js";
import { updateTagDatalist } from "./js/tagpicker.js";

// Útvonalak: #songs, #import, #lists, #lists/<id>. Belépés nélkül csak a belépés látszik
// (a cím megmarad, így egy listára mutató link belépés után oda visz).
const TABS = ["songs", "lists", "import"];
const loggedIn = () => Boolean(getSession());
const listsView = renderLists($("#panel-lists"), { loggedIn });
let currentHash = null;

async function route() {
  const target = location.hash;
  // A megnyitott lista mentetlen változásait ne veszítsük el szó nélkül.
  if (currentHash?.startsWith("#lists/") && target !== currentHash && !(await listsView.canLeave())) {
    history.replaceState(null, "", currentHash);
    return;
  }
  if (!loggedIn()) {
    for (const t of TABS) $(`#panel-${t}`).hidden = true;
    listsView.show(null);
    currentHash = null;
    return;
  }
  const [tab, id] = target.slice(1).split("/");
  const name = TABS.includes(tab) ? tab : "songs";
  for (const t of TABS) {
    const selected = t === name;
    $(`#tab-${t}`).setAttribute("aria-selected", String(selected));
    $(`#tab-${t}`).tabIndex = selected ? 0 : -1;
    $(`#panel-${t}`).hidden = !selected;
  }
  const listId = name === "lists" && id ? id : null;
  listsView.show(listId);
  currentHash = `#${name}${listId ? `/${listId}` : ""}`;
  if (location.hash !== currentHash) history.replaceState(null, "", currentHash);
}
window.addEventListener("hashchange", route);

for (const btn of document.querySelectorAll("[role=tab]")) {
  btn.addEventListener("click", () => (location.hash = `#${btn.dataset.tab}`));
  btn.addEventListener("keydown", (e) => {
    const i = TABS.indexOf(btn.dataset.tab);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
    if (next == null) return;
    const t = TABS[(next + TABS.length) % TABS.length];
    location.hash = `#${t}`;
    $(`#tab-${t}`).focus();
  });
}

function renderAccount() {
  const box = $("#account");
  box.hidden = !state.profile;
  if (!state.profile) return fill(box);
  const { nickname, email } = state.profile;
  fill(box,
    el("span", { class: "who", title: email }, nickname ?? email),
    el("button", { type: "button", class: "btn secondary", onclick: changeNickname }, nickname ? "Becenév" : "Becenév megadása"),
    el("button", { type: "button", class: "btn secondary ghost", onclick: () => logout() }, "Kilépés"),
  );
}

const saveNickname = async (nickname) => (await api("/api/me", { method: "PUT", body: { nickname } })).profile;

async function changeNickname({ first = false } = {}) {
  const profile = await editNickname(state.profile?.nickname, saveNickname, { first });
  if (profile) {
    state.profile = profile;
    applyNickname(profile.nickname);
    toast(profile.nickname ? `Becenév: ${profile.nickname}` : "Becenév törölve.");
  }
}

function showLoggedOut() {
  $("#tabs").hidden = true;
  $("#login-section").hidden = false;
  document.body.classList.add("logged-out");
  renderLogin($("#login"), {
    onLoggedIn: (profile) => {
      state.profile = profile;
      enter({ first: !profile.nickname });
    },
  });
  route();
}

async function enter({ first = false } = {}) {
  document.body.classList.remove("logged-out");
  $("#login-section").hidden = true;
  $("#tabs").hidden = false;
  refresh(); // az új munkamenettel számolja újra, mi a saját
  route();
  const profile = state.profile ? null : loadProfile().catch((err) => {
    if (err.status !== 401) toast(err.message, "error"); // 401: a kliens kijelentkeztet (onLogout)
  });
  // A közös adat már a belépés előtt elindult; ha még nincs meg (és gyorsítótárban sem volt), megvárjuk.
  if (!state.library) await busy(() => libraryReady, "Betöltés…");
  await profile;
  if (first && loggedIn()) changeNickname({ first: true });
}

subscribe(() => {
  renderAccount();
  updateTagDatalist();
});
onLogout(() => {
  reset();
  showLoggedOut();
});

renderSongs($("#panel-songs"));
renderImport($("#panel-import"));

// Az adatok betöltése rögtön indul, belépéstől függetlenül; a legutóbbi adat azonnal látszik.
loadCached();
const libraryReady = loadLibrary().catch((err) => {
  if (!state.library) toast(`Az adatok nem tölthetők be (${err.message}).`, "error");
});
reloadTags().catch(() => {});

if (getSession()) enter();
else showLoggedOut();
