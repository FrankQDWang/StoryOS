#!/bin/sh
# Upgrades the personal instance to a new release package (ADR 0104). It installs the archive, stops
# the Worker and the Server, prints the status of the backups with backup-status.sh, makes a dump with backup.sh,
# runs storyos-storage of the new package, changes the link /opt/storyos/current, and starts the two services. When
# a step before the change of the link fails, the script starts the old package again and exits with an error. A
# failed run of storyos-storage gets a second run first: the edge can commit and lose its result, and a second run of
# a committed upgrade answers Active.
#
# An open Run stops the upgrade, because the new package refuses a Run whose Model Registration it removed (ADR 0097).
#
# Usage: upgrade.sh [--allow-open-runs] <archive>
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"
require_root
load_instance
allow_open_runs=0
if [ "${1:-}" = --allow-open-runs ]; then
  allow_open_runs=1
  shift
fi
[ "$#" = 1 ] || fail "usage: upgrade.sh [--allow-open-runs] <archive>"

# storyos.agent_runs forces Row Level Security, and only the Worker scope permits a read of each Run.
# A waiting Run and a Run that the recovery paused are not open, because nothing continues them.
open_runs() {
  (
    use_admin_connection
    admin_psql <<'SQL'
SET storyos.scope_mode = 'worker';
SET storyos.owner_user_id = '';
SET storyos.project_id = '';
SET storyos.user_id = '';
SELECT project_id || ' ' || run_id || ' ' || run_kind || ' ' || status
  FROM storyos.agent_runs
 WHERE status IN ('queued', 'claimed')
    OR (status = 'paused' AND settlement->>'kind' IS DISTINCT FROM 'unknown_create_successor')
    OR (status = 'cancelled' AND wakeup_pending)
 ORDER BY project_id, run_id;
SQL
  )
}

# Prints the result of a read of the open Runs. Returns 1 when a Run is open.
report_open_runs() {
  if [ -z "$1" ]; then
    echo "No Run is open"
    return 0
  fi
  echo "The open Runs (Project ID, Run ID, kind, status):"
  printf '%s\n' "$1"
  return 1
}

stop_message="Wait for each Run to end, or stop it in the panel, and run the upgrade again. A paused Run continues \
with a message of the author or stops there. --allow-open-runs continues: the new package refuses each of these \
Runs whose Model Registration it removed at its admission, but it claims again and again a Run whose request was \
claimed and has no Decision"
runs=$(open_runs) || fail "the read of the open Runs failed, so the upgrade changed nothing"
if ! report_open_runs "$runs" && [ "$allow_open_runs" = 0 ]; then
  fail "the upgrade changed nothing, because a Run is open. $stop_message"
fi
release=$(install_release "$1")
old=$(readlink -f "$opt/current")
"$release/storyos-server" --check-web-root "$release/web" >/dev/null || fail "the Web root of $release is not correct"

keep_old() {
  systemctl start storyos-server.service storyos-worker.service
  wait_for_server
  fail "$1. The package $old is in use"
}
systemctl stop storyos-worker.service storyos-server.service
runs=$(open_runs) || keep_old "the read of the open Runs failed"
if ! report_open_runs "$runs" && [ "$allow_open_runs" = 0 ]; then
  keep_old "a Run started before the stop of the services. $stop_message"
fi
# The upgrade makes a new dump, so a failed status of the earlier dumps does not stop it.
"$here/backup-status.sh" || echo "The status of the backup failed. The upgrade continues and makes a new dump"
"$here/backup.sh" || keep_old "the backup failed"
run_storage "$release" || run_storage "$release" || keep_old "storyos-storage of $release refused the database"
ln -sfn "$release" "$opt/current.new"
mv -T "$opt/current.new" "$opt/current"
systemctl start storyos-server.service storyos-worker.service
wait_for_server
echo "The package $release is in use. The earlier package stays in $old"
