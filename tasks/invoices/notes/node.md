Szablon: `src/main.ts` czyta port z `PORT` i kończy się przez `process.exit` po SIGTERM (Node zapisuje pokrycie
tylko przy normalnym wyjściu: zostaw to). `test/api.ts` ma `call(method, path, body)` na `API_URL`. Testy to
`node:test` w plikach `test/**/*.test.ts` (`import { test } from 'node:test'`, `node:assert/strict`).

Etap testów: `NODE_V8_COVERAGE` + `c8 report`, potem `node --test` z `API_URL`.
Lokalnie: `npm test` (bez `API_URL` idą na Twój serwer na :5000).
