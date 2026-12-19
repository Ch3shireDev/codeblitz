# Plan zadań 4–13 i pomysły na dalej (14–28)

Zadania 1–3 są w `tasks/`. Kolejne idą rosnąco pod względem trudności: każde dokłada jedną nową technologię
albo jeden nowy rodzaj problemu (współbieżność, wydajność, awarie). Stos się nie zmienia: ASP.NET 10 + Angular 22.
Przy każdym zadaniu jest zakres, sposób sprawdzania przez sędziego i zmiany w infrastrukturze.

Zasady wspólne (jak w zadaniach 1–3):
- sędzia sprawdza zachowanie z zewnątrz (HTTP, Playwright po `data-testid`, pliki baz, komunikaty w brokerze),
  nigdy nazw klas ani struktury kodu;
- spec opisuje wymagania, bez kodu rozwiązania; żadnych snippetów pod zadanie;
- od zadania 4 obok czasu pisania jest **drugi wynik: pomiar** (przepustowość, opóźnienie, odporność),
  z osobnym rekordem w Historii.

## Infrastruktura potrzebna od zadania 4

1. **Usługi zależne od zadania**: `task.json` → `services: ["rabbitmq", "redis", "postgres", …]`. W
   `docker-compose.yml` jako profile, uruchamiane i zatrzymywane przez conductora przy scramble'u. Wymaga to
   dostępu conductora do Dockera (socket tylko do odczytu + lista dozwolonych usług). Bez tego trzeba ręcznie
   `docker compose --profile … up`. Do decyzji przed zadaniem 5.
2. **Wiele instancji procesu („pody”)**: `run.workers = { cmd, instances }`. Supervisor robi jeden
   `dotnet watch build` i po każdym udanym buildzie restartuje N procesów `dotnet run --no-build` z `INSTANCE_ID=1..N`.
   N osobnych `dotnet watch` zjadłoby RAM i budowało to samo N razy. Logi: osobny plik per instancja i zakładka
   z instancjami w arenie.
3. **Faza pomiaru** po zaliczeniu wszystkich etapów: zegar pisania staje, sędzia uruchamia benchmark
   (`bench` w `checks.ts`), a wynik trafia do sesji jako zdarzenie `bench`. To nowy typ zdarzenia: obsłużyć w
   `analysis.ts` i `ReplayPage.tsx`. `version` sesji bez zmian, bo pole jest opcjonalne. PB liczone osobno dla czasu i dla pomiaru.
4. **Wstrzykiwanie awarii**: zabicie instancji (token restartu per instancja), Toxiproxy przed brokerem lub bazą
   (opóźnienia, zerwane połączenia) i niestabilne „upstreamy” wystawiane przez samego conductora (mock z licznikiem
   wywołań i sterowanym opóźnieniem lub błędami).
5. **Obraz `workers`** (albo rozszerzenie backendu) z .NET SDK i supervisorem wielu procesów.

## 4. Kolejka zadań w SQLite + procesory w kilku instancjach

- **Zakres**: API `POST /api/jobs` (payload) → `202` z `id`; `GET /api/jobs/{id}` (status `queued`/`processing`/
  `done`/`failed`, liczba prób, wynik); `GET /api/queue/stats` (głębokość kolejki, w toku, zrobione, martwe).
  Osobny projekt **Worker** w N = 3 instancjach pobiera zadania z tabeli SQLite. Każde zadanie ma być
  przetworzone **dokładnie raz**: atomowe przejęcie (`UPDATE … RETURNING` albo dzierżawa z terminem). Po
  zabiciu instancji jej zadania wracają do kolejki po upływie dzierżawy. Ponowienia z backoffem, po 3 błędach
  zadanie trafia do `dead`. Angular: dashboard z głębokością kolejki (odświeżanie co 1 s albo SSE) i listą
  ostatnich zadań.
