// A feltöltő felület belépési pontja: belépés, fülek, fiók (becenév, kilépés).

import { $, el, toast } from "./js/dom.js";
import { api, getSession, logout, onLogout } from "./js/client.js";
import { state, subscribe, reloadAll, reset } from "./js/store.js";
import { renderLogin, editNickname } from "./js/login.js";
import { renderSongs } from "./js/songs.js";
import { renderLists } from "./js/lists.js";
import { renderImport } from "./js/import.js";
import { renderCatalog } from "./js/catalog.js";
import { updateTagDatalist } from "./js/tagpicker.js";

const TABS = ["songs", "lists", "import", "catalog"];
const catalog = renderCatalog($("#catalog"));

function showTab(name) {
  if (!TABS.includes(name)) name = "songs";
  for (const t of TABS) {
    const selected = t === name;
    $(`#tab-${t}`).setAttribute("aria-selected", String(selected));
    $(`#tab-${t}`).tabIndex = selected ? 0 : -1;
    $(`#panel-${t}`).hidden = !selected;
  }
  if (location.hash !== `#${name}`) history.replaceState(null, "", `#${name}`);
  if (name === "catalog") catalog.load();
}

for (const btn of document.querySelectorAll("[role=tab]")) {
  btn.addEventListener("click", () => showTab(btn.dataset.tab));
  btn.addEventListener("keydown", (e) => {
    const i = TABS.indexOf(btn.dataset.tab);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
    if (next == null) return;
    const t = TABS[(next + TABS.length) % TABS.length];
    showTab(t);
    $(`#tab-${t}`).focus();
  });
}

function renderAccount() {
  const box = $("#account");
  box.hidden = !state.profile;
  if (!state.profile) return box.replaceChildren();
  const { nickname, email } = state.profile;
  box.replaceChildren(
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
    renderAccount();
    toast(profile.nickname ? `Becenév: ${profile.nickname}` : "Becenév törölve.");
  }
}

function showLoggedOut() {
  $("#tabs").hidden = true;
  $("#login-section").hidden = false;
  for (const t of TABS) $(`#panel-${t}`).hidden = t !== "catalog";
  document.body.classList.add("logged-out");
  renderLogin($("#login"), { onLoggedIn: (profile) => enter({ first: !profile.nickname }) });
  catalog.load();
}

async function enter({ first = false } = {}) {
  try {
    await reloadAll();
  } catch (err) {
    if (err.status === 401) return showLoggedOut();
    toast(err.message, "error");
    return;
  }
  document.body.classList.remove("logged-out");
  $("#login-section").hidden = true;
  $("#tabs").hidden = false;
  showTab(location.hash.slice(1));
  if (first) changeNickname({ first: true });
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
renderLists($("#panel-lists"));
renderImport($("#panel-import"));

if (getSession()) enter();
else showLoggedOut();
