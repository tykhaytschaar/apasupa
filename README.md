# apasupa

Egyszerű bemutatkozó / placeholder oldal az apasupa indie app projektekhez.

- Élő oldal: https://apasupa.com
- Projektek:
  - [Matecska](https://matecska.apasupa.com)
  - [Kifogásgenerátor](https://excuse.apasupa.com)

## Szerkezet

| Fájl | Szerep |
| --- | --- |
| `index.html` | Az egész oldal, beágyazott CSS-sel (nincs build) |
| `netlify.toml` | Netlify publish-könyvtár és HTTP fejlécek |

## Helyi megtekintés

```sh
python3 -m http.server 8000
# http://localhost:8000
```

## Deploy

Netlify, a `main` ágra kötve. Részletek a `netlify.toml`-ban.