- **Sędzia, etapy**: API kolejki; przetworzenie 1 zadania; brak duplikatów przy 3 instancjach (200 zadań, każde
  przetworzone dokładnie raz); odzyskanie po zabiciu instancji w trakcie; ponowienia i `dead`; UI dashboardu.
  Zadania mają „pracę” sterowaną przez sędziego: wynik `sha256(payload)` × k iteracji, a część zadań celowo
  rzuca wyjątek przy pierwszej próbie. Sędzia sprawdza każdy wynik.
- **Pomiar**: 5 000 zadań naraz, czas do opróżnienia kolejki, zadania/s, p95 czasu od zgłoszenia do wykonania,
  duplikaty i zgubione (muszą być 0, inaczej pomiar się nie liczy). Ten sam pomiar z 1 i z 3 instancjami
  pokazuje, czy rozwiązanie się skaluje. SQLite z wieloma piszącymi to celowy problem (`SQLITE_BUSY`, WAL,
  `busy_timeout`, krótkie transakcje).
- **Infrastruktura**: punkt 2 (instancje), 3 (pomiar) i token restartu per instancja.

## 5. Ta sama kolejka na RabbitMQ

- **Zakres**: zadanie 4 z RabbitMQ zamiast tabeli: kolejka trwała, konkurujący konsumenci, `prefetch`, ręczne
  `ack`/`nack`, dead-letter exchange dla zadań po 3 próbach (licznik w nagłówku albo kolejka opóźniona do
  backoffu). Stan zadań (dla `GET /api/jobs/{id}`) nadal w SQLite. RabbitMQ.Client albo MassTransit, do wyboru.
- **Sędzia**: te same etapy co w 4. Dodatkowo przez Management API RabbitMQ: kolejka istnieje i jest trwała,
  DLQ ma zadania z błędem, po zabiciu konsumenta nieupotwierdzone wiadomości wracają (redelivery).
  Restart brokera w trakcie nie gubi zadań: trwałe wiadomości, publisher confirms.
- **Pomiar**: jak w 4, z porównaniem do Twojego wyniku z SQLite w Historii.
- **Infrastruktura**: usługa `rabbitmq` (z panelem zarządzania) jako profil, punkt 1.

## 6. Cache i limity w Redisie

- **Zakres**: katalog produktów nad wolnym „upstreamem” (mock conductora: 300 ms, licznik wywołań).
  Cache-aside w Redisie z TTL i unieważnianiem przy edycji, ochrona przed stampede (jedno wywołanie upstreamu
  przy 50 równoczesnych chybieniach), rozproszony rate limiting (okno na klucz API) przy **2 instancjach API**.
  Angular: wyszukiwarka z debounce i anulowaniem poprzednich żądań (RxJS `switchMap`).
- **Sędzia**: liczba wywołań upstreamu (po trafieniu w cache 0, po edycji 1), świeżość po edycji, `429`
  wspólne dla obu instancji, w UI liczba żądań przy szybkim pisaniu (najwyżej 1–2 zamiast jednego na znak).
- **Pomiar**: p95 opóźnienia przy 200 równoczesnych odczytach, odsetek trafień w cache.
- **Infrastruktura**: `redis`, 2 instancje API (punkt 2), mock upstreamu w conductorze.

## 7. Uwierzytelnianie i autoryzacja

- **Zakres**: rejestracja i logowanie, JWT (krótki access token + refresh token z rotacją), role `user`/`admin`,
  zasoby z właścicielem (notatki: użytkownik widzi tylko swoje, admin wszystkie). Hasła hashowane. Angular:
  logowanie, `HttpInterceptor` z tokenem i odświeżaniem po `401`, guardy tras, wylogowanie.
- **Sędzia**: `401` bez tokenu, `403` dla cudzego zasobu, `404` zamiast wycieku istnienia (do decyzji w spec),
  wygasły token z czasem ze zmiennej środowiskowej skróconym do 5 s, ponowne użycie zrotowanego refresh tokenu
  → `401`, hasło nie leży w bazie jawnym tekstem (SQLite, `_lib/sqlite.ts`), guard przekierowuje na logowanie.
