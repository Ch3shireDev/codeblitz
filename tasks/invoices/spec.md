# Faktury z pozycjami: SQLite, Bootstrap, testy

Zbuduj faktury z pozycjami (relacja rodzic–dziecko): API z danymi w **SQLite**, testy jednostkowe i integracyjne,
które naprawdę coś sprawdzają, i frontend z **routerem** i **Bootstrapem 5**.

## Szablon

Szablon backendu ma już miejsce na testy i pomocnika do wołania API: układ i narzędzia opisuje sekcja „Twój stos” na końcu.

## Model

**Faktura**

| pole        | typ               | uwagi                                              |
|-------------|-------------------|----------------------------------------------------|
| `id`        | liczba lub string | nadaje serwer                                      |
| `number`    | string            | wymagany, niepusty, **unikalny**                   |
| `customer`  | string            | wymagany, niepusty                                 |
| `issueDate` | data `YYYY-MM-DD` | w odpowiedzi może mieć też czas (`2026-12-01T00:00:00`) |
| `total`     | liczba            | suma wartości pozycji, liczona przez serwer        |
| `items`     | tablica pozycji   | w `GET /api/invoices/{id}`                         |

**Pozycja**

| pole          | typ               | uwagi                                 |
|---------------|-------------------|---------------------------------------|
| `id`          | liczba lub string | nadaje serwer                         |
| `description` | string            | wymagany, niepusty                    |
| `quantity`    | liczba całkowita  | > 0                                   |
| `unitPrice`   | liczba            | ≥ 0, do 2 miejsc po przecinku         |
| `total`       | liczba            | `quantity × unitPrice`, liczy serwer  |

Faktury i pozycje muszą być w pliku bazy **SQLite** w katalogu backendu (nazwa i miejsce dowolne). Sędzia
otwiera ten plik i szuka w nim zapisanych danych. Usunięcie faktury usuwa z bazy jej pozycje.

## API (backend, port 5000)

| metoda   | ścieżka                                  | wynik                                                     |
|----------|------------------------------------------|-----------------------------------------------------------|
| `GET`    | `/api/invoices`                          | `200` + tablica faktur (z `total`)                        |
| `GET`    | `/api/invoices/{id}`                     | `200` + faktura z `items` i `total`, `404` gdy nie istnieje |
| `POST`   | `/api/invoices`                          | `200`/`201` + faktura (z `id`); `400` bez number/customer; `409` gdy numer zajęty |
| `PUT`    | `/api/invoices/{id}`                     | `200`/`204`; `400`, `404`                                 |
| `DELETE` | `/api/invoices/{id}`                     | `200`/`204` razem z pozycjami; `404`                      |
| `POST`   | `/api/invoices/{id}/items`               | `200`/`201` + pozycja (z `id`, `total`); `400`; `404` gdy faktura nie istnieje |
| `PUT`    | `/api/invoices/{id}/items/{itemId}`      | `200`/`204`; `400`; `404` gdy pozycji nie ma **w tej** fakturze |
| `DELETE` | `/api/invoices/{id}/items/{itemId}`      | `200`/`204`; `404` gdy pozycji nie ma w tej fakturze      |

JSON w camelCase (`issueDate`, `unitPrice`).

## Testy

Testy piszesz w języku swojego backendu, ale są to testy **czarnej skrzynki**: wołają API przez HTTP pod adresem
ze zmiennej środowiskowej `API_URL` (bez niej: Twój serwer na porcie 5000). Szablon ma już pomocnika, który ją czyta.
Etap **Testy** uruchamia się sam, gdy kod backendu przez 3 s się nie zmienia:

1. sędzia uruchamia Twoje API z **pomiarem pokrycia** na osobnym porcie, z pustą bazą, i puszcza na nie Twoje testy:
   wszystkie zielone, co najmniej **8** (każdy przypadek testu parametryzowanego liczy się osobno);
2. pokrycie linii kodu API (bez testów): co najmniej **80%**;
3. te same testy idą na **wzorcowe API** sędziego (muszą przejść: sprawdzaj specyfikację, nie szczegóły swojej
   implementacji) i na **19 zepsutych wersji** tego API, każdą z jednym realistycznym błędem (zła suma, brak `404`,
   brak walidacji, PUT, który czegoś nie zmienia…). Testy muszą wykryć co najmniej **70%** z nich.
   Test bez asercji pokrywa kod, ale nie wykrywa żadnej zepsutej wersji.

