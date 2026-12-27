#!/bin/sh
set -eu

# Parts of make check-full. scripts/check-lanes.py runs each part in a lane after the release package, and make check
# runs the journeys that the changed area selects:
#   scripts/verify-project-scope.sh activation      The storage activation checks.
#   scripts/verify-project-scope.sh provider        The storage activation checks on the image of the hosted provider.
#   scripts/verify-project-scope.sh journeys FILE...  The exact-dist journeys FILE, paths relative to apps/web.
# The two modes of the recovery drill are scripts/verify-recovery-hold.sh.

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repository_root"

# make check-fast runs the Web source guards of scripts/verify-web-source-guards.sh, so this script does not run them.
record_google_chrome_version() {
  if [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
    chrome_executable="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  elif command -v google-chrome-stable >/dev/null 2>&1; then
    chrome_executable=$(command -v google-chrome-stable)
  elif command -v google-chrome >/dev/null 2>&1; then
    chrome_executable=$(command -v google-chrome)
  else
    echo "Google Chrome Stable is required" >&2
    exit 1
  fi
  chrome_version=$("$chrome_executable" --version)
  case "$chrome_version" in
    "Google Chrome "*) ;;
    *)
      echo "The browser is not Google Chrome Stable: $chrome_version" >&2
      exit 1
      ;;
  esac
  printf 'Google Chrome Stable: %s\n' "$chrome_version"
}

. "$repository_root/scripts/lib/exact-dist.sh"

copy_migrations_sql() {
  docker cp "$repository_root/crates/storyos-adapter-postgres/migrations/." \
    "$1:/tmp/storyos-release1-bootstrap" >/dev/null
}

apply_migrations_sql() {
  python3 - "$1" "${2:-}" <<'PY'
import subprocess, sys
from pathlib import Path
container, mode = sys.argv[1], sys.argv[2]
args = ["docker", "exec", container, "psql", "-X", "-v", "ON_ERROR_STOP=1",
        "--single-transaction", "-U", "postgres"]
for source in sorted(Path("crates/storyos-adapter-postgres/migrations").glob("*.sql")):
    name = source.name
    if mode == "fault" and name == "0001_release_1_baseline.sql":
        # The fault follows the first table of the baseline, so it runs inside the bootstrap transaction.
        sql = source.read_text()
        cut = sql.index("\n);\n", sql.index("CREATE TABLE")) + len("\n);\n")
        name = "faulted_baseline.sql"
        subprocess.run(
            ["docker", "exec", "-i", container, "sh", "-c", f"cat > /tmp/storyos-release1-bootstrap/{name}"],
            input=(sql[:cut] + "SELECT 1 / 0;\n" + sql[cut:]).encode(),
            check=True,
        )
    args.extend(["-f", f"/tmp/storyos-release1-bootstrap/{name}"])
raise SystemExit(subprocess.call(
    args,
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL if mode == "fault" else None,
))
PY
}

require_release_package

gate_sessions="{\"session-a\":\"018f0000-0000-7001-8000-000000000001\"}"
gate_secret="test-only-session-secret-that-is-at-least-thirty-two-bytes"
closed_postgres_url="postgres://storyos_runtime:runtime@127.0.0.1:1/postgres"

assert_offline_storage_activation_checks() {
  echo "Checking packaged offline Server and Worker checks access no PostgreSQL"
  STORYOS_DATABASE_URL="$closed_postgres_url" \
  STORYOS_STORAGE_ADMIN_URL="$closed_postgres_url" \
    "$server_bin" --check-web-root "$web_root"
  STORYOS_DATABASE_URL="$closed_postgres_url" \
  STORYOS_STORAGE_ADMIN_URL="$closed_postgres_url" \
    "$worker_bin" --check
}

assert_packaged_server_refuses_bind() {
  name=$1
  runtime_url=$2
  log=$(mktemp "${TMPDIR:-/tmp}/storyos-gate-server.XXXXXX")
  STORYOS_DATABASE_URL="$runtime_url" \
  STORYOS_STORAGE_ADMIN_URL="$canary_admin_url" \
  STORYOS_BOOTSTRAP_SESSIONS="$gate_sessions" \
  STORYOS_CHALLENGE_SECRET="$gate_secret" \
  STORYOS_MODEL_DESTINATION=host_fake \
  STORYOS_WORKER=1 \
    "$server_bin" --bind 127.0.0.1:0 --web-root "$web_root" >"$log" 2>&1 &
  pid=$!
  attempt=0
  while kill -0 "$pid" >/dev/null 2>&1; do
    if grep -q '^STORYOS_SERVER_URL=' "$log"; then
      kill "$pid" >/dev/null 2>&1 || true
      wait "$pid" >/dev/null 2>&1 || true
      cat "$log" >&2
      echo "Packaged Server bound without a matching Active proof: $name" >&2
      rm -f "$log"
      exit 1
    fi
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 40 ]; then
      kill "$pid" >/dev/null 2>&1 || true
      wait "$pid" >/dev/null 2>&1 || true
      cat "$log" >&2
      echo "Packaged Server stayed up without refusing Activation: $name" >&2
      rm -f "$log"
      exit 1
    fi
    sleep 0.05
  done
  wait "$pid" || true
  if grep -q '^STORYOS_SERVER_URL=' "$log"; then
    cat "$log" >&2
    echo "Packaged Server printed a ready URL without a matching Active proof: $name" >&2
    rm -f "$log"
    exit 1
  fi
  rm -f "$log"
}

assert_packaged_server_binds() {
  name=$1
  runtime_url=$2
  log=$(mktemp "${TMPDIR:-/tmp}/storyos-gate-bind.XXXXXX")
  STORYOS_DATABASE_URL="$runtime_url" \
  STORYOS_STORAGE_ADMIN_URL="$canary_admin_url" \
  STORYOS_BOOTSTRAP_SESSIONS="$gate_sessions" \
  STORYOS_CHALLENGE_SECRET="$gate_secret" \
  STORYOS_MODEL_DESTINATION=host_fake \
  STORYOS_WORKER=0 \
    "$server_bin" --bind 127.0.0.1:0 --web-root "$web_root" >"$log" 2>&1 &
  pid=$!
  attempt=0
  while ! grep -q '^STORYOS_SERVER_URL=http://' "$log"; do
    if ! kill -0 "$pid" >/dev/null 2>&1; then
      cat "$log" >&2
      echo "Packaged Server did not bind with an Active proof: $name" >&2
      rm -f "$log"
      exit 1
    fi
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 100 ]; then
      kill "$pid" >/dev/null 2>&1 || true
      wait "$pid" >/dev/null 2>&1 || true
      cat "$log" >&2
      echo "Packaged Server did not become ready with an Active proof: $name" >&2
      rm -f "$log"
      exit 1
    fi
    sleep 0.05
  done
  kill "$pid" >/dev/null 2>&1 || true
  wait "$pid" >/dev/null 2>&1 || true
  rm -f "$log"
}

assert_packaged_worker_refuses_claim() {
  name=$1
  runtime_url=$2
  if STORYOS_DATABASE_URL="$runtime_url" \
     STORYOS_STORAGE_ADMIN_URL="$canary_admin_url" \
     "$worker_bin" --claim-only; then
    echo "Packaged Worker claimed without a matching Active proof: $name" >&2
    exit 1
  fi
}

