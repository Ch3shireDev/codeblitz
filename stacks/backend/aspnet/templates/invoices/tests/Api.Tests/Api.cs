/// <summary>
/// The API under test, over HTTP. The judge sets API_URL: first to your API (run with coverage),
/// then to its reference API and to broken versions of it. Without API_URL: your dev server.
/// </summary>
public static class Api
{
    public static HttpClient Client() => new()
    {
        BaseAddress = new Uri((Environment.GetEnvironmentVariable("API_URL") ?? "http://localhost:5000").TrimEnd('/') + "/"),
    };
}
