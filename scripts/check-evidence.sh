#!/bin/sh
# Run one check tier and print its Check Evidence Line (ADR 0070).
# usage: scripts/check-evidence.sh <tier> command...
# scripts/check-lanes.py writes the fields of the changed area and of the second runs to target/check/evidence.
set -u
tier=$1
shift
evidence="$(git rev-parse --show-toplevel)/target/check/evidence"
rm -f "$evidence"
dirty() {
  [ -n "$(git status --porcelain --untracked-files=all)" ]
}
if [ "$tier" != check-fast ] && dirty; then
  echo "make $tier needs a clean working tree. Commit your changes first, then run it again." >&2
  exit 1
fi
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
printf 'Check Evidence Line: tier=%s commit=%s tree=%s result=%s time=%s duration=%ss%s\n' \
  "$tier" "$commit" "$tree" "$result" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(($(date +%s) - started))" \
  "$(cat "$evidence" 2>/dev/null)"
exit "$code"