# The listen command of the packaged Worker (ADR 0112) runs only after the check of the Storage Activation
# proof: with no database, it stops at that check and prints no line. With the Active proof, it prints the line of its
# completed LISTEN to stdout and writes the diagnostic event of that LISTEN to stderr. Both runs have no STORYOS_LOG,
# so they write at info.
assert_packaged_worker_listens() {
  runtime_url=$1
  listen_log=$(mktemp "${TMPDIR:-/tmp}/storyos-listen.XXXXXX")
  if listen_lines=$(env -u STORYOS_LOG STORYOS_DATABASE_URL="$closed_postgres_url" \
      "$worker_bin" --listen 1 2>"$listen_log") ||
    [ -n "$listen_lines" ] || ! grep '"stage":"storage_activation"' "$listen_log" >/dev/null; then
    echo "The listen command of the packaged Worker ran before the Storage Activation check: $listen_lines" >&2
    cat "$listen_log" >&2
    rm -f "$listen_log"
    exit 1
  fi
  # The check waits up to 30 seconds for the first line of the command, and then stops it.
  env -u STORYOS_LOG STORYOS_DATABASE_URL="$runtime_url" "$worker_bin" --listen 600 >"$listen_log.out" 2>"$listen_log" &
  listen_pid=$!
  attempt=0
  while [ ! -s "$listen_log.out" ] && [ "$attempt" -lt 300 ] && kill -0 "$listen_pid" 2>/dev/null; do
    attempt=$((attempt + 1)) && sleep 0.1
  done
  kill "$listen_pid" 2>/dev/null || true
  wait "$listen_pid" 2>/dev/null || true
  listen_lines=$(cat "$listen_log.out")
  rm -f "$listen_log.out"
  if ! printf '%s\n' "$listen_lines" | head -n 1 | grep '^listen_completed at=' >/dev/null ||
    ! grep '"message":"listener connection listens"' "$listen_log" | grep '"channel":"storyos_work"' >/dev/null; then
    echo "The listen command of the packaged Worker gave no completed LISTEN: $listen_lines" >&2
    cat "$listen_log" >&2
    rm -f "$listen_log"
    exit 1
  fi
  rm -f "$listen_log"
}

