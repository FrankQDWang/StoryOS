#!/bin/sh
# Restores one dump of the personal instance into a disposable local database of the provider image, and prints the
# count of the Projects, the count of the Chapters, and the time of the newest Revision. It prints no title, no text,
# and no secret. It runs on the Mac of the author, in the repository, with Docker. At its end, also after an error, it
# removes its container and its work directory. It does not remove the dump file: "The restore of a real dump" of
# docs/operations/hosted-personal-instance.md has that step.
#
# Usage: restore-personal-instance-dump.sh <dump>
set -eu
repository_root=$(cd "$(dirname "$0")/.." && pwd)
. "$repository_root/scripts/lib/controlled-postgres.sh"
. "$repository_root/scripts/lib/personal-instance-restore.sh"
fail() {
  printf 'restore-personal-instance-dump.sh: %s\n' "$*" >&2
  exit 1
}
[ "$#" = 1 ] || fail "usage: restore-personal-instance-dump.sh <dump>"
[ -f "$1" ] || fail "the dump file $1 is absent. Nothing changed"
docker info >/dev/null 2>&1 || fail "Docker does not run. Start Docker and run the script again. Nothing changed"
dump=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
# Only this script makes a container with this name.
container=storyos-dump-restore-$$-$(openssl rand -hex 4)
work=$(mktemp -d "${TMPDIR:-/tmp}/storyos-dump-restore.XXXXXX")
cleanup() {
  docker rm -fv "$container" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

prepare_restore_work "$work"
start_postgres "$container" "$storyos_provider_postgres_image"
# The output of a failed load can have data of the dump, so the script does not print it.
restore_dump "$container" "$work" "$dump" > "$work/restore.log" 2>&1 || fail "restore.sh did not load the dump"
print_restored_counts "$container"
