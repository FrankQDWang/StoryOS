# The restore step of the personal instance that the restore drill (scripts/verify-personal-instance-restore.sh)
# and the restore of a real dump (scripts/restore-personal-instance-dump.sh) share. Source after
# scripts/lib/controlled-postgres.sh, with repository_root set.

# Writes the scripts of deploy/personal-instance and the settings of a database on 127.0.0.1 to the directory $1,
# and sets restore_runtime_password to the new password of the runtime role.
prepare_restore_work() {
  restore_runtime_password=$(openssl rand -hex 32)
  mkdir -p "$1/deploy" "$1/etc/secrets"
  cp "$repository_root"/deploy/personal-instance/* "$1/deploy/"
  cp "$repository_root/crates/storyos-adapter-postgres/migrations/0000_roles.sql" "$1/deploy/"
  printf '%s\n' STORYOS_HOST=storyos.localhost STORYOS_PROXY_USER=author STORYOS_DATABASE_HOST=127.0.0.1 \
    STORYOS_DATABASE_PORT=5432 STORYOS_DATABASE_NAME=postgres STORYOS_DATABASE_ADMIN_USER=postgres \
    STORYOS_DATABASE_RUNTIME_USER=storyos_runtime STORYOS_DATABASE_TLS=none > "$1/etc/instance.env"
  printf admin > "$1/etc/secrets/database-admin-password"
  printf '%s' "$restore_runtime_password" > "$1/etc/secrets/runtime-password"
}

# Runs deploy/personal-instance/restore.sh of the directory $2 for the dump file $3, in the network of the database
# container $1, which start_postgres started from storyos_provider_postgres_image.
restore_dump() {
  docker run --rm --network "container:$1" ${STORYOS_CHECK_RUN:+--label "storyos.check-run=$STORYOS_CHECK_RUN"} \
    --volume "$2/deploy:/deploy:ro" --volume "$2/etc:/etc/storyos-test:ro" --volume "$3:/restore/dump:ro" \
    --env STORYOS_ETC=/etc/storyos-test "$storyos_postgres_image" /deploy/restore.sh /restore/dump
}

# Prints the count of the Projects, the count of the Chapters, and the time of the newest Revision of the database
# container $1, and nothing more. Each of these tables forces Row Level Security, so the read uses the superuser of
# the provider image.
print_restored_counts() {
  docker exec -i "$1" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres <<'SQL'
SELECT 'Projects: ' || count(*) FROM storyos.projects;
SELECT 'Chapters: ' || count(*)
  FROM storyos.manuscript_objects AS chapter
 WHERE chapter.object_kind = 'chapter'
   AND NOT EXISTS (SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                    WHERE removal.owner_user_id = chapter.owner_user_id
                      AND removal.project_id = chapter.project_id
                      AND removal.chapter_id = chapter.manuscript_object_id);
SELECT 'Newest Revision: '
       || COALESCE(to_char(max(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'none')
  FROM storyos.authoritative_revision_envelopes;
SQL
}
