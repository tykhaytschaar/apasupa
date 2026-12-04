# apasupa

Egyszerű bemutatkozó / placeholder oldal az apasupa indie app projektekhez.

- Élő oldal: https://apasupa.com
- Projektek:
  - [Matecska](https://matecska.apasupa.com)
  - [Kifogásgenerátor](https://excuse.apasupa.com)
  - [Flupster lista-importer](https://flupster.apasupa.com): a `flupster/` mappa, külön Netlify site (lásd `flupster/README.md`)

## Szerkezet

| Fájl | Szerep |
| --- | --- |
| `index.html` | Az egész oldal, beágyazott CSS-sel (nincs build) |
| `netlify.toml` | Netlify publish-könyvtár és HTTP fejlécek |
| `flupster/` | Flupster importer + API, külön Netlify site (base directory: `flupster`) |

## Helyi megtekintés

```sh
python3 -m http.server 8000
# http://localhost:8000
```

## Deploy

Netlify, a `main` ágra kötve. Részletek a `netlify.toml`-ban.
