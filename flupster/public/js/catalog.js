// „Összes lista”: a nyilvános katalógus (amit az app is lát) készítővel, dalszámmal és
// tagekkel, szűrhetően. Belépés nélkül is működik.

import { el, formatTime, fill } from "./dom.js";
import { publicApi } from "./client.js";
import { tagChips } from "./tagpicker.js";
import { filterLists, NO_OWNER } from "../lib/filter.js";

export function renderCatalog(container) {
  const q = el("input", { type: "search", placeholder: "Lista vagy készítő…", "aria-label": "Keresés" });
  const owner = el("select", { "aria-label": "Készítő" });
  const tag = el("select", { "aria-label": "Tag" });
  const ul = el("ul", { class: "cards" }, el("li", { class: "hint" }, "Betöltés…"));
  let lists = [];

  fill(container,
    el("div", { class: "toolbar" }, q, owner, tag,
      el("button", { class: "btn secondary", type: "button", onclick: () => load() }, "Frissítés")),
    ul,
    el("p", { class: "hint" }, "API: ", el("code", {}, "GET /api/lists"), " (összes lista) és ", el("code", {}, "GET /api/lists/<azonosító>"), " (egy lista JSON-ja)."),
  );

  function renderSelects() {
    const owners = [...new Set(lists.map((l) => l.owner ?? NO_OWNER))].sort((a, b) => a.localeCompare(b, "hu"));
    const tags = [...new Set(lists.flatMap((l) => l.tags))].sort((a, b) => a.localeCompare(b, "hu"));
    const keep = (sel, values) => (values.includes(sel.value) ? sel.value : "");
    const o = keep(owner, owners);
    const t = keep(tag, tags);
    fill(owner, el("option", { value: "" }, "Minden készítő"), owners.map((n) => el("option", { value: n }, n === NO_OWNER ? "(becenév nélkül)" : n)));
    fill(tag, el("option", { value: "" }, "Minden tag"), tags.map((n) => el("option", { value: n }, n)));
    owner.value = o;
    tag.value = t;
  }

  function render() {
    const shown = filterLists(lists, { q: q.value, owner: owner.value || null, tag: tag.value || null });
    fill(ul,
      ...(shown.length
        ? shown.map((l) =>
            el("li", { class: "card" },
              el("div", { class: "card-main" },
                el("h3", {}, el("a", { href: l.url, target: "_blank", rel: "noopener" }, l.name)),
                el("p", { class: "meta" }, `${l.count} dal · készítő: ${l.owner ?? "–"} · módosítva: ${formatTime(l.uploadedAt)}`),
                tagChips(l.tags),
              ),
            ),
          )
        : [el("li", { class: "hint" }, lists.length ? "Nincs a szűrőnek megfelelő lista." : "Még nincs nyilvános lista.")]),
    );
  }

  async function load() {
    if (!lists.length) {
      fill(ul, el("li", { class: "loading", role: "status" }, el("span", { class: "busy-disc small", "aria-hidden": "true" }), "Listák betöltése…"));
    }
    try {
      lists = (await publicApi("/api/lists")).lists;
      renderSelects();
      render();
    } catch (err) {
      fill(ul, el("li", { class: "hint" }, `A listák nem tölthetők be (${err.message}).`));
    }
  }

  for (const i of [q, owner, tag]) i.addEventListener("input", render);
  return { load };
}
