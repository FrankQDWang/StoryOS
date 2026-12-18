#!/bin/sh
# Starts the packaged Server and one continuous packaged Worker on the database of the live run again (the guard stays
# installed), and then the Web Client case. Usage: web.sh <destination> <port> <output directory>
set -eu
destination=$1
port=$2
out=$3
root=$STORYOS_LIVE_ROOT
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$root"
env -i PATH="$PATH" HOME="$HOME" \
  STORYOS_DATABASE_URL="$STORYOS_TEST_DATABASE_URL" \
  STORYOS_BOOTSTRAP_SESSIONS='{"session-a":"018f0000-0000-7001-8000-000000000001"}' \
  STORYOS_CHALLENGE_SECRET="test-only-challenge-secret-that-is-at-least-thirty-two-bytes" \
  STORYOS_WORKER=0 \
  STORYOS_MODEL_DESTINATION="$destination" \
  STORYOS_SKILLS_DIR="$root/target/release-package/skill-packages" \
  target/release-package/storyos-server --bind "127.0.0.1:$port" --web-root target/release-package/web \
  >"$out/web-server.log" 2>&1 &
server_pid=$!
env -i PATH="$PATH" HOME="$HOME" \
  STORYOS_DATABASE_URL="$STORYOS_TEST_DATABASE_URL" \
  STORYOS_MODEL_DESTINATION="$destination" \
  STORYOS_SKILLS_DIR="$root/target/release-package/skill-packages" \
  target/release-package/storyos-worker >"$out/web-worker.log" 2>&1 &
worker_pid=$!
trap 'kill "$server_pid" "$worker_pid" 2>/dev/null || true' EXIT
attempt=0
until grep -q '^STORYOS_SERVER_URL=http://' "$out/web-server.log"; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 100 ] || ! kill -0 "$server_pid" 2>/dev/null; then echo "The Server did not start" >&2; exit 1; fi
  sleep 0.2
done
sleep 2
node "$here/web-case.ts" "http://127.0.0.1:$port" "$out"
