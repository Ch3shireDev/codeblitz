#!/usr/bin/env bash
# Starts the dev-server supervisor in the background, then code-server in the foreground.
set -e
mkdir -p /runtime/logs /runtime/control "$CODEBLITZ_WORKDIR"
# Test runner (dotnet test + coverage + Stryker) for tasks with tests: backend image only.
if [ -n "${CODEBLITZ_TESTRUN:-}" ]; then /usr/lib/code-server/lib/node /opt/codeblitz/testrun.mjs >> /runtime/logs/testrun.log 2>&1 & fi
/opt/codeblitz/supervise.sh "$CODEBLITZ_SOURCE" "$CODEBLITZ_WORKDIR" "$CODEBLITZ_READY" "$CODEBLITZ_RUN" &
exec /usr/bin/code-server \
  --bind-addr 0.0.0.0:8080 \
  --auth none \
  --disable-telemetry \
  --disable-update-check \
  --disable-workspace-trust \
  --disable-getting-started-override \
  "$CODEBLITZ_WORKDIR"
