// Belépés e-maillel: captcha → kód kérése → kód beírása. Jelszó nincs; az első belépés
// egyben a regisztráció. Belépés után, ha még nincs becenév, felajánljuk a megadását.

import { el, $, modal, fill } from "./dom.js";
import { publicApi, setSession } from "./client.js";

let captcha = { token: null, widgetId: null, loading: null };

function loadTurnstile() {
  captcha.loading ??= (async () => {
    const { turnstileSiteKey } = await publicApi("/api/config");
    await new Promise((resolve, reject) => {
      const script = el("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async: true });
      script.onload = resolve;
      script.onerror = () => reject(new Error("A captcha nem tölthető be. Ellenőrizd a netkapcsolatot."));
      document.head.append(script);
    });
    return turnstileSiteKey;
  })();
  return captcha.loading;
}

/**
 * A belépő űrlap a containerbe. onLoggedIn(profile) a sikeres belépés után fut.
 */
export function renderLogin(container, { onLoggedIn }) {
  const email = el("input", { type: "email", id: "login-email", autocomplete: "email", required: true, placeholder: "te@pelda.hu" });
  const code = el("input", { type: "text", id: "login-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 12, placeholder: "123456" });
  const status = el("p", { class: "hint", role: "status" });
  const error = el("p", { class: "error", role: "alert", hidden: true });
  const captchaBox = el("div", { class: "captcha" });
  const sendBtn = el("button", { class: "btn", type: "submit", disabled: true }, "Kód kérése");
  const verifyBtn = el("button", { class: "btn", type: "submit" }, "Belépés");

  // A mező és a gomb egy sorban (ha kifér); a captcha alatta, a gomb addig tiltott.
  const stepEmail = el("form", { class: "login-step", novalidate: true },
    el("div", { class: "field" },
      el("label", { for: "login-email" }, el("strong", {}, "E-mail cím")),
      el("div", { class: "inline-row" }, email, sendBtn),
    ),
    captchaBox,
  );
  const stepCode = el("form", { class: "login-step", novalidate: true, hidden: true },
    el("p", {}, "Küldtünk egy belépőkódot a(z) ", el("strong", { class: "sent-to" }), " címre. A levél pár perc alatt megérkezik; nézd meg a spam mappát is."),
    el("div", { class: "field" },
      el("label", { for: "login-code" }, el("strong", {}, "A kód a levélből")),
      el("div", { class: "inline-row" }, code, verifyBtn),
    ),
    el("button", { class: "btn secondary", type: "button", onclick: () => showStep("email") }, "Másik cím / új kód"),
  );

  fill(container,
    el("p", { class: "lead small" }, "Jelszó nincs: megadod az e-mail címed, és a levélben kapott kóddal belépsz. Az első belépés egyben a regisztráció."),
    stepEmail, stepCode, error, status,
  );

  const showError = (msg) => {
    error.textContent = msg || "";
    error.hidden = !msg;
  };
  function showStep(which) {
    stepEmail.hidden = which !== "email";
    stepCode.hidden = which !== "code";
    showError("");
    (which === "email" ? email : code).focus();
  }

  const updateSend = () => (sendBtn.disabled = !captcha.token || !email.value.includes("@"));
  email.addEventListener("input", updateSend);

  loadTurnstile()
    .then((siteKey) => {
      captcha.widgetId = window.turnstile.render(captchaBox, {
        sitekey: siteKey,
        language: "hu",
        theme: "dark", // az oldal mindig sötét (mint az app)
        callback: (t) => {
          captcha.token = t;
          updateSend();
        },
        "expired-callback": () => {
          captcha.token = null;
          updateSend();
        },
        "error-callback": () => {
          captcha.token = null;
          updateSend();
          showError("A captcha hibát jelzett. Frissítsd az oldalt.");
        },
      });
    })
    .catch((err) => showError(err.message));

  stepEmail.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (sendBtn.disabled) return;
    showError("");
    sendBtn.disabled = true;
    sendBtn.textContent = "Küldés…";
    try {
      await publicApi("/api/auth/code", { method: "POST", body: { email: email.value, captchaToken: captcha.token } });
      $(".sent-to", stepCode).textContent = email.value.trim();
      code.value = "";
      showStep("code");
    } catch (err) {
      showError(err.message);
    } finally {
      captcha.token = null; // a Turnstile token egyszer használható
      if (window.turnstile && captcha.widgetId != null) window.turnstile.reset(captcha.widgetId);
      sendBtn.textContent = "Kód kérése";
      updateSend();
    }
  });

  stepCode.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("");
    verifyBtn.disabled = true;
    try {
      const { session, profile } = await publicApi("/api/auth/verify", {
        method: "POST",
        body: { email: email.value, code: code.value },
      });
      setSession(session);
      onLoggedIn(profile);
    } catch (err) {
      showError(err.message);
    } finally {
      verifyBtn.disabled = false;
    }
  });

  email.focus();
}

/** Becenév megadása / módosítása. Visszaad: az új profil, vagy null, ha mégse. */
export async function editNickname(current, save, { first = false } = {}) {
  const input = el("input", { type: "text", value: current ?? "", maxlength: 30, autocomplete: "nickname", placeholder: "pl. Almos" });
  let profile = null;
  const r = await modal({
    title: first ? "Üdv! Adsz magadnak becenevet?" : "Becenév",
    body: [
      el("p", {}, "A becenév a listáid készítőjeként látszik az appban, és arra szűrni is lehet. Nem kötelező, később is megadhatod; az e-mail címed nem látszik sehol."),
      el("label", { class: "field" }, el("span", {}, "Becenév"), input),
    ],
    buttons: [
      { label: first ? "Most nem" : "Mégse", value: "cancel", kind: "secondary" },
      { label: "Mentés", value: "ok", submit: true },
    ],
    validate: async (v) => {
      if (v !== "ok") return null;
      try {
        profile = await save(input.value);
        return null;
      } catch (err) {
        return err.message;
      }
    },
    onOpen: () => input.focus(),
  });
  return r === "ok" ? profile : null;
}
