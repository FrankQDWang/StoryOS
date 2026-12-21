#!/bin/sh
# The live run of #2506: installs the request guard on the database of STORYOS_TEST_POSTGRES_CONTAINER, then starts
# the packaged Server (STORYOS_WORKER=0) and then the script of the run. The script starts one continuous packaged Worker
# after the store read of its first step, and it also drives the Web Client case.
# Usage: run.sh <destination: host_fake | volcengine_agent_plan> <port> <output directory>
# The database comes from STORYOS_TEST_DATABASE_URL and STORYOS_TEST_POSTGRES_CONTAINER (scripts/dev-postgres.sh).
# This script and live.ts read no key and no env file.
set -eu
destination=$1
port=$2
out=$3
root=$STORYOS_LIVE_ROOT
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mkdir -p "$out"
docker exec -i "$STORYOS_TEST_POSTGRES_CONTAINER" psql -X -v ON_ERROR_STOP=1 -q -U postgres \
  -v model_cap="${STORYOS_LIVE_MODEL_CAP:-30}" -v author_cap=6 -v subrun_cap=1 -v exa_cap=4 < "$here/request-guard.sql"
cd "$root"
env -i PATH="$PATH" HOME="$HOME" \
  STORYOS_DATABASE_URL="$STORYOS_TEST_DATABASE_URL" \
  STORYOS_BOOTSTRAP_SESSIONS='{"session-a":"018f0000-0000-7001-8000-000000000001"}' \
  STORYOS_CHALLENGE_SECRET="test-only-challenge-secret-that-is-at-least-thirty-two-bytes" \
  STORYOS_WORKER=0 \
  STORYOS_MODEL_DESTINATION="$destination" \
  STORYOS_SKILLS_DIR="$root/target/release-package/skill-packages" \
  target/release-package/storyos-server --bind "127.0.0.1:$port" --web-root target/release-package/web \
  >"$out/server.log" 2>&1 &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
attempt=0
until grep -q '^STORYOS_SERVER_URL=http://' "$out/server.log"; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 100 ] || ! kill -0 "$server_pid" 2>/dev/null; then
    echo "The Server did not start" >&2
    exit 1
  fi
  sleep 0.2
done
echo "server $server_pid"
node "$here/live.ts" "http://127.0.0.1:$port" "$destination" "$out"
echo "script exit 0"
