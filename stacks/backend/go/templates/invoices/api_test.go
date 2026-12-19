package main

import (
	"cmp"
	"os"
	"strings"
)

// apiURL is the API under test, over HTTP. The judge sets API_URL: first to your API (run with coverage),
// then to its reference API and to broken versions of it. Without API_URL: your dev server.
func apiURL(path string) string {
	return strings.TrimRight(cmp.Or(os.Getenv("API_URL"), "http://localhost:5000"), "/") + path
}
