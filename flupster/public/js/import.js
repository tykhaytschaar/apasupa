// Import Spotify-lista linkjéből vagy táblázatból (.xlsx, .xls, .csv): a dalok a közös dalok közé
// kerülnek, és ha kéri, lista is lesz belőlük. A „Feltöltés” előbb ellenőriz (Spotify, év), és
// kitölti az üres mezőket. Ami nem ellenőrizhető vagy hiányos marad, külön listába kerül, és csak
// jóváhagyással megy fel (akár egy későbbi körben, ugyanarra a listára).

import { el, append, toast, fill, busy } from "./dom.js";
import { api } from "./client.js";
import { state, reloadSongsAndLists, tagNames, applyList, listById } from "./store.js";
import { importLookups, lookupPlaylist, sourceLabel } from "./checks.js";
import { MAX_TEXT_LENGTH, spotifyPlaylistId, tableToSongs, validateName, validateSong } from "../lib/songs.js";
import { songKey } from "../lib/match.js";
import { verifySongs, statusOf, missingFields, fieldLabel } from "../lib/verify.js";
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
  const source = el("div", {});
  const report = el("div", { class: "report", "aria-live": "polite" });
  const options = el("div", { class: "import-options", hidden: true });
  const review = el("div", { class: "import-review", hidden: true });
  const result = el("div", { class: "result", "aria-live": "polite" });

  // Az éppen feldolgozott adag:
  //   { name, headerErrors, rowErrors, duplicates, notes, songs: [{ key, url, spotifyId, title, artist,
  //     releaseYear, tags, trusted? }], results: Map|null, approved: Set, accepted: Set, opts, list }
  // songs: a még fel nem töltött dalok; results: az ellenőrzés eredménye (lib/verify.js);
  // approved: a jóváhagyott hiányos/nem ellenőrzött dalok; accepted: „key:kind” átvett javaslatok.
  let batch = null;
  let tagMap = new Map(); // új tag → választott tag

  // ---- Forrás ------------------------------------------------------------------------------

  const linkInput = el("input", { type: "url", id: "playlist-url", autocomplete: "off", placeholder: "https://open.spotify.com/playlist/…" });
  const linkError = el("p", { class: "error", role: "alert", hidden: true });
  const linkForm = el("form", { class: "field", novalidate: true },
    el("label", { for: "playlist-url" }, el("strong", {}, "Spotify-lista linkje")),
    el("div", { class: "copy-row" }, linkInput, el("button", { class: "btn secondary", type: "submit" }, "Dalok betöltése")),
    el("p", { class: "hint" }, "A lista legyen nyilvános. A Spotify egyszerre csak az első 100 dalt adja ki."),
  );
  const fileInput = el("input", {
    type: "file",
    accept: ".xlsx,.xls,.csv,.txt,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  fill(source,
    linkForm,
    linkError,
    el("p", { class: "or-line" }, "vagy táblázatból"),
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
      el("p", {}, "A cím, az előadó és az év cellája lehet üres: a link alapján megpróbálom kitölteni. Csak az első munkalapot olvasom. Ugyanaz a dal (Spotify link) egyszer kerül be. ", el("a", { href: "/minta.csv", download: true }, "Minta CSV letöltése")),
    ),
  );
  fill(container, source, report, options, review, result);

  function start(data) {
    batch = {
      headerErrors: [], rowErrors: [], duplicates: [], notes: [], results: null,
      approved: new Set(), accepted: new Set(), opts: null, list: null, ...data,
      songs: data.songs.map((s) => ({ ...s, key: s.spotifyId })),
    };
    tagMap = new Map();
    fill(result);
    render();
  }

  function reset() {
    batch = null;
    fileInput.value = "";
    linkInput.value = "";
    render();
  }

  linkForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = linkInput.value.trim();
    linkError.hidden = true;
    const fail = (msg) => {
      linkError.textContent = msg;
      linkError.hidden = false;
    };
    if (!spotifyPlaylistId(url)) return fail("Ez nem Spotify-lista linkje. A Spotifyban: Megosztás → Lista linkjének másolása (https://open.spotify.com/playlist/…).");
    try {
      const list = await busy(() => lookupPlaylist(url), "Spotify-lista betöltése…");
      const seen = new Set();
      const songs = [];
      for (const t of list.tracks) {
        if (seen.has(t.spotifyId)) continue;
        seen.add(t.spotifyId);
        const title = t.title.slice(0, MAX_TEXT_LENGTH);
        const artist = t.artist.slice(0, MAX_TEXT_LENGTH);
        songs.push({
          url: `https://open.spotify.com/track/${t.spotifyId}`, spotifyId: t.spotifyId, title, artist,
          releaseYear: null, tags: [], trusted: Boolean(title && artist),
        });
      }
      if (!songs.length) return fail("Ebben a listában nincs dal.");
      const got = list.tracks.length + list.skipped;
      const notes = [];
      if (list.total == null) notes.push(`A Spotify csak az első ${got} dalt adta ki; ha a lista ennél hosszabb, a többi kimarad.`);
      else if (list.total > got) {
        notes.push(`A lista ${list.total} dalából a Spotify csak az első ${got} dalt adja ki, a többi ${list.total - got} kimarad. Ha azok is kellenek, a Spotifyban tedd át őket egy másik listába, és töltsd be azt is.`);
      }
      if (list.skipped) notes.push(`${list.skipped} elem nem Spotify-dal (pl. podcast vagy helyi fájl), ezek kimaradnak.`);
      if (list.tracks.length > songs.length) notes.push(`${list.tracks.length - songs.length} ismétlődő dal csak egyszer kerül be.`);
      start({ name: list.name || "Spotify-lista", listName: list.name, notes, songs });
    } catch (err) {
      fail(err.status ? err.message : `A lista most nem tölthető be (${err.message}). Próbáld újra.`);
    }
  });

  async function onFile() {
    const file = fileInput.files[0];
    if (!file) {
      batch = null;
      return render();
    }
    const listName = file.name.replace(/\.[^.]+$/, "").replace(/_+/g, " ");
    const failed = (msg) => start({ name: file.name, listName, songs: [], headerErrors: [msg] });
    if (file.size > MAX_FILE_BYTES) return failed("A fájl túl nagy (max. 5 MB).");
    try {
      start({ name: file.name, listName, ...tableToSongs(await readTable(file)) });
    } catch (err) {
      failed(err instanceof SpreadsheetError ? err.message : `A fájl nem olvasható (${err.message}).`);
    }
  }

  // ---- Betöltött adatok --------------------------------------------------------------------

  /** A közös készletben meglévő dal, aminek az adata nem változik (így ellenőrizni sem kell). */
  function unchanged(s, onExisting) {
    const hit = state.songs.find((x) => x.spotifyId === s.spotifyId);
    if (hit) return hit.mine && onExisting === "update" ? null : hit;
    // A Spotify-listából jövő cím és előadó biztos: más linkkel is felismerhető a meglévő dal.
    return s.trusted ? state.songs.find((x) => songKey(x) === songKey(s)) ?? null : null;
  }

  function render() {
    fill(report);
    fill(review);
    options.hidden = true;
    review.hidden = true;
    source.hidden = Boolean(batch?.opts);
    if (!batch) return;
    const p = batch;
    if (p.headerErrors.length) {
      append(report, el("div", { class: "box error", role: "alert" },
        el("p", {}, el("strong", {}, `A(z) „${p.name}” nem felel meg a formátumnak.`)),
        el("ul", {}, p.headerErrors.map((e) => el("li", {}, e))),
      ));
      return;
    }
    if (p.opts) return renderReview();

    for (const n of p.notes) append(report, el("div", { class: "box warn" }, el("p", {}, n)));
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
      .filter((s) => s.title && s.artist)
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
    const blanks = p.songs.filter((s) => missingFields(s).length).length;
    append(report,
      el("div", { class: "box ok" },
        el("p", {}, el("strong", {}, `„${p.name}”: ${p.songs.length} dal betöltve`),
          total ? `, ebből ${total} már megvan a közös dalok között${existing.others ? ` (${existing.others} dalt más töltött fel)` : ""}.` : ".",
          blanks ? ` ${blanks} dalnál van üres mező, ezeket az ellenőrzés megpróbálja kitölteni.` : ""),
      ),
      el("div", { class: "table-scroll" },
        el("table", { class: "preview" },
          el("thead", {}, el("tr", {}, ["Cím", "Előadó", "Év", "Tagek", "Link"].map((h) => el("th", {}, h)))),
          el("tbody", {},
            p.songs.slice(0, PREVIEW_ROWS).map((s) =>
              el("tr", {}, el("td", {}, s.title || "–"), el("td", {}, s.artist || "–"), el("td", {}, s.releaseYear ?? "–"),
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
    const newTags = [...new Set(batch.songs.flatMap((s) => s.tags))].filter((t) => !known.has(t)).sort();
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
    const listName = el("input", { type: "text", maxlength: 80, value: (batch.listName ?? "").slice(0, 80), autocomplete: "off" });
    const listError = el("p", { class: "error", hidden: true });
    makeList.addEventListener("change", () => (listName.disabled = !makeList.checked));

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
        el("button", { class: "btn", type: "button", onclick: () => begin(true) }, "Feltöltés"),
        el("button", { class: "btn secondary ghost", type: "button", onclick: () => begin(false) }, "Feltöltés ellenőrzés nélkül"),
      ),
      el("p", { class: "hint" }, "Feltöltés előtt minden új dalt ellenőrzök: a címet és az előadót a Spotifyon, az évet a MusicBrainzen és a Discogson. Ez dalonként kb. 1–2 másodperc."),
    );

    async function begin(verify) {
      listError.hidden = true;
      if (makeList.checked) {
        const { error } = validateName(listName.value);
        if (error) {
          listError.textContent = error;
          listError.hidden = false;
          return;
        }
      }
      batch.opts = { onExisting: update.checked ? "update" : "skip", listName: makeList.checked ? listName.value : null };
      batch.results = new Map();
      await check(batch.songs, { verify });
      // Ha nincs miről dönteni, mehet is.
      if (batch && batch.songs.every((s) => batch.results.get(s.key).status === "ok")) await upload();
    }
  }

  // ---- Ellenőrzés --------------------------------------------------------------------------

  /** Az adott dalok ellenőrzése, utána az áttekintő. verify: false → csak az üres mezőket gyűjti ki. */
  async function check(songs, { verify = true } = {}) {
    const mine = batch;
    const rest = [];
    for (const s of songs) {
      mine.approved.delete(s.key);
      mine.accepted.delete(`${s.key}:spotify`);
      mine.accepted.delete(`${s.key}:year`);
      const hit = unchanged(s, mine.opts.onExisting);
      if (hit || !verify) {
        // A meglévő dal adata nem változik: az üres mezőt a meglévőből pótoljuk.
        mine.results.set(s.key, {
          values: {
            title: s.title || (hit?.title ?? ""), artist: s.artist || (hit?.artist ?? ""),
            releaseYear: s.releaseYear ?? hit?.releaseYear ?? null, yearSource: s.yearSource ?? "manual",
          },
          filled: [], problems: [], suggest: {}, known: Boolean(hit),
        });
      } else rest.push(s);
    }
    if (rest.length) {
      let stopped = false;
      const progress = el("p", { class: "check-progress", role: "status" });
      const meter = el("progress", { max: 1, "aria-label": "Ellenőrzés" });
      const stop = el("button", { type: "button", class: "btn secondary", onclick: () => {
        stopped = true;
        stop.disabled = true;
      } }, "Leállítás");
      fill(report);
      options.hidden = true;
      source.hidden = true;
      review.hidden = false;
      fill(review, el("div", { class: "panel-box" },
        el("h3", {}, "Ellenőrzés…"), progress, meter,
        el("p", { class: "hint" }, "Közben más fülre is átmehetsz, de az oldalt ne zárd be. Leállításkor a hátralévők a nem ellenőrzöttek közé kerülnek."),
        el("div", { class: "copy-row" }, stop),
      ));
      const results = await verifySongs(rest, {
        ...importLookups(),
        stopped: () => stopped,
        onProgress: (d) => {
          progress.textContent = [d.spotifyTotal ? `Spotify: ${d.spotify}/${d.spotifyTotal}` : null, `Évszám: ${d.year}/${d.yearTotal}`].filter(Boolean).join(" · ");
          meter.max = d.spotifyTotal + d.yearTotal;
          meter.value = d.spotify + d.year;
        },
      });
      for (const [key, r] of results) mine.results.set(key, r);
    }
    // A besorolás itt rögzül: a kézi kitöltés nem helyettesíti a jóváhagyást.
    for (const s of songs) {
      const r = mine.results.get(s.key);
      r.status = statusOf(r);
    }
    render();
  }

  // ---- Áttekintő ---------------------------------------------------------------------------

  /** A dal feltöltendő alakja (az átvett javaslatokkal) vagy null, ha még hiányos vagy hibás. */
  function finalSong(s) {
    const r = batch.results.get(s.key);
    const v = {
      ...r.values,
      ...(batch.accepted.has(`${s.key}:spotify`) ? r.suggest.spotify : {}),
      ...(batch.accepted.has(`${s.key}:year`) ? r.suggest.year : {}),
    };
    const { song } = validateSong({ url: s.url, title: v.title, artist: v.artist, releaseYear: v.releaseYear, tags: mappedTags(s.tags) });
    return song ? { ...song, yearSource: v.yearSource } : null;
  }

  function renderReview() {
    const groups = { ok: [], diff: [], unverified: [], missing: [] };
    for (const s of batch.songs) groups[batch.results.get(s.key).status].push(s);
    const ready = () => [...groups.ok, ...groups.diff, ...[...groups.unverified, ...groups.missing].filter((s) => batch.approved.has(s.key))];

    const uploadBtn = el("button", { class: "btn", type: "button", onclick: () => upload() });
    const pending = el("p", { class: "hint", role: "status" });
    function renderBar() {
      const n = ready().length;
      const waiting = batch.songs.length - n;
      uploadBtn.textContent = `Feltöltés (${n} dal)`;
      uploadBtn.disabled = n === 0;
      pending.textContent = waiting ? `${waiting} dal jóváhagyásra vár. Ezek most kimaradnak, de feltöltés után is itt maradnak.` : "";
    }

    const known = groups.ok.filter((s) => batch.results.get(s.key).known).length;
    const filled = [...groups.ok, ...groups.diff].filter((s) => batch.results.get(s.key).filled.length);
    review.hidden = false;
    fill(review,
      groups.ok.length
        ? el("div", { class: "box ok" },
            el("p", {}, el("strong", {}, `${groups.ok.length} dal rendben`), known ? `, ebből ${known} már megvan a közös dalok között.` : "."))
        : null,
      filled.length
        ? el("details", { class: "format" },
            el("summary", {}, `${filled.length} dal üres mezői kitöltve`),
            el("ul", {}, filled.map((s) => {
              const { values: v, filled: f } = batch.results.get(s.key);
              return el("li", {}, `${v.title} – ${v.artist} (${v.releaseYear}) `,
                el("span", { class: "meta" }, `kitöltve: ${f.map(fieldLabel).join(", ")}${f.includes("releaseYear") ? ` · ${sourceLabel(v.yearSource)}` : ""}`));
            })))
        : null,
      groups.diff.length ? diffSection(groups.diff) : null,
      groups.unverified.length
        ? approveSection("Nem tudtuk ellenőrizni", "Ezeknél nem derült ki, hogy jók-e az adatok. Nézd át, ha kell, javítsd, és hagyd jóvá, amelyik mehet.", groups.unverified, renderBar)
        : null,
      groups.missing.length
        ? approveSection("Hiányzó adat", "Ezeknél üres mező maradt, mert nem sikerült lekérdezni. Töltsd ki kézzel, és hagyd jóvá.", groups.missing, renderBar)
        : null,
      pending,
      el("div", { class: "copy-row" },
        uploadBtn,
        el("button", { class: "btn secondary ghost", type: "button", onclick: reset }, batch.list || batch.uploaded ? "Befejezés a többi nélkül" : "Mégse"),
      ),
    );
    renderBar();
  }

  const describe = (v) => `${v.title || "(nincs cím)"} – ${v.artist || "(nincs előadó)"}${v.releaseYear ? ` (${v.releaseYear})` : ""}`;

  function diffSection(songs) {
    const boxes = [];
    const box = (s, kind, text) => {
      const id = `${s.key}:${kind}`;
      const input = el("input", { type: "checkbox", checked: batch.accepted.has(id), onchange: () => {
        input.checked ? batch.accepted.add(id) : batch.accepted.delete(id);
      } });
      boxes.push({ id, input });
      return el("label", { class: "check" }, input, text);
    };
    return el("section", { class: "panel-box" },
      el("h3", {}, "Eltérések ", el("span", { class: "meta" }, `${songs.length} dal`)),
      el("p", { class: "hint" }, "Jelöld be, amit átveszel. A többi a megadott adattal megy fel."),
      el("ul", { class: "review-list" }, songs.map((s) => {
        const { values, suggest } = batch.results.get(s.key);
        return el("li", {},
          el("a", { href: s.url, target: "_blank", rel: "noopener" }, describe(values)),
          suggest.spotify ? box(s, "spotify", `Spotify: „${suggest.spotify.title}” – ${suggest.spotify.artist}`) : null,
          suggest.year ? box(s, "year", `${sourceLabel(suggest.year.yearSource)}: ${suggest.year.releaseYear}`) : null,
        );
      })),
      el("button", { type: "button", class: "btn secondary", onclick: () => {
        for (const b of boxes) {
          b.input.checked = true;
          batch.accepted.add(b.id);
        }
      } }, "Minden javaslat átvétele"),
    );
  }

  /** Szerkeszthető sorok egyenkénti (vagy együttes) jóváhagyással és újrapróbálással. */
  function approveSection(title, hint, songs, onChange) {
    const rows = songs.map((s) => approveRow(s, onChange));
    return el("section", { class: "panel-box" },
      el("h3", {}, `${title} `, el("span", { class: "meta" }, `${songs.length} dal`)),
      el("p", { class: "hint" }, hint),
      el("ul", { class: "review-list" }, rows.map((r) => r.node)),
      el("div", { class: "copy-row" },
        el("button", { type: "button", class: "btn secondary", onclick: () => rows.forEach((r) => r.approve()) }, "Minden kitöltött jóváhagyása"),
        el("button", { type: "button", class: "btn secondary", onclick: () => retry(songs) }, "Újrapróbálás"),
      ),
    );
  }

  function approveRow(s, onChange) {
    const r = batch.results.get(s.key);
    const field = (key, props) => el("input", {
      type: "text", autocomplete: "off", value: r.values[key] ?? "", "aria-label": `${fieldLabel(key)}: ${describe(r.values)}`, ...props,
      oninput: (e) => {
        r.values[key] = e.target.value;
        if (key === "releaseYear") r.values.yearSource = "manual";
        sync();
      },
    });
    const inputs = {
      title: field("title", { placeholder: "Cím", maxlength: MAX_TEXT_LENGTH }),
      artist: field("artist", { placeholder: "Előadó", maxlength: MAX_TEXT_LENGTH }),
      releaseYear: field("releaseYear", { placeholder: "Év", inputmode: "numeric", maxlength: 4, class: "year-input" }),
    };
    const approve = el("input", { type: "checkbox", onchange: () => {
      approve.checked ? batch.approved.add(s.key) : batch.approved.delete(s.key);
      onChange();
    } });
    function sync() {
      const valid = finalSong(s) != null;
      if (!valid) batch.approved.delete(s.key);
      approve.disabled = !valid;
      approve.checked = batch.approved.has(s.key);
      for (const [key, input] of Object.entries(inputs)) input.classList.toggle("empty", !input.value.trim());
      onChange();
    }
    const adopt = (label, values) => el("button", { type: "button", class: "btn secondary", onclick: () => {
      Object.assign(r.values, values);
      for (const [key, input] of Object.entries(inputs)) input.value = r.values[key] ?? "";
      sync();
    } }, label);
    const { spotify, year } = r.suggest;
    const node = el("li", {},
      el("div", { class: "review-fields" }, inputs.title, inputs.artist, inputs.releaseYear,
        el("label", { class: "check" }, approve, "Jóváhagyom")),
      el("p", { class: "meta" }, r.problems.length ? `${r.problems.join("; ")} · ` : "", el("a", { href: s.url, target: "_blank", rel: "noopener" }, "megnyitás a Spotifyon")),
      spotify || year
        ? el("div", { class: "copy-row" },
            spotify ? adopt(`Átvétel: „${spotify.title}” – ${spotify.artist}`, spotify) : null,
            year ? adopt(`Átvétel: ${year.releaseYear} (${sourceLabel(year.yearSource)})`, year) : null)
        : null,
    );
    // Az első kirajzoláskor a feltöltés sávja még nem él: csak a sor állapota frissül.
    approve.disabled = finalSong(s) == null;
    approve.checked = batch.approved.has(s.key);
    for (const input of Object.values(inputs)) input.classList.toggle("empty", !input.value.trim());
    return {
      node,
      approve() {
        if (finalSong(s)) batch.approved.add(s.key);
        sync();
      },
    };
  }

  /** Újra ellenőrzi a dalokat a közben kézzel beírt adatokkal. */
  async function retry(songs) {
    for (const s of songs) {
      const v = batch.results.get(s.key).values;
      const year = Number.parseInt(v.releaseYear, 10);
      if (v.title !== s.title || v.artist !== s.artist) s.trusted = false;
      Object.assign(s, { title: String(v.title ?? "").trim(), artist: String(v.artist ?? "").trim(), releaseYear: Number.isInteger(year) ? year : null, yearSource: v.yearSource });
    }
    await check(songs);
  }

  // ---- Feltöltés ---------------------------------------------------------------------------

  async function upload() {
    const p = batch;
    const going = p.songs.filter((s) => {
      const st = p.results.get(s.key).status;
      return st === "ok" || st === "diff" || p.approved.has(s.key);
    });
    const songs = going.map(finalSong);
    if (!songs.length || songs.includes(null)) return toast("Van hiányos vagy hibás adat a feltöltendő dalok között.", "error");
    const body = songs.map(({ url, title, artist, releaseYear, tags, yearSource }) => ({ url, title, artist, releaseYear, tags, yearSource }));
    fill(result);
    try {
      const r = await busy(() => api("/api/songs", { method: "POST", body: { songs: body, onExisting: p.opts.onExisting } }), "Feltöltés…");
      let listLine = null;
      if (p.opts.listName) {
        const ids = [...new Set(songs.map((s) => r.idBySpotifyId[s.spotifyId]).filter(Boolean))];
        const { list } = await busy(() => {
          if (!p.list) return api("/api/my/lists", { method: "POST", body: { name: p.opts.listName, songIds: ids } });
          // Második kör: a már elkészült lista végére.
          const current = listById(p.list.id)?.songIds ?? p.list.songIds;
          return api(`/api/my/lists/${p.list.id}`, { method: "PATCH", body: { songIds: [...new Set([...current, ...ids])] } });
        }, "Lista mentése…");
        listLine = el("p", {}, `A(z) „${list.name}” listán ${list.songIds.length} dal van. `, el("a", { href: `#lists/${list.id}` }, "Lista megnyitása"));
        p.list = list;
        applyList(list);
      }
      p.uploaded = true;
      const sent = new Set(going.map((s) => s.key));
      p.songs = p.songs.filter((s) => !sent.has(s.key));
      append(result, el("div", { class: "box ok" },
        el("p", {}, el("strong", {}, "Kész. "), [
          `${r.created} új dal`,
          r.updated ? `${r.updated} frissítve` : null,
          r.skipped ? `${r.skipped} már megvolt (változatlan${r.others ? `, ebből ${r.others} másé` : ""})` : null,
          r.duplicates?.length ? `${r.duplicates.length} más linkkel már megvolt (nem került fel újra)` : null,
        ].filter(Boolean).join(", "), "."),
        p.songs.length ? el("p", {}, `${p.songs.length} dal még jóváhagyásra vár, lásd fent.`) : null,
        listLine,
      ));
      if (p.songs.length) render();
      else reset();
      await reloadSongsAndLists();
      toast("Import kész.");
    } catch (err) {
      render();
      append(result, el("div", { class: "box error", role: "alert" },
        el("p", {}, el("strong", {}, err.message)),
        Array.isArray(err.data?.details) ? el("ul", {}, err.data.details.map((d) => el("li", {}, d))) : null,
      ));
    }
  }

  window.addEventListener("beforeunload", (e) => {
    if (batch?.opts) e.preventDefault(); // folyamatban lévő ellenőrzés vagy jóváhagyás
  });
  fileInput.addEventListener("change", onFile);
  // Ugyanazt a (közben javított) fájlt újra kiválasztva a böngésző nem küld change eseményt:
  // a választó megnyitásakor ürítjük, így mindig újraolvassuk.
  fileInput.addEventListener("click", (e) => (e.currentTarget.value = ""));
  fileInput.addEventListener("cancel", onFile);
}
