#!/usr/bin/env bash
# Checks replay fidelity: the latest (or given) session, replayed to the end, must equal the live workspaces.
# Only meaningful right after a session, before the next scramble.
set -euo pipefail
cd "$(dirname "$0")/.."
SESSION=${1:-$(ls -t data/sessions/*.json | head -1)}
DUMP=$(mktemp -d)
trap 'rm -rf "$DUMP"' EXIT
for side in backend frontend; do
  mkdir -p "$DUMP/$side"
  docker compose exec -T "$side" tar c -C "/workspace/$side" --exclude=bin --exclude=obj --exclude=.angular . | tar x -C "$DUMP/$side"
done
echo "session: $SESSION"
node scripts/verify-replay.ts "$SESSION" "$DUMP"
