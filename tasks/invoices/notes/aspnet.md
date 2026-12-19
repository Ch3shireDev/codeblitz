Szablon to solucja z dwoma projektami:

```
Invoices.slnx
src/Api/              projekt API (dotnet watch run, port 5000)
tests/Api.Tests/      projekt testów: xUnit; Api.Client() daje HttpClient na API_URL
```

Etap testów: `dotnet build Invoices.slnx`, API pod `dotnet-coverage collect` (port przez `ASPNETCORE_URLS`),
potem `dotnet test tests/Api.Tests` z `API_URL`. Pakiety EF Core 10 są w cache NuGet.

W VS Code testy uruchomisz z CodeLens nad klasą i metodą („Run Test”, „Run All Tests”; wynik w Output →
„.NET Test Log”) albo z terminala: `dotnet test tests/Api.Tests` (bez `API_URL` idą na Twój serwer na :5000).
Pokrycie z ostatniego przebiegu sędziego jest w `TestResults/coverage.cobertura.xml`: **Coverage Gutters**
(„Watch” na pasku stanu) zaznacza niepokryte linie.
