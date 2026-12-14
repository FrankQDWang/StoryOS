#!/bin/sh
# Upgrades the personal instance to a new release package (ADR 0104). It installs the archive, stops
# the Worker and the Server, makes a dump with backup.sh, runs storyos-storage of the new package, changes the link
# /opt/storyos/current, and starts the two services. When a step before the change of the link fails, the script
# starts the old package again and exits with an error. A failed run of storyos-storage gets a second run first: the
# edge can commit and lose its result, and a second run of a committed upgrade answers Active.
#
# A Run that is open during the upgrade can lose its work: the new package refuses a Run whose Model Registration it
# removed (ADR 0097). Thus the script reads the open Runs before it changes anything, and it stops when one exists.
# With --allow-open-runs, it prints them and continues. It reads them again after the stop of the services, because a
# Run can start between the two reads; without the option, an open Run then starts the old package again.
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

# Prints one line for each open Run: its Project ID, Run ID, kind, and status. A Run is open when its status is
# queued, claimed, waiting, or paused, or when it is cancelled with a cancellation duty (wakeup_pending) that the
# Worker did not do. storyos.agent_runs forces Row Level Security, so the read sets the scope mode of the Worker, whose
# policy permits a read of each Run. The admin connection stays in the subshell.
open_runs() {
  (
    use_admin_connection
    admin_psql <<'SQL'
SET storyos.scope_mode = 'worker';
SELECT project_id || ' ' || run_id || ' ' || run_kind || ' ' || status
  FROM storyos.agent_runs
 WHERE status IN ('queued', 'claimed', 'waiting', 'paused') OR (status = 'cancelled' AND wakeup_pending)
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

stop_message="Wait for each Run to end or cancel it, and run the upgrade again. --allow-open-runs continues, and the new \
package refuses each of these Runs whose Model Registration it removed"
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
"$here/backup.sh" || keep_old "the backup failed"
run_storage "$release" || run_storage "$release" || keep_old "storyos-storage of $release refused the database"
ln -sfn "$release" "$opt/current.new"
mv -T "$opt/current.new" "$opt/current"
systemctl start storyos-server.service storyos-worker.service
wait_for_server
echo "The package $release is in use. The earlier package stays in $old"
