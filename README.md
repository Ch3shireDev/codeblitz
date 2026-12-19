# ⚡ CodeBlitz

Speedcubing dla programistów fullstack. Dostajesz zadanie (np. CRUD listy osób),
dwa okna VS Code w przeglądarce (ASP.NET i Angular) oraz podgląd aplikacji.
Zegar rusza po inspekcji i staje sam w chwili zaliczenia ostatniego etapu.
Każda próba jest nagrywana co do znaku, więc później możesz ją odtworzyć i przeanalizować.

```
┌──────────────── http://localhost:8080 (shell) ────────────────┐
│ zadanie ▾  🔀 Scramble  👁 Inspekcja      API APP IDE  1:23.45 │
│ [API: lista 0:41] [API: dodawanie 1:02] [UI: lista …] …        │
├─────────────────┬─────────────────┬────────────────────────────┤
│ VS Code         │ VS Code         │ podgląd :4200              │
│ backend :8081   │ frontend :8082  ├────────────────────────────┤
│ dotnet watch    │ ng serve        │ Zadanie | Sędzia           │
└─────────────────┴─────────────────┴────────────────────────────┘
```

## Start

Wymagany Docker z Compose.

```bash
docker compose up --build
```

Potem otwórz **http://localhost:8080**. Pierwszy build obrazów trwa kilka minut.

1. **🔀 Scramble**: oba projekty wracają do szablonu, a `dotnet watch` i `ng serve` się restartują.
2. **👁 Inspekcja**: masz 15 s na przeczytanie zadania. Potem zegar rusza sam (albo kliknij *Start teraz*).
3. Rozwiązujesz zadanie. Sędzia co kilka sekund sprawdza API (HTTP) i UI (Playwright, po `data-testid`).
   Każdy etap (split) zapala się z czasem i różnicą względem PB.
4. Kiedy wszystkie testy przejdą, zegar staje. Wtedy **▶ Replay i analiza**.

| port   | co                                   |
|--------|--------------------------------------|
| `8080` | CodeBlitz (arena, historia, replay)  |
| `8081` | VS Code: backend (`/workspace/backend`) |
| `8082` | VS Code: frontend (`/workspace/frontend`) |
| `5000` | ASP.NET API uczestnika               |
| `4200` | Angular dev server uczestnika (proxy `/api` → backend) |

Logi `dotnet watch` / `ng serve` są w terminalu otwieranym automatycznie w każdym VS Code.
Pliki zapisują się same (autosave 400 ms).

## Stosy

Obok zadania wybierasz stos każdej strony. Sędzia sprawdza tylko zachowanie (HTTP, UI, plik SQLite),
więc zadania są te same, a rekordy i Historia liczą się osobno dla każdej pary stosów.

