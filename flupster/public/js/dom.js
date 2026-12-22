// Kis DOM-segédek. A felhasználói adat mindig textContent-ként kerül be (nincs innerHTML).

export const $ = (sel, root = document) => root.querySelector(sel);

const PROPS = new Set(["value", "checked", "disabled", "selected", "hidden", "open", "indeterminate"]);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (PROPS.has(k)) node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  append(node, children);
  return node;
}

/**
 * A node tartalmának cseréje. A natív replaceChildren() a null-t „null” szövegként, a tömböt
 * vesszővel összefűzött szövegként szúrná be; ez (mint az append) kihagyja és kilapítja őket.
 */
export function fill(node, ...children) {
  node.replaceChildren();
  return append(node, children);
}

export function append(node, ...children) {
  for (const c of children.flat(Infinity)) {
    if (c != null && c !== false) node.append(c instanceof Node ? c : String(c));
  }
  return node;
}

export const formatTime = (iso) =>
  iso ? new Date(iso).toLocaleString("hu-HU", { dateStyle: "medium", timeStyle: "short" }) : "–";

export const plural = (n, word) => `${n} ${word}`;

// ---- Várakozás ---------------------------------------------------------------------------

const BUSY_DELAY_MS = 150; // a gyors műveleteknél ne villanjon fel
let busyCount = 0;
let busyTimer = null;
let busyDialog = null;
let busyLabel = "";

function setBusyLabel(label) {
  busyLabel = label;
  if (!busyDialog) return;
  busyDialog.setAttribute("aria-label", label);
  $(".busy-label", busyDialog).textContent = label;
}

/**
 * A művelet idejére elsötétíti és letiltja az oldalt (forgó lemez + felirat), így nem lehet
 * közben újra kattintani. Modális <dialog>, ezért a már nyitott ablakok fölé is kerül, és a
 * billentyűzetet is elfogja. Egymásba ágyazható (a belső
 * művelet alatt annak a felirata látszik). Visszaadja a művelet eredményét.
 */
export async function busy(fn, label = "Egy pillanat…") {
  busyCount++;
  const outerLabel = busyLabel;
  setBusyLabel(label);
  if (busyCount === 1) {
    busyTimer = setTimeout(() => {
      busyDialog = el("dialog", { class: "busy-overlay", "aria-label": busyLabel },
        el("div", { class: "busy-box", role: "status", "aria-live": "polite" },
          el("span", { class: "busy-disc", "aria-hidden": "true" }),
          el("span", { class: "busy-label" }, busyLabel),
        ),
      );
      busyDialog.addEventListener("cancel", (e) => e.preventDefault()); // Esc ne zárja be
      document.body.append(busyDialog);
      busyDialog.showModal();
    }, BUSY_DELAY_MS);
  }
  try {
    return await fn();
  } finally {
    busyCount--;
    setBusyLabel(busyCount ? outerLabel : "");
    if (busyCount === 0) {
      clearTimeout(busyTimer);
      busyDialog?.close();
      busyDialog?.remove();
      busyDialog = null;
    }
  }
}

// ---- Értesítés ---------------------------------------------------------------------------

let toastTimer;
export function toast(message, kind = "ok") {
  let box = $("#toast");
  if (!box) {
    box = el("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" });
    document.body.append(box);
  }
  box.className = `toast ${kind} show`;
  box.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), kind === "error" ? 6000 : 3000);
}

// ---- Párbeszédablakok ---------------------------------------------------------------------

/**
 * Modális ablak. buttons: [{ label, value, kind?: "secondary"|"danger", submit?: true }].
 * A submit gomb előtt a validate() futhat (hibaszöveg → nem zár be).
 * Visszaad: a megnyomott gomb value-ja (Esc / Mégse: null).
 */
export function modal({ title, body = [], buttons, validate, wide = false, onOpen }) {
  return new Promise((resolve) => {
    const error = el("p", { class: "error", hidden: true, role: "alert" });
    const form = el("form", { method: "dialog", class: "dialog-form", novalidate: true });
    const dialog = el("dialog", { class: wide ? "dialog wide" : "dialog" },
      form,
    );
    append(form, [
      el("h3", {}, title),
      el("div", { class: "dialog-body" }, body),
      error,
      el("div", { class: "dialog-buttons" },
        buttons.map((b) =>
          el("button", {
            class: `btn ${b.kind ?? ""}`,
            value: b.value ?? "",
            type: b.submit ? "submit" : "button",
            onclick: b.submit ? null : () => close(b.value ?? null),
          }, b.label),
        ),
      ),
    ]);
    let result = null;
    const close = (value) => {
      result = value;
      dialog.close();
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = e.submitter?.value ?? buttons.find((b) => b.submit)?.value;
      if (validate) {
        const msg = await busy(() => validate(value), "Mentés…");
        if (msg) {
          error.textContent = msg;
          error.hidden = false;
          return;
        }
      }
      close(value);
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    onOpen?.(dialog);
  });
}

export async function confirmDialog(message, { okLabel = "Rendben", danger = false, title = "Biztos?" } = {}) {
  const r = await modal({
    title,
    body: [el("p", {}, message)],
    buttons: [
      { label: "Mégse", value: "cancel", kind: "secondary" },
      { label: okLabel, value: "ok", kind: danger ? "danger" : "", submit: true },
    ],
  });
  return r === "ok";
}

/** Egy szövegmező bekérése. validate(érték) → hibaszöveg vagy semmi. Visszaad: az érték vagy null. */
export async function promptDialog(title, { label, value = "", placeholder = "", okLabel = "Mentés", validate, maxlength } = {}) {
  const input = el("input", { type: "text", value, placeholder, maxlength, autocomplete: "off" });
  const r = await modal({
    title,
    body: [el("label", { class: "field" }, el("span", {}, label), input)],
    buttons: [
      { label: "Mégse", value: "cancel", kind: "secondary" },
      { label: okLabel, value: "ok", submit: true },
    ],
    validate: (v) => (v === "ok" && validate ? validate(input.value) : null),
    onOpen: () => input.select(),
  });
  return r === "ok" ? input.value : null;
}
