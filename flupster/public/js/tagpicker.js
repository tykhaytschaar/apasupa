// Tagválasztó: a közös tagek közül ajánl (datalist), új tagnál pedig rákérdez, ha nagyon
// hasonló tag már létezik („hiphop” → „hip-hop”?).

import { el } from "./dom.js";
import { findSimilarTags, normalizeTag, validateTag, MAX_TAGS_PER_SONG } from "../lib/tags.js";
import { tagNames } from "./store.js";

/** A közös tagek datalistje (egy példány az oldalon), a store változásakor frissül. */
export function updateTagDatalist() {
  let list = document.getElementById("tag-options");
  if (!list) {
    list = el("datalist", { id: "tag-options" });
    document.body.append(list);
  }
  list.replaceChildren(...tagNames().map((t) => el("option", { value: t })));
}

/**
 * @param {object} opts
 * @param {string[]} [opts.value]
 * @param {(tags: string[]) => void} [opts.onChange]
 * @param {string} [opts.label]
 */
export function tagPicker({ value = [], onChange, label = "Tagek" } = {}) {
  let tags = [...value];
  const chips = el("span", { class: "chips" });
  const input = el("input", {
    type: "text", list: "tag-options", placeholder: "pl. rock, 80s, magyar", autocomplete: "off", maxlength: 40,
    "aria-label": label,
  });
  const help = el("div", { class: "tag-help", "aria-live": "polite" });
  const node = el("div", { class: "tagpicker" }, el("div", { class: "tag-row" }, chips, input), help);

  const known = () => new Set(tagNames());

  function render() {
    const k = known();
    chips.replaceChildren(
      ...tags.map((t) =>
        el("span", { class: k.has(t) ? "chip" : "chip new", title: k.has(t) ? t : `${t} (új tag)` },
          t,
          el("button", { type: "button", class: "chip-x", "aria-label": `${t} levétele`, onclick: () => remove(t) }, "×"),
        ),
      ),
    );
  }

  function set(next) {
    tags = next;
    render();
    onChange?.(tags);
  }
  const remove = (t) => set(tags.filter((x) => x !== t));

  function add(tag) {
    help.replaceChildren();
    input.value = "";
    if (tags.includes(tag)) return;
    if (tags.length >= MAX_TAGS_PER_SONG) {
      help.append(el("p", { class: "error" }, `Legfeljebb ${MAX_TAGS_PER_SONG} tag lehet egy dalon.`));
      return;
    }
    set([...tags, tag]);
  }

  /** A beírt szöveg feldolgozása; hasonló meglévő tagnél választást kínál. */
  function tryAdd(raw) {
    help.replaceChildren();
    if (!raw.trim()) return;
    const { tag, error } = validateTag(raw);
    if (error) {
      help.append(el("p", { class: "error" }, error));
      return;
    }
    if (known().has(tag)) return add(tag);
    const similar = findSimilarTags(tag, tagNames()).slice(0, 3);
    if (!similar.length) return add(tag);
    help.append(
      el("div", { class: "box warn tag-suggest" },
        el("p", {}, `„${tag}” még nincs a közös tagek között. Nem ezek valamelyikére gondoltál?`),
        el("div", { class: "copy-row" },
          similar.map((s) => el("button", { type: "button", class: "btn secondary", onclick: () => add(s) }, s)),
          el("button", { type: "button", class: "btn secondary ghost", onclick: () => add(tag) }, `Új tag: „${tag}”`),
        ),
      ),
    );
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      tryAdd(input.value);
    } else if (e.key === "Backspace" && !input.value && tags.length) {
      remove(tags.at(-1));
    }
  });
  // A datalistből választott (meglévő) tag azonnal bekerül; a többit Enter/vessző adja be.
  // (A change a mező elhagyásakor is jön: ilyenkor nem rajzolunk újra, különben a
  // javaslat gombjára kattintás elveszne.)
  input.addEventListener("change", () => {
    const tag = normalizeTag(input.value);
    if (tag && known().has(tag)) add(tag);
  });

  render();
  return {
    node,
    get value() {
      return tags;
    },
    /** Mentés előtt: a mezőben maradt, még be nem adott szöveg. */
    get pending() {
      return input.value.trim();
    },
    flush() {
      if (input.value.trim()) tryAdd(input.value);
    },
    set,
  };
}

/** Tagek chipként, csak megjelenítésre. */
export const tagChips = (tags) => el("span", { class: "chips" }, tags.map((t) => el("span", { class: "chip" }, t)));

