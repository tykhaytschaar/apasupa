// Egyszeri migráció: a régi (Netlify Blobs alapú) API listáit átviszi a Supabase-be.
// A régi API-t olvassa (GET /api/lists és /api/lists/<slug>), ezért az ÚJ verzió
// élesítése ELŐTT kell futtatni, amíg a régi még kiszolgál.
//
//   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/migrate-from-api.mjs \
//     --owner te@pelda.hu [--nick te@pelda.hu=Becenév] [--map zsana=masik@pelda.hu] \
//     [--fixes scripts/migration-fixes.json] [--source https://flupster.apasupa.com] [--dry-run]
//
// --owner: alapértelmezett tulajdonos (e-mail); --map slug=email: listánként más tulajdonos;
// --nick email=Becenév: becenév beállítása. A hiányzó felhasználókat létrehozza (megerősített
// e-mail címmel; belépni a szokásos kóddal tudnak). A slug, a név, a létrehozás és a
// feltöltés ideje (az app verzióösszevetése miatt) megmarad. Újrafuttatható: a már meglévő
// slugú listát kihagyja. Ha ugyanaz a dal (Spotify ID) egy tulajdonosnál több listán más
// adattal szerepel, az első marad, a többit kiírja.
// --fixes fájl: javítások átvitel közben, { slug: { <régi Spotify ID>: { title?, artist?,
// releaseYear?, url?, was? } } } alakban (a „was” csak megjegyzés). Minden javításnak
// illeszkednie kell; a javított listák módosítási ideje a mostani lesz, így az app
// „Frissíthető”-t jelez rájuk, és a javított adat lekerül a telefonokra.
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { spotifyTrackId } from "../public/lib/songs.js";

function parseArgs(argv) {
  const opts = { source: "https://flupster.apasupa.com", map: {}, nick: {}, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--source") opts.source = next();
    else if (a === "--owner") opts.owner = next().toLowerCase();
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--fixes") opts.fixes = JSON.parse(readFileSync(next(), "utf8"));
    else if (a === "--map" || a === "--nick") {
      const arg = next() ?? "";
      const [k, v] = arg.split("=");
      if (!k || !v) throw new Error(`${a} után kulcs=érték kell egyben (pl. ${a === "--map" ? "zsana=valaki@pelda.hu" : "valaki@pelda.hu=Becenév"}), ezt kaptam: „${arg}”`);
      if (a === "--map") opts.map[k] = v.toLowerCase();
      else opts.nick[k.toLowerCase()] = v;
    } else throw new Error(`Ismeretlen kapcsoló: ${a}`);
  }
  if (!opts.owner) throw new Error("Kell az --owner <email>.");
  return opts;
}

