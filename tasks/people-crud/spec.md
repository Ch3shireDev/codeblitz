# Lista osób — CRUD

Zbuduj najprostszy pełny CRUD dla osób: API i widok w przeglądarce.

## Model

| pole        | typ               | uwagi                          |
|-------------|-------------------|--------------------------------|
| `id`        | liczba lub string | nadaje serwer                  |
| `firstName` | string            | wymagane                       |
| `lastName`  | string            | wymagane                       |
| `email`     | string            | opcjonalne                     |

Przechowywanie danych dowolne: lista w pamięci, baza w pamięci albo SQLite.

## API (backend, port 5000)

| metoda   | ścieżka             | wynik                                         |
|----------|---------------------|-----------------------------------------------|
| `GET`    | `/api/people`       | `200` + tablica osób                          |
| `GET`    | `/api/people/{id}`  | `200` + osoba, `404` gdy nie istnieje         |
| `POST`   | `/api/people`       | `200`/`201` + utworzona osoba (z `id`)        |
| `PUT`    | `/api/people/{id}`  | `200`/`204`, zmiany widoczne w `GET`          |
| `DELETE` | `/api/people/{id}`  | `200`/`204`, potem `GET` zwraca `404`         |

Walidacja: `POST` bez `firstName` lub `lastName` zwraca `400`.
JSON w camelCase (`firstName`, `lastName`).

## UI (port 4200)

Dev server ma proxy: wywołania `/api/...` trafiają do backendu, więc wystarczą względne ścieżki (`/api/people`).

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

### Czego dokładnie szuka sędzia

- Formularz jest jeden, poza listą.
- `person-row` jest na **każdym** wierszu osoby, a `edit` i `delete` są **wewnątrz** wiersza tej osoby.

Dla osoby Ada Lovelace w DOM-ie musi więc być taki wiersz (struktura, nie kod do skopiowania):

```html
<tr data-testid="person-row">… Ada … Lovelace … <button data-testid="edit"> … <button data-testid="delete"> …</tr>
```

- Sędzia wybiera wiersz po tekście: wśród elementów `person-row` szuka tego, który zawiera imię osoby,
  i klika `edit`/`delete` **w środku tego wiersza**.
- Zamiast `<tr>` może być `<li>`, `<div>` czy karta: liczy się atrybut, nie tag.
- `data-testid` na `<table>` albo `<tbody>` nie zadziała: wtedy cała lista byłaby jednym „wierszem”.
- Po `edit` pola formularza muszą zawierać dane tej osoby, a `save` ma zapisać zmianę (PUT), nie dodać nową osobę.
- Po zapisie edycji formularz wraca do **dodawania**: kolejne `save` tworzy nową osobę (POST) i nie rusza
  właśnie edytowanej.
- Wiersz pokazuje imię, nazwisko i e-mail; e-mail z formularza musi trafić do API.

## Etapy (splity)

Warunki każdego etapu są w arenie w zakładce **Sędzia**. Przycisk ⟳ przy etapie (albo „Sprawdź wszystko”)
uruchamia sprawdzenie od razu, bez czekania na następny cykl sędziego.


1. **API: lista** — `GET /api/people`
2. **API: dodawanie** — `POST` + `GET /{id}`
3. **API: edycja** — `PUT`
4. **API: usuwanie** — `DELETE` + `404`
5. **API: walidacja** — `400` dla brakujących pól
6. **UI: lista** — osoba dodana przez API widoczna na liście
7. **UI: dodawanie** — formularz tworzy osobę
8. **UI: edycja** — `edit` → zmiana → `save`, a potem `save` z nowymi danymi znowu **dodaje** osobę
9. **UI: usuwanie** — `delete` usuwa wiersz
