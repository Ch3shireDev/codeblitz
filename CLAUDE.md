# CLAUDE.md

Wytyczne do pracy nad CodeBlitz: areną do ćwiczenia fullstacka na czas (jak speedcubing),
z dwoma VS Code w przeglądarce, sędzią i nagrywaniem sesji do replayu.
Opis dla użytkownika jest w [README.md](README.md).

## Architektura w skrócie

```
przeglądarka ── :8080 conductor (Node 24, Express, SSE, Playwright) ── serwuje shell (React)
     │                 │  reset/restart przez wolumeny       ▲ POST /api/events
     ├─ :8081 backend  (code-server + .NET SDK, dotnet watch :5000) ─┤ rozszerzenie recorder
     ├─ :8082 frontend (code-server + Node, ng serve :4200) ─────────┘
     └─ :4200 podgląd (iframe)
```

- **conductor/**: jedyna sesja w pamięci ([arena.ts](conductor/src/arena.ts)): fazy
  `idle → preparing → ready → inspecting → running → finished`, pętla sędziego, zapis do `/data/sessions/<id>.json`.
- **workspaces/**: obrazy code-server. [supervise.sh](workspaces/common/supervise.sh) trzyma dev server przy życiu
  i restartuje go, gdy conductor zapisze nowy token do `/runtime/control/<side>.restart`.
- **extension/**: recorder. Czysty CommonJS, bez builda, pakowany do `.vsix` w Dockerfile'ach.
- **shell/**: React + Vite. Arena, Historia, Replay (Monaco ładowany leniwie). Bez conductora przechodzi w tryb
  przeglądarki replayów (GitHub Pages).
- **tasks/<id>/**: `task.json`, `spec.md`, `checks.ts` (eksport `splits`). **templates/**: stan po scramble.

## Polecenia

```bash
docker compose up -d --build                 # całość; potem http://localhost:8080
docker compose up -d --build conductor       # po zmianach w conductor/, shell/, tasks/, templates/
docker compose up -d --build backend frontend  # po zmianach w workspaces/ lub extension/
docker compose logs -f conductor
docker compose exec backend tail -f /runtime/logs/backend.log    # dotnet watch
docker compose exec frontend tail -f /runtime/logs/frontend.log  # ng serve

cd conductor && npx tsc --noEmit -p .        # typy conductora (obejmuje też tasks/)
cd shell && npx tsc --noEmit -p . && npx vite build
cd shell && npm run dev                      # :5173, proxy /api → :8080
./scripts/verify-replay.sh [sesja.json]      # wierność replayu, patrz niżej
```

Lokalnie nie ma `dotnet` ani Angular CLI. Wszystko, co ich wymaga, uruchamiaj w kontenerach
(`docker compose exec backend …` albo `docker run … mcr.microsoft.com/dotnet/sdk:10.0`).

## Zasady i pułapki

### Conductor (Node 24, TypeScript bez builda)
- Node uruchamia `.ts` bezpośrednio, usuwając typy w locie. Dozwolona jest tylko składnia usuwalna
  (`erasableSyntaxOnly`): **żadnych `enum`, `namespace`, parameter properties w konstruktorach**.
- Importy lokalne zawsze z rozszerzeniem `.ts`; importy samych typów przez `import type`.
- `tasks/package.json` ma `"type": "module"`. Bez tego `checks.ts` jest traktowany jak CommonJS.

### Format sesji to kontrakt
- [conductor/src/types.ts](conductor/src/types.ts) i [shell/src/types.ts](shell/src/types.ts) to kopie tego samego
  kontraktu. Zmieniasz jeden, zmieniasz drugi.
- Pole `version` w `SessionRecord` podbij przy niekompatybilnej zmianie i obsłuż stare pliki w shellu:
  użytkownik ma historię prób, nie wolno jej zepsuć.
- Typy zdarzeń: `snapshot` (pełna treść; `initial: true` przy starcie), `edit` (`o`, `l`, `x`, `len`), `full`
  (cały bufor: multi-cursor i co 40. edycja), `delete`, `active`, `cursor`, `save`, `term`/`termEnd`, `diag`,
  `window`, `focus` (z shella), `log`/`build` (z logów), `check`/`split` (sędzia), `start`/`end`.
  Nowy typ zdarzenia obsłuż w [engine.ts](shell/src/replay/engine.ts) (jeśli zmienia pliki),
  w [analysis.ts](shell/src/replay/analysis.ts) i w opisie zdarzeń w `ReplayPage.tsx`.

### Recorder i wierność replayu
- Replay musi odtwarzać pliki **bajt w bajt**. Po każdej zmianie w recorderze, silniku replayu lub resecie
  zrób prawdziwą próbę (pisanie w VS Code + zmiany na dysku), a potem `./scripts/verify-replay.sh`.
  Oczekiwany wynik: 0 rozbieżności, 0 desync.
- Recorder nagrywa **wszystkie** edycje z polami `win` (id okna) i `dirty` (`document.isDirty` po zmianie).
  Pisanie brudzi dokument, a przeładowanie z dysku nie. Ta sama arena w dwóch kartach daje dwa okna VS Code
  na jednym folderze, a drugie widzi pisanie jako przeładowania, w swojej kolejności. Silnik pomija zmiany
  z `dirty: false` bez `reason` (echa), a kursor i aktywny plik bierze z okna, które ostatnio pisało.
  **Nie gate'uj na `window.state.focused`**: w iframe nie jest raportowany wiarygodnie i gubił prawdziwe edycje (0.2).
- `dirty: false` znaczy „przeładowanie z dysku” tylko z **innego** okna niż to, które pisze. VS Code zgłasza
  pierwszy znak po każdym autosave jako czysty (flaga spóźnia się za zmianą): silnik, który pomijał wszystkie
  czyste edycje, gubił setki znaków na próbę (2026-12-18). Echo = `dirty: false` z `win` ≠ ostatnio piszące okno.
- Snapshoty z dysku tylko dla plików **nieotwartych** w edytorze. Autosave zostaje w tyle za buforem, więc
  odczyt dysku przy ciągłym pisaniu nagrywał starszą treść. Otwarty dokument i tak zgłasza przeładowania.
- Silnik replayu odrzuca edycje, które nie pasują długością do odtwarzanego stanu (`desync`), oraz snapshoty
  w ciągu 3 s od edycji tego pliku (`staleSnapshots`). Dzięki temu stare sesje (recorder < 0.3) też się odtwarzają.
  Test dwóch okien: arena w dwóch kartach, plik otwarty w obu, pisanie w jednej → `verify-replay.sh` = 0 rozbieżności.
- Przywracając pliki do workspace, nie zachowuj starych dat modyfikacji (`tar` to robi): MSBuild uzna build za
  aktualny, a `dotnet watch` z pollingiem zmiany nie zauważy. Po takim przywróceniu zrób `touch` plików.
- Wzorce pomijanych ścieżek (`node_modules`, `bin`, `obj`, `.angular`, …) są w trzech miejscach:
  `extension/extension.js`, `conductor/src/workspace.ts` (`IGNORED` + `KEEP`), `.dockerignore`. Trzymaj je zgodne.

### Obrazy workspace
- **Gotowość po scramble** wymaga tokenu: conductor zapisuje token do `/runtime/control/<side>.restart`,
  supervisor wypisuje go w linii `### codeblitz: starting … token=…`, a faza `ready` czeka na ten token
  i status `ok` z logów. Same odpowiadające porty nie wystarczą: stary dev server żyje jeszcze kilka sekund
  i sędzia zaliczał na nim splity (fałszywe 0.1 s).
- Tokeny gotowości czyści się **na początku** scramble'a. Strony resetują się po kolei, więc druga strona
  przez chwilę miała jeszcze stary token (stary serwer żyje) i arena przechodziła w `ready` w połowie resetu.
  Test: wgraj działające rozwiązanie, scramble, start w chwili `ready` i `POST /api/judge/check`: nic nie może przejść.
- **Koniec próby = zaliczenie ostatniego etapu** (każdy split ma `at`), nie „wszystkie testy zielone w jednym cyklu”:
  wcześniejszy test UI potrafi chwilowo spaść przy przeładowaniu strony i zegar chodził jeszcze kilka sekund.
  Sędzia nanosi wynik każdego testu od razu (`onResult` w `judge.run`), nie po całym cyklu.
- Czas splitu i czas końcowy to **zakończenie** testu (`checkedAt`), nie początek cyklu ani testu. Cykl sędziego
  trwa kilkanaście sekund, a test UI może przejść, bo strona przeładowała się w trakcie jego czekania. Czasy nie
  mogą wypaść przed faktycznym zapisem kodu.
- Zapis sesji (`persist`) nie może wywrócić conductora ani nadpisać dobrego pliku pustym: tmp + kontrola
  rozmiaru + rename; błąd (np. ENOSPC) idzie do `state.message` i jest widoczny w pasku areny.
- Wszystko działa jako uid 1000 (`coder` w code-server, `node` w conductorze). Wolumeny i `./data` muszą
  należeć do 1000, inaczej conductor nie zapisze sesji.
- `node_modules` frontendu leżą w `/workspace/node_modules`, **nad** projektem (`/workspace/frontend`), żeby
  scramble ich nie kasował. Rozwiązywanie modułów Node idzie w górę katalogów, więc to działa.
- **Nie polegaj na inotify w kontenerach.** Limit `fs.inotify.max_user_instances` (zwykle 128) liczy się na uid
  w całym hoście, a kontenery działają jako uid 1000, czyli dzielą pulę z pulpitem użytkownika. Dlatego
  `dotnet watch` działa z `DOTNET_USE_POLLING_FILE_WATCHER=1`, `ng serve` z `--poll`, a terminal logów z
  `tail ---disable-inotify`. Nowy dev server w nowym stosie też ustaw na polling.
  Test: zajmij pulę (skrypt z `inotify_init1` w pętli, zostaw 2 wolne) i zrób kilka scramble'i.
- Rozszerzenia VS Code pochodzą z Open VSX (code-server nie ma dostępu do Marketplace Microsoftu).
- Ustawienia edytora: [workspaces/common/settings.json](workspaces/common/settings.json), skróty:
  [keybindings.json](workspaces/common/keybindings.json) (Ctrl+D = duplikuj zaznaczenie/linię).
  Autosave 400 ms jest celowy: dev servery i sędzia reagują na zapis. Formatowanie: **Ctrl+S = sformatuj, potem zapisz**
  (`runCommands` w keybindings.json; Prettier z `.prettierrc` szablonu dla html/ts/css, OmniSharp dla C#).
  Samo `editor.formatOnSave` nie wystarcza: przez autosave plik jest już zapisany w chwili Ctrl+S, a VS Code
  przy zapisie niezmienionego pliku nie formatuje. Autosave nie formatuje celowo (kod nie skacze pod kursorem).
- Ctrl+. (szybkie poprawki) przejmuje na Linuksie IBus (wybór emoji), zanim skrót dotrze do przeglądarki:
  areną tego nie da się obejść, trzeba wyłączyć skrót w IBus. Dlatego szybkie poprawki są też pod **Alt+Enter**.
- Wzorzec błędu builda backendu `Unhandled exception.` tylko na początku linii (crash procesu). Wyjątek w żądaniu
  („An unhandled exception has occurred while executing the request”) to nie błąd builda.
- Logi: powtarzające się bloki ze stosem (`   at …`) zwija [logcollapse.ts](conductor/src/logcollapse.ts) (pierwsze
  2 w całości, potem 1 linia z licznikiem). Sędzia co cykl wywołuje te same wyjątki i zjadały limit 20 tys. linii.

### Zadania i sędzia
- Sędzia ma być niezależny od stosu: API przez HTTP na `:5000`, UI przez Playwright na `:4200`,
  elementy wyłącznie po `data-testid`. Nie sprawdzaj nazw plików, klas ani bibliotek.
- Komunikat wyjątku w `run()` widzi użytkownik w zakładce Sędzia i w analizie. Pisz go po polsku,
  konkretnie (czego brakuje, co było zamiast).
- Testy tworzą własne dane (`ctx.uid()`) i sprzątają przez `ctx.cleanup()`. Angular aktualizuje DOM
  asynchronicznie: zamiast jednorazowego odczytu czekaj (`waitFor` w locatorze albo pętla jak w `checks.ts`).
- Cykl sędziego musi być krótki (API co ~2 s, UI co ~7 s), więc trzymaj krótkie timeouty.

### Snippety
- `snippets/*.code-snippets` z repo są montowane do obu code-serverów (`User/snippets`) i do conductora
  (ściągawka w zakładce „Snippety”, `GET /api/snippets`). Przetrwają scramble i przebudowę obrazów;
  „Snippets: Configure Snippets” w VS Code zapisuje prosto do repo. Prefiks `cb…`.
- Po zmianie snippetu zweryfikuj go w prawdziwej próbie: rozwinięcie w VS Code (Enter na podpowiedzi;
  Tab z automatyzacji przeglądarki nie dociera do edytora w iframe) i komplet splitów sędziego.
- Analiza liczy „wstawienia blokowe” (edycja ≥ 30 znaków naraz): snippety i wklejki.
- **Żadnych snippetów pod zadanie** (jego encje, trasy, pola, `data-testid`, całe endpointy czy komponenty CRUD)
  i żadnych zaleceń w analizach typu „zrób na to snippet”. Arena ćwiczy umiejętność, a nie wynik jednego zadania.
  Dozwolony jest tylko ogólny boilerplate języka lub frameworka (poziom `html:5`, `ctor`). Straty z prób (kolejność,
  odwrócone warunki, brakujące atrybuty) to nawyki do ćwiczenia, nie do automatyzacji.

### UI
- Teksty w interfejsie i w `spec.md` po polsku; identyfikatory, kod i komentarze po angielsku.
- Kolorystyka przez zmienne CSS w [styles.css](shell/src/styles.css); bez bibliotek komponentów.
- Podgląd ma być **zawsze ciemny**: szablon ma `color-scheme: dark` (meta w `index.html` i `styles.css`), iframe
  tło `#121212`, a gdy `ng serve` nie odpowiada, shell pokazuje ciemny ekran zastępczy zamiast iframe'a.
- Ramki VS Code mają `color-scheme: light`, bo strona code-servera nie deklaruje schematu. Gdy schemat
  ramki i strony się różni, Chrome maluje nieprzezroczyste **białe** tło do czasu narysowania motywu.
  Przy zgodnych schematach tło strony jest przezroczyste i widać ciemne tło ramki.
- Nakładki areny (start, gotowe, wynik) da się schować (✕ albo klik w tło), żeby klikać w podgląd i kod.
- Kafelki etapów pokazują pod nazwą stan sędziego: „sprawdzam…” (`state.current`), ostatni błąd, „czeka…”.
  Przy czerwonym buildzie zamiast mylącego błędu testu („Brak pola…”) pokazują „⚠ błąd kompilacji …”
  ([buildBlock.ts](shell/src/arena/buildBlock.ts): API zależy od backendu, UI od frontendu i backendu).
- Arena zostaje zamontowana (ukryta) na innych zakładkach (`App.tsx`), żeby VS Code się nie przeładowywał.
- Iframe'y z VS Code przeładowują się kilka sekund i tracą stan: nie zmieniaj ich `src` ani `key` przy re-renderze.

## Weryfikacja zmian

**Tryb AI: każdy start do testów rób przez API z `{"actor":"ai"}`** (`POST /api/session/go`). Sesja zapisuje się
z `actor: "ai"` i znika z Historii, PB i statystyk (`GET /api/sessions?ai=1` je pokazuje, replay po id działa).
Start z przeglądarki jest zawsze ludzki, więc nie klikaj Start w arenie do testów. Takich sesji nie trzeba usuwać.

**Zanim zrobisz scramble/start do testów, sprawdź, czy użytkownik nie używa areny** (`GET /api/state`: faza
`running`, świeże edycje w ostatniej sesji). Scramble kasuje workspace'y: 2026-12-17 testy nadpisały pracę
użytkownika, który ćwiczył równolegle. Gdy arena jest w użyciu, zapytaj. Każda przebudowa obrazów zostawia też
cache Dockera (dziesiątki GB): przy dysku > 90% zapytaj o `docker builder prune`.

Same typy nie wystarczą. Po zmianach dotykających przebiegu próby przejdź ją w przeglądarce:
Scramble → (Inspekcja) → Start → edycja w obu VS Code → rozwiązanie zalicza wszystkie splity →
ekran wyniku → Replay (przewijanie, oba edytory, analiza) → Historia → `verify-replay.sh`.
Szybkie rozwiązanie wzorcowe można wgrać do kontenerów przez `docker compose cp` + `exec`.
Pliki można wgrać przez `docker compose cp` dopiero po `hello` od recordera (VS Code załadowany), inaczej zmiana
nie trafi do nagrania i `verify-replay.sh` pokaże rozbieżność.

## Git

- Pracuj na `master`. **Nie twórz gałęzi i nie commituj**, chyba że użytkownik wprost o to poprosi:
  zmiany zostają w katalogu roboczym, commituje on sam.
- `data/` (sesje użytkownika) nie trafia do repo; zostaje tylko `data/.gitkeep`.

## Kierunki rozwoju

- **Stosy do wyboru** (`stacks/<nazwa>/` z Dockerfile'ami, szablonami i `stack.json`: etykiety, wzorce logów,
  pomijane katalogi, polecenie uruchomienia). Sesja zapisuje stos, PB liczone per zadanie + stos.
  Kandydaci: Java (Spring Boot + DevTools albo Quarkus dev) + React/Vite, Node + React.
  Teraz miejsca zależne od stosu to: `workspaces/*.Dockerfile`, `templates/`, wzorce w `conductor/src/logs.ts`,
  `KEEP`/`IGNORED`, etykiety w `shell/src/arena/`, języki w `shell/src/replay/monaco.ts`.
- **Diagnoza prób**: metryki per segment (czas aktywny/bezczynny, przeżywalność wpisanego kodu, pętle błędów),
  porównanie z medianą i trendem, wykrywanie powtarzalnych błędów i strat między próbami,
  raport „zostaw / popraw / wywal / ćwicz” z linkami do momentów w replayu.
- **Start od splitu**: scramble do stanu z najlepszej próby w chwili danego splitu, żeby ćwiczyć jeden etap.
