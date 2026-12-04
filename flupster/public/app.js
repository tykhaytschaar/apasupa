import { tableToSongs, validateName, slugify } from "./lib/songs.js";
import { decodeText, parseCsv } from "./lib/csv.js";
import { readXlsx, sniff, SpreadsheetError } from "./lib/xlsx.js";
import { readXls } from "./lib/xls.js";

const $ = (id) => document.getElementById(id);
const MAX_FILE_BYTES = 5_000_000;
const MAX_ROW_ERRORS_SHOWN = 30;
const PREVIEW_ROWS = 8;

const state = {
  token: null,
  widgetId: null,
  parsed: null, // { songs, headerErrors, rowErrors, fileName }
  busy: false,
  lists: [], // a szerveren lévő listák (a névütközés előzetes jelzéséhez)
  // Az innen feltöltött listák (slug → lista elem), amíg a szerver listázása
  // nem látja őket: a Blobs listázása a feltöltés után néhány másodpercig késhet.
  recent: new Map(),
};

const formatTime = (iso) =>
  iso ? new Date(iso).toLocaleString("hu-HU", { dateStyle: "medium", timeStyle: "short" }) : "ismeretlen időpontban";

/** Kis DOM-építő: a felhasználói adat mindig textContent-ként kerül be. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c != null && c !== false) node.append(c instanceof Node ? c : String(c));
  }
  return node;
}

// ---- Captcha -------------------------------------------------------------

function setCaptchaStatus(text) {
  $("captcha-status").textContent = text;
}

async function initCaptcha() {
  let siteKey;
  try {
    const res = await fetch("/api/config");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.status);
    siteKey = data.turnstileSiteKey;
  } catch (err) {
    setCaptchaStatus(`A captcha nem tölthető be (${err.message}).`);
    return;
  }
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  script.async = true;
  script.onerror = () => setCaptchaStatus("A captcha nem tölthető be. Ellenőrizd a netkapcsolatot.");
  script.onload = () => {
    state.widgetId = window.turnstile.render("#captcha", {
      sitekey: siteKey,
      language: "hu",
      callback: (token) => {
        state.token = token;
        $("import-fields").disabled = false;
        setCaptchaStatus("Kész, jöhet a lista.");
        updateSubmit();
      },
      "expired-callback": () => {
        state.token = null;
        setCaptchaStatus("A captcha lejárt, frissül…");
        updateSubmit();
      },
      "error-callback": () => {
        state.token = null;
        setCaptchaStatus("A captcha hibát jelzett. Frissítsd az oldalt.");
        updateSubmit();
      },
    });
    setCaptchaStatus("Töltsd ki a captchát a folytatáshoz.");
  };
  document.head.append(script);
}

function resetCaptcha() {
  state.token = null;
  if (window.turnstile && state.widgetId != null) window.turnstile.reset(state.widgetId);
  setCaptchaStatus("Új feltöltéshez töltsd ki újra a captchát.");
}

// ---- Fájl beolvasása ------------------------------------------------------

async function readTable(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  if (kind === "zip") return readXlsx(bytes);
  if (kind === "ole") return readXls(bytes);
  if (/\.xlsx?$/i.test(file.name)) throw new SpreadsheetError("A fájl nem érvényes Excel-táblázat.");
  return parseCsv(decodeText(bytes));
}

async function onFileChange() {
  const file = $("list-file").files[0];
  state.parsed = null;
  $("result").hidden = true;
  if (!file) return renderReport();

  if (file.size > MAX_FILE_BYTES) {
    state.parsed = { fileName: file.name, songs: [], rowErrors: [], headerErrors: ["A fájl túl nagy (max. 5 MB)."] };
    return renderReport();
  }
  try {
    const rows = await readTable(file);
    state.parsed = { fileName: file.name, ...tableToSongs(rows) };
  } catch (err) {
    const msg = err instanceof SpreadsheetError ? err.message : `A fájl nem olvasható (${err.message}).`;
    state.parsed = { fileName: file.name, songs: [], rowErrors: [], headerErrors: [msg] };
  }
  // Ha még nincs név megadva, a fájlnévből ajánlunk egyet.
  const nameInput = $("list-name");
  if (!nameInput.value.trim()) nameInput.value = file.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ");
  updateNameHint();
  renderReport();
}

function renderReport() {
  const report = $("report");
  report.replaceChildren();
  const p = state.parsed;
  if (p) {
    if (p.headerErrors.length) {
      report.append(
        el("div", { class: "box error", role: "alert" },
          el("p", {}, el("strong", {}, `A(z) „${p.fileName}” nem felel meg a formátumnak.`)),
          el("ul", {}, p.headerErrors.map((e) => el("li", {}, e))),
        ),
      );
    } else if (p.rowErrors.length) {
      const shown = p.rowErrors.slice(0, MAX_ROW_ERRORS_SHOWN);
      report.append(
        el("div", { class: "box error", role: "alert" },
          el("p", {}, el("strong", {}, `${p.rowErrors.length} hibás sor`), ` (${p.songs.length} sor rendben). Javítsd a táblázatot, és töltsd be újra.`),
          el("ul", {}, shown.map((r) => el("li", {}, `${r.line}. sor: ${r.errors.join("; ")}`))),
          p.rowErrors.length > shown.length ? el("p", {}, `…és még ${p.rowErrors.length - shown.length} hibás sor.`) : null,
        ),
      );
    } else {
      report.append(
        el("div", { class: "box ok" }, el("p", {}, el("strong", {}, `${p.songs.length} dal`), " rendben, feltölthető.")),
        el("div", { class: "table-scroll" },
          el("table", { class: "preview" },
            el("thead", {}, el("tr", {}, ["title", "artist", "releaseYear", "url"].map((h) => el("th", {}, h)))),
            el("tbody", {},
              p.songs.slice(0, PREVIEW_ROWS).map((s) =>
                el("tr", {}, el("td", {}, s.title), el("td", {}, s.artist), el("td", {}, s.releaseYear), el("td", { title: s.url }, s.url)),
              ),
            ),
          ),
        ),
        p.songs.length > PREVIEW_ROWS ? el("p", { class: "hint" }, `…és még ${p.songs.length - PREVIEW_ROWS} dal.`) : null,
      );
    }
  }
  updateSubmit();
}

/** Figyelmeztetés, ha ilyen nevű lista már van a szerveren (feltöltéskor rákérdezünk). */
function updateNameHint() {
  const slug = slugify($("list-name").value);
  const existing = slug && state.lists.find((l) => l.slug === slug);
  const hint = $("name-hint");
  hint.textContent = existing
    ? `Már van „${existing.name}” nevű lista (${existing.count ?? "?"} dal, feltöltve: ${formatTime(existing.uploadedAt)}). Feltöltéskor megerősítés után felülírod, és az appban frissíthetőként jelenik meg.`
    : "";
  hint.hidden = !existing;
}