| strona | stos | dev server |
|---|---|---|
| backend | ASP.NET 10 (C#) | `dotnet watch` |
| backend | FastAPI (Python 3) | `uvicorn --reload` |
| backend | Go 1.27 (`net/http`) | `go run` + `cb-watch` |
| backend | Spring Boot 4 (Java 21, Maven) | `spring-boot:run` + DevTools |
| backend | Express 5 (Node 24, TypeScript) | `node` + `cb-watch` |
| frontend | Angular 22 | `ng serve` |
| frontend | React 19 + Vite (TypeScript) | `vite` |

Nowy stos: katalog `stacks/<backend|frontend>/<nazwa>/` ze `stack.json` (polecenie startu, wzorce logów, podpowiedzi)
i szablonami w `templates/`, plus narzędzia w obrazie `workspaces/<strona>.Dockerfile`. Zadanie 3 (testy) działa
na wszystkich backendach.

## Zadania

| nr | zadanie | co ćwiczy |
|---|---|---|
| 1 | Lista osób (CRUD) | podstawowy CRUD: Minimal API + formularz i tabela w Angularze; dane dowolnie |
| 2 | Lista zadań (TODO) w SQLite | dane w pliku SQLite, checkbox zapisujący stan, licznik, operacja na wielu rekordach |
| 3 | Faktury z pozycjami | relacja rodzic–dziecko w SQLite, router, Bootstrap 5, testy czarnej skrzynki z pokryciem ≥ 80%, które wykrywają ≥ 70% zepsutych wersji API |

Plan kolejnych zadań (4–13) i pomysły na dalej (14–28): [docs/challenges.md](docs/challenges.md).

Sędzia sprawdza „dane w SQLite”, otwierając pliki bazy z katalogu backendu i szukając w nich danych testowych.
Etap testów w zadaniu 3 uruchamia się sam po 3 s bez zmian w backendzie. Testy piszesz w języku backendu, ale wołają
API przez HTTP (`API_URL`): sędzia puszcza je na Twoje API z pomiarem pokrycia, na swoje wzorcowe API i na 19 jego
zepsutych wersji, z których testy muszą wykryć co najmniej 70%. Coverage Gutters pokazuje pokrycie z ostatniego przebiegu.

## Snippety

W obu VS Code działają snippety z katalogu [`snippets/`](snippets/) (prefiks `cb`). Wpisz prefiks i wybierz
podpowiedź (`Tab` albo `Enter`). Ściągawka jest w arenie w zakładce **Snippety**.

Snippety są tylko na ogólny boilerplate języka i frameworka, taki jak `html:5` czy `ctor`: coś, czego użyłbyś
w każdym projekcie. Snippety pod konkretne zadanie (jego encje, trasy, pola, `data-testid`) to wklejanie gotowego
rozwiązania: poprawiają czas, a nie umiejętność, więc ich tu nie ma.

| prefiks | gdzie | co wstawia |
|---|---|---|
| `cbhttp`, `cbprovide` | TS | `inject(HttpClient)`, `provideHttpClient()` |

Własne dodasz przez *Snippets: Configure Snippets* w VS Code. Katalog jest zamontowany z repo, więc zapisują się
tutaj i przetrwają scramble oraz przebudowę obrazów. Analiza replayu pokazuje, ile kodu wstawiono blokowo
(snippety i wklejki), żeby czasy „ze snippetami” i „z ręki” dało się od siebie odróżnić.

## Co jest nagrywane

Rozszerzenie VS Code ([`extension/`](extension/extension.js)) wysyła do conductora:

- każdą edycję (offset, długość, wstawiony tekst, okno, czy dokument jest „brudny”), co 40 edycji pełny stan pliku,
- pozycję kursora i zaznaczenie, aktywny plik, zapisy,
- zmiany na dysku spoza edytora (np. `ng generate`), usunięcia,
- polecenia w terminalu z kodem wyjścia (shell integration), liczbę błędów diagnostyki.

Conductor dokłada wyniki sędziego, splity, status buildu z logów `dotnet watch`/`ng serve`
oraz to, który panel miał fokus. Sesje leżą w `data/sessions/*.json`.

Arenę otwieraj w jednej karcie. Druga karta to drugie okno każdego VS Code. Replay radzi sobie z tym
(pomija echa przeładowań z drugiego okna), ale najczystsze nagranie daje jedna karta.

## Raporty z prób

Analizy konkretnych prób leżą w [`attempts/`](attempts/), np.
[`attempts/01-people-api/20261217-21-18.md`](attempts/01-people-api/20261217-21-18.md). Każdy plik ma nagłówek
YAML z czasami, splitami i metrykami (do porównań maszynowych) oraz sekcje z wpisami `[popraw]`, `[wywal]`,
`[zostaw]`, `[ćwicz]` i odwołaniami do momentów w próbie (`@m:ss`).

## Replay i analiza

- dwa edytory odtwarzają stan obu projektów w dowolnym momencie, z kursorem i podświetleniem ostatniej zmiany,
- oś czasu pokazuje intensywność pisania (backend/frontend), splity, przerwy > 15 s, czerwone buildy i błędy sędziego,
- prędkość 1–32×, pomijanie przerw, `Spacja` / `←` `→` (z `Shift` skok 30 s),
- analiza: czas etapów i porównanie z najlepszym segmentem, fokus per panel, poprawki, najczęściej edytowane pliki, przerwy, komunikaty sędziego, terminal, wnioski,
- historia: PB, ao5, ao12 (jak w speedcubingu), suma najlepszych segmentów.

## GitHub Pages

Workflow [`pages.yml`](.github/workflows/pages.yml) publikuje sam shell. Bez conductora działa jako
**przeglądarka replayów**: wczytujesz wyeksportowany plik `.json` z Historii.
Samo rozwiązywanie wymaga Dockera, bo kompilacja .NET i Angulara musi gdzieś działać.
Włącz Pages w ustawieniach repo: *Settings → Pages → Source: GitHub Actions*.

## Struktura

```
conductor/   Node 24 (TypeScript bez builda): sesje, sędzia (Playwright), zapis zdarzeń, API + SSE
shell/       React + Vite: arena, historia, replay (Monaco)
extension/   rozszerzenie VS Code nagrywające edycje
workspaces/  obrazy code-server + .NET 10 SDK / + Node 24 i Angular 22
stacks/      wymienne stosy: stack.json + szablony (stan po scramble) dla każdego backendu i frontendu
tasks/       zadania: task.json, spec.md, checks.ts (splity sędziego)
snippets/    snippety VS Code montowane do obu edytorów
attempts/    raporty z analiz prób (markdown + YAML)
scripts/     verify-replay.sh: czy replay odtwarza stan z dysku
```

### Nowe zadanie

Skopiuj `tasks/people-crud` (albo `tasks/todo`, gdy dane mają być w SQLite), zmień `task.json`, `spec.md` i `checks.ts`.
Pomocniki sędziego (statusy HTTP, czekanie na DOM, odczyt bazy SQLite, Bootstrap, etap testów xUnit) są w `tasks/_lib/`.
W `task.json`: `order` (kolejność w arenie), opcjonalnie `run` (inne polecenie startu dev servera, np. dla solucji
z wieloma projektami) i `tests` (próg pokrycia, wynik mutacji, minimalna liczba testów; patrz `tasks/invoices`).
Każdy split to `{ id, name, kind: 'api' | 'ui', run(ctx) }`. `ctx.http` wysyła żądania do API,
`ctx.page` to strona Playwright. Wyjątek oznacza niezaliczony test, a jego treść pokazuje się w zakładce Sędzia.
Inny szablon startowy: dodaj wariant w `stacks/<side>/<stos>/templates/<wariant>/` i wskaż jego nazwę w `task.json`
(`templates.backend` / `templates.frontend`). Rzeczy zależne od stosu (paczki, układ projektu) dopisz w `tasks/<id>/notes/<stos>.md`.

### Praca nad samym CodeBlitz

```bash
cd shell && npm install && npm run dev   # http://localhost:5173, proxy /api → :8080
```

Po zmianach w `conductor/`, `tasks/` lub `shell/` przebuduj conductora: `docker compose up -d --build conductor`.

## Pomysły na dalej

- zadania z gotowym szkieletem („relacja 1:N”, „paginacja + filtr”, „formularz z walidacją”),
- generowanie wariantów zadania (inna encja i pola), żeby nie ćwiczyć na pamięć,
- porównanie dwóch replayów obok siebie (ghost run).
