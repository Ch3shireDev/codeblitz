# Lista osób — CRUD

Zbuduj najprostszy pełny CRUD dla osób: API w ASP.NET i widok w Angularze.
Zegar zatrzymuje się sam, gdy wszystkie testy sędziego przejdą jednocześnie.

## Model

| pole        | typ               | uwagi                          |
|-------------|-------------------|--------------------------------|
| `id`        | liczba lub string | nadaje serwer                  |
| `firstName` | string            | wymagane                       |
| `lastName`  | string            | wymagane                       |
| `email`     | string            | opcjonalne                     |

Przechowywanie danych dowolne: lista w pamięci, EF Core InMemory albo SQLite.
Pakiety EF Core 10 są już w cache NuGet.

## API (backend, port 5000)

| metoda   | ścieżka             | wynik                                         |
|----------|---------------------|-----------------------------------------------|
| `GET`    | `/api/people`       | `200` + tablica osób                          |
| `GET`    | `/api/people/{id}`  | `200` + osoba, `404` gdy nie istnieje         |
| `POST`   | `/api/people`       | `200`/`201` + utworzona osoba (z `id`)        |
| `PUT`    | `/api/people/{id}`  | `200`/`204`, zmiany widoczne w `GET`          |
| `DELETE` | `/api/people/{id}`  | `200`/`204`, potem `GET` zwraca `404`         |

Walidacja: `POST` bez `firstName` lub `lastName` zwraca `400`.
JSON w camelCase (domyślnie w ASP.NET).

## UI (Angular, port 4200)

Dev server ma proxy: wywołania `/api/...` z Angulara trafiają do backendu,
więc wystarczy `HttpClient` i względne ścieżki (`/api/people`). Pamiętaj o
`provideHttpClient()` w `app.config.ts`.

Sędzia szuka elementów po atrybucie `data-testid`:

| `data-testid` | element                                                    |
|---------------|------------------------------------------------------------|
| `person-row`  | wiersz listy (np. `<tr>`/`<li>`), zawiera imię, nazwisko i e-mail |
| `first-name`  | pole imienia w formularzu                                  |
| `last-name`   | pole nazwiska                                              |
| `email`       | pole e-maila                                               |
| `save`        | przycisk zapisu: dodaje nową osobę albo zapisuje edycję    |
| `edit`        | przycisk w wierszu: wczytuje osobę do formularza           |
| `delete`      | przycisk w wierszu: usuwa osobę                            |

Lista odświeża się po zapisie i usunięciu bez przeładowania strony.
Okna `confirm()` są akceptowane automatycznie.

## Etapy (splity)

1. **API: lista** — `GET /api/people`
2. **API: dodawanie** — `POST` + `GET /{id}`
3. **API: edycja** — `PUT`
4. **API: usuwanie** — `DELETE` + `404`
5. **API: walidacja** — `400` dla brakujących pól
6. **UI: lista** — osoba dodana przez API widoczna na liście
7. **UI: dodawanie** — formularz tworzy osobę
8. **UI: edycja** — `edit` → zmiana → `save`
9. **UI: usuwanie** — `delete` usuwa wiersz
