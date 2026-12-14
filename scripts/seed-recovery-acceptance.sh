#!/bin/sh
set -eu
repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repository_root"
# The groups of the test name pattern, and the count of the tests that must pass in each group (issue 2269). A new
# title of a selected test then stops the seed with the name of its group.
groups='acceptProposal retains |2
Acceptance retains a session-changed refusal|1
partial Acceptance preserves |2'
# The rows that the groups make: the two retained conditions of the first group, and the refusal rows of the second.
expected_conditions=2
expected_refusals=3
pattern="^($(printf '%s\n' "$groups" | cut -d '|' -f 1 | paste -sd '|' -))"
count_rows() {
  docker exec "$STORYOS_TEST_POSTGRES_CONTAINER" psql -XAt -v ON_ERROR_STOP=1 -U postgres \
    -c "SELECT count(*) FROM storyos.$1"
}
conditions_before=$(count_rows proposal_validation_conditions)
refusals_before=$(count_rows acceptance_refusals)
results=$(mktemp "${TMPDIR:-/tmp}/storyos-recovery-seed.XXXXXX")
trap 'rm -f "$results"' EXIT
# These scenarios produce the two retained conditions, the applied partial-Acceptance histories,
# and the refusal proof.
status=0
STORYOS_VITEST_FILE_ORDER=test/node-postgresql/accept-proposal-http.integration.test.ts:test/node-postgresql/acceptance-refusal-http.integration.test.ts:test/node-postgresql/settle-multi-operation-selections-http.integration.test.ts: \
  pnpm --dir apps/web exec vitest run --project node-postgresql \
    test/node-postgresql/accept-proposal-http.integration.test.ts \
    test/node-postgresql/acceptance-refusal-http.integration.test.ts \
    test/node-postgresql/settle-multi-operation-selections-http.integration.test.ts \
    --testNamePattern="$pattern" --reporter=default --reporter=json --outputFile.json="$results" || status=$?
# Only the json reporter gives the tests that passed. Group 3 has no rows of its own, so its count of the passed tests
# is its only count.
printf '%s\n' "$groups" | python3 -c '
import json, sys
try:
    with open(sys.argv[1]) as file:
        tests = [test for result in json.load(file)["testResults"] for test in result["assertionResults"]]
except (OSError, ValueError, KeyError, TypeError) as error:
    sys.exit(f"Recovery seed: the json result of vitest can not be read: {error}")
for line in sys.stdin.read().splitlines():
    group, expected = line.rsplit("|", 1)
    passed = sum(1 for test in tests if test["status"] == "passed" and test["title"].startswith(group))
    if passed != int(expected):
        sys.exit(f"Recovery seed: the group {group!r} passed {passed} tests, not {expected}")
' "$results"
[ "$status" = 0 ] || { echo "Recovery seed: vitest exited with $status" >&2; exit 1; }
conditions=$(($(count_rows proposal_validation_conditions) - conditions_before))
[ "$conditions" = "$expected_conditions" ] || {
  echo "Recovery seed: the group 'acceptProposal retains ' made $conditions conditions, not $expected_conditions" >&2
  exit 1
}
refusals=$(($(count_rows acceptance_refusals) - refusals_before))
[ "$refusals" = "$expected_refusals" ] || {
  printf "Recovery seed: the group 'Acceptance retains a session-changed refusal' made %s refusals, not %s\n" \
    "$refusals" "$expected_refusals" >&2
  exit 1
}
echo "Recovery seed: each group passed its tests and made its rows"
