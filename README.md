# apasupa

Egyszerű bemutatkozó / placeholder oldal az apasupa indie app projektekhez.

- Élő oldal: https://apasupa.com
- Első projekt: [Matecska](https://matecska.apasupa.com)

## Szerkezet

| Fájl | Szerep |
| --- | --- |
| `index.html` | Az egész oldal, beágyazott CSS-sel (nincs build) |
| `netlify.toml` | Netlify publish-könyvtár és HTTP fejlécek |

## Teendő

Az `index.html`-ben a `KOFI_USERNAME` helyére a saját Ko-fi felhasználónév kerüljön
(két helyen: az iframe `src`-jében és a tartalék linkben).

## Helyi megtekintés

```sh
python3 -m http.server 8000
# http://localhost:8000
```

## Deploy

Netlify, a `main` ágra kötve. Részletek a `netlify.toml`-ban.
