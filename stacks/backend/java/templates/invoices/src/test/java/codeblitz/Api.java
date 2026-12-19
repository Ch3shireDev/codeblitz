package codeblitz;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;

/**
 * The API under test, over HTTP. The judge sets API_URL: first to your API (run with coverage),
 * then to its reference API and to broken versions of it. Without API_URL: your dev server.
 */
public final class Api {
    public static final String URL = System.getenv().getOrDefault("API_URL", "http://localhost:5000").replaceAll("/+$", "");
    public static final HttpClient CLIENT = HttpClient.newHttpClient();

    public static HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create(URL + path)).header("Content-Type", "application/json");
    }

    private Api() {}
}
