// A Dalok és a Listák közös szűrőelemei: lenyitható szűrőpanel és több tagot engedő választó.

import { el, fill } from "./dom.js";

/**
 * Tagválasztó gombokkal; több is bekapcsolható (VAGY kapcsolat).
 * @param {{ value?: string[], onChange: (tags: string[]) => void }} opts
 * @returns {{ node, value: string[], setOptions(options: Array<{ value, label }>): void, clear(): void }}
 */
export function tagFilter({ value = [], onChange }) {
  const selected = new Set(value);
  const buttons = new Map(); // érték → gomb
  const box = el("div", { class: "tag-toggles" });
  const node = el("div", { class: "tag-filter", role: "group", "aria-label": "Tagek (bármelyik)" },
    el("span", { class: "filter-label" }, "Tagek ", el("span", { class: "meta" }, "(bármelyik illik)")), box);
  let optionKey = null;

  const sync = () => {
    for (const [v, b] of buttons) b.setAttribute("aria-pressed", String(selected.has(v)));
  };
  function toggle(v) {
    if (!selected.delete(v)) selected.add(v);
    sync();
    onChange([...selected]);
  }

  return {
    node,
    get value() { return [...selected]; },
    /** A megszűnt tagek kiesnek a választásból. Változatlan készletnél nem rajzol újra (a fókusz marad). */
    setOptions(options) {
      const key = JSON.stringify(options);
      if (key === optionKey) return;
      optionKey = key;
      buttons.clear();
      for (const o of options) buttons.set(o.value, el("button", { type: "button", class: "tag-toggle", onclick: () => toggle(o.value) }, o.label));
      for (const v of selected) if (!buttons.has(v)) selected.delete(v);
      fill(box, ...buttons.values());
      node.hidden = !options.length;
      sync();
    },
    clear() {
      selected.clear();
      sync();
    },
  };
}

let nextId = 0;

/**
 * Keresőmező + „Szűrők” gomb, alatta az alapból csukott panel. A gombon látszik, hány szűrő él,
 * így csukva is feltűnik, ha szűkítve van a lista.
 * @param {{ search: Node, fields: Node[], onClear: () => void, open?: boolean, onToggle?: (open: boolean) => void }} opts
 * @returns {{ node, setCount(n: number): void }}
 */
export function filterBar({ search, fields, onClear, open = false, onToggle }) {
  const id = `filters-${++nextId}`;
  const label = el("span", {}, "Szűrők");
  const button = el("button", { type: "button", class: "btn secondary filter-toggle", "aria-controls": id, onclick: () => setOpen(panel.hidden) }, label);
  const panel = el("div", { class: "filter-panel", id },
    fields,
    el("button", { type: "button", class: "btn secondary ghost", onclick: onClear }, "Szűrők törlése"),
  );
  function setOpen(value) {
    panel.hidden = !value;
    button.setAttribute("aria-expanded", String(value));
    onToggle?.(value);
  }
  setOpen(open);
  return {
    node: el("div", { class: "filters" }, el("div", { class: "toolbar" }, search, button), panel),
    setCount(n) {
      label.textContent = n ? `Szűrők (${n})` : "Szűrők";
      button.classList.toggle("active", n > 0);
    },
  };
}