Port i zatrzymanie: sędzia podaje swój port przez `PORT` (albo parametr serwera, patrz „Twój stos”) i kończy serwer
sygnałem SIGTERM; szablon to obsługuje, nie usuwaj tego. Testy na wzorcowym API dostają za każdym razem pustą bazę,
ale na Twoim API mogą trafić na dane z wcześniejszych testów: twórz własne dane z unikalnymi numerami.
Etap pokazuje, co nie przeszło: nieudany test, plik z najniższym pokryciem albo zepsute wersje, których testy
nie wykryły. Czas etapu to chwila zapisu kodu, który przeszedł, a nie koniec przebiegu (około 5–30 s).

## UI (port 4200)

Bootstrap 5 jest już zainstalowany w `node_modules`. Podłącz jego CSS do aplikacji, a do wyglądu używaj jego klas.
Podgląd w arenie jest ciemny: Bootstrap ma ciemny motyw (atrybut `data-bs-theme="dark"`), domyślny jest jasny.

Dwa widoki pod adresami routera:

- **`/invoices`**: lista faktur w tabeli Bootstrapa (`table`) i formularz nowej faktury;
- **`/invoices/{id}`**: nagłówek faktury, tabela pozycji, suma i formularz nowej pozycji.

Przejście z listy do szczegółów idzie przez router aplikacji, bez przeładowania strony. Adres `/invoices/{id}`
otwarty bezpośrednio też musi działać.

| `data-testid`      | gdzie            | element                                                  |
|--------------------|------------------|----------------------------------------------------------|
| `invoice-row`      | `/invoices`      | wiersz faktury: numer, klient i suma                     |
| `invoice-open`     | w `invoice-row`  | link do `/invoices/{id}`                                 |
| `invoice-delete`   | w `invoice-row`  | przycisk usunięcia faktury                               |
| `invoice-number`   | `/invoices`      | pole numeru (`form-control`)                             |
| `invoice-customer` | `/invoices`      | pole klienta (`form-control`)                            |
| `invoice-date`     | `/invoices`      | pole daty, `input type="date"` (`form-control`)          |
| `invoice-save`     | `/invoices`      | przycisk zapisu faktury (`btn`)                          |
| `invoice-header`   | `/invoices/{id}` | nagłówek z numerem i klientem                            |
| `item-row`         | `/invoices/{id}` | wiersz pozycji: opis, ilość, cena jednostkowa, wartość   |
| `item-delete`      | w `item-row`     | przycisk usunięcia pozycji                               |
| `item-description` | `/invoices/{id}` | pole opisu                                               |
| `item-quantity`    | `/invoices/{id}` | pole ilości                                              |
| `item-price`       | `/invoices/{id}` | pole ceny jednostkowej                                   |
| `item-save`        | `/invoices/{id}` | przycisk dodania pozycji (`btn`)                         |
| `invoice-total`    | `/invoices/{id}` | suma faktury                                             |

Kwoty mogą mieć dowolny format: `24`, `24.00`, `24,00 zł`, `1 119,88`. Suma i lista odświeżają się po każdej
zmianie bez przeładowania strony.

## Etapy (splity)

1. **API: faktury**: `POST`, `GET /{id}`, lista z `total`
2. **API: SQLite**: faktura i pozycja zapisane w bazie SQLite
3. **API: pozycje**: dodawanie pozycji i suma faktury
4. **API: edycja**: zmiana faktury i pozycji, przeliczenie sumy
5. **API: usuwanie**: pozycja, faktura i kaskadowe usunięcie pozycji z bazy
6. **API: walidacja**: `400`, `404`, `409`
7. **Testy**: testy zielone, pokrycie ≥ 80%, wynik mutacji ≥ 70%
8. **UI: lista faktur**: `/invoices` w Bootstrapie, z sumami
9. **UI: nowa faktura**: formularz na liście
10. **UI: szczegóły faktury**: `/invoices/{id}` przez router, pozycje i suma
11. **UI: pozycje**: dodawanie i usuwanie pozycji
12. **UI: usuwanie faktury**
