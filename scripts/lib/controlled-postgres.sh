# Source after setting repository_root.

# The PostgreSQL 17 image with pgvector (ADR 0095, ADR 0104), with its exact tag and
# digest. Each script that starts PostgreSQL reads this variable.
storyos_postgres_image=pgvector/pgvector:0.8.7-pg17-bookworm@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd
# The C.UTF-8 locale keeps the text order of the earlier Alpine image (the record, "Text order").
storyos_postgres_initdb_args=--locale=C.UTF-8
# The PostgreSQL 17 image of the hosted provider (ADR 0104), with its exact tag and digest. It has the
# schemas and the roles of the provider, and its admin login postgres is not a superuser. Its initdb arguments are
# those of the image, which give the locale of the hosted database.
storyos_provider_postgres_image=supabase/postgres:17.12.0.002@sha256:0b64586fb84124b9070525a6528616594a1aa84a75d84cd4c3d43acc8de3ba92
storyos_provider_postgres_initdb_args="--allow-group-access --locale-provider=icu --encoding=UTF-8 --icu-locale=en_US.UTF-8"

# Earlier stages use the 10-per-minute Command Challenge budget of the fixture Project.
reset_command_challenge_rate_windows() {
  docker exec "$1" psql -X -v ON_ERROR_STOP=1 -U postgres \
    -c "UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0" >/dev/null
}

# Starts the container $1 from the image $2, or from storyos_postgres_image when $2 is empty. The arguments after $2
# go to the PostgreSQL server, for example "-c fsync=off". In a run of scripts/check-lanes.py, the container gets
# the label of the run, so that the runner removes only the containers of its own run. With
# postgres_network=none, the container has no network and publishes no port: only docker exec and a container in
# its network can connect.
start_postgres() {
  name=$1
  postgres_image=${2:-$storyos_postgres_image}
  postgres_network_args="--publish 127.0.0.1::5432"
  [ "${postgres_network:-}" != none ] || postgres_network_args="--network none"
  shift
  if [ "$#" -gt 0 ]; then
    shift
  fi
  initdb_args=$storyos_postgres_initdb_args
  if [ "$postgres_image" = "$storyos_provider_postgres_image" ]; then
    initdb_args=$storyos_provider_postgres_initdb_args
  fi
  docker run --detach --name "$name" ${STORYOS_CHECK_RUN:+--label "storyos.check-run=$STORYOS_CHECK_RUN"} \
    --env POSTGRES_PASSWORD=admin \
    --env POSTGRES_INITDB_ARGS="$initdb_args" \
    $postgres_network_args "$postgres_image" "$@" >/dev/null
  attempt=0
  until docker logs "$name" 2>&1 | grep -q "PostgreSQL init process complete" \
    && docker exec "$name" pg_isready -U postgres >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    # The init scripts of the provider image take some seconds more when the host is busy.
    if [ "$attempt" -ge 120 ]; then
      echo "PostgreSQL did not become ready: $name" >&2
      exit 1
    fi
    sleep 0.25
  done
}

postgres_admin_url() {
  published=$(docker port "$1" 5432/tcp)
  printf 'postgres://postgres:admin@127.0.0.1:%s/postgres\n' "${published##*:}"
}

postgres_runtime_url() {
  published=$(docker port "$1" 5432/tcp)
  printf 'postgres://storyos_runtime:runtime@127.0.0.1:%s/postgres\n' "${published##*:}"
}

set_runtime_password() {
  docker exec "$1" psql -X -v ON_ERROR_STOP=1 -U postgres \
    -c "ALTER ROLE storyos_runtime PASSWORD 'runtime'" >/dev/null
}

load_controlled_fixture() {
  docker exec -i "$1" psql -X -v ON_ERROR_STOP=1 -U postgres \
    < "$repository_root/crates/storyos-adapter-postgres/tests/fixture.sql" >/dev/null
}

# Keeps the activation proof and migration ledger, so the database stays Active.
reload_controlled_fixture() {
  docker exec "$1" psql -X -v ON_ERROR_STOP=1 -U postgres \
    -c "SET client_min_messages = warning" -c \
    "DO \$\$ DECLARE tbl text; BEGIN
       FOR tbl IN SELECT tablename FROM pg_tables
         WHERE schemaname = 'storyos'
           AND tablename NOT IN (
             'storage_activation_proofs',
             'schema_migrations',
             'migration_phases',
             'migration_phase_checksums'
           )
       LOOP
         EXECUTE format('TRUNCATE TABLE storyos.%I CASCADE', tbl);
       END LOOP;
     END \$\$;" >/dev/null
  load_controlled_fixture "$1"
}