- **Pomiar**: brak, za to testy xUnit jak w 3 (scenariusze autoryzacji).
- **Infrastruktura**: brak nowej.

## 8. Czas rzeczywisty: tablica kanban z SignalR

- **Zakres**: tablica z kolumnami i kartami, przesuwanie kart. Zmiany trafiają do wszystkich otwartych kart
  przeglądarki przez SignalR. Współbieżność optymistyczna: wersja albo ETag, `409` przy nieaktualnej zmianie,
  a UI pokazuje konflikt. Ponowne połączenie po zerwaniu i dociągnięcie zmian z czasu przerwy.
- **Sędzia**: dwa konteksty Playwright: zmiana w jednym widoczna w drugim w < 1 s, konflikt przy równoczesnej
  edycji, zerwanie połączenia w jednym (offline w Playwright) i nadrobienie zmian po powrocie.
- **Pomiar**: opóźnienie rozgłoszenia przy 50 klientach SignalR (klient w conductorze).
- **Infrastruktura**: klient SignalR w conductorze (`@microsoft/signalr`).

## 9. PostgreSQL, migracje i wydajne zapytania

- **Zakres**: sklep z zamówieniami: EF Core + PostgreSQL, **migracje** (bez `EnsureCreated`), drugi etap zadania
  dodaje kolumnę z migracją danych. Lista zamówień ze stronicowaniem keyset, filtrami i sortowaniem, raport
  sprzedaży z agregacją po stronie bazy, indeksy. Angular: tabela ze stronicowaniem i filtrami w adresie (query params).
- **Sędzia**: sędzia sieje 200 000 zamówień. Sprawdza poprawność stron (brak dziur i duplikatów przy wstawianiu
  w trakcie przeglądania), historię migracji, a przez `pg_stat_statements` brak N+1, czyli liczbę zapytań na żądanie.
- **Pomiar**: p95 listy i raportu przy 50 równoczesnych żądaniach.
- **Infrastruktura**: `postgres` z `pg_stat_statements`, siew danych przez conductora.

## 10. Transactional outbox i spójność między usługami

- **Zakres**: usługa zamówień i usługa płatności (osobne procesy, osobne bazy Postgres) połączone RabbitMQ.
  Transactional outbox po stronie zamówień, idempotentny konsument po stronie płatności (tabela przetworzonych
  wiadomości), saga z kompensacją: płatność odrzucona → zamówienie anulowane. Angular: status zamówienia na żywo.
- **Sędzia**: Toxiproxy zrywa połączenie z brokerem w trakcie, zabija proces między zapisem a publikacją,
  dubluje wiadomości. Po ustaniu awarii każde zamówienie ma kończyć się spójnie (zapłacone albo anulowane),
  bez podwójnych płatności.
- **Pomiar**: czas dojścia do spójności po awarii, liczba zamówień w stanie niespójnym (musi być 0).
- **Infrastruktura**: Toxiproxy, druga baza, dwie usługi backendu (punkt 2 z różnymi poleceniami).

## 11. Odporność i obserwowalność

- **Zakres**: API agregujące dane z trzech niestabilnych upstreamów (mock conductora: losowe 500, timeouty,
  spowolnienia). Polly albo `Microsoft.Extensions.Resilience`: timeout, retry z jitterem, circuit breaker,
  fallback. Health checks (`/health/live`, `/health/ready` zależne od bazy i brokera). OpenTelemetry: ślady
  z propagacją `traceparent` do workera z zadania 4/5 i metryki w formacie Prometheus.
- **Sędzia**: zachowanie przy każdym trybie awarii (circuit otwiera się po N błędach, upstream przestaje dostawać
  ruch, po czasie półotwarcie), gotowość spada przy zatrzymanej bazie, ślad z jednym `traceId` przez API i workera
  (collector OTel w conductorze), metryki z licznikami żądań.
