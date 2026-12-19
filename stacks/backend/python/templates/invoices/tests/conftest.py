import os

import httpx
import pytest


@pytest.fixture
def api():
    """The API under test, over HTTP. The judge sets API_URL: first to your API (run with coverage),
    then to its reference API and to broken versions of it. Without API_URL: your dev server."""
    with httpx.Client(base_url=os.environ.get("API_URL", "http://localhost:5000")) as client:
        yield client
