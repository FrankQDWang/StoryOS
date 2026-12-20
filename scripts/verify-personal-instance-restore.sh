#!/bin/sh
# The restore drill of the personal instance (issue 1855, ADR 0104), a lane of make check-full.
#
# It activates a new database with storyos-storage of target/release-package, writes one Project with one Chapter
# through the packaged Server, runs deploy/personal-instance/backup.sh, runs restore.sh into a second new
# database of the provider image (its admin login is not a superuser) with the restore step of
# scripts/lib/personal-instance-restore.sh, reads the counts of that step, starts the packaged Server on it with no
# run of storyos-storage, and checks the restored text, the next save, and its export. The two scripts run in a container of the
# PostgreSQL image, which has psql and pg_dump of PostgreSQL 17.
set -eu
repository_root=$(cd "$(dirname "$0")/.." && pwd)
. "$repository_root/scripts/lib/controlled-postgres.sh"
. "$repository_root/scripts/lib/personal-instance-restore.sh"
package=$repository_root/target/release-package
[ -x "$package/storyos-server" ] || { echo "make release-package must run first" >&2; exit 1; }
drill=storyos-personal-restore-$$
work=$(mktemp -d "${TMPDIR:-/tmp}/storyos-personal-restore.XXXXXX")
server_pid=
cleanup() {
  [ -z "$server_pid" ] || kill "$server_pid" 2>/dev/null || true
  docker rm -fv "$drill-a" "$drill-b" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

user_id=018f0000-0000-7001-8000-0000000f0101
text="The text of the restore drill — 恢复演练的正文。"
prepare_restore_work "$work"
runtime_password=$restore_runtime_password
mkdir "$work/backups"

# Runs one script of deploy/personal-instance in the network of the database container $1.
run_script() {
  container=$1
  shift
  docker run --rm --network "container:$container" \
    ${STORYOS_CHECK_RUN:+--label "storyos.check-run=$STORYOS_CHECK_RUN"} \
    --volume "$work/deploy:/deploy:ro" --volume "$work/etc:/etc/storyos-test:ro" --volume "$work/backups:/backups" \
    --env STORYOS_ETC=/etc/storyos-test --env STORYOS_BACKUP_DIR=/backups "$storyos_postgres_image" "$@"
}

start_server() {
  log=$work/server-$1.log
  : > "$log"
  published=$(docker port "$1" 5432/tcp)
  runtime_url="postgres://storyos_runtime:$runtime_password@127.0.0.1:${published##*:}/postgres"
  STORYOS_DATABASE_URL="$runtime_url" \
  STORYOS_BOOTSTRAP_SESSIONS="{\"drill-session\":\"$user_id\"}" \
  STORYOS_CHALLENGE_SECRET=$(openssl rand -hex 32) STORYOS_WORKER=0 \
    "$package/storyos-server" --bind 127.0.0.1:0 --web-root "$package/web" > "$log" 2>&1 &
  server_pid=$!
  attempt=0
  until grep -q '^STORYOS_SERVER_URL=http://' "$log"; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 200 ] || ! kill -0 "$server_pid" 2>/dev/null; then
      cat "$log" >&2
      echo "The packaged Server did not start on $1" >&2
      exit 1
    fi
    sleep 0.05
  done
  server_url=$(sed -n 's/^STORYOS_SERVER_URL=//p' "$log" | head -n 1)
}

stop_server() {
  kill "$server_pid"
  wait "$server_pid" || true
  server_pid=
}

start_postgres "$drill-a"
STORYOS_STORAGE_ADMIN_URL=$(postgres_admin_url "$drill-a") "$package/storyos-storage"
docker exec -i "$drill-a" psql -X -q -v ON_ERROR_STOP=1 -U postgres <<EOF
ALTER ROLE storyos_runtime PASSWORD '$runtime_password';
INSERT INTO storyos.users(user_id) VALUES ('$user_id');
EOF
start_server "$drill-a"
ids=$(node "$repository_root/scripts/personal-instance-chapter.mjs" write "$server_url" drill-session "$text")
stop_server
run_script "$drill-a" /deploy/backup.sh
dump=$(cd "$work/backups" && ls storyos-*.dump)
[ "$(printf '%s\n' "$dump" | wc -l | tr -d ' ')" = 1 ] || { echo "backup.sh did not write one dump" >&2; exit 1; }
echo "backup.sh wrote $dump"

# The local host needs no PostgreSQL client. Use the same pg_restore as the dump in the test container.
mkdir "$work/bin"
printf '#!/bin/sh\nexec docker exec -i %s pg_restore "$@"\n' "$drill-a" > "$work/bin/pg_restore"
chmod 700 "$work/bin/pg_restore"
matched=$(PATH="$work/bin:$PATH" python3 "$repository_root/scripts/verify-release-inventory.py" "$work" "$package" "$dump")
package="$work/releases/$matched"
echo "The inventory matched both dump proofs, counted each file once and detected the gaps"

start_postgres "$drill-b" "$storyos_provider_postgres_image"
# A load that fails leaves the roles. The second attempt into the same database uses them.
printf 'not a dump' > "$work/backups/broken.dump"
if restore_dump "$drill-b" "$work" "$work/backups/broken.dump"; then
  echo "restore.sh loaded a broken dump" >&2
  exit 1
fi
restore_dump "$drill-b" "$work" "$work/backups/$dump"
counts=$(print_restored_counts "$drill-b")
printf '%s\n' "$counts"
if [ "$(printf '%s\n' "$counts" | sed -n '1,2p')" != "$(printf 'Projects: 1\nChapters: 1')" ] \
  || ! printf '%s\n' "$counts" | sed -n 3p | grep -q '^Newest Revision: [0-9-]*T[0-9:]*Z$'; then
  echo "The restore step printed other counts" >&2
  exit 1
fi
# The script for a real dump uses the same step in its own container.
laptop_counts=$("$repository_root/scripts/restore-personal-instance-dump.sh" "$work/backups/$dump") || {
  echo "restore-personal-instance-dump.sh exited with an error" >&2
  exit 1
}
if [ "$laptop_counts" != "$counts" ]; then
  echo "restore-personal-instance-dump.sh printed other counts" >&2
  exit 1
fi
start_server "$drill-b"
read_text=$(node "$repository_root/scripts/personal-instance-chapter.mjs" read "$server_url" drill-session $ids)
if [ "$read_text" != "$text" ]; then
  echo "The restored Chapter has another text: $read_text" >&2
  exit 1
fi
addition=" Saved after the restore."
chapter="$repository_root/scripts/personal-instance-chapter.mjs"
export_id=$(node "$chapter" resume "$server_url" drill-session $ids "$text" "$addition")
(
  unset STORYOS_MODEL_DESTINATION STORYOS_EMBEDDING_DESTINATION STORYOS_ENV_FILE
  STORYOS_DATABASE_URL="$runtime_url" "$package/storyos-worker" --once
)
node "$chapter" verify "$server_url" drill-session "${ids%%[[:space:]]*}" "$export_id" "$text$addition"
stop_server
echo "The restored Project opened, saved the next edit, and exported both edits"
echo "The restore drill of the personal instance read the same Chapter text"