- **Pomiar**: odsetek udanych odpowiedzi i p95 przy 30% awarii upstreamu.
- **Infrastruktura**: odbiornik OTLP w conductorze (albo OTel Collector jako usługa), mocki z trybami awarii.

## 12. Duże pliki i zadania w tle

- **Zakres**: import pliku CSV o rozmiarze 200 MB: upload strumieniowy do magazynu obiektów (MinIO, S3, presigned
  URL), import w tle do Postgresa strumieniowo (bez wczytania pliku do pamięci, `COPY` albo paczki), raport
  błędnych wierszy, postęp na żywo (SSE albo SignalR), anulowanie importu. Angular: upload z paskiem postępu.
- **Sędzia**: limit pamięci kontenera 256 MB (import bez strumieniowania pada), poprawność liczby wierszy i raportu
  błędów, anulowanie w połowie zostawia spójny stan, postęp rośnie monotonicznie.
- **Pomiar**: czas importu i szczyt pamięci.
- **Infrastruktura**: `minio`, limity pamięci na kontener backendu ustawiane per zadanie.

## 13. Finał: system pod obciążeniem

- **Zakres**: połączenie poprzednich: bramka YARP przed dwiema usługami (katalog z Redisem i zamówienia z outboxem),
  worker na RabbitMQ w 3 instancjach, uwierzytelnianie z zadania 7, dashboard w Angularze. Model odczytu (CQRS)
  odbudowywany z wiadomości.
- **Sędzia**: test obciążeniowy z conductora (np. autocannon): mieszany ruch przez 60 s. W trakcie restart
  kolejnych instancji (rolling deploy bez przestoju), zabicie workera i spowolnienie bazy. Sprawdza brak błędów
  `5xx` poza dozwolonym budżetem, spójność modelu odczytu po wszystkim i brak zgubionych zamówień.
- **Pomiar**: przepustowość, p95/p99, budżet błędów. To jedyne zadanie, w którym pomiar waży więcej niż czas pisania.
- **Infrastruktura**: wszystko powyżej, generator obciążenia w conductorze, restart instancji pod ruchem.

## Kolejność wdrażania infrastruktury

| przed zadaniem | co |
|---|---|
| 4 | wiele instancji, faza pomiaru i zdarzenie `bench`, PB pomiaru w Historii |
| 5 | usługi per zadanie (profile compose + sterowanie z conductora) |
| 6 | mocki upstreamów w conductorze |
| 8 | klient SignalR w conductorze |
| 10 | Toxiproxy |
| 11 | odbiornik OTLP |
| 12 | limity zasobów kontenera per zadanie |
| 13 | generator obciążenia |

## Pomysły na dalej (14–28)

Krótkie szkice do rozpisania tak jak zadania 4–13. Kolejność nie jest jeszcze ustalona.

14. **Wyszukiwarka pełnotekstowa.** Katalog 100 tys. produktów w Elasticsearchu albo OpenSearchu, z facetami,
    literówkami (fuzzy) i podświetlaniem trafień. Sędzia mierzy trafność wyników na zestawie zapytań wzorcowych i p95 odpowiedzi.
15. **Multi-tenancy.** Jedna aplikacja SaaS dla wielu firm, z izolacją danych przez globalne filtry EF Core albo schemat
    na tenanta. Sędzia próbuje dostać się do cudzych danych przez każdy endpoint i przez manipulację nagłówkiem tenanta.
16. **Event sourcing.** Konto bankowe zapisywane wyłącznie jako strumień zdarzeń, z projekcjami odczytu i odtwarzaniem
    stanu na dowolną chwilę („saldo na 1 marca”). Sędzia przebudowuje projekcje od zera i porównuje je z bieżącym stanem.
