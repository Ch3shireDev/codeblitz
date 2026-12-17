#!/usr/bin/env bash
# Keeps a dev server (dotnet watch / ng serve) running for the workspace.
# Restarts it when it exits, or when the conductor writes a new token to /runtime/control/$NAME.restart.
# Usage: supervise.sh NAME WORKDIR READY_FILE COMMAND...
set -u
NAME=$1; WORKDIR=$2; READY=$3; shift 3
CMD="$*"
LOG=/runtime/logs/$NAME.log
CTRL=/runtime/control/$NAME.restart
mkdir -p /runtime/logs /runtime/control
touch "$LOG" "$CTRL"

stamp() { cat "$CTRL" 2>/dev/null; }
PID=""
start() {
  # The token lets the conductor tell this start apart from a server that was still running before a scramble.
  echo "### codeblitz: starting $NAME token=$(stamp | tr -d '[:space:]') ($(date -Is))" >> "$LOG"
  (cd "$WORKDIR" && exec setsid bash -c "$CMD") >> "$LOG" 2>&1 &
  PID=$!
}
stop() {
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -TERM -- "-$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null
    for _ in $(seq 1 30); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
    kill -KILL -- "-$PID" 2>/dev/null || true
  fi
  PID=""
}

last=$(stamp)
while true; do
  if [ ! -e "$WORKDIR/$READY" ]; then sleep 1; continue; fi
  if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then
    [ -n "$PID" ] && { echo "### codeblitz: $NAME exited, restarting in 2s" >> "$LOG"; sleep 2; }
    start
  fi
  sleep 1
  now=$(stamp)
  if [ "$now" != "$last" ]; then
    last=$now
    stop
    : > "$LOG"
    echo "### codeblitz: restart requested" >> "$LOG"
  fi
done