# The packaged Worker and the in-process Worker of the Server start the listener connection, and a Wake Notification
# starts an idle turn at once (ADR 0112). Without it, the next idle turn comes 30 seconds after the last one.
# The request is the consolidation row of Project A of the controlled fixture. The commit of its due time sends a Wake
# Notification, and the claim of the Worker makes the due time empty. In each round, the check waits until the process
# ran a Worker statement after its LISTEN and then no Worker statement for the quiet time. Then it commits the request
# and requires the claim less than 2 seconds later. The quiet time is 3 seconds in the first round and 6 seconds in the
# second round. A Worker with no wake claims more than 20 seconds later. A Worker that turns each P seconds claims in
# time in the first round only when P is 3 to 5 seconds, but then it is never quiet for 6 seconds. $1 names the
# process, $2 is the container, and the other arguments start it. If a step fails, the cleanup of the script stops the
# process.
assert_packaged_process_wakes() {
  wake_name=$1 && wake_container=$2 && shift 2
  wake_log=$(mktemp "${TMPDIR:-/tmp}/storyos-wake.XXXXXX")
  wake_sql() { docker exec "$wake_container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc "$1"; }
  wake_row="FROM storyos.memory_work_schedules WHERE owner_user_id = '018f0000-0000-7001-8000-000000000001'
    AND project_id = '018f0000-0000-7001-8000-000000000002' AND work_kind = 'consolidation'"
  wake_sql "INSERT INTO storyos.memory_work_schedules (owner_user_id, project_id, work_kind, source_id)
    VALUES ('018f0000-0000-7001-8000-000000000001', '018f0000-0000-7001-8000-000000000002', 'consolidation',
      '018f0000-0000-7001-8000-000000000002') ON CONFLICT DO NOTHING" >/dev/null
  started=$(wake_sql "SELECT clock_timestamp()")
  "$@" >"$wake_log" 2>&1 &
  wake_pid=$!
  sessions="FROM (SELECT *, query IN ('LISTEN storyos_work', 'SELECT pg_notification_queue_usage()') AS listener
    FROM pg_stat_activity WHERE usename = 'storyos_runtime' AND backend_start > '$started') AS session"
  worker="max(query_start) FILTER (WHERE NOT listener)"
  wake_failure=""
  for quiet_seconds in 3 6; do
    quiet="" && attempt=0
    while [ -z "$quiet" ] && [ "$attempt" -lt 200 ]; do
      attempt=$((attempt + 1)) && sleep 0.1
      quiet=$(wake_sql "SELECT $worker $sessions HAVING count(*) FILTER (WHERE listener) = 1
        AND $worker > max(query_start) FILTER (WHERE listener) AND bool_and(state = 'idle')
        AND $worker < clock_timestamp() - interval '$quiet_seconds seconds'")
    done
    if [ -z "$quiet" ]; then
      wake_failure="was never quiet for $quiet_seconds seconds after its LISTEN" && break
    fi
    requested=$(wake_sql "WITH request AS (UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp()
      WHERE due_at IS NULL AND (owner_user_id, project_id, work_kind) = (SELECT owner_user_id, project_id, work_kind
      $wake_row) RETURNING due_at) SELECT due_at FROM request")
    claim=waits
    while [ "$claim" = waits ]; do
      sleep 0.05
      claim=$(wake_sql "SELECT CASE WHEN clock_timestamp() > '$requested'::timestamptz + interval '2 seconds'
        THEN 'late' WHEN due_at IS NULL THEN 'claimed' ELSE 'waits' END $wake_row")
    done
    if [ "$claim" != claimed ]; then
      wake_failure="did not claim the request less than 2 seconds after $quiet_seconds quiet seconds" && break
    fi
  done
  kill "$wake_pid" 2>/dev/null || true
  wait "$wake_pid" 2>/dev/null || true
  wake_pid=""
  if [ -n "$wake_failure" ]; then
    echo "The idle packaged $wake_name $wake_failure" >&2
    cat "$wake_log" >&2
    exit 1
  fi
  rm -f "$wake_log"
  wake_log=""
}

prove_bound_request_path_activation() {
  echo "Checking bound Server request-path Activation refusals"
  log=$(mktemp "${TMPDIR:-/tmp}/storyos-gate-http.XXXXXX")
  STORYOS_DATABASE_URL="$STORYOS_TEST_DATABASE_URL" \
  STORYOS_STORAGE_ADMIN_URL="$canary_admin_url" \
  STORYOS_BOOTSTRAP_SESSIONS="$gate_sessions" \
  STORYOS_CHALLENGE_SECRET="$gate_secret" \
  STORYOS_MODEL_DESTINATION=host_fake \
  STORYOS_WORKER=0 \
    "$server_bin" --bind 127.0.0.1:0 --web-root "$web_root" >"$log" 2>&1 &
  pid=$!
  attempt=0
  while ! grep -q '^STORYOS_SERVER_URL=http://' "$log"; do
    if ! kill -0 "$pid" >/dev/null 2>&1; then
      cat "$log" >&2
      echo "Packaged Server exited before request-path Activation checks" >&2
      rm -f "$log"
      exit 1
    fi
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 100 ]; then
      kill "$pid" >/dev/null 2>&1 || true
      wait "$pid" >/dev/null 2>&1 || true
      cat "$log" >&2
      echo "Packaged Server did not become ready for request-path Activation checks" >&2
      rm -f "$log"
      exit 1
    fi
    sleep 0.05
  done
  base=$(sed -n 's/^STORYOS_SERVER_URL=//p' "$log" | head -n 1)
  headers=$(mktemp "${TMPDIR:-/tmp}/storyos-gate-headers.XXXXXX")
  body=$(mktemp "${TMPDIR:-/tmp}/storyos-gate-body.XXXXXX")
  fetch_project() {
    curl -sS -D "$headers" -o "$body" \
      -H "origin: $base" \
      -H "cookie: storyos_session=session-a" \
      "$base/api/v1/projects/018f0000-0000-7001-8000-000000000002"
  }
  fetch_project
  status=$(awk 'NR==1 { print $2 }' "$headers")
  if [ "$status" != "200" ]; then
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" >/dev/null 2>&1 || true
    echo "Active proof did not admit a Project read: $status" >&2
    cat "$body" >&2
    rm -f "$log" "$headers" "$body"
    exit 1
  fi
  restore_sql=$(docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT format(
       'INSERT INTO storyos.storage_activation_proofs (
          proof_id, phase, catalog_id, catalog_checksum, migration_chain_id,
          migration_chain_digest, database_schema_identity, active_schema_version,
          public_release, route_catalog_id, route_catalog_sha256, activated_at
        ) VALUES (%L, %L, %L, %L, %L, %L, %L, %L, %L, %L, %L, %L)',
       proof_id, phase, catalog_id, catalog_checksum, migration_chain_id,
       migration_chain_digest, database_schema_identity, active_schema_version,
       public_release, route_catalog_id, route_catalog_sha256, activated_at
     ) FROM storyos.storage_activation_proofs WHERE proof_id = 'release-1'")
  original_catalog=$(docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT catalog_id FROM storyos.storage_activation_proofs WHERE proof_id = 'release-1'")
  docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -c \
    "DELETE FROM storyos.storage_activation_proofs WHERE proof_id = 'release-1'" >/dev/null
  fetch_project
  status=$(awk 'NR==1 { print $2 }' "$headers")
  if [ "$status" != "503" ] || ! grep -q '"code":"project_store_unavailable"' "$body"; then
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" >/dev/null 2>&1 || true
    echo "A vanished proof did not use project_store_unavailable: $status" >&2
    cat "$body" >&2
    docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -c "$restore_sql" >/dev/null
    rm -f "$log" "$headers" "$body"
    exit 1
  fi
  docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -c "$restore_sql" >/dev/null
  docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -c \
    "UPDATE storyos.storage_activation_proofs
        SET catalog_id = 'wrong.catalog'
      WHERE proof_id = 'release-1'" >/dev/null
  fetch_project
  status=$(awk 'NR==1 { print $2 }' "$headers")
  docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -c \
    "UPDATE storyos.storage_activation_proofs
        SET catalog_id = '$original_catalog'
      WHERE proof_id = 'release-1'" >/dev/null
  if [ "$status" != "409" ] || ! grep -q '"code":"upgrade_required"' "$body"; then
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" >/dev/null 2>&1 || true
    echo "An identity mismatch did not return upgrade_required: $status" >&2
    cat "$body" >&2
    rm -f "$log" "$headers" "$body"
    exit 1
  fi
  kill "$pid" >/dev/null 2>&1 || true
  wait "$pid" >/dev/null 2>&1 || true
  rm -f "$log" "$headers" "$body"
}

# The activation checks run ignored tests of the library test binary of the workspace build. A cargo test of one
# package would build a second binary, because the features of one package are not the features of the workspace.
find_postgres_test_binary() {
  cargo test --locked --workspace --all-targets --all-features --no-run --message-format=json | python3 -c '
import json, sys
paths = {message["executable"] for message in map(json.loads, sys.stdin)
         if message.get("reason") == "compiler-artifact" and message["target"]["name"] == "storyos_adapter_postgres"
         and message["target"]["kind"] == ["lib"] and message["profile"]["test"] and message.get("executable")}
if len(paths) != 1:
    raise SystemExit(f"The workspace build has not one library test binary of storyos-adapter-postgres: {paths}")
print(paths.pop())'
}

run_postgres_tests() {
  (cd "$repository_root/crates/storyos-adapter-postgres" && "$postgres_test_binary" --ignored --exact "$@")
}

run_activation_checks() {
  postgres_test_binary=$(find_postgres_test_binary)
  echo "Running migrations SQL apply and faulted rollback without Server or Worker"
  start_postgres "$oracle_container"
  copy_migrations_sql "$oracle_container"
  if apply_migrations_sql "$oracle_container" fault; then
    echo "The faulted Release 1 bootstrap unexpectedly committed" >&2
    exit 1
  fi
  rollback_state=$(docker exec "$oracle_container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT (SELECT count(*) FROM pg_roles
              WHERE rolname IN ('storyos_owner', 'storyos_runtime'))::text
            || '/' || COALESCE(to_regnamespace('storyos')::text, 'absent')")
  if [ "$rollback_state" != "0/absent" ]; then
    echo "The faulted Release 1 bootstrap exposed partial state: $rollback_state" >&2
    exit 1
  fi
  apply_migrations_sql "$oracle_container"
  oracle_secret=$(docker exec "$oracle_container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT CASE WHEN rolpassword IS NULL THEN 'absent' ELSE 'present' END
       FROM pg_authid WHERE rolname = 'storyos_runtime'")
  if [ "$oracle_secret" != "absent" ]; then
    echo "The tracked Release 1 bootstrap installed a runtime password" >&2
    exit 1
  fi
  oracle_active=$(docker exec "$oracle_container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT count(*)::text FROM storyos.storage_activation_proofs")
  if [ "$oracle_active" != "0" ]; then
    echo "The SQL apply oracle wrote Activation rows" >&2
    exit 1
  fi
  set_runtime_password "$oracle_container"
  oracle_runtime=$(postgres_runtime_url "$oracle_container")
  echo "Refusing Server bind and Worker claim without an Active proof"
  assert_packaged_server_refuses_bind "sql-apply-without-active" "$oracle_runtime"
  assert_packaged_worker_refuses_claim "sql-apply-without-active" "$oracle_runtime"
  load_controlled_fixture "$oracle_container"
  oracle_admin=$(postgres_admin_url "$oracle_container")
  if STORYOS_STORAGE_ADMIN_URL="$oracle_admin" "$storage_bin"; then
    echo "storyos-storage adopted a non-empty database without a ledger" >&2
    exit 1
  fi
  oracle_title=$(docker exec "$oracle_container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT title FROM storyos.projects
      WHERE project_id = '018f0000-0000-7001-8000-000000000002'")
  if [ "$oracle_title" != "Project A" ]; then
    echo "A refused Preflight changed domain rows: $oracle_title" >&2
    exit 1
  fi
  docker exec "$oracle_container" psql -X -v ON_ERROR_STOP=1 -U postgres -c \
    "INSERT INTO storyos.storage_activation_proofs (
       proof_id, phase, catalog_id, catalog_checksum, migration_chain_id,
       migration_chain_digest, database_schema_identity, active_schema_version,
       public_release, route_catalog_id, route_catalog_sha256, activated_at
     ) VALUES (
       'release-1', 'active', 'wrong.catalog',
       'sha256:0000000000000000000000000000000000000000000000000000000000000000',
       'wrong.chain',
       'sha256:1111111111111111111111111111111111111111111111111111111111111111',
       'wrong.schema', 'wrong.version', 'wrong.release', 'wrong.route',
       'sha256:2222222222222222222222222222222222222222222222222222222222222222',
       clock_timestamp()
     )" >/dev/null
  if STORYOS_STORAGE_ADMIN_URL="$oracle_admin" "$storage_bin"; then
    echo "storyos-storage Activated over a mismatched identity" >&2
    exit 1
  fi
  mismatch_state=$(docker exec "$oracle_container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT catalog_id || '/' || title
       FROM storyos.storage_activation_proofs, storyos.projects
      WHERE proof_id = 'release-1'
        AND project_id = '018f0000-0000-7001-8000-000000000002'")
  if [ "$mismatch_state" != "wrong.catalog/Project A" ]; then
    echo "An identity mismatch changed stored proof or domain rows: $mismatch_state" >&2
    exit 1
  fi
  echo "Refusing Server bind and Worker claim on an identity mismatch"
  assert_packaged_server_refuses_bind "identity-mismatch" "$oracle_runtime"
  assert_packaged_worker_refuses_claim "identity-mismatch" "$oracle_runtime"

  echo "Running packaged storyos-storage against a fresh empty database"
  start_postgres "$activation_container"
  activation_admin=$(postgres_admin_url "$activation_container")
  if STORYOS_DATABASE_URL="$activation_admin" "$storage_bin"; then
    echo "storyos-storage reused STORYOS_DATABASE_URL" >&2
    exit 1
  fi
  STORYOS_DATABASE_URL="postgres://storyos_runtime:wrong@127.0.0.1:1/postgres" \
  STORYOS_STORAGE_ADMIN_URL="$activation_admin" \
    "$storage_bin"
  STORYOS_STORAGE_ADMIN_URL="$activation_admin" \
    "$storage_bin"
  expected_sources=$(find crates/storyos-adapter-postgres/migrations -maxdepth 1 -name '*.sql' | wc -l | tr -d ' ')
  activation_state=$(docker exec "$activation_container" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
    "SELECT proof.phase || '/' ||
            CASE WHEN owner.rolcanlogin THEN 'login' ELSE 'nologin' END || '/' ||
            CASE WHEN runtime.rolpassword IS NULL THEN 'absent' ELSE 'present' END || '/' ||
            (SELECT count(*) FROM storyos.schema_migrations)::text || '/' ||
            (SELECT count(*) FROM storyos.migration_phases)::text || '/' ||
            (SELECT count(*) FROM storyos.migration_phase_checksums)::text
       FROM storyos.storage_activation_proofs AS proof,
            pg_roles AS owner,
            pg_authid AS runtime
      WHERE proof.proof_id = 'release-1'
        AND owner.rolname = 'storyos_owner'
        AND runtime.rolname = 'storyos_runtime'")
  if [ "$activation_state" != "active/nologin/absent/1/4/$expected_sources" ]; then
    echo "storyos-storage did not persist the Active proof: $activation_state" >&2
    exit 1
  fi
  docker exec "$activation_container" psql -X -v ON_ERROR_STOP=1 -U postgres \
    -c "ALTER ROLE storyos_runtime PASSWORD 'runtime'" >/dev/null
  runtime_select=$(docker exec "$activation_container" psql -X -v ON_ERROR_STOP=1 \
    -U storyos_runtime -d postgres -Atc \
    "SELECT phase FROM storyos.storage_activation_proofs WHERE proof_id = 'release-1'")
  if [ "$runtime_select" != "active" ]; then
    echo "storyos_runtime cannot SELECT the activation proof" >&2
    exit 1
  fi
  if docker exec "$activation_container" psql -X -v ON_ERROR_STOP=1 \
    -U storyos_runtime -d postgres -c \
    "INSERT INTO storyos.schema_migrations (
       attempt_id, schema_version, migration_id, checksum, release_identity, runner_revision,
       started_at, status
     ) VALUES (
       2, 'forged', 'forged', 'sha256:3333333333333333333333333333333333333333333333333333333333333333',
       'forged', 'forged', clock_timestamp(), 'applied'
     )" >/dev/null 2>&1; then
    echo "storyos_runtime ran the storage state machine" >&2
    exit 1
  fi
  # The vector extension is optional (ADR 0095): a database that does not offer it
  # activates with the same storage identity and has no vector table. This is the one use of the
  # image without pgvector.
  echo "Running packaged storyos-storage against a fresh database without the vector extension"
  start_postgres "$legacy_activation_container" postgres:17-alpine
  legacy_admin=$(postgres_admin_url "$legacy_activation_container")
  STORYOS_STORAGE_ADMIN_URL="$legacy_admin" "$storage_bin"
  activation_facts() {
    docker exec "$1" psql -X -v ON_ERROR_STOP=1 -U postgres -Atc \
      "SELECT proof.phase || '/' || proof.migration_chain_digest || '/' ||
              proof.database_schema_identity || '/' ||
              COALESCE(to_regclass('storyos.passage_vectors')::text, 'absent') || '/' ||
              COALESCE((SELECT extnamespace::regnamespace::text || ':' || extversion
                          FROM pg_extension WHERE extname = 'vector'), 'none')
         FROM storyos.storage_activation_proofs AS proof
        WHERE proof.proof_id = 'release-1'"
  }
  vector_facts=$(activation_facts "$activation_container")
  legacy_facts=$(activation_facts "$legacy_activation_container")
  case "$vector_facts" in
    */storyos.passage_vectors/extensions:0.8.7) ;;
    *)
      echo "The pgvector database has no vector table: $vector_facts" >&2
      exit 1
      ;;
  esac
  if [ "$legacy_facts" != "${vector_facts%/storyos.passage_vectors/extensions:0.8.7}/absent/none" ]; then
    echo "The database without pgvector did not activate the same identity: $legacy_facts" >&2
    exit 1
  fi
  set_runtime_password "$legacy_activation_container"
  for vector_container in "$activation_container" "$legacy_activation_container"; do
    STORYOS_TEST_DATABASE_URL=$(postgres_runtime_url "$vector_container") \
    STORYOS_TEST_ADMIN_DATABASE_URL=$(postgres_admin_url "$vector_container") \
      run_postgres_tests \
        passage_vectors::tests::the_vector_store_is_available_exactly_when_the_database_offers_the_extension
  done
  # The ranked passages need no vector store: on the database without pgvector the result is the
  # exact-term list, and no request declares the hybrid search. The mark of the Worker path gives
  # no passage index work.
  load_controlled_fixture "$legacy_activation_container"
  STORYOS_TEST_DATABASE_URL=$(postgres_runtime_url "$legacy_activation_container") \
  STORYOS_TEST_ADMIN_DATABASE_URL=$(postgres_admin_url "$legacy_activation_container") \
    run_postgres_tests \
      passage_ranking::tests::the_result_with_no_vector_store_is_the_exact_term_list \
      passage_vectors::tests::the_passage_index_work_follows_the_vector_store_of_the_database \
      agent_run_hybrid_search::tests::the_tool_follows_the_vector_store_of_the_database
  docker rm -fv "$legacy_activation_container" >/dev/null
  activation_runtime=$(postgres_runtime_url "$activation_container")
  assert_offline_storage_activation_checks
  echo "Binding packaged Server and Worker only from the Active proof"
  assert_packaged_server_binds "active-proof" "$activation_runtime"
  STORYOS_DATABASE_URL="$activation_runtime" \
  STORYOS_STORAGE_ADMIN_URL="$canary_admin_url" \
    "$worker_bin" --claim-only
  echo "Running the listen command of the packaged Worker for 1 second"
  assert_packaged_worker_listens "$activation_runtime"
  echo "Waking the idle packaged Worker and the in-process Worker of the Server with a Wake Notification"
  load_controlled_fixture "$activation_container"
  assert_packaged_process_wakes Worker "$activation_container" env STORYOS_DATABASE_URL="$activation_runtime" "$worker_bin"
  assert_packaged_process_wakes Server "$activation_container" env STORYOS_DATABASE_URL="$activation_runtime" \
    STORYOS_STORAGE_ADMIN_URL="$canary_admin_url" STORYOS_BOOTSTRAP_SESSIONS="$gate_sessions" \
    STORYOS_CHALLENGE_SECRET="$gate_secret" STORYOS_MODEL_DESTINATION=host_fake STORYOS_WORKER=1 \
    "$server_bin" --bind 127.0.0.1:0 --web-root "$web_root"

  prepare_server_database "$container"
  prove_bound_request_path_activation
}

# The privileges of the StoryOS objects: one line for each grant on the schema storyos and on each relation, column,
# function, and type in it, with the default grants of PostgreSQL when the object has no ACL, and one line for each
# membership in a storyos_* role or of a storyos_* role, with its options.
storyos_privileges() {
  docker exec -i "$1" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -At <<'SQL'
WITH object_acl AS (
  SELECT 'schema storyos' AS object, nspowner AS owner, COALESCE(nspacl, acldefault('n'::"char", nspowner)) AS acl
    FROM pg_namespace WHERE nspname = 'storyos'
  UNION ALL
  SELECT 'relation ' || oid::regclass::text, relowner,
         COALESCE(relacl, acldefault((CASE WHEN relkind = 'S' THEN 's' ELSE 'r' END)::"char", relowner))
    FROM pg_class WHERE relnamespace = 'storyos'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  UNION ALL
  SELECT 'column ' || attribute.attrelid::regclass::text || '.' || quote_ident(attribute.attname), relation.relowner,
         attribute.attacl
    FROM pg_attribute AS attribute JOIN pg_class AS relation ON relation.oid = attribute.attrelid
   WHERE relation.relnamespace = 'storyos'::regnamespace AND attribute.attacl IS NOT NULL
  UNION ALL
  SELECT 'function ' || oid::regprocedure::text, proowner, COALESCE(proacl, acldefault('f'::"char", proowner))
    FROM pg_proc WHERE pronamespace = 'storyos'::regnamespace
  UNION ALL
  SELECT 'type ' || oid::regtype::text, typowner, COALESCE(typacl, acldefault('T'::"char", typowner))
    FROM pg_type WHERE typnamespace = 'storyos'::regnamespace
)
SELECT object || ' owner=' || pg_get_userbyid(owner) || ' grantee='
       || CASE WHEN grant_row.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(grant_row.grantee) END
       || ' ' || grant_row.privilege_type || CASE WHEN grant_row.is_grantable THEN ' grantable' ELSE '' END
  FROM object_acl, LATERAL aclexplode(acl) AS grant_row
UNION
SELECT 'membership ' || pg_get_userbyid(roleid) || ' member=' || pg_get_userbyid(member)
       || CASE WHEN admin_option THEN ' admin' ELSE '' END || CASE WHEN inherit_option THEN ' inherit' ELSE '' END
       || CASE WHEN set_option THEN ' set' ELSE '' END
  FROM pg_auth_members
 WHERE pg_get_userbyid(roleid) LIKE 'storyos\_%' OR pg_get_userbyid(member) LIKE 'storyos\_%'
ORDER BY 1;
SQL
}

# The effective access to the StoryOS objects. The query examines each role that is not predefined (an OID from
# 16384), not a superuser, not a storyos_* role, and not the admin login. It also examines each role that such a
# role can become with SET ROLE. Each line gives the role, the role that it becomes ("as"), and one privilege on the
# schema storyos, a relation, a sequence, or a function of it. A function is callable only with USAGE on the schema,
# and the line says if the function runs with the rights of its owner (definer). The mark read_all_data shows the
# rights of the predefined role pg_read_all_data.
storyos_effective_access() {
  docker exec -i "$1" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -At <<'SQL'
WITH other_role AS (
  SELECT oid, rolname FROM pg_roles
   WHERE oid >= 16384 AND NOT rolsuper AND rolname NOT LIKE 'storyos\_%' AND rolname <> current_user
), assumed AS (
  SELECT other_role.rolname, target.oid AS target, target.rolname AS target_name,
         pg_has_role(target.oid, 'pg_read_all_data', 'USAGE') AS read_all_data
    FROM other_role JOIN pg_roles AS target ON pg_has_role(other_role.oid, target.oid, 'SET')
), access AS (
  SELECT assumed.*, 'schema ' || kind.privilege AS privilege
    FROM assumed, (VALUES ('USAGE'), ('CREATE')) AS kind (privilege)
   WHERE has_schema_privilege(assumed.target, 'storyos', kind.privilege)
  UNION
  SELECT assumed.*, 'relation ' || kind.privilege
    FROM assumed, pg_class AS relation,
         (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'),
                 ('MAINTAIN')) AS kind (privilege)
   WHERE relation.relnamespace = 'storyos'::regnamespace AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND has_table_privilege(assumed.target, relation.oid, kind.privilege)
  UNION
  SELECT assumed.*, 'sequence ' || kind.privilege
    FROM assumed, pg_class AS sequence, (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) AS kind (privilege)
   WHERE sequence.relnamespace = 'storyos'::regnamespace AND sequence.relkind = 'S'
     AND has_sequence_privilege(assumed.target, sequence.oid, kind.privilege)
  UNION
  SELECT assumed.*, 'function EXECUTE ' || CASE WHEN function.prosecdef THEN 'definer' ELSE 'invoker' END
    FROM assumed, pg_proc AS function
   WHERE function.pronamespace = 'storyos'::regnamespace
     AND has_schema_privilege(assumed.target, 'storyos', 'USAGE')
     AND has_function_privilege(assumed.target, function.oid, 'EXECUTE')
)
SELECT rolname || CASE WHEN target_name <> rolname THEN ' as ' || target_name ELSE '' END || ' ' || privilege
       || CASE WHEN read_all_data THEN ' read_all_data' ELSE '' END
  FROM access ORDER BY 1;
SQL
}

# Prints each line of the effective access $1 that is more than the read of pg_read_all_data (#1851, "Coordinator
# decisions"): USAGE on the schema, SELECT on a relation or a sequence, and a call of a function that runs with the
# rights of the caller. An empty access has no line.
access_beyond_read() {
  printf '%s\n' "$1" | grep -Ev \
    '^$|^[a-z_]+( as [a-z_]+)? (schema USAGE|relation SELECT|sequence SELECT|function EXECUTE invoker) read_all_data$' \
    || true
}

provider_psql() {
  docker exec -i "$provider_container" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -At "$@"
}

# The superuser of the provider image makes the relations of the provider and of an application role.
provider_superuser_psql() {
  docker exec -i "$provider_container" psql -X -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -At "$@"
}

# Runs storyos-storage with the admin login of the provider container. It sets storage_output and storage_status.
run_provider_storage() {
  if storage_output=$(STORYOS_STORAGE_ADMIN_URL=$(postgres_admin_url "$provider_container") "$storage_bin" 2>&1); then
    storage_status=0
  else
    storage_status=$?
  fi
}

# The Release 1 Storage Activation on a database of the hosted provider (ADR 0104). The admin login
# postgres of the provider image is not a superuser.
run_provider_activation_checks() {
  start_postgres "$provider_container" "$storyos_provider_postgres_image"
  if [ "$(provider_psql -c "SELECT rolsuper::text FROM pg_roles WHERE rolname = current_user")" != false ]; then
    echo "The admin login of the provider image is a superuser" >&2
    exit 1
  fi
  # The image differs from a new hosted project: there, storage and realtime have relations of the provider, the
  # admin login owns the views of pg_stat_statements, and each statement of the admin login ends after 120 s.
  provider_superuser_psql -c "CREATE TABLE storage.provider_objects (id integer);
    ALTER TABLE storage.provider_objects OWNER TO supabase_storage_admin;
    CREATE ROLE supabase_realtime_admin NOLOGIN;
    CREATE TABLE realtime.provider_messages (id bigserial, at date NOT NULL) PARTITION BY RANGE (at);
    CREATE TABLE realtime.provider_messages_now PARTITION OF realtime.provider_messages DEFAULT;
    ALTER TABLE realtime.provider_messages OWNER TO supabase_realtime_admin;
    ALTER TABLE realtime.provider_messages_now OWNER TO supabase_realtime_admin;
    ALTER VIEW extensions.pg_stat_statements OWNER TO postgres;
    ALTER VIEW extensions.pg_stat_statements_info OWNER TO postgres;
    ALTER ROLE postgres SET statement_timeout = '120s'" >/dev/null
  echo "Refusing a relation of the admin login or of an application role, also in a provider schema"
  provider_superuser_psql -c "CREATE ROLE application_owner NOLOGIN" >/dev/null
  for relation_owner in public.t:postgres extensions.t:postgres storage.t:application_owner; do
    relation=${relation_owner%%:*}
    provider_superuser_psql -c "CREATE TABLE $relation (id integer);
      ALTER TABLE $relation OWNER TO ${relation_owner#*:}" >/dev/null
    run_provider_storage
    if [ "$storage_status" -eq 0 ] || [ "$storage_output" != "STORYOS_STORAGE_ACTIVATION=Refused
STORYOS_STORAGE_ACTIVATION_REASON=non_empty_without_ledger" ]; then
      echo "storyos-storage did not refuse the relation $relation_owner: $storage_status $storage_output" >&2
      exit 1
    fi
    installed=$(provider_psql -c "SELECT COALESCE(to_regnamespace('storyos')::text, 'absent') || '/' ||
      (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'storyos\_%')::text")
    if [ "$installed" != "absent/0" ]; then
      echo "A refused activation installed StoryOS state: $installed" >&2
      exit 1
    fi
    provider_superuser_psql -c "DROP TABLE $relation" >/dev/null
  done
  provider_superuser_psql -c "DROP ROLE application_owner" >/dev/null
  echo "Activating the provider database with its admin login"
  for run in first second; do
    run_provider_storage
    if [ "$storage_status" -ne 0 ] || [ "$storage_output" != "STORYOS_STORAGE_ACTIVATION=Active" ]; then
      echo "The $run activation of the provider database failed: $storage_status $storage_output" >&2
      exit 1
    fi
  done
  # The admin login made the vector extension and the vector table, and it can change the login of the runtime
  # role, as the SECURITY DEFINER function of the baseline does in a recovery.
  vector_state=$(provider_psql -c "SELECT COALESCE(to_regclass('storyos.passage_vectors')::text, 'absent') || '/' ||
    (SELECT extnamespace::regnamespace::text FROM pg_extension WHERE extname = 'vector')")
  if [ "$vector_state" != "storyos.passage_vectors/extensions" ]; then
    echo "The provider activation has no vector table in the schema extensions: $vector_state" >&2
    exit 1
  fi
  provider_psql -c "BEGIN; ALTER ROLE storyos_runtime NOLOGIN; ALTER ROLE storyos_runtime LOGIN; ROLLBACK" >/dev/null
  echo "Comparing the privileges of the StoryOS objects with a local activation"
  start_postgres "$activation_container"
  STORYOS_STORAGE_ADMIN_URL=$(postgres_admin_url "$activation_container") "$storage_bin" >/dev/null
  # PostgreSQL gives a creator of a role that is not a superuser the admin option on that role, and no rights of it.
  creator_admin='^membership storyos_(owner|runtime|backup|restore) member=postgres admin$'
  provider_privileges=$(storyos_privileges "$provider_container")
  if [ "$(printf '%s\n' "$provider_privileges" | grep -Ec "$creator_admin")" != 4 ]; then
    echo "The admin login of the provider database is not the creator of the four StoryOS roles" >&2
    exit 1
  fi
  provider_privileges=$(printf '%s\n' "$provider_privileges" | grep -Ev "$creator_admin")
  if ! printf '%s\n' "$provider_privileges" | grep -x 'membership storyos_owner member=postgres inherit set' >/dev/null; then
    echo "The privileges of the provider database have no membership of the admin login in storyos_owner" >&2
    exit 1
  fi
  if [ "$provider_privileges" != "$(storyos_privileges "$activation_container")" ]; then
    echo "The privileges of the StoryOS objects on the provider database are not those of a local database" >&2
    exit 1
  fi
  # Each grantee is the owner of the object or a storyos_* role. PUBLIC has only the defaults of PostgreSQL for a
  # function and a type, and no right on the schema storyos, so it cannot use them.
  if printf '%s\n' "$provider_privileges" | grep -Ev \
    '^(schema|relation|column|function|type) .* owner=([a-z_]+) grantee=(\2|storyos_[a-z]+) |^function .* grantee=PUBLIC EXECUTE$|^type .* grantee=PUBLIC USAGE$|^membership storyos_owner member=postgres inherit set$'; then
    echo "A role that is not a StoryOS role or the owner has a privilege on a StoryOS object" >&2
    exit 1
  fi
  # The provider gives pg_read_all_data to some of its roles, which then read each table with no grant of the
  # schema (an exception of #1851). First the check proves that it finds more access: a write through SET ROLE,
  # and the call of a function. An empty access gives no line.
  if [ -n "$(access_beyond_read "")" ]; then
    echo "The access check finds a violation in an empty access" >&2
    exit 1
  fi
  provider_superuser_psql -c "CREATE ROLE access_probe LOGIN;
    GRANT pg_write_all_data TO access_probe WITH INHERIT FALSE, SET TRUE;
    GRANT pg_read_all_data TO access_probe" >/dev/null
  probe_access=$(storyos_effective_access "$provider_container" | grep '^access_probe ' || true)
  provider_superuser_psql -c "DROP ROLE access_probe" >/dev/null
  case "$(access_beyond_read "$probe_access")" in
    *"access_probe as pg_write_all_data relation INSERT"*) ;;
    *)
      echo "The access check does not find a write through SET ROLE: $probe_access" >&2
      exit 1
      ;;
  esac
  if ! printf '%s\n' "$probe_access" | grep -x 'access_probe function EXECUTE invoker read_all_data' >/dev/null; then
    echo "The access check does not find the call of a function: $probe_access" >&2
    exit 1
  fi
  effective_access=$(storyos_effective_access "$provider_container")
  printf 'Roles of the provider with access to StoryOS objects:\n%s\n' "$effective_access"
  beyond_read=$(access_beyond_read "$effective_access")
  if [ -n "$beyond_read" ]; then
    printf '%s\n' "$beyond_read" >&2
    echo "A role of the provider has access to a StoryOS object that is not the read of pg_read_all_data" >&2
    exit 1
  fi
  provider_psql -c "ALTER ROLE storyos_runtime PASSWORD 'runtime'" >/dev/null
  provider_psql < "$repository_root/crates/storyos-adapter-postgres/tests/fixture.sql" >/dev/null
  provider_runtime=$(postgres_runtime_url "$provider_container")
  echo "Binding the packaged Server and the Worker on the provider database"
  assert_packaged_server_binds "provider" "$provider_runtime"
  STORYOS_DATABASE_URL="$provider_runtime" \
  STORYOS_STORAGE_ADMIN_URL="$canary_admin_url" \
    "$worker_bin" --claim-only
  (
    container=$provider_container
    STORYOS_TEST_DATABASE_URL=$provider_runtime
    prove_bound_request_path_activation
  )
  echo "Running the Project Isolation tests and the vector store test on the provider database"
  STORYOS_TEST_DATABASE_URL="$provider_runtime" \
  STORYOS_TEST_ADMIN_DATABASE_URL=$(postgres_admin_url "$provider_container") \
    cargo test --locked --workspace --all-features --test project_scope -- --ignored --nocapture
  postgres_test_binary=$(find_postgres_test_binary)
  STORYOS_TEST_DATABASE_URL="$provider_runtime" \
  STORYOS_TEST_ADMIN_DATABASE_URL=$(postgres_admin_url "$provider_container") \
    run_postgres_tests passage_vectors::tests::the_vector_store_is_available_exactly_when_the_database_offers_the_extension
  run_provider_upgrade_checks
}

# Each row of the proof and of the ledger of the provider database, as one text. The order of the rows is the order
# of their texts, because the ledger before #1852 has no attempt column in schema_migrations.
provider_ledger_state() {
  provider_psql -c "SELECT jsonb_build_array(
      (SELECT jsonb_agg(row_to_json(proof)) FROM storyos.storage_activation_proofs AS proof),
      (SELECT jsonb_agg(row_to_json(attempt) ORDER BY row_to_json(attempt)::text) FROM storyos.schema_migrations AS attempt),
      (SELECT jsonb_agg(row_to_json(phase) ORDER BY row_to_json(phase)::text) FROM storyos.migration_phases AS phase),
      (SELECT jsonb_agg(row_to_json(file) ORDER BY row_to_json(file)::text) FROM storyos.migration_phase_checksums AS file)
    )::text"
}

# The integration tip before the ledger of each attempt (#1852). The hosted trial database has its identity.
earlier_ledger_commit=8901e320a31e6ba131d11e796cef27790ed36981

# Prints the SQL of the activation of a new database by the package of $earlier_ledger_commit: its migration files
# in one transaction, and the ledger and the proof that its persist_activation writes.
earlier_ledger_activation_sql() {
  python3 - "$earlier_ledger_commit" <<'PY'
import hashlib, json, subprocess, sys
commit = sys.argv[1]
def show(path):
    return subprocess.run(["git", "show", f"{commit}:{path}"], check=True, capture_output=True, text=True).stdout
def lf_sha256(text):
    return "sha256:" + hashlib.sha256(text.replace("\r\n", "\n").replace("\r", "\n").encode()).hexdigest()
def literal(text):
    return "'" + text.replace("'", "''") + "'"
directory = "crates/storyos-adapter-postgres/migrations"
names = sorted(name for name in subprocess.run(["git", "ls-tree", "--name-only", f"{commit}:{directory}"],
               check=True, capture_output=True, text=True).stdout.split() if name.endswith(".sql"))
files = [(f"{directory}/{name}", show(f"{directory}/{name}")) for name in names]
digest = lf_sha256("".join(f"{path}\n{lf_sha256(sql)}\n" for path, sql in files))
route_catalog = show("generated/route-catalog/versioned-protocol-release-1-route-catalog.json")
phases = [("preflight", "control_read", "new_install_active_catalog_and_empty_migration_chain_verified"),
          ("initial_schema_bootstrap", "transactional_ddl",
           "release1_schema_catalog_roles_rls_and_constraints_created_atomically"),
          ("validate_transaction", "transactional_validation",
           "constraints_indexes_digests_roles_and_catalog_bindings_valid"),
          ("activate", "controlled_cutover", "one_exact_release_identity_active_and_traffic_fenced_until_proof")]
print("BEGIN;")
for _path, sql in files:
    print(sql)
print("RESET ROLE;\nSET LOCAL ROLE storyos_owner;")
print("INSERT INTO storyos.schema_migrations (schema_version, migration_id, checksum, release_identity, "
      "runner_revision, started_at, finished_at, status) VALUES ('storyos.persistence.release-1.v3', "
      f"'storyos.persistence.bootstrap.release-1.v3', {literal(digest)}, 'storyos.public.release.1', "
      "'storyos-storage', clock_timestamp(), clock_timestamp(), 'applied');")
for phase_id, phase_class, postcondition in phases:
    print("INSERT INTO storyos.migration_phases (attempt_id, phase_id, class, postcondition, disposition, recorded_at) "
          f"VALUES (1, {literal(phase_id)}, {literal(phase_class)}, {literal(postcondition)}, 'passed', clock_timestamp());")
for path, sql in files:
    print("INSERT INTO storyos.migration_phase_checksums (attempt_id, source_path, checksum) "
          f"VALUES (1, {literal(path)}, {literal(lf_sha256(sql))});")
print("INSERT INTO storyos.storage_activation_proofs (proof_id, phase, catalog_id, catalog_checksum, "
      "migration_chain_id, migration_chain_digest, database_schema_identity, active_schema_version, public_release, "
      "route_catalog_id, route_catalog_sha256, activated_at) VALUES ('release-1', 'active', "
      f"'storyos.persistence.release-1', {literal(digest)}, 'storyos.persistence.bootstrap.release-1.v3', "
      f"{literal(digest)}, {literal(digest)}, 'storyos.persistence.release-1.v3', 'storyos.public.release.1', "
      f"{literal(json.loads(route_catalog)['catalog_id'])}, {literal(lf_sha256(route_catalog))}, clock_timestamp());")
print("COMMIT;")
PY
}

# The upgrade edge on new provider databases (ADR 0104). First the package refuses a database that the
# package of $earlier_ledger_commit activated, because the checksum of a recorded file changed, and it changes
# nothing. Then the test activates the package without its last file, writes a Project with a Chapter, and takes
# the edge to the package and then to another route catalog. The package of this build takes the edge back to its
# identity and then accepts its identity.
run_provider_upgrade_checks() {
  docker rm -fv "$provider_container" >/dev/null
  # The helpers of the provider database use $provider_container.
  provider_container=$provider_upgrade_container
  echo "Refusing a provider database of the ledger before #1852"
  start_postgres "$provider_container" "$storyos_provider_postgres_image"
  earlier_ledger_activation_sql | provider_psql >/dev/null
  if [ "$(provider_psql -c "SELECT catalog_id FROM storyos.storage_activation_proofs")" != storyos.persistence.release-1 ]; then
    echo "The database of the ledger before #1852 has not the catalog of the package" >&2
    exit 1
  fi
  earlier_state=$(provider_ledger_state)
  run_provider_storage
  if [ "$storage_status" -eq 0 ] || [ "$storage_output" != "STORYOS_STORAGE_ACTIVATION=Refused
STORYOS_STORAGE_ACTIVATION_REASON=identity_mismatch" ]; then
    echo "The package did not refuse the database of the ledger before #1852: $storage_status $storage_output" >&2
    exit 1
  fi
  if [ "$(provider_ledger_state)" != "$earlier_state" ]; then
    echo "The refusal of the database of the ledger before #1852 changed the proof or the ledger" >&2
    exit 1
  fi
  docker rm -fv "$provider_container" >/dev/null
  start_postgres "$provider_container" "$storyos_provider_postgres_image"
  echo "Taking the edge of 0011 on a provider database"
  STORYOS_TEST_UPGRADE_ADMIN_URL=$(postgres_admin_url "$provider_container") \
    run_postgres_tests storage_activation::upgrade_tests::the_edge_of_0011_discards_the_sources_of_settled_exports
  docker rm -fv "$provider_container" >/dev/null
  start_postgres "$provider_container" "$storyos_provider_postgres_image"
  echo "Taking the upgrade edge on a provider database"
  STORYOS_TEST_UPGRADE_ADMIN_URL=$(postgres_admin_url "$provider_container") \
    run_postgres_tests storage_activation::upgrade_tests::an_active_database_of_an_earlier_package_takes_the_upgrade_edge
  source_count=$(find crates/storyos-adapter-postgres/migrations -maxdepth 1 -name '*.sql' | wc -l | tr -d ' ')
  run_provider_storage
  if [ "$storage_status" -ne 0 ] || [ "$storage_output" != "STORYOS_STORAGE_ACTIVATION=Active
STORYOS_STORAGE_UPGRADE=from $source_count files to $source_count files" ]; then
    echo "The package did not take the upgrade edge from another route catalog: $storage_status $storage_output" >&2
    exit 1
  fi
  run_provider_storage
  if [ "$storage_status" -ne 0 ] || [ "$storage_output" != "STORYOS_STORAGE_ACTIVATION=Active" ]; then
    echo "The package did not accept its identity after the upgrade: $storage_status $storage_output" >&2
    exit 1
  fi
  upgrade_state=$(provider_psql -c "SELECT (SELECT count(*) FROM storyos.schema_migrations)::text || '/' ||
      (SELECT string_agg(title, ',') FROM storyos.projects) || '/' ||
      COALESCE(to_regclass('storyos.passage_vectors')::text, 'absent')")
  if [ "$upgrade_state" != "4/Empty Novel,Empty Novel/storyos.passage_vectors" ]; then
    echo "The upgraded provider database has not the attempts, the two Projects, or the vector table: $upgrade_state" >&2
    exit 1
  fi
  if [ "$(docker exec "$provider_container" psql -X -v ON_ERROR_STOP=1 -At \
    "postgresql://storyos_runtime:runtime@127.0.0.1:5432/postgres" -c "SELECT current_user")" != storyos_runtime ]; then
    echo "The password of the runtime role does not work after the upgrade" >&2
    exit 1
  fi
}

# Runs the exact-dist journeys $1... with the order of the arguments, each file one time. The Stage 2
# AI-independent journeys run first, with a Server without a model destination. Vitest writes its report of each
# run to $STORYOS_JOURNEY_REPORT-<run>.json, which scripts/check-lanes.py reads.
run_journeys() {
  record_google_chrome_version
  report=${STORYOS_JOURNEY_REPORT:-$repository_root/target/check/journeys-$$}
  rm -f "$report"-*.json
  ai_disabled_files=""
  model_files=""
  for journey in "$@"; do
    if exact_dist_ai_disabled_journey "$journey"; then
      ai_disabled_files="$ai_disabled_files $journey"
    else
      model_files="$model_files $journey"
    fi
  done
  prepare_server_database "$container"
  reset_exact_dist_fixture "$container"
  journey_run=0
  journey_failed=0
  if [ -n "$ai_disabled_files" ]; then
    start_ai_disabled_exact_dist_server
    # shellcheck disable=SC2086
    run_journey_files "$STORYOS_AI_DISABLED_SERVER" $ai_disabled_files || journey_failed=1
  fi
  if [ -n "$model_files" ]; then
    start_exact_dist_server
    # shellcheck disable=SC2086
    run_journey_files "$STORYOS_DEV_SERVER" $model_files || journey_failed=1
  fi
  stop_exact_dist_server
  # A failed journey does not stop the second group, so each file has a result.
  return "$journey_failed"
}

run_journey_files() {
  journey_server=$1
  shift
  journey_run=$((journey_run + 1))
  STORYOS_DEV_SERVER="$journey_server" STORYOS_VITEST_FILE_ORDER=$(printf '%s:' "$@") \
    sh "$repository_root/scripts/browser-vitest.sh" --project browser-exact-dist "$@" --passWithNoTests=false \
      --allowOnly=false --reporter=default --reporter=json --outputFile="$report-$journey_run.json"
}

container="storyos-issue105-$$"
oracle_container="storyos-storage-oracle-$$"
activation_container="storyos-storage-activation-$$"
legacy_activation_container="storyos-storage-activation-legacy-$$"
provider_container="storyos-storage-provider-$$"
provider_upgrade_container="storyos-storage-provider-upgrade-$$"
wake_pid="" && wake_log=""
export CARGO_NET_OFFLINE=true
cleanup() {
  stop_exact_dist_server
  [ -z "$wake_pid" ] || kill "$wake_pid" 2>/dev/null || true
  [ -z "$wake_log" ] || rm -f "$wake_log"
  docker rm -fv "$container" "$oracle_container" "$activation_container" \
    "$legacy_activation_container" "$provider_container" "$provider_upgrade_container" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cleanup

case "${1:-}" in
  activation)
    run_activation_checks
    ;;
  provider)
    run_provider_activation_checks
    ;;
  journeys)
    shift
    if [ "$#" -eq 0 ]; then
      echo "usage: scripts/verify-project-scope.sh journeys FILE..." >&2
      exit 2
    fi
    run_journeys "$@"
    ;;
  *)
    echo "usage: scripts/verify-project-scope.sh activation | provider | journeys FILE..." >&2
    exit 2
    ;;
esac