17. **gRPC między usługami.** Usługa cennika wystawia gRPC (unary i streaming), a REST-owe API zamówień z niej korzysta
    z deadline'ami i ponowieniami. Sędzia sprawdza kontrakt `.proto`, zachowanie przy przekroczonym deadlinie i strumień zmian cen w UI.
18. **Harmonogram zadań.** Cykliczne raporty (Quartz.NET albo Hangfire) w kilku instancjach, bez podwójnego uruchomienia
    tego samego zadania, z nadrabianiem przegapionych uruchomień po restarcie. Sędzia przesuwa zegar przez zmienną środowiskową i liczy wykonania.
19. **Pliki i obrazy.** Upload zdjęć z generowaniem miniatur w tle, walidacją prawdziwego typu pliku (nie rozszerzenia)
    i serwowaniem z ETag i cache. Sędzia wrzuca podrobione pliki, sprawdza nagłówki cache i odpowiedzi `304`.
20. **Lokalizacja i strefy czasowe.** Rezerwacje sal w wielu strefach czasowych, ze zmianą czasu letniego, i UI w dwóch
    językach (i18n Angulara). Sędzia rezerwuje sloty przechodzące przez zmianę czasu i sprawdza, czy nic się nie nakłada ani nie znika.
21. **Formularze dynamiczne.** Backend opisuje formularz w JSON-ie (pola, walidacje, warunki widoczności), a Angular buduje
    z niego Reactive Forms. Walidacje mają działać tak samo po obu stronach. Sędzia podaje nowy schemat w trakcie próby i sprawdza UI bez zmian w kodzie.
22. **Wydajny frontend.** Lista 50 tys. wierszy z wirtualnym przewijaniem, sortowaniem i edycją w miejscu, w strategii
    `OnPush` albo na sygnałach. Sędzia mierzy w Playwright czas pierwszego renderu, płynność przewijania i liczbę zbędnych żądań.
23. **Offline i PWA.** Aplikacja notatek działa bez sieci (Service Worker, IndexedDB) i po powrocie synchronizuje się
    z rozwiązywaniem konfliktów. Sędzia przełącza Playwright w tryb offline, edytuje z dwóch urządzeń i sprawdza wynik po synchronizacji.
24. **Webhooks.** System wysyła webhooki do zarejestrowanych odbiorców z podpisem HMAC, ponowieniami z backoffem,
    idempotencją i panelem historii dostarczeń. Sędzia wystawia odbiorcę, który bywa wolny albo zwraca błędy, i sprawdza podpisy oraz brak duplikatów.
25. **Limity i quota per plan.** API z planami Free/Pro, limitami miesięcznymi, licznikami w Redisie i nagłówkami
    `RateLimit-*`. Sędzia wykonuje serię żądań przez granicę okna i z dwóch instancji naraz.
26. **Audyt i soft delete.** Każda zmiana encji trafia do dziennika audytu: kto, kiedy, co przed i po, a usuwanie jest
    miękkie z możliwością przywrócenia. Sędzia edytuje, usuwa i przywraca rekordy, a potem sprawdza kompletność historii i jej widok w UI.
27. **Migracja „legacy”.** Startujesz z brzydkim, działającym kontrolerem na 600 linii i masz go zrefaktoryzować bez
    zmiany zachowania. Sędzia puszcza testy charakteryzacyjne (zapisane odpowiedzi API) i mierzy złożoność kodu po zmianach.
28. **Debugowanie na czas.** Dostajesz działającą aplikację z pięcioma ukrytymi błędami (wyciek pamięci, wyścig, N+1,
    zła strefa czasowa, błąd w cache) i opisy objawów od „użytkowników”. Każdy znaleziony i naprawiony błąd to osobny etap.

Zadania 27 i 28 wyłamują się ze schematu „zbuduj od zera”: ćwiczą pracę z cudzym kodem. Potrzebują szablonu
z gotową aplikacją zamiast pustego projektu (mechanizm `templates` już to umożliwia).