function checkName({ show } = {}) {
  const { error } = validateName($("list-name").value);
  const box = $("name-error");
  if (show || box.hidden === false) {
    box.textContent = error || "";
    box.hidden = !error;
  }
  return !error;
}

function updateSubmit() {
  const p = state.parsed;
  const ready = p && p.songs.length > 0 && !p.headerErrors.length && !p.rowErrors.length;
  $("submit").disabled = state.busy || !state.token || !ready || !checkName();
}

// ---- Feltöltés ------------------------------------------------------------

async function onSubmit(event) {
  event.preventDefault();
  if (!checkName({ show: true }) || $("submit").disabled) return;
  await upload({ overwrite: false });
}

/** Feltöltés. Névütközésnél (409) megerősítést kér; a captcha token ilyenkor nem fogy el. */
async function upload({ overwrite }) {
  state.busy = true;
  updateSubmit();
  $("submit").textContent = "Feltöltés…";
  const result = $("result");
  result.replaceChildren();
  let keepCaptcha = false;
  try {
    const res = await fetch("/api/lists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: $("list-name").value,
        songs: state.parsed.songs,
        captchaToken: state.token,
        overwrite,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 201 || res.status === 200) {
      result.append(
        el("div", { class: "box ok" },
          el("p", {},
            el("strong", {}, `„${data.name}” ${data.updated ? "frissítve" : "feltöltve"}`),
            ` (${data.count} dal, ${formatTime(data.uploadedAt)}).`,
            data.updated ? " Az appban frissíthetőként jelenik meg." : " Az appban a letölthető listák között megjelenik, vagy ezzel a linkkel is letölthető:",
          ),
          el("div", { class: "copy-row" },
            el("code", {}, data.url),
            el("button", { class: "btn secondary", type: "button", onclick: (e) => copy(data.url, e.currentTarget) }, "Másolás"),
          ),
        ),
      );
      state.recent.set(data.slug, {
        slug: data.slug, name: data.name, count: data.count, uploadedAt: data.uploadedAt, url: data.url,
      });
      $("import-form").reset();
      state.parsed = null;
      renderReport();
    } else if (res.status === 409 && data.code === "exists") {
      keepCaptcha = true;
      const ex = data.existing;
      result.append(
        el("div", { class: "box warn", role: "alert" },
          el("p", {}, el("strong", {}, `Már van „${ex.name}” nevű lista.`)),
          el("p", {}, `A fent lévő verzió: ${ex.count ?? "?"} dal, feltöltve: ${formatTime(ex.uploadedAt)}. Felülírod az új, ${state.parsed.songs.length} dalos változattal? A régi verzió nem állítható vissza.`),
          el("div", { class: "copy-row" },
            el("button", { class: "btn", type: "button", onclick: (e) => { e.currentTarget.disabled = true; upload({ overwrite: true }); } }, "Felülírás"),
            el("button", { class: "btn secondary", type: "button", onclick: () => { result.hidden = true; $("list-name").focus(); } }, "Mégse, átnevezem"),
          ),
        ),
      );
    } else {
      result.append(
        el("div", { class: "box error", role: "alert" },
          el("p", {}, el("strong", {}, data.error || `Hiba történt (HTTP ${res.status}).`)),
          Array.isArray(data.details) ? el("ul", {}, data.details.map((d) => el("li", {}, d))) : null,
        ),
      );
    }
  } catch (err) {
    result.append(el("div", { class: "box error", role: "alert" }, el("p", {}, `Hálózati hiba: ${err.message}`)));
  } finally {
    result.hidden = false;
    state.busy = false;
    $("submit").textContent = "Feltöltés";
    if (!keepCaptcha) resetCaptcha(); // a Turnstile token egyszer használható
    updateSubmit();
    loadLists(); // minden művelet után, sikertelen után is
  }
}

