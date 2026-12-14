#!/bin/sh
# Prints the result of the last run of storyos-backup.service, and the time and the size of the newest dump of
# backup.sh. It fails when no dump exists, or when the newest dump is older than 48 hours: two runs of the daily
# timer. A failed result of the unit does not make it fail, because an older dump can be new enough.
#
# Usage: backup-status.sh
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"
require_root
[ "$#" = 0 ] || fail "usage: backup-status.sh"
unit=$(systemctl show --property=Result,ExecMainExitTimestamp storyos-backup.service) || unit=
result=$(printf '%s\n' "$unit" | sed -n 's/^Result=//p')
ended=$(printf '%s\n' "$unit" | sed -n 's/^ExecMainExitTimestamp=//p')
# systemd gives Result=success and no end time for a unit with no finished run since the start of the host.
if [ -n "$ended" ]; then
  echo "The last run of storyos-backup.service: result ${result:-unknown}, end $ended"
else
  echo "No finished run of storyos-backup.service is recorded since the start of the host"
fi
newest=$(find "$backup_dir" -maxdepth 1 -type f -name 'storyos-*.dump' -printf '%T@ %s %p\n' 2>/dev/null \
  | sort -n | tail -n 1)
[ -n "$newest" ] || fail "no dump is in $backup_dir"
written=${newest%%.*}
rest=${newest#* }
size=${rest%% *}
dump=${rest#* }
echo "The newest dump: $dump, $size bytes, written at $(date -u -d "@$written" +%Y-%m-%dT%H:%M:%SZ)"
[ "$(($(date +%s) - written))" -le 172800 ] || fail "the newest dump is older than 48 hours"
