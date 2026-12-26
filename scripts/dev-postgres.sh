#!/bin/sh
# Run a command with a disposable Active, fixture-loaded PostgreSQL database.
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
. "$repository_root/scripts/lib/controlled-postgres.sh"

checkout_id=$(printf '%s' "$repository_root" | shasum -a 256 | cut -c 1-20)
container="storyos-dev-postgres-$checkout_id"
# scripts/check-lanes.py gives the program of the test build, so that a check of Rust files makes no release package.
storage_bin=${STORYOS_STORAGE_BIN:-$repository_root/target/release-package/storyos-storage}

print_env() {
  printf "export STORYOS_TEST_DATABASE_URL='%s'\n" "$(postgres_runtime_url "$container")"
  printf "export STORYOS_TEST_ADMIN_DATABASE_URL='%s'\n" "$(postgres_admin_url "$container")"
  printf "export STORYOS_TEST_POSTGRES_CONTAINER='%s'\n" "$container"
}

case "${1:-}" in
  run | with)
    # The check tiers use the with form. Each run uses a new container and removes it when the command ends.
    shift
    if [ ! -x "$storage_bin" ]; then
      echo "storyos-storage is missing; run python3 scripts/package-release.py first" >&2
      exit 1
    fi
    container="storyos-check-$checkout_id-$$"
    trap 'docker rm -fv "$container" >/dev/null 2>&1 || true' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    # The database is disposable, so it does not write its changes safely to the disk. In four runs of the ignored
    # library tests at the same time, this changed the time of each run from 548 s to 440 s (issue 1712).
    start_postgres "$container" "" -c fsync=off -c synchronous_commit=off -c full_page_writes=off
    STORYOS_STORAGE_ADMIN_URL="$(postgres_admin_url "$container")" "$storage_bin" >/dev/null
    set_runtime_password "$container"
    load_controlled_fixture "$container"
    eval "$(print_env)"
    "$@"
    ;;
  up)
    if [ "${2:-}" != "--interactive" ]; then
      echo "Use scripts/dev-postgres.sh run command...; manual sessions require up --interactive and down." >&2
      exit 2
    fi
    if [ ! -x "$storage_bin" ]; then
      echo "storyos-storage is missing; run make release-package first" >&2
      exit 1
    fi
    docker rm -fv "$container" >/dev/null 2>&1 || true
    start_postgres "$container"
    STORYOS_STORAGE_ADMIN_URL="$(postgres_admin_url "$container")" "$storage_bin" >/dev/null
    set_runtime_password "$container"
    load_controlled_fixture "$container"
    print_env
    ;;
  reload)
    reload_controlled_fixture "$container"
    ;;
  env)
    print_env
    ;;
  down)
    docker rm -fv "$container" >/dev/null 2>&1 || true
    ;;
  *)
    echo "usage: scripts/dev-postgres.sh run|with command... | up | reload | env | down" >&2
    exit 1
    ;;
esac