async function copy(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Másolva";
    setTimeout(() => (button.textContent = "Másolás"), 1500);
  } catch {
    button.textContent = "Nem sikerült";
  }
}

// ---- Listák ---------------------------------------------------------------

/**
 * A szerver listája, kiegészítve az innen frissen feltöltöttekkel, amíg a szerver
 * még nem látja őket (vagy a régebbi verziójukat látja). Visszaad: lemaradt-e a szerver.
 */
function mergeRecent(lists) {
  const bySlug = new Map(lists.map((l) => [l.slug, l]));
  let behind = false;
  for (const [slug, mine] of state.recent) {
    const server = bySlug.get(slug);
    if (server && server.uploadedAt && server.uploadedAt >= mine.uploadedAt) {
      state.recent.delete(slug); // a szerver utolérte
    } else {
      bySlug.set(slug, { ...server, ...mine });
      behind = true;
    }
  }
  const merged = [...bySlug.values()];
  merged.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
  return { merged, behind };
}

const RESYNC_DELAYS = [1500, 4000, 10000];
let loadSeq = 0;
let resyncTimer = null;

async function loadLists({ attempt = 0 } = {}) {
  const ul = $("lists");
  const seq = ++loadSeq; // csak a legutóbbi kérés eredménye számít
  clearTimeout(resyncTimer);
  try {
    const res = await fetch("/api/lists", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { merged: lists, behind } = mergeRecent((await res.json()).lists);
    if (seq !== loadSeq) return;
    if (behind && attempt < RESYNC_DELAYS.length) {
      resyncTimer = setTimeout(() => loadLists({ attempt: attempt + 1 }), RESYNC_DELAYS[attempt]);
    }
    state.lists = lists;
    updateNameHint();
    ul.replaceChildren(
      ...(lists.length
        ? lists.map((l) =>
            el("li", {},
              el("a", { href: l.url }, l.name),
              " ",
              el("span", { class: "meta" }, [l.count != null ? `${l.count} dal` : null, l.uploadedAt ? `feltöltve: ${formatTime(l.uploadedAt)}` : null].filter(Boolean).join(" · ")),
            ),
          )
        : [el("li", { class: "hint" }, "Még nincs feltöltött lista.")]),
    );
  } catch (err) {
    if (seq !== loadSeq) return;
    ul.replaceChildren(el("li", { class: "hint" }, `A listák nem tölthetők be (${err.message}).`));
  }
}

// ---- Indítás --------------------------------------------------------------

$("list-file").addEventListener("change", onFileChange);
// Ugyanazt a (közben javított) fájlt újra kiválasztva a böngésző nem küld
// change eseményt: a választó megnyitásakor ürítjük, így mindig újraolvassuk.
// Ha a választást megszakítják, a fájl nélküli állapot jelenik meg.
$("list-file").addEventListener("click", (e) => (e.currentTarget.value = ""));
$("list-file").addEventListener("cancel", onFileChange);
$("list-name").addEventListener("input", () => {
  if (slugify($("list-name").value)) $("name-error").hidden = true;
  updateNameHint();
  updateSubmit();
});
$("list-name").addEventListener("blur", () => checkName({ show: true }));
$("import-form").addEventListener("submit", onSubmit);
initCaptcha();
loadLists();
