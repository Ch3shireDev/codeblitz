Szablon: Maven z `spring-boot-starter-test` (JUnit 5) i `finalName` `app`. `src/test/java/codeblitz/Api.java`
daje `Api.request(path)` i `Api.CLIENT` (`java.net.http.HttpClient`) na `API_URL`. Do JSON-a jest Jackson 3
(`tools.jackson.databind.json.JsonMapper`). Przypadki `@ParameterizedTest` liczą się osobno.

Etap testów: `mvn package -DskipTests`, `java -javaagent:jacocoagent.jar -jar target/app.jar --server.port=…`,
potem `mvn surefire:test` z `API_URL`. Lokalnie: `mvn -o test` (bez `API_URL` idą na Twój serwer na :5000).
