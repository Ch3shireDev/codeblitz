Szablon: `main.go` czyta port z `PORT` i kończy się czysto po SIGTERM (Go zapisuje pokrycie dopiero przy
powrocie z `main`: zostaw to). `api_test.go` ma `apiURL(path)` na `API_URL`. Testy to funkcje `TestXxx` w plikach
`*_test.go` obok `main.go`; podtesty `t.Run` liczą się osobno.

Etap testów: `go build -cover`, serwer z `GOCOVERDIR`, `go test -c` i testy z `API_URL`.
Lokalnie: `go test ./...` (bez `API_URL` idą na Twój serwer na :5000).
