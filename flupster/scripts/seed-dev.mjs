// A helyi fejlesztői szerver (npm run dev, memóriabeli adatréteg) feltöltése tesztadattal: az
// éles oldal nyilvános listáit (csak olvasás) a készítőjük becenevével, külön teszt-
// felhasználókként tölti fel (készítőnként egy; a becenév nélküliek listánként külön).
// Belépés utána: teszt1@pelda.hu, teszt2@pelda.hu, …, a 123456 kóddal.
//
// Használat (futó szerver mellett, másik terminálban):
//   npm run seed                       # http://localhost:8888-ra
//   PORT=8899 npm run seed             # más portra
//   SOURCE=https://… npm run seed      # más forrásoldalról
// Csak a memóriabeli szerverre: valódi Supabase-adatbázis ellen nem fut.

const PORT = Number(process.env.PORT || 8888);
const TARGET = `http://localhost:${PORT}`;
const SOURCE = process.env.SOURCE || "https://flupster.apasupa.com";

async function call(method, path, body, token) {
  let res;
  try {
    res = await fetch(TARGET + path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(`Nem érem el a szervert: ${TARGET}. Fut az npm run dev (ugyanezen a porton)?`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error ?? ""}`);
  return data;
}

async function login(email, nickname) {
  // A dev-szerver a Cloudflare teszt-kulcsaival fut: bármilyen captcha-token átmegy.
  await call("POST", "/api/auth/code", { email, captchaToken: "dev-seed" });
  const { session } = await call("POST", "/api/auth/verify", { email, code: "123456" });
  if (nickname) await call("PUT", "/api/me", { nickname }, session.accessToken).catch(() => {});
  return session;
}

async function main() {
  const probe = await fetch(`${TARGET}/api/config`).catch(() => null);
  if (!probe) throw new Error(`Nem érem el a szervert: ${TARGET}. Fut az npm run dev (ugyanezen a porton)?`);
  if (probe.headers.get("x-flupster-db") !== "memory") {
    throw new Error(`A ${TARGET} nem a memóriabeli fejlesztői szerver (npm run dev SUPABASE_* nélkül). Valódi adatbázisba nem töltök. Kilépek.`);
  }

  const { lists } = await (await fetch(`${SOURCE}/api/lists`)).json();
  console.log(`${lists.length} lista a forrásból (${SOURCE}).`);
  const users = new Map(); // készítő → { email, session }
  for (const [i, l] of lists.entries()) {
    const who = l.owner ?? `\u0000${i}`;
    if (!users.has(who)) {
      const email = `teszt${users.size + 1}@pelda.hu`;
      users.set(who, { email, session: await login(email, l.owner ?? null) });
    }
    const { email, session } = users.get(who);
    const detail = await (await fetch(`${SOURCE}/api/lists/${l.slug}`)).json();
    const r = await call("POST", "/api/songs", { songs: detail.songs }, session.accessToken);
    const songIds = [...new Set(detail.songs.map((s) => r.idBySpotifyId[s.url.split("/").pop()]).filter(Boolean))];
    await call("POST", "/api/my/lists", { name: l.name, songIds }, session.accessToken);
    console.log(`  ${email} (${l.owner ?? "becenév nélkül"}): „${l.name}”, ${songIds.length} dal (${r.created} új)`);
  }
  console.log(`Kész. Belépés: ${TARGET}, pl. teszt1@pelda.hu, kód: 123456.`);
}

main().catch((err) => {
  console.error(`Hiba: ${err.message}`);
  process.exit(1);
});
