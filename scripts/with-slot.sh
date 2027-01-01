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

owner_process() {
  sed -n 's/.*(pid \([0-9][0-9]*\),.*/\1/p' "$slot/owner" 2>/dev/null
}

owner=$(owner_process)
process=$$
while [ -n "$owner" ] && [ "${process:-0}" -gt 1 ]; do
  [ "$process" != "$owner" ] || exec "$@"
  process=$(ps -o ppid= -p "$process" | tr -d ' ')
done

mkdir -p "$folder/queue" || exit 1
place="$folder/queue/${FIRST_IN_LINE:+0-}$(python3 -c 'import time; print(time.time_ns())')-$$"
has_slot=
end() {
  rm -f "$place"
  if [ -n "$has_slot" ]; then
    rm -f "$slot/owner"
    rmdir "$slot"
  fi
}
trap end EXIT
trap 'exit 130' INT TERM HUP
echo "$name" > "$place" || exit 1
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
    mkdir "$slot" 2>/dev/null && break
    # Only the first caller removes the slot of a process that ended, so no two callers remove it.
    owner=$(owner_process)
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
      echo "with-slot: the owner of the slot ended and did not release it: $(cat "$slot/owner" 2>/dev/null)"
      rm -f "$slot/owner"
      rmdir "$slot" 2>/dev/null
      continue
    fi
  fi
  now=$(date +%s)
  if [ "$now" -ge "$next_line" ]; then
    echo "with-slot: $name waits for the slot of: $(cat "$slot/owner" 2>/dev/null || echo "the first caller in the queue")"
    next_line=$((now + ${STORYOS_SLOT_LINE_SECONDS:-60}))
  fi
  sleep 0.2
done
has_slot=1
echo "$name (pid $$, $(date +%T))" > "$slot/owner"
rm -f "$place"
"$@"
