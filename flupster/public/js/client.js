// Az API hívása és a munkamenet (access + refresh token) kezelése. A munkamenet a böngésző
// localStorage-ában él; lejárat előtt, illetve 401 után egyszer frissít, ha az sem megy,
// kijelentkeztet (onLogout).

const KEY = "flupster.session";
const REFRESH_MARGIN_SEC = 60;

export class ApiError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

let session = load();
let refreshing = null;
const listeners = new Set();

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? null;
  } catch {
    return null;
  }
}

export function getSession() {
  return session;
}

export function setSession(s) {
  session = s;
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
}

export function logout() {
  setSession(null);
  for (const fn of listeners) fn();
}

export const onLogout = (fn) => listeners.add(fn);

async function raw(path, { method = "GET", body, token, signal } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal });
  } catch (err) {
    throw new ApiError(0, `Hálózati hiba: ${err.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || `Hiba történt (HTTP ${res.status}).`, data);
  return data;
}

async function refresh() {
  refreshing ??= raw("/api/auth/refresh", { method: "POST", body: { refreshToken: session?.refreshToken } })
    .then(({ session: s }) => setSession(s))
    .catch((err) => {
      if (err.status === 401) logout();
      throw err;
    })
    .finally(() => (refreshing = null));
  return refreshing;
}

/** Nyilvános végpont. */
export const publicApi = (path, opts) => raw(path, opts);

/** Bejelentkezést igénylő végpont. */
export async function api(path, opts = {}) {
  if (!session) throw new ApiError(401, "Lépj be.");
  if (session.expiresAt - Date.now() / 1000 < REFRESH_MARGIN_SEC) await refresh();
  try {
    return await raw(path, { ...opts, token: session.accessToken });
  } catch (err) {
    if (err.status !== 401 || !session) throw err;
    await refresh();
    return raw(path, { ...opts, token: session.accessToken });
  }
}
