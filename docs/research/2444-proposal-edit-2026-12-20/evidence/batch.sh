#!/bin/sh
# Run this file once at the repository root. Each author Run gets a new database.
set -eu
umask 077
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
test "$(git rev-parse HEAD)" = f38d353e8d089c39da4c425affe6e283c68c1bb6
test -z "$(git status --porcelain)"
mkdir "$here/live"
for cell in $(node -e 'console.log(require(process.argv[1]).order.join(" "))' "$here/cases.json"); do
  scripts/dev-postgres.sh with node "$here/run.mjs" live "$cell"
done
