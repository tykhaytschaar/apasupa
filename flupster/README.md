# Flupster – dalok, listák és API

`flupster.apasupa.com`: belépés után a felhasználók egy közös dalkészletbe veszik fel a dalokat
(egyesével vagy táblázatból), tagelik őket, és bárki dalaiból listát állíthatnak össze. A listák nyilvánosak; a
Flupster iOS app a REST API-ról tölti le őket.

Külön Netlify site, ugyanebből a repóból (base directory: `flupster`). Az adatok egy külön
Supabase-projektben vannak. A beállítás lépései: [TEENDOK.md](TEENDOK.md).

## Funkciók

- **Belépés e-maillel**: jelszó nincs; captcha után a levélben kapott kóddal (Supabase Auth,
  e-mail OTP). Az első belépés egyben a regisztráció. Becenév nem kötelező; ha van, egyedi,
  és a listák készítőjeként látszik.
- **Dalok (közös dalkészlet)**: egy Spotify-dal a rendszerben egyszer szerepel (Spotify ID
  szerint), és bárki listájára felkerülhet. A címét, előadóját és évét csak a feltöltője
  módosíthatja; tagelni bárki tagelheti; törölni a feltöltő törölheti, ha más listáján nincs
  rajta. Táblázat szűrővel (cím/előadó, évtartomány, tagek, lista, csak a saját feltöltések; alapból csukva,
  több tag közül elég az egyik),
  rendezéssel, tömeges műveletekkel (tag fel/le, listára tesz, új lista a kijelöltekből,
  ellenőrzés, törlés).
- **Új dal űrlapon**: a Spotify linkből jön a cím és az előadó; ha a beírt adat eltér attól,
  amit a Spotify a linkhez mutat, rákérdez (átveszi, vagy marad a beírt). A link beillesztésekor az üres mezők
  maguktól kitöltődnek (előbb a Spotify, utána az évkeresés), közben az oldal le van tiltva;
  mindkét lekérdezés 5 mp után feladja, és a saját gombjával újraindítható. Az eredeti
  megjelenési évet a MusicBrainzről keresi, ha ott nincs (és van token), a Discogsról.
  Eltérő évnél javasol, nem ír felül.
- **Közös tagek**: bárki felvehet újat; ha nagyon hasonló már van („hiphop” ~ „hip-hop”,
  „elektronika” ~ „elektronikus”), rákérdez.
- **Import** nyilvános Spotify-lista linkjéből (a Spotify oldala csak az első 100 dalt adja), vagy
  .xlsx, .xls, .csv táblázatból, nem kötelező `tags` oszloppal; a saját, már
  feltöltött dalok kihagyhatók vagy frissíthetők, a más által feltöltöttek változatlanok
  maradnak (de a listára felkerülnek); lista is készülhet belőle. A
  feltöltés előbb ellenőriz (Spotify, év; kihagyható), és kitölti az üres címet, előadót, évet.
  Az eltérések, a nem ellenőrizhető és a hiányos dalok külön listában jelennek meg; az utóbbi
  kettő csak (szükség szerint kézi kitöltés utáni) jóváhagyással megy fel, akár később is.
- **Listák**: mindenki listája egy helyen (belépés nélkül is, akkor csak olvasható), készítővel,
  dalszámmal, tagekkel; szűrhető. Egy lista saját nézetben nyílik (`#lists/<id>`): a sajátnál bal
  oldalt a listán lévő dalok ABC-sorrendben, jobb oldalt a közös dalkészlet keresője (cím/előadó,
  tag, év); a változás a „Mentés”-sel egyben megy fel (a letöltési link átnevezéskor sem változik).
- **Betöltés**: a közös adat (`GET /api/library`) az oldal megnyitásakor, belépés nélkül is
  elindul; az utolsó letöltés a böngészőben marad, így újranyitáskor azonnal látszik.

## Táblázat formátuma

