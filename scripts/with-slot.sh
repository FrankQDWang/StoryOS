#!/bin/sh
# Run a command in the one heavy-run slot of this computer: scripts/with-slot.sh <name> <command>...
# The caller that waits longest is the next one. FIRST_IN_LINE=1 is only for the check of a merge by the coordinator.
# A command inside a run that has the slot starts at once, so `scripts/with-slot.sh x make check` takes one slot.
# A signal to the process group ends the command first, and then the script releases the slot.
# STORYOS_SLOT_FOLDER and STORYOS_SLOT_LINE_SECONDS are for the tests of this script.
set -u
if [ "$#" -lt 2 ]; then
  echo "usage: scripts/with-slot.sh <name> <command>..." >&2
  exit 2
fi
name=$1
shift
if [ -n "${STORYOS_SLOT_FOLDER:-}" ]; then
  folder=$STORYOS_SLOT_FOLDER
else
  # A linked worktree shares the .git directory of the main checkout.
  common=$(git -C "$(dirname -- "$0")" rev-parse --path-format=absolute --git-common-dir) || exit 1
  folder=$(dirname -- "$common")/target/verify-slots
fi
slot=$folder/slot-1

# The owner file has "<name> (pid <process>, group <process group>, <time>)". The old helper writes no group.
owner_process() {
  sed -n 's/.*(pid \([0-9][0-9]*\),.*/\1/p' "$slot/owner" 2>/dev/null
}

# A command whose script ended has the process 1 as its parent, and it keeps its process group. Other processes of the
# group do not count, because the next command of the same shell line is one of them.
command_lives() {
  group=$(sed -n 's/.*(pid [0-9]*, group \([0-9][0-9]*\),.*/\1/p' "$slot/owner" 2>/dev/null)
  [ -n "$group" ] || return 1
  table=$(ps -A -o ppid=,pgid=) || return 0
  echo "$table" | awk -v group="$group" '$1 == 1 && $2 == group { found = 1 } END { exit !found }'
}

owner=$(owner_process)
process=$$
while [ -n "$owner" ] && [ "$process" -gt 1 ]; do
  [ "$process" != "$owner" ] || exec "$@"
  parent=$(ps -o ppid= -p "$process" | tr -d ' ')
  if [ -z "$parent" ]; then
    kill -0 "$process" 2>/dev/null || break
    echo "with-slot: ps gives no parent of the process $process, so it is not known if this run has the slot" >&2
    exit 1
  fi
  process=$parent
done

mkdir -p "$folder/queue" || exit 1
place="$folder/queue/${FIRST_IN_LINE:+0-}$(python3 -c 'import time; print(time.time_ns())')-$$"
new_slot=$folder/new-slot-$$
end() {
  rm -f "$place" "$new_slot/owner"
  rmdir "$new_slot" 2>/dev/null
  if [ "$(owner_process)" = "$$" ]; then
    rm -f "$slot/owner"
    rmdir "$slot" 2>/dev/null
  fi
}
trap end EXIT
trap 'exit 130' INT TERM HUP
echo "$name" > "$place" || exit 1

# The slot gets its owner in the same step, so a slot with no owner file is free. The rename fails for a slot that is
# not empty.
take_slot() {
  own_group=$(ps -o pgid= -p $$ | tr -d ' ')
  mkdir -p "$new_slot" || return 1
  echo "$name (pid $$, ${own_group:+group $own_group, }$(date +%T))" > "$new_slot/owner" || return 1
  python3 -c 'import os, sys
try:
    os.rename(sys.argv[1], sys.argv[2])
except OSError:
    sys.exit(1)' "$new_slot" "$slot"
}

next_line=0
while :; do
  # The place of a process that ended does not block the others.
  first=
  for file in "$folder"/queue/*; do
    if kill -0 "${file##*-}" 2>/dev/null; then
      first=$file
      break
    fi
    rm -f "$file"
  done
  if [ "$first" = "$place" ]; then
    # Only the first caller removes the owner file of a process that ended, so no two callers remove it.
    owner=$(owner_process)
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null && ! command_lives; then
      echo "with-slot: the owner of the slot ended and did not release it: $(cat "$slot/owner" 2>/dev/null)"
      rm -f "$slot/owner"
    fi
    [ ! -e "$slot/owner" ] && take_slot && break
  fi
  now=$(date +%s)
  if [ "$now" -ge "$next_line" ]; then
    echo "with-slot: $name waits for the slot of: $(cat "$slot/owner" 2>/dev/null || echo "the first caller in the queue")"
    next_line=$((now + ${STORYOS_SLOT_LINE_SECONDS:-60}))
  fi
  sleep 0.2
done
rm -f "$place"
"$@"
