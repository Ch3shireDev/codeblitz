Szablon: `main.py` (aplikacja `app`) i `tests/conftest.py` z fixture `api` (klient `httpx` na `API_URL`).
Testy to zwykłe funkcje `test_…` w `tests/`, przypadki parametryzowane przez `@pytest.mark.parametrize`.

Etap testów: `coverage run -m uvicorn main:app --port …` (z zapisem pokrycia przy SIGTERM), potem
`pytest tests` z `API_URL`. Lokalnie: `python3 -m pytest tests` (bez `API_URL` idą na Twój serwer na :5000).
