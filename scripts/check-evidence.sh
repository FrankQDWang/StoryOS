#!/bin/sh
# Run one check tier and print its Check Evidence Line (ADR 0070).
# usage: scripts/check-evidence.sh [--report BASE] <tier> command...
# --report prints scripts/change-report.py for the change since BASE before the line, also after a failed command.
# scripts/check-lanes.py writes the fields of the changed area and of the second runs to target/check/evidence.
# Each tier but check-fast runs in the heavy-run slot: the script starts itself again in it, with --in-slot.
set -u
in_slot=
report_base=
while :; do
  case $1 in
    --in-slot) in_slot=1; shift ;;
    --report) report_base=$2; shift 2 ;;
    *) break ;;
  esac
done
tier=$1
shift
root=$(git rev-parse --show-toplevel)
evidence="$root/target/check/evidence"
dirty() {
  [ -n "$(git status --porcelain --untracked-files=all)" ]
}
if [ "$tier" != check-fast ] && dirty; then
  echo "make $tier needs a clean working tree. Commit your changes first, then run it again." >&2
  exit 1
fi
if [ "$tier" != check-fast ] && [ -z "$in_slot" ]; then
  exec "$(dirname -- "$0")/with-slot.sh" "make $tier in $(basename -- "$root")" "$0" --in-slot \
    ${report_base:+--report "$report_base"} "$tier" "$@"
fi
# The shell runs these after the command, so a signal to the process group releases the slot after the lanes stopped.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
# make check-fast runs no lanes, and the file can be that of a tier that runs now.
[ "$tier" = check-fast ] || rm -f "$evidence"
dirty_at_start=0
dirty && dirty_at_start=1
commit=$(git rev-parse HEAD)
tree=$(git rev-parse 'HEAD^{tree}')
started=$(date +%s)
"$@"
code=$?
result=PASS
[ "$code" -eq 0 ] || result=FAIL
if [ "$(git rev-parse HEAD)" != "$commit" ]; then
  echo "The commit changed during the run, which started on $commit. The run has no Check Evidence Line. Run it again." >&2
  exit 1
fi
if [ "$dirty_at_start" -eq 1 ] || dirty; then
  tree=DIRTY
  echo "The working tree has changes. This line is not evidence for a pull request."
fi
if [ -n "$report_base" ]; then
  python3 "$(dirname -- "$0")/change-report.py" "$report_base" || echo "The change report failed. The result of the check is the same."
fi
printf 'Check Evidence Line: tier=%s commit=%s tree=%s result=%s time=%s duration=%ss%s\n' \
  "$tier" "$commit" "$tree" "$result" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(($(date +%s) - started))" \
  "$([ "$tier" = check-fast ] || cat "$evidence" 2>/dev/null)"
exit "$code"
