# Lista zadań (TODO) w SQLite

Zbuduj listę zadań do zrobienia: API z danymi w **SQLite** i widok w przeglądarce.

## Model

| pole    | typ               | uwagi                                  |
|---------|-------------------|----------------------------------------|
| `id`    | liczba lub string | nadaje serwer                          |
| `title` | string            | wymagany, niepusty                     |
| `done`  | bool              | `false` po utworzeniu                  |

Dane muszą być w pliku bazy **SQLite** w katalogu backendu (nazwa i miejsce dowolne). Sędzia otwiera
ten plik i szuka w nim zapisanych zadań, więc lista ani baza w pamięci nie zaliczą etapu „SQLite”.
Dostęp do bazy dowolny: ORM, lekki mapper albo czysty sterownik SQLite.

## API (backend, port 5000)

| metoda   | ścieżka                 | wynik                                                    |
|----------|-------------------------|----------------------------------------------------------|
| `GET`    | `/api/todos`            | `200` + tablica zadań                                    |
| `GET`    | `/api/todos/{id}`       | `200` + zadanie, `404` gdy nie istnieje                  |
| `POST`   | `/api/todos`            | `200`/`201` + utworzone zadanie (z `id`, `done: false`)  |
| `PUT`    | `/api/todos/{id}`       | `200`/`204`; ciało `{title, done}`; `404` gdy nie istnieje |
| `DELETE` | `/api/todos/{id}`       | `200`/`204`, potem `GET` zwraca `404`; `404` gdy nie istnieje |
| `DELETE` | `/api/todos/completed`  | `200`/`204`: usuwa wszystkie zrobione (`done: true`)     |

Walidacja: `POST` i `PUT` bez `title` albo z pustym lub białym `title` zwracają `400`.
JSON w camelCase (`title`, `done`).

## UI (port 4200)

Dev server ma proxy: wywołania `/api/...` trafiają do backendu, więc wystarczą względne ścieżki (`/api/todos`).

Sędzia szuka elementów po atrybucie `data-testid`:

| `data-testid` | element                                                                |
|---------------|------------------------------------------------------------------------|
| `new-title`   | pole tytułu nowego zadania                                             |
| `add`         | przycisk dodania; po dodaniu pole `new-title` jest puste                |
| `todo-row`    | wiersz zadania, zawiera jego tytuł                                     |
| `todo-done`   | **checkbox** w wierszu: zaznaczony = zrobione; kliknięcie zapisuje zmianę w API |
| `todo-delete` | przycisk w wierszu: usuwa zadanie                                      |
| `remaining`   | licznik niezrobionych zadań (liczba jako osobne słowo, np. „Zostało: 3”) |
| `clear-done`  | przycisk: usuwa wszystkie zrobione                                     |

- `todo-row` jest na **każdym** wierszu, a `todo-done` i `todo-delete` są **wewnątrz** wiersza.
- Lista i licznik odświeżają się po każdej zmianie bez przeładowania strony.
- Licznik liczy wszystkie niezrobione zadania z API, nie tylko widoczne.

## Etapy (splity)

Warunki każdego etapu są w arenie w zakładce **Sędzia**. Przycisk ⟳ przy etapie (albo „Sprawdź wszystko”)
uruchamia sprawdzenie od razu.

1. **API: lista**: `GET /api/todos`
2. **API: dodawanie**: `POST` + `GET /{id}`
3. **API: SQLite**: zadanie zapisane w bazie SQLite, po usunięciu znika z bazy
4. **API: edycja**: `PUT` zmienia tytuł i odhaczenie
5. **API: usuwanie**: `DELETE /{id}` i `DELETE /completed`
6. **API: walidacja**: `400` dla pustego tytułu, `404` dla nieistniejącego zadania
7. **UI: lista**: zadania z API widoczne, odhaczone zaznaczone
8. **UI: dodawanie**: formularz tworzy zadanie
9. **UI: odhaczanie**: checkbox zapisuje `done` w API
10. **UI: usuwanie**: przycisk w wierszu usuwa zadanie
11. **UI: licznik i czyszczenie**: `remaining` i `clear-done`

Dane testowe sędziego mają unikalne tytuły i są sprzątane po każdym sprawdzeniu, ale `clear-done`
w etapie 11 usuwa **wszystkie** zrobione zadania, także Twoje.