async function getJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** A javítások alkalmazása a lista dalaira; visszaadja, hány dal változott. */
function applyFixes(slug, songs, fixes) {
  const pending = new Map(Object.entries(fixes ?? {}));
  for (const s of songs) {
    const id = spotifyTrackId(s.url);
    const fix = pending.get(id);
    if (!fix) continue;
    pending.delete(id);
    const { was, ...changes } = fix;
    if (changes.url && !spotifyTrackId(changes.url)) throw new Error(`--fixes ${slug}/${id}: rossz url ${changes.url}`);
    if ("releaseYear" in changes && !Number.isInteger(changes.releaseYear)) throw new Error(`--fixes ${slug}/${id}: rossz év`);
    const diff = Object.entries(changes)
      .filter(([k, v]) => s[k] !== v)
      .map(([k, v]) => `${k}: ${s[k]} → ${v}`);
    Object.assign(s, changes);
    console.log(`    javítva: ${s.artist} – ${s.title}: ${diff.join("; ") || "(nem változott)"}`);
  }
  if (pending.size) throw new Error(`--fixes ${slug}: nem illeszkedő Spotify ID: ${[...pending.keys()].join(", ")}`);
  return Object.keys(fixes ?? {}).length;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
  if (!opts.dryRun && (!url || !key)) throw new Error("SUPABASE_URL és SUPABASE_SERVICE_ROLE_KEY kell.");

  const { lists } = await getJson(`${opts.source}/api/lists`);
  console.log(`${lists.length} lista a forrásban (${opts.source}).`);
  for (const [what, keys] of [["--map", Object.keys(opts.map)], ["--fixes", Object.keys(opts.fixes ?? {})]]) {
    const unknown = keys.filter((slug) => !lists.some((l) => l.slug === slug));
    if (unknown.length) throw new Error(`${what}: nincs ilyen lista a forrásban: ${unknown.join(", ")}`);
  }
  const detailed = [];
  for (const l of lists) {
    const d = await getJson(`${opts.source}/api/lists/${l.slug}`);
    console.log(`  ${l.slug}: „${l.name}”, ${d.songs.length} dal → ${opts.map[l.slug] ?? opts.owner}`);
    const fixed = applyFixes(l.slug, d.songs, opts.fixes?.[l.slug]);
    detailed.push({ ...l, songs: d.songs, owner: opts.map[l.slug] ?? opts.owner, fixed });
  }
  if (opts.dryRun) return console.log("Próbafuttatás: nem írtam semmit.");

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const run = async (q) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  };

  // Felhasználók e-mail szerint (hiányzónál létrehozás).
  const users = new Map();
  for (let page = 1; ; page++) {
    const { users: batch } = await run(db.auth.admin.listUsers({ page, perPage: 1000 }));
    for (const u of batch) users.set(u.email?.toLowerCase(), u.id);
    if (batch.length < 1000) break;
  }
  for (const email of new Set(detailed.map((l) => l.owner))) {
    if (users.has(email)) continue;
    const { user } = await run(db.auth.admin.createUser({ email, email_confirm: true }));
    users.set(email, user.id);
    console.log(`Új felhasználó: ${email}`);
  }
  for (const [email, nickname] of Object.entries(opts.nick)) {
    if (!users.has(email)) throw new Error(`--nick: ismeretlen e-mail ${email}`);
    await run(db.from("profiles").upsert({ id: users.get(email), nickname }, { onConflict: "id" }));
    console.log(`Becenév: ${email} → ${nickname}`);
  }

  for (const l of detailed) {
    const ownerId = users.get(l.owner);
    if (await run(db.from("lists").select("id").eq("slug", l.slug).maybeSingle())) {
      console.log(`Kihagyva (már megvan): ${l.slug}`);
      continue;
    }
    const existing = new Map(
      (await run(db.from("songs").select("id, spotify_id, title, artist, release_year").eq("owner_id", ownerId).range(0, 9999)))
        .map((s) => [s.spotify_id, s]),
    );
    const fresh = [];
    for (const s of l.songs) {
      const id = spotifyTrackId(s.url);
      const prev = existing.get(id) ?? fresh.find((f) => f.spotify_id === id);
      if (prev) {
        if (prev.title !== s.title || prev.artist !== s.artist || prev.release_year !== s.releaseYear) {
          console.log(`  Eltérő adat (az első marad) ${l.slug}: „${s.title}” ${s.releaseYear} ↔ „${prev.title}” ${prev.release_year}`);
        }
        continue;
      }
      fresh.push({ owner_id: ownerId, spotify_id: id, title: s.title, artist: s.artist, release_year: s.releaseYear });
    }
    for (const s of fresh.length ? await run(db.from("songs").insert(fresh).select("id, spotify_id")) : []) existing.set(s.spotify_id, s);

    const list = await run(
      db.from("lists").insert({ owner_id: ownerId, slug: l.slug, name: l.name, created_at: l.createdAt ?? l.uploadedAt }).select("id").single(),
    );
    const ids = [...new Set(l.songs.map((s) => existing.get(spotifyTrackId(s.url)).id))];
    await run(db.from("list_songs").insert(ids.map((song_id, i) => ({ list_id: list.id, song_id, position: i + 1 }))));
    // A triggerek a mostani időre emelték; az app a régi feltöltési időt ismeri. Javított
    // listánál marad a mostani idő, hogy az app frissíthetőnek lássa.
    if (!l.fixed) await run(db.from("lists").update({ updated_at: l.uploadedAt }).eq("id", list.id));
    console.log(`Átvive: ${l.slug} (${ids.length} dal, ${fresh.length} új dal${l.fixed ? `, ${l.fixed} javítás` : ""})`);
  }
  console.log("Kész.");
}

main().catch((err) => {
  console.error(`Hiba: ${err.message}`);
  process.exit(1);
});
