#!/bin/sh
# Installs the request guard on the database of STORYOS_TEST_POSTGRES_CONTAINER. Then it starts the packaged Server
# (STORYOS_WORKER=0) and one continuous packaged Worker, and then the probe script for one scenario.
# Usage: run.sh <destination: host_fake | volcengine_agent_plan> <scenario: baseline | a | b> <port> <output directory>
# The database comes from STORYOS_TEST_DATABASE_URL and STORYOS_TEST_POSTGRES_CONTAINER (scripts/dev-postgres.sh).
# The scenario `a` or `b` sets STORYOS_TRIAL_FINISH_FORM of both processes. The scenario `baseline` sets nothing, so the
# processes have the behaviour of `main`. The run sets no embedding destination and no Exa key.
set -eu
destination=$1
scenario=$2
port=$3
out=$4
root=$STORYOS_LIVE_ROOT
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "$scenario" in
  baseline) form=""; model_cap=20; author_cap=4 ;;
  a | b) form=$scenario; model_cap=50; author_cap=12 ;;
  *) echo "unknown scenario $scenario" >&2; exit 2 ;;
esac
mkdir -p "$out"
docker exec -i "$STORYOS_TEST_POSTGRES_CONTAINER" psql -X -v ON_ERROR_STOP=1 -q -U postgres \
  -v model_cap="$model_cap" -v author_cap="$author_cap" < "$here/request-guard.sql"
cd "$root"
env -i PATH="$PATH" HOME="$HOME" \
  STORYOS_DATABASE_URL="$STORYOS_TEST_DATABASE_URL" \
  STORYOS_BOOTSTRAP_SESSIONS='{"session-a":"018f0000-0000-7001-8000-000000000001"}' \
  STORYOS_CHALLENGE_SECRET="test-only-challenge-secret-that-is-at-least-thirty-two-bytes" \
  STORYOS_WORKER=0 \
  STORYOS_MODEL_DESTINATION="$destination" \
  STORYOS_TRIAL_FINISH_FORM="$form" \
  STORYOS_SKILLS_DIR="$root/target/release-package/skill-packages" \
  target/release-package/storyos-server --bind "127.0.0.1:$port" --web-root target/release-package/web \
  >"$out/server.log" 2>&1 &
server_pid=$!
env -i PATH="$PATH" HOME="$HOME" \
  STORYOS_DATABASE_URL="$STORYOS_TEST_DATABASE_URL" \
  STORYOS_MODEL_DESTINATION="$destination" \
  STORYOS_TRIAL_FINISH_FORM="$form" \
  STORYOS_SKILLS_DIR="$root/target/release-package/skill-packages" \
  target/release-package/storyos-worker >"$out/worker.log" 2>&1 &
worker_pid=$!
trap 'kill "$server_pid" "$worker_pid" 2>/dev/null || true' EXIT
attempt=0
until grep -q '^STORYOS_SERVER_URL=http://' "$out/server.log"; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 100 ] || ! kill -0 "$server_pid" 2>/dev/null; then
    echo "The Server did not start" >&2
    exit 1
  fi
  sleep 0.2
done
sleep 2
kill -0 "$worker_pid" || { echo "The Worker did not start" >&2; exit 1; }
echo "server $server_pid worker $worker_pid scenario $scenario"
node "$here/probe.ts" "http://127.0.0.1:$port" "$worker_pid" "$out" "$scenario"
echo "script exit 0"
wait "$worker_pid" 2>/dev/null || true