Az első nem üres sor a fejléc (sorrend, kis/nagybetű mindegy; ismeretlen vagy duplikált
oszlopnál hibát jelez):

| Oszlop | Tartalom |
| --- | --- |
| `url` | Spotify track link (`https://open.spotify.com/track/…`, `intl-xx/` és `?si=` is jó) vagy `spotify:track:…` |
| `title` | Cím |
| `artist` | Előadó |
| `releaseYear` | Megjelenés éve (1000–2100) |
| `tags` | Nem kötelező: tagek vesszővel vagy pontosvesszővel (max. 10, egyenként max. 30 karakter) |

A `title`, `artist` és `releaseYear` cella lehet üres: importkor a link alapján kitöltődik, vagy kézzel
pótolható.

- .xlsx és .xls (Excel 97–2003): az első munkalap. Az Excel 5/95 formátumot és a jelszóval védett fájlt nem olvassa.
- .csv: vessző, pontosvessző vagy tab; UTF-8 vagy Windows-1250 (magyar Excel-export).
- Az üres sorok kimaradnak, ugyanaz a dal másodszor nem kerül be. A hibás sorok sorszámmal
  látszanak; a jó sorok nélkülük is feltölthetők.
- Minta: `public/minta.csv`.

## API

Nyilvános (CORS-nyitott, `Cache-Control: no-cache`), az app ezeket használja:

| Kérés | Válasz |
| --- | --- |
| `GET /api/lists` | `{"lists": [{"slug", "name", "owner", "count", "tags", "uploadedAt", "createdAt", "url"}]}`, a legutóbb változott elöl; az üres lista nem szerepel |
| `GET /api/lists/<slug>` | `{"name", "owner", "uploadedAt", "tags", "songs": [{"url", "title", "artist", "releaseYear", "tags"}]}` (a régi formátum bővítve) |
| `GET /api/tags` | `{"tags": [{"name", "count"}]}` |
| `GET /api/library` | `{"songs": [{"id", "ownerId", "owner", "spotifyId", "title", "artist", "releaseYear", "yearSource", "tags", …}], "lists": [{"id", "ownerId", "owner", "slug", "name", "songIds", …}]}` – a webes felület adata, az üres listákkal együtt |

`owner` a készítő beceneve (vagy `null`), a lista `tags` mezője a dalai leggyakoribb (max. 8) tagje.
`POST /api/lists` (a régi feltöltés) `410`-et ad.

**Verziózás:** a lista verziója az `uploadedAt` (ISO 8601, UTC). Minden olyan változás
emeli, ami a letöltött JSON-t érinti: név, dalok és sorrendjük, a listán lévő dalok címe,
előadója, éve és tagjei (adatbázis-triggerek, `supabase/schema.sql`). Az app ezt veti össze a
letöltött példányéval, és ha a fent lévő újabb, frissíthetőnek jelzi.

Belépés és a felület végpontjai (`Authorization: Bearer <accessToken>`): `POST /api/auth/code`,
`/api/auth/verify`, `/api/auth/refresh`; `GET|PUT /api/me`; `GET|POST /api/songs`,
`PATCH /api/songs/<id>`, `POST /api/songs/delete`, `POST /api/songs/tags`; `POST /api/tags`;
`GET|POST /api/my/lists`, `PATCH|DELETE /api/my/lists/<id>`; `GET /api/lookup/spotify?url=`,
`GET /api/lookup/playlist?url=`, `GET /api/lookup/year?artist=&title=` (`quick=1`: a lassú MusicBrainz helyett 2,8 mp után a Discogs jön). A részletek a `lib/api.mjs` fejlécében.

Hibák: `400` rossz JSON, `401` belépés kell, `403` captcha, `404`, `405`, `409` foglalt
(becenév), `410`, `413` túl nagy, `422` formátumhiba (`details`), `429` túl sok kérés,
`503` a külső szolgáltatás nem válaszol. A szerver a böngészőtől függetlenül újra ellenőriz
mindent; a linkeket kanonikus `https://open.spotify.com/track/<ID>` alakra hozza.

