// Import táblázatból (.xlsx, .xls, .csv): a dalok a felhasználó dalai közé kerülnek, és
// ha kéri, lista is lesz belőlük. Az új tageknél rákérdez a nagyon hasonló meglévőkre,
// és lehet Spotify- és évellenőrzést futtatni feltöltés előtt.

import { el, append, toast, fill, busy } from "./dom.js";
import { api } from "./client.js";
import { state, reloadSongsAndLists, tagNames } from "./store.js";
import { runChecks } from "./checks.js";
import { tableToSongs, validateName } from "../lib/songs.js";
import { songKey } from "../lib/match.js";
import { findSimilarTags } from "../lib/tags.js";
import { decodeText, parseCsv } from "../lib/csv.js";
import { readXlsx, sniff, SpreadsheetError } from "../lib/xlsx.js";
import { readXls } from "../lib/xls.js";

const MAX_FILE_BYTES = 5_000_000;
const MAX_ROW_ERRORS_SHOWN = 30;
const PREVIEW_ROWS = 8;

async function readTable(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  if (kind === "zip") return readXlsx(bytes);
  if (kind === "ole") return readXls(bytes);
  if (/\.xlsx?$/i.test(file.name)) throw new SpreadsheetError("A fájl nem érvényes Excel-táblázat.");
  return parseCsv(decodeText(bytes));
}

