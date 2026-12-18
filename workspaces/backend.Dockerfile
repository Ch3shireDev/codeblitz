# Backend workspace: code-server + .NET SDK, running `dotnet watch` on the workspace.
FROM node:24-bookworm-slim AS ext
WORKDIR /ext
COPY extension/ .
RUN npx -y @vscode/vsce@3 package --no-dependencies --allow-missing-repository --skip-license -o /recorder.vsix

FROM codercom/code-server:4.151.0
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends libicu76 ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=mcr.microsoft.com/dotnet/sdk:10.0 /usr/share/dotnet /usr/share/dotnet
RUN ln -s /usr/share/dotnet/dotnet /usr/bin/dotnet
# Polling instead of inotify: inotify instances are limited per uid host-wide (default 128) and shared
# with everything the host user runs, so dotnet watch / FileSystemWatcher failed at random.
ENV DOTNET_ROOT=/usr/share/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_WATCH_RESTART_ON_RUDE_EDIT=1 \
    DOTNET_WATCH_SUPPRESS_LAUNCH_BROWSER=1 \
    DOTNET_USE_POLLING_FILE_WATCHER=1 \
    ASPNETCORE_ENVIRONMENT=Development

COPY workspaces/common/ /opt/codeblitz/
RUN mkdir -p /workspace/backend /runtime/logs /runtime/control && chown -R coder:coder /workspace /runtime

USER coder
# Warm the NuGet cache: the template plus packages people commonly reach for in a CRUD.
COPY --chown=coder:coder templates/backend /tmp/warm/Api
RUN cd /tmp/warm/Api \
 && dotnet add package Microsoft.EntityFrameworkCore.InMemory --version '10.*' \
 && dotnet add package Microsoft.EntityFrameworkCore.Sqlite --version '10.*' \
 && dotnet add package Microsoft.EntityFrameworkCore.Design --version '10.*' \
 && dotnet build \
 && rm -rf /tmp/warm
COPY --from=ext /recorder.vsix /tmp/recorder.vsix
RUN code-server --install-extension /tmp/recorder.vsix \
 && (code-server --install-extension muhammad-sammy.csharp || echo "C# extension unavailable, continuing") \
 && mkdir -p /home/coder/.local/share/code-server/User
COPY --chown=coder:coder workspaces/common/settings.json /home/coder/.local/share/code-server/User/settings.json
COPY --chown=coder:coder workspaces/common/keybindings.json /home/coder/.local/share/code-server/User/keybindings.json

ENV CODEBLITZ_SOURCE=backend \
    CODEBLITZ_WORKDIR=/workspace/backend \
    CODEBLITZ_READY=Api.csproj \
    CODEBLITZ_RUN="dotnet watch run --non-interactive --project Api.csproj" \
    CODEBLITZ_LOG=/runtime/logs/backend.log \
    CODEBLITZ_LOG_TERMINAL="dotnet watch"
EXPOSE 8080 5000
ENTRYPOINT ["/opt/codeblitz/entrypoint.sh"]
