#!/bin/sh
# Run this file once at the repository root. Each author Run gets a new database.
set -eu
umask 077
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
test "$(git rev-parse HEAD)" = 840848ed2d116e8dc3a06f2c63a3e0397340aaad
test -z "$(git status --porcelain)"
mkdir "$here/live"
for cell in $(node -e 'console.log(require(process.argv[1]).order.join(" "))' "$here/cases.json"); do
  scripts/dev-postgres.sh with node "$here/run.mjs" live "$cell"
done