export function renderImport(container) {
  const fileInput = el("input", {
    type: "file",
    accept: ".xlsx,.xls,.csv,.txt,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const report = el("div", { class: "report", "aria-live": "polite" });
  const options = el("div", { class: "import-options", hidden: true });
  const result = el("div", { class: "result", "aria-live": "polite" });

  // parsed: { fileName, headerErrors, rowErrors, duplicates, songs }; tagMap: új tag → választott tag
  let parsed = null;
  let tagMap = new Map();
  let checked = 0;

  fill(container,
    el("label", { class: "field" }, el("span", {}, "Fájl (.xlsx, .xls vagy .csv)"), fileInput),
    el("details", { class: "format" },
      el("summary", {}, "Milyen legyen a táblázat?"),
      el("p", {}, "Az első sor a fejléc, ezekkel az oszlopnevekkel (a sorrend mindegy, más oszlop nem lehet):"),
      el("table", { class: "spec" },
        el("thead", {}, el("tr", {}, el("th", {}, "Oszlop"), el("th", {}, "Tartalom"))),
        el("tbody", {},
          el("tr", {}, el("td", {}, el("code", {}, "url")), el("td", {}, "Spotify dal linkje (Megosztás → Dal linkjének másolása)")),
          el("tr", {}, el("td", {}, el("code", {}, "title")), el("td", {}, "A dal címe")),
          el("tr", {}, el("td", {}, el("code", {}, "artist")), el("td", {}, "Előadó")),
          el("tr", {}, el("td", {}, el("code", {}, "releaseYear")), el("td", {}, "A megjelenés éve, pl. 1984")),
          el("tr", {}, el("td", {}, el("code", {}, "tags")), el("td", {}, "Nem kötelező: tagek vesszővel elválasztva, pl. „rock, 80s”")),
        ),
      ),
      el("p", {}, "Csak az első munkalapot olvasom. Ugyanaz a dal (Spotify link) egyszer kerül be. ", el("a", { href: "/minta.csv", download: true }, "Minta CSV letöltése")),
    ),
    report,
    options,
    result,
  );

  async function onFile() {
    const file = fileInput.files[0];
    parsed = null;
    tagMap = new Map();
    checked = 0;
    fill(result);
    if (!file) return render();
    if (file.size > MAX_FILE_BYTES) {
      parsed = { fileName: file.name, songs: [], rowErrors: [], duplicates: [], headerErrors: ["A fájl túl nagy (max. 5 MB)."] };
      return render();
    }
    try {
      parsed = { fileName: file.name, ...tableToSongs(await readTable(file)) };
    } catch (err) {
      const msg = err instanceof SpreadsheetError ? err.message : `A fájl nem olvasható (${err.message}).`;
      parsed = { fileName: file.name, songs: [], rowErrors: [], duplicates: [], headerErrors: [msg] };
    }
    render();
  }

  function render() {
    fill(report);
    options.hidden = true;
    if (!parsed) return;
    const p = parsed;
    if (p.headerErrors.length) {
      append(report, el("div", { class: "box error", role: "alert" },
        el("p", {}, el("strong", {}, `A(z) „${p.fileName}” nem felel meg a formátumnak.`)),
        el("ul", {}, p.headerErrors.map((e) => el("li", {}, e))),
      ));
      return;
    }
    if (p.rowErrors.length) {
      const shown = p.rowErrors.slice(0, MAX_ROW_ERRORS_SHOWN);
      append(report, el("div", { class: "box error", role: "alert" },
        el("p", {}, el("strong", {}, `${p.rowErrors.length} hibás sor`), ". Javítsd a táblázatot és töltsd be újra, vagy töltsd fel nélkülük a jó sorokat."),
        el("ul", {}, shown.map((r) => el("li", {}, `${r.line}. sor: ${r.errors.join("; ")}`))),
        p.rowErrors.length > shown.length ? el("p", {}, `…és még ${p.rowErrors.length - shown.length} hibás sor.`) : null,
      ));
    }
    if (p.duplicates.length) {
      append(report, el("div", { class: "box warn" },
        el("p", {}, `${p.duplicates.length} sor ugyanazt a dalt tartalmazza, mint egy korábbi; ezek kimaradnak: `,
          p.duplicates.slice(0, 20).map((d) => `${d.line}. (= ${d.firstLine}.)`).join(", "),
          p.duplicates.length > 20 ? " …" : ""),
      ));
    }
    if (!p.songs.length) return;

    // A közös készletben már meglévők: a sajátot frissítheti, a másét nem (az csak listára kerülhet).
    const known = new Map(state.songs.map((s) => [s.spotifyId, s]));
    const existing = {
      mine: p.songs.filter((s) => known.get(s.spotifyId)?.mine).length,
      others: p.songs.filter((s) => known.has(s.spotifyId) && !known.get(s.spotifyId).mine).length,
    };
    const total = existing.mine + existing.others;
    // Ugyanaz az előadó + cím, de más linkkel: nem kerül fel, a meglévő kerül a listára.
    const byKey = new Map(state.songs.map((s) => [songKey(s), s]));
    const sameSong = p.songs
      .map((s) => ({ s, hit: byKey.get(songKey(s)) }))
      .filter(({ s, hit }) => hit && hit.spotifyId !== s.spotifyId);
    if (sameSong.length) {
      append(report, el("div", { class: "box warn" },
        el("p", {}, el("strong", {}, `${sameSong.length} dal más linkkel már megvan`),
          " (ugyanaz az előadó és cím). Ezek nem kerülnek fel újra; a listára a meglévő kerül."),
        el("ul", {}, sameSong.slice(0, 10).map(({ s, hit }) =>
          el("li", {}, `„${s.title}” – ${s.artist} → meglévő: „${hit.title}” – ${hit.artist} (${hit.releaseYear})`))),
        sameSong.length > 10 ? el("p", { class: "hint" }, `…és még ${sameSong.length - 10}.`) : null,
      ));
    }
    append(report,
      el("div", { class: "box ok" },
        el("p", {}, el("strong", {}, `${p.songs.length} dal rendben`),
          total ? `, ebből ${total} már megvan a közös dalok között${existing.others ? ` (${existing.others} dalt más töltött fel)` : ""}.` : ".",
          checked ? ` ${checked} javaslat átvéve az ellenőrzésből.` : ""),
      ),
      el("div", { class: "table-scroll" },
        el("table", { class: "preview" },
          el("thead", {}, el("tr", {}, ["Cím", "Előadó", "Év", "Tagek", "Link"].map((h) => el("th", {}, h)))),
          el("tbody", {},
            p.songs.slice(0, PREVIEW_ROWS).map((s) =>
              el("tr", {}, el("td", {}, s.title), el("td", {}, s.artist), el("td", {}, s.releaseYear),
                el("td", {}, mappedTags(s.tags).join(", ")), el("td", { title: s.url }, s.url)),
            ),
          ),
        ),
      ),
      p.songs.length > PREVIEW_ROWS ? el("p", { class: "hint" }, `…és még ${p.songs.length - PREVIEW_ROWS} dal.`) : null,
    );
    renderOptions(existing);
  }

  const mappedTags = (tags) => [...new Set(tags.map((t) => tagMap.get(t) ?? t))];

  function renderOptions(existing) {
    options.hidden = false;
    const known = new Set(tagNames());
    const newTags = [...new Set(parsed.songs.flatMap((s) => s.tags))].filter((t) => !known.has(t)).sort();
    const tagRows = newTags.map((t) => {
      const similar = findSimilarTags(t, tagNames()).slice(0, 3);
      const select = el("select", { "aria-label": `„${t}” tag` },
        el("option", { value: t }, `új tag: „${t}”`),
        similar.map((s) => el("option", { value: s }, `meglévő: „${s}”`)),
      );
      if (tagMap.has(t)) select.value = tagMap.get(t);
      select.addEventListener("change", () => {
        if (select.value === t) tagMap.delete(t);
        else tagMap.set(t, select.value);
      });
      return { t, similar, select };
    });
    const asking = tagRows.filter((r) => r.similar.length);

    const skip = el("input", { type: "radio", name: "on-existing", value: "skip", checked: true });
    const update = el("input", { type: "radio", name: "on-existing", value: "update" });
    const makeList = el("input", { type: "checkbox", checked: true });
    const listName = el("input", { type: "text", maxlength: 80, value: parsed.fileName.replace(/\.[^.]+$/, "").replace(/_+/g, " "), autocomplete: "off" });
    const listError = el("p", { class: "error", hidden: true });
    makeList.addEventListener("change", () => (listName.disabled = !makeList.checked));
    const uploadBtn = el("button", { class: "btn", type: "button" },
      parsed.rowErrors.length ? `Feltöltés (${parsed.rowErrors.length} hibás sor nélkül)` : "Feltöltés");

    fill(options,
      asking.length
        ? el("div", { class: "box warn" },
            el("p", {}, el("strong", {}, "Hasonló tagek. "), "Ezek a tagek még nincsenek a közös tagek között, de nagyon hasonlítanak egy meglévőre. Melyiket használjuk?"),
            el("div", { class: "tag-map" }, asking.map((r) => el("label", { class: "field inline" }, el("span", {}, `„${r.t}”`), r.select))),
          )
        : null,
      newTags.length > asking.length
        ? el("p", { class: "hint" }, `Új tagek, amik feltöltéskor létrejönnek: ${tagRows.filter((r) => !r.similar.length).map((r) => r.t).join(", ")}.`)
        : null,
      existing.mine
        ? el("fieldset", { class: "field" },
            el("legend", {}, el("strong", {}, `Az általad korábban feltöltött dalok (${existing.mine})`)),
            el("label", { class: "check" }, skip, "maradjanak, ahogy vannak (a táblázat adatait kihagyom)"),
            el("label", { class: "check" }, update, "frissüljenek a táblázat adataival (cím, előadó, év; a tagek hozzáadódnak)"),
          )
        : null,
      existing.others
        ? el("p", { class: "hint" }, `${existing.others} dalt más töltött fel: ezek adatai maradnak (csak a feltöltőjük módosíthatja), de a listára felkerülnek.`)
        : null,
      el("div", { class: "field" },
        el("label", { class: "check" }, makeList, "Lista is legyen belőlük, ebben a sorrendben"),
        el("label", { class: "field" }, el("span", {}, "A lista neve"), listName),
        listError,
      ),
      el("div", { class: "copy-row" },
        el("button", { class: "btn secondary", type: "button", onclick: check }, "Ellenőrzés feltöltés előtt (Spotify, év)"),
        uploadBtn,
      ),
    );

    uploadBtn.addEventListener("click", async () => {
      listError.hidden = true;
      if (makeList.checked) {
        const { error } = validateName(listName.value);
        if (error) {
          listError.textContent = error;
          listError.hidden = false;
          return;
        }
      }
      uploadBtn.disabled = true;
      uploadBtn.textContent = "Feltöltés…";
      try {
        await upload({ onExisting: update.checked ? "update" : "skip", listName: makeList.checked ? listName.value : null });
      } finally {
        uploadBtn.disabled = false;
        uploadBtn.textContent = "Feltöltés";
      }
    });
  }

  async function check() {
    const items = parsed.songs.map((s, i) => ({ key: i, url: s.url, title: s.title, artist: s.artist, releaseYear: s.releaseYear }));
    const decisions = await runChecks(items, { title: `Ellenőrzés (${items.length} dal)` });
    if (!decisions?.size) return;
    for (const [i, patch] of decisions) Object.assign(parsed.songs[i], patch);
    checked += decisions.size;
    render();
  }

  async function upload({ onExisting, listName }) {
    fill(result);
    const songs = parsed.songs.map((s) => ({
      url: s.url,
      title: s.title,
      artist: s.artist,
      releaseYear: s.releaseYear,
      tags: mappedTags(s.tags),
      yearSource: s.yearSource ?? "manual",
    }));
    try {
      const r = await busy(() => api("/api/songs", { method: "POST", body: { songs, onExisting } }), "Feltöltés…");
      let listLine = null;
      if (listName) {
        const songIds = [...new Set(parsed.songs.map((s) => r.idBySpotifyId[s.spotifyId]).filter(Boolean))];
        const { list } = await busy(() => api("/api/my/lists", { method: "POST", body: { name: listName, songIds } }), "Lista létrehozása…");
        listLine = el("p", {}, `A(z) „${list.name}” lista elkészült (${list.songIds.length} dal). Az appban a letölthető listák között megjelenik, vagy ezzel a linkkel is letölthető: `, el("code", {}, list.url));
      }
      append(result, el("div", { class: "box ok" },
        el("p", {}, el("strong", {}, "Kész. "), [
          `${r.created} új dal`,
          r.updated ? `${r.updated} frissítve` : null,
          r.skipped ? `${r.skipped} már megvolt (változatlan${r.others ? `, ebből ${r.others} másé` : ""})` : null,
          r.duplicates?.length ? `${r.duplicates.length} más linkkel már megvolt (nem került fel újra)` : null,
        ].filter(Boolean).join(", "), "."),
        listLine,
      ));
      fileInput.value = "";
      parsed = null;
      render();
      await reloadSongsAndLists();
      toast("Import kész.");
    } catch (err) {
      append(result, el("div", { class: "box error", role: "alert" },
        el("p", {}, el("strong", {}, err.message)),
        Array.isArray(err.data?.details) ? el("ul", {}, err.data.details.map((d) => el("li", {}, d))) : null,
      ));
    }
  }

  fileInput.addEventListener("change", onFile);
  // Ugyanazt a (közben javított) fájlt újra kiválasztva a böngésző nem küld change eseményt:
  // a választó megnyitásakor ürítjük, így mindig újraolvassuk.
  fileInput.addEventListener("click", (e) => (e.currentTarget.value = ""));
  fileInput.addEventListener("cancel", onFile);
}
