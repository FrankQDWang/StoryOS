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
started=
# The container holds the manuscript, so a container that stays is an error.
cleanup() {
  rm -rf "$work"
  [ -n "$started" ] || return 0
  docker rm -fv "$container" >/dev/null 2>&1 || true
  left=$(docker ps -a --filter "name=^$container\$" --format '{{.Names}}' 2>/dev/null) || left=unknown
  if [ -n "$left" ]; then
    printf 'restore-personal-instance-dump.sh: the container %s with the data of the dump can still exist. %s\n' \
      "$container" "Remove it: docker rm -fv $container" >&2
    exit 1
  fi
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

prepare_restore_work "$work"
started=1
# The database publishes no port: the restore connects in its network, and the read uses docker exec.
postgres_network=none
start_postgres "$container" "$storyos_provider_postgres_image"
# The output of a failed load can have data of the dump, so the script does not keep it.
restore_dump "$container" "$work" "$dump" > /dev/null 2>&1 || fail "restore.sh did not load the dump"
print_restored_counts "$container"
