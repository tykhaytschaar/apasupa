# Flupster – lista-importer és API

`flupster.apasupa.com`: captchával védett felület, ahol .xlsx, .xls vagy .csv táblázatból
Flupster dallista lesz, és egy REST API, amiről az iOS app betölti.

Külön Netlify site, ugyanebből a repóból (base directory: `flupster`). A fő
apasupa.com site ezt a mappát nem szolgálja ki.

## Táblázat formátuma

Az első nem üres sor a fejléc, pontosan ezekkel az oszlopokkal (sorrend, kis/nagybetű
mindegy; hiányzó, ismeretlen vagy duplikált oszlopnál az importer hibát jelez):

| Oszlop | Tartalom |
| --- | --- |
| `url` | Spotify track link (`https://open.spotify.com/track/…`, `intl-xx/` és `?si=` is jó) vagy `spotify:track:…` |
| `title` | Cím |
| `artist` | Előadó |
| `releaseYear` | Megjelenés éve (1000–2100) |

- .xlsx és .xls (Excel 97–2003): az első munkalap. Az Excel 5/95 formátumot és a jelszóval védett fájlt nem olvassa.
- .csv: vessző, pontosvessző vagy tab; UTF-8 vagy Windows-1250 (magyar Excel-export).
- Az üres sorok kimaradnak. Hibás sor esetén a feltöltés nem engedélyezett, a hibák sorszámmal látszanak.
- Minta: `public/minta.csv`.

## API

| Kérés | Válasz |
| --- | --- |
| `GET /api/lists` | `{"lists": [{"slug", "name", "count", "uploadedAt", "createdAt", "url"}]}`, a legutóbb feltöltött elöl |
| `GET /api/lists/<slug>` | `{"name", "uploadedAt", "songs": [{"url", "title", "artist", "releaseYear"}]}`: az app formátuma (SPEC.md) |
| `POST /api/lists` | törzs: `{"name", "songs", "captchaToken", "overwrite"?}` → `201` (új) / `200` (felülírva) `{"slug", "name", "count", "uploadedAt", "updated", "url"}` |

**Verziózás:** a lista verziója az `uploadedAt` (ISO 8601, UTC), az utolsó feltöltés ideje.
Azonos nevű (azonos slugú) lista feltöltése `409`-et ad (`code: "exists"`, `existing`: a
fent lévő verzió neve, dalszáma, feltöltési ideje), hacsak a kérésben nincs `overwrite: true`.
Az importer ilyenkor megerősítést kér, és a felülírást ugyanazzal a captcha tokennel küldi
(a 409 a captcha ellenőrzése előtt jön, így a token nem fogy el). Bárki felülírhat bármely
listát, aki kitölti a captchát; a régi verzió nem marad meg. A `createdAt` az első feltöltés ideje.
Az app a letöltött lista `uploadedAt`-ját összeveti a `GET /api/lists` értékével, és ha a
fent lévő újabb, frissíthetőnek jelzi.

Hibák: `403` captcha, `409` névütközés (lásd fent), `413` túl nagy, `422` formátumhiba
(`details` tömbben a dalonkénti hibák), `404`, `405`.
A szerver a böngészőtől függetlenül újra ellenőriz mindent. A linkeket kanonikus
`https://open.spotify.com/track/<ID>` alakra hozza, az évet egész számmá alakítja.

A GET végpontok CORS-nyitottak, és nem cache-elhetők (`no-cache`), hogy a frissítés azonnal látsszon.

## Szerkezet

| Útvonal | Szerep |
| --- | --- |
| `public/` | Statikus importer (`index.html`, `app.js`, `style.css`) |
| `public/lib/songs.js` | Formátum és validáció, a böngésző és a szerver is ezt használja |
| `public/lib/csv.js`, `public/lib/xlsx.js`, `public/lib/xls.js` | Függőség nélküli CSV-, xlsx- és xls-olvasó |
| `lib/api.mjs` | Az API logikája (tároló és captcha kívülről beadva) |
| `netlify/functions/` | Netlify Functions: `lists.mjs` (Netlify Blobs tár), `config.mjs` (Turnstile site key) |
| `scripts/dev-server.mjs` | Helyi szerver memóriabeli tárral |
| `scripts/xls2csv.py` | .xls → CSV parancssorból (Python, csak standard könyvtár) |
| `test/` | `node --test` tesztek |

## Helyben

```sh
npm test       # tesztek (függőség nélkül futnak)
npm run dev    # http://localhost:8888, memóriabeli tár, Turnstile teszt-kulcsok
```

A dev szerver nem igényel `npm install`-t: a Netlify Blobs helyett memóriában tárol
(újraindításkor kiürül).

## Netlify beállítás (egyszer)

1. Cloudflare dashboard → Turnstile → Add widget, hostname: `flupster.apasupa.com`
   (és ha kell, a Netlify preview domain). Ebből lesz a site key és a secret key.
2. Netlify → Add new site → Import from GitHub → `apasupa` repo,
   **Base directory: `flupster`** (a többit a `flupster/netlify.toml` adja).
3. Site configuration → Environment variables: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`
   (az utóbbi „secret” jelöléssel).
4. Domain management → Add domain: `flupster.apasupa.com`. Mivel az apasupa.com DNS-e
   a Netlifyn van, a rekordot magától létrehozza, a HTTPS tanúsítvány is automatikus.

A Netlify Blobs tár (`flupster-lists`) az első feltöltéskor jön létre. Listát törölni
a Netlify felületén lehet (Blobs).
