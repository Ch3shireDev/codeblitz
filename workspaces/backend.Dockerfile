# Backend workspace: code-server + every backend stack's toolchain (stacks/backend/*): .NET, Python, Go, Java, Node.
# One polyglot image: switching the stack is a different template and start command (written by the conductor
# to /runtime/control/backend.cmd), not a different container.
FROM node:24-bookworm-slim AS ext
WORKDIR /ext
COPY extension/ .
RUN npx -y @vscode/vsce@3 package --no-dependencies --allow-missing-repository --skip-license -o /recorder.vsix

FROM golang:1.27-bookworm AS go
FROM eclipse-temurin:21-jdk AS jdk
FROM maven:3-eclipse-temurin-21 AS maven

FROM codercom/code-server:4.151.0
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends libicu76 ca-certificates curl \
    python3 python3-pip python3-venv gcc libc6-dev \
 && rm -rf /var/lib/apt/lists/*
# .NET
COPY --from=mcr.microsoft.com/dotnet/sdk:10.0 /usr/share/dotnet /usr/share/dotnet
RUN ln -s /usr/share/dotnet/dotnet /usr/bin/dotnet
# Node (Express stack; also runs cb-watch). /usr/local first: Go goes to /usr/local/go after it.
COPY --from=node:24-bookworm-slim /usr/local/ /usr/local/
# Go
COPY --from=go /usr/local/go /usr/local/go
# Java + Maven
COPY --from=jdk /opt/java/openjdk /opt/java/openjdk
COPY --from=maven /usr/share/maven /usr/share/maven
RUN ln -s /usr/share/maven/bin/mvn /usr/bin/mvn
# Python packages system-wide (no venv to activate in an attempt).
RUN pip install --no-cache-dir --break-system-packages fastapi 'uvicorn[standard]' sqlalchemy sqlmodel pydantic pytest httpx requests coverage ruff
# JaCoCo: coverage of the Java API in the test stage (agent at `java -jar`, CLI for the XML report).
RUN curl -sSLo /tmp/jacoco.zip https://repo1.maven.org/maven2/org/jacoco/jacoco/0.8.14/jacoco-0.8.14.zip \
 && mkdir -p /opt/jacoco && cd /opt/jacoco && python3 -c "import zipfile; zipfile.ZipFile('/tmp/jacoco.zip').extractall('.')" \
 && mv lib/* . && rm -rf lib /tmp/jacoco.zip

# Polling instead of inotify everywhere: inotify instances are limited per uid host-wide (default 128) and shared
# with everything the host user runs, so dotnet watch / FileSystemWatcher / watchfiles failed at random.
ENV DOTNET_ROOT=/usr/share/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_WATCH_RESTART_ON_RUDE_EDIT=1 \
    DOTNET_WATCH_SUPPRESS_LAUNCH_BROWSER=1 \
    DOTNET_USE_POLLING_FILE_WATCHER=1 \
    ASPNETCORE_ENVIRONMENT=Development \
    WATCHFILES_FORCE_POLLING=true \
    CHOKIDAR_USEPOLLING=1 \
    JAVA_HOME=/opt/java/openjdk \
    GOPATH=/home/coder/go \
    GOTOOLCHAIN=local \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH=/home/coder/.dotnet/tools:/home/coder/go/bin:/usr/local/go/bin:/opt/java/openjdk/bin:/workspace/node_modules/.bin:$PATH

COPY workspaces/common/ /opt/codeblitz/
RUN ln -s /opt/codeblitz/cb-watch.mjs /usr/local/bin/cb-watch && chmod +x /opt/codeblitz/cb-watch.mjs \
 && mkdir -p /workspace/backend /workspace/.codeblitz-tests /runtime/logs /runtime/control && chown -R coder:coder /workspace /runtime

USER coder
# Warm the NuGet cache: the template plus packages people commonly reach for in a CRUD.
COPY --chown=coder:coder stacks/backend/aspnet/templates/default /tmp/warm/Api
RUN cd /tmp/warm/Api \
 && dotnet add package Microsoft.EntityFrameworkCore.InMemory --version '10.*' \
 && dotnet add package Microsoft.EntityFrameworkCore.Sqlite --version '10.*' \
 && dotnet add package Microsoft.EntityFrameworkCore.Design --version '10.*' \
 && dotnet build \
 && rm -rf /tmp/warm
# Solution template with a test project (invoices): restore xUnit and EF Core Sqlite.
COPY --chown=coder:coder stacks/backend/aspnet/templates/invoices /tmp/warm/inv
RUN cd /tmp/warm/inv \
 && dotnet add src/Api package Microsoft.EntityFrameworkCore.Sqlite --version 10.0.16 \
 && dotnet build && (dotnet test || true) \
 && rm -rf /tmp/warm
# Coverage of the .NET API in the test stage (workspaces/common/testrun.mjs): `dotnet-coverage collect` around `dotnet run`.
RUN dotnet tool install -g dotnet-coverage

# Go: language server, and SQLite without cgo in the module cache.
COPY --chown=coder:coder stacks/backend/go/templates/default /tmp/warm/go
RUN go install golang.org/x/tools/gopls@latest \
 && cd /tmp/warm/go && go get modernc.org/sqlite && go build ./... \
 && rm -rf /tmp/warm

# Java: the template and the extra dependencies a solution may add, so `mvn -o` works offline.
COPY --chown=coder:coder stacks/backend/java/templates/default /tmp/warm/java
COPY --chown=coder:coder workspaces/warm/java/pom.xml /tmp/warm/java-extra/pom.xml
# spring-boot:run once (killed by timeout): resolves the run goal's own plugin dependencies for offline use.
RUN cd /tmp/warm/java && mvn -q -B package -DskipTests && (timeout 90 mvn -q -B spring-boot:run || true) \
 && cd /tmp/warm/java-extra && mvn -q -B dependency:go-offline dependency:resolve-plugins \
 && rm -rf /tmp/warm
# The invoices template with one trivial test: Surefire resolves its JUnit Platform provider only when tests run.
COPY --chown=coder:coder stacks/backend/java/templates/invoices /tmp/warm/inv
RUN cd /tmp/warm/inv && printf 'package codeblitz;\nclass WarmTest { @org.junit.jupiter.api.Test void ok() {} }\n' > src/test/java/codeblitz/WarmTest.java \
 && mvn -q -B package && mvn -q -B surefire:test -DdisableXmlReport=true \
 && rm -rf /tmp/warm

# Node (Express): node_modules one level above the project, like the frontend: a reset never touches them.
COPY --chown=coder:coder stacks/backend/node/templates/invoices/package.json /workspace/package.json
RUN cd /workspace && npm install --no-audit --no-fund && rm /workspace/package.json /workspace/package-lock.json

COPY --from=ext /recorder.vsix /tmp/recorder.vsix
# Tests run from OmniSharp's CodeLens ("Run Test"); Coverage Gutters shows the judge's coverage (TestResults/).
# KIDE Test Explorer was tried and dropped: it pulls in its own C# language server (kide.kide-csharp), which
# clashes with OmniSharp (duplicate commands, two servers).
# Python: basedpyright + Ruff (ms-python.python needs Pylance, which is not on Open VSX).
RUN code-server --install-extension /tmp/recorder.vsix \
 && (code-server --install-extension muhammad-sammy.csharp || echo "C# extension unavailable, continuing") \
 && (code-server --install-extension ryanluker.vscode-coverage-gutters || echo "Coverage gutters unavailable, continuing") \
 && (code-server --install-extension detachhead.basedpyright || echo "basedpyright unavailable, continuing") \
 && (code-server --install-extension charliermarsh.ruff || echo "Ruff unavailable, continuing") \
 && (code-server --install-extension golang.go || echo "Go extension unavailable, continuing") \
 && (code-server --install-extension redhat.java || echo "Java extension unavailable, continuing") \
 && (code-server --install-extension esbenp.prettier-vscode || echo "Prettier unavailable, continuing") \
 && mkdir -p /home/coder/.local/share/code-server/User
COPY --chown=coder:coder workspaces/common/settings.json /home/coder/.local/share/code-server/User/settings.json
COPY --chown=coder:coder workspaces/common/keybindings.json /home/coder/.local/share/code-server/User/keybindings.json

# Defaults only: the conductor writes the chosen stack's command to /runtime/control/backend.cmd before each start.
ENV CODEBLITZ_SOURCE=backend \
    CODEBLITZ_WORKDIR=/workspace/backend \
    CODEBLITZ_READY=Api.csproj \
    CODEBLITZ_RUN="dotnet watch run --non-interactive --project Api.csproj" \
    CODEBLITZ_LOG=/runtime/logs/backend.log \
    CODEBLITZ_LOG_TERMINAL="backend" \
    CODEBLITZ_TESTRUN=1
EXPOSE 8080 5000
ENTRYPOINT ["/opt/codeblitz/entrypoint.sh"]