## Külső adatforrások

- **Spotify**: a dal nyilvános oldalának meta tagjei (`og:title`, `music:musician_description`,
  `og:description`), kulcs nélkül; ha nem olvasható, az oEmbed (csak cím). A Web API 2026
  februárja óta fejlesztői módban Premium tulajdonost és engedélyezett felhasználókat kér,
  ezért nem arra épül. Ha a Spotify megváltoztatja az oldalát, a cím/előadó kitöltése nem
  működik, de a mentés igen.
- **MusicBrainz** (`/ws/2/recording`): kulcs nélkül, `User-Agent: FlupsterImporter/2.0 ( https://flupster.apasupa.com )`,
  legfeljebb ~1 kérés/másodperc (példányonként ütemezve, 503-nál lassít és újrapróbál). A
  cím és a fő előadó szerint keres, és a címegyezésnél a legkorábbi `first-release-date` évét adja.
- **Discogs** (`/database/search`, master, majd release): csak ha `DISCOGS_TOKEN` be van
  állítva, és a MusicBrainz nem adott évet. Magyar daloknál gyakran csak itt van találat.
- Az eredmények egy napig gyorstárban maradnak (függvénypéldányonként).

## Szerkezet

| Útvonal | Szerep |
| --- | --- |
| `public/index.html`, `public/app.js`, `public/style.css` | A felület (build nélkül, ES modulok) |
| `public/js/` | Nézetek: belépés, Dalok, Listák (áttekintés és egy lista), Import, ellenőrzés, tagválasztó, adattár, API-kliens |
| `public/lib/songs.js` | Formátum és validáció, a böngésző és a szerver is ezt használja |
| `public/lib/tags.js`, `match.js`, `text.js`, `filter.js`, `timeout.js`, `verify.js` | Tagek és hasonlóság, Spotify-egyeztetés, szűrés, időkorlát, import ellenőrzése |
| `public/lib/csv.js`, `xlsx.js`, `xls.js` | Függőség nélküli CSV-, xlsx- és xls-olvasó |
| `lib/api.mjs` | Az API (adatréteg, captcha és lookup kívülről beadva) |
| `lib/db/supabase.mjs`, `lib/db/memory.mjs` | Adatréteg: Supabase (élesben) és memóriabeli (dev, tesztek) |
| `lib/lookup.mjs` | Spotify, MusicBrainz, Discogs |
| `netlify/functions/api.mjs` | Az egész `/api/*` egy Netlify Function |
| `supabase/schema.sql` | Táblák, RLS, triggerek, függvények (újrafuttatható) |
| `scripts/dev-server.mjs` | Helyi szerver |
| `scripts/migrate-from-api.mjs` | Egyszeri migráció a régi (Blobs) API-ról |
| `scripts/xls2csv.py` | .xls → CSV parancssorból |
| `test/` | `node --test` tesztek |

A böngésző csak a saját `/api/*` végpontjait hívja; a Supabase-kulcs a szerveren marad.
Az adatbázis-műveletek a felhasználó tokenjével futnak, így az RLS második védelmi vonal.

## Helyben

```sh
npm install    # @supabase/supabase-js
npm test       # tesztek
npm run dev    # http://localhost:8888 (memóriában; belépés bármely címmel, 123456 kóddal)
npm run seed   # másik terminálban: az éles oldal nyilvános listái tesztadatnak (PORT=… ha más a port)
```

A dev szerver alapból memóriában tárol (újraindításkor kiürül): bármely e-mail címmel a
`123456` kóddal lehet belépni, a captcha a Turnstile teszt-kulcsaival mindig sikeres. A
lookup valódi kérésekkel megy (Spotify, MusicBrainz; Discogs, ha `DISCOGS_TOKEN` be van
állítva). `SUPABASE_URL` és `SUPABASE_KEY` megadásával a valódi Supabase-projekttel fut.
