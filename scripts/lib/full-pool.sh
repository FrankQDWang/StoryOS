# The steps of the install check at a full pool of the Server (issue 2111). scripts/verify-personal-instance.sh
# sources this file in the Ubuntu container. The caller gives host, deploy, archive, fail, run, admin_sql, and
# await_server.

# The session pooler of the instance allows 15 connections of the runtime role, so the database of the check refuses
# connection 16 of that role (ADR 0114).
connection_limit=15

limit_runtime_role() {
  admin_sql "ALTER ROLE storyos_runtime CONNECTION LIMIT $connection_limit" > /dev/null \
    || fail "ALTER ROLE storyos_runtime CONNECTION LIMIT $connection_limit failed"
}

# Prints the numbers of the sessions of the runtime role with the condition $1 in pg_stat_activity: of the Server, of
# the Worker, and of no known process. The user of the client socket of a session in /proc/net/tcp gives its process.
runtime_sessions() {
  admin_sql "SELECT upper(lpad(to_hex(client_port), 4, '0')) FROM pg_stat_activity
    WHERE usename = 'storyos_runtime' AND $1" > /tmp/session-ports || fail "the read of pg_stat_activity failed"
  awk -v server="$server_user" -v worker="$worker_user" '
    FNR == NR { if ($3 == "0100007F:1538" && $4 == "01") owner[substr($2, 10)] = $8; next }
    owner[$1] == server { s++; next }
    owner[$1] == worker { w++; next }
    { o++ }
    END { printf "%d %d %d\n", s, w, o }' /proc/net/tcp /tmp/session-ports || fail "the read of /proc/net/tcp failed"
}

# Sets max to the maximum of the environment file $1, or to nothing when the file has no line of the maximum.
read_maximum() {
  max=$(sed -n "s/^STORYOS_DATABASE_MAX_CONNECTIONS='\([0-9][0-9]*\)'$/\1/p" "/etc/storyos/$1.env") \
    || fail "sed could not read /etc/storyos/$1.env"
}

# Prints the HTTP status of one read of the Project list, and the exit status of curl when curl fails.
read_projects() {
  curl_status=0
  curl -sk --resolve "$host:443:127.0.0.1" --netrc-file /tmp/netrc -b /tmp/cookies -H "Origin: https://$host" \
    -o /dev/null -w '%{http_code}' "https://$host/api/v1/projects" || curl_status=$?
  if [ "$curl_status" = 0 ]; then echo; else echo " (curl exit status $curl_status)"; fi
}

# Sets count to the number of the lines of /tmp/statuses that are exactly $1. grep gives the exit status 1 when no line
# matches, and a higher exit status when it fails.
count_lines() {
  grep_status=0
  count=$(grep -cx "$1" /tmp/statuses) || grep_status=$?
  [ "$grep_status" -le 1 ] || fail "grep could not count the statuses '$1' of the reads: exit status $grep_status"
}

# The lock makes each read hold its pooled connection while it waits, so the pool of the Server becomes full.
full_pool_reads() {
  attempt=0
  until runtime_sessions "query IN ('LISTEN storyos_run', 'LISTEN storyos_work',
    'SELECT pg_notification_queue_usage()')" > /tmp/listeners; listeners=$(cat /tmp/listeners)
    [ "$listeners" = '1 1 0' ]; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 600 ] || fail "the listener connections of the Server, of the Worker, and of no known process" \
      "are $listeners, not 1 1 0"
    sleep 0.1
  done
  rm -rf /tmp/reads /tmp/lock-input /tmp/lock-output && mkdir /tmp/reads && mkfifo /tmp/lock-input \
    || fail "the files of the reads and of the lock could not be made in /tmp"
  PGPASSWORD=$(cat /etc/storyos/secrets/database-admin-password) psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -U postgres < /tmp/lock-input > /tmp/lock-output 2>&1 &
  locker=$!
  exec 3> /tmp/lock-input
  (trap '' PIPE; echo 'BEGIN; LOCK TABLE storyos.projects IN ACCESS EXCLUSIVE MODE;' >&3) \
    || fail "the admin session of the lock ended before it took the lock: $(cat /tmp/lock-output)"
  attempt=0
  until locks=$(admin_sql "SELECT count(*) FROM pg_locks WHERE relation = 'storyos.projects'::regclass
    AND mode = 'AccessExclusiveLock' AND granted") || locks='a failed query'; [ "$locks" = 1 ]; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 100 ] || fail "the count of the granted locks of the Projects is $locks, not 1:" \
      "$(cat /tmp/lock-output)"
    sleep 0.1
  done
  readers=
  for read in $(seq 40); do
    { exec 3>&-; read_projects; } > "/tmp/reads/$read" &
    readers="$readers $!"
  done
  # An answer while the lock holds is a refused connection, or a failure that the counts then show.
  attempt=0
  until runtime_sessions "wait_event_type = 'Lock'" > /tmp/waiting; read -r waiting rest < /tmp/waiting
    answers=$(find /tmp/reads -type f ! -empty) || fail "find could not read the statuses of the reads in /tmp/reads"
    [ "$waiting" -ge "$1" ] || [ -n "$answers" ]; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 600 ] || fail "after 600 reads of pg_stat_activity, $waiting sessions of the Server wait, not $1"
    sleep 0.1
  done
  # A session that ends between the read of pg_stat_activity and the read of /proc/net/tcp has no known process.
  attempt=0
  while runtime_sessions true > /tmp/sessions; read -r server_sessions worker_sessions other_sessions < /tmp/sessions
    [ "$other_sessions" != 0 ] && [ "$attempt" -lt 10 ]; do
    attempt=$((attempt + 1))
    sleep 0.1
  done
  echo "Sessions of the runtime role at the full pool: Server $server_sessions, Worker $worker_sessions," \
    "no known process $other_sessions. Sessions of the Server that wait for the lock: $waiting"
  systemctl is-active storyos-worker.service \
    || fail "systemctl is-active storyos-worker.service failed at the full pool"
  (trap '' PIPE; echo 'COMMIT;' >&3) \
    || fail "the admin session of the lock ended before the release: $(cat /tmp/lock-output)"
  exec 3>&-
  wait "$locker" || fail "the admin session of the lock failed: $(cat /tmp/lock-output)"
  for reader in $readers; do
    wait "$reader" || fail "a read of the Project list ended with the exit status $?"
  done
  cat /tmp/reads/* > /tmp/statuses || fail "the statuses of the reads could not be read"
  echo "Statuses of the 40 reads: $(sort /tmp/statuses | uniq -c | tr -s ' \n' ' ')"
  count_lines '[1-5][0-9][0-9]'
  [ "$count" = 40 ] || fail "$count of the 40 reads have an HTTP status, not 40"
}

# Items 2 to 4 of issue 2111 at the maximum of server.env.
full_pool_step() {
  server_user=$(id -u storyos) && worker_user=$(id -u storyos-worker) \
    || fail "id -u found no user ID for storyos or storyos-worker"
  curl -sk --resolve "$host:443:127.0.0.1" --netrc-file /tmp/netrc -c /tmp/cookies -o /dev/null "https://$host/" \
    || fail "the document GET for the session cookie failed with curl exit status $?"
  grep -q storyos_session /tmp/cookies || fail "the document GET gave no storyos_session cookie"
  read_maximum server
  server_max=$max
  read_maximum worker
  worker_max=$max
  [ -n "$server_max" ] && [ -n "$worker_max" ] \
    || fail "the maximums of server.env and worker.env are '$server_max' and '$worker_max', not two numbers"
  full_pool_reads "$server_max"
  [ "$waiting" = "$server_max" ] \
    || fail "at the count, $waiting sessions of the Server wait for the lock, not its maximum $server_max"
  [ "$other_sessions" = 0 ] || fail "$other_sessions sessions of the runtime role are of no known process, not 0"
  [ "$server_sessions" = $((server_max + 1)) ] \
    || fail "the Server has $server_sessions sessions, not $((server_max + 1)): its maximum $server_max and" \
      "its listener"
  [ "$worker_sessions" -le $((worker_max + 1)) ] \
    || fail "the Worker has $worker_sessions sessions, more than $((worker_max + 1)): its maximum $worker_max and" \
      "its listener"
  budget=$((server_sessions + worker_max + 1))
  echo "Sessions of the Server, plus the maximum of the Worker and its listener: $budget"
  [ "$budget" -le "$connection_limit" ] || fail "the sessions of the Server, plus the maximum $worker_max of the" \
    "Worker and its listener, are $budget, more than the limit $connection_limit"
  count_lines 200
  [ "$count" = 40 ] || fail "$count of the 40 reads have the status 200, not 40"
}

# Item 5 of issue 2111: a maximum of the Server above the limit, and then the line of install.sh again.
over_limit_step() {
  above=$((connection_limit + 1))
  sed -i "s/^STORYOS_DATABASE_MAX_CONNECTIONS=.*/STORYOS_DATABASE_MAX_CONNECTIONS='$above'/" /etc/storyos/server.env \
    || fail "sed could not write server.env"
  read_maximum server
  written=$max
  [ "$written" = "$above" ] || fail "server.env has the maximum '$written', not $above"
  systemctl restart storyos-server.service || fail "systemctl restart storyos-server.service failed"
  await_server
  full_pool_reads "$above"
  count_lines 200
  [ "$count" -lt 40 ] || fail "the limit $connection_limit of the runtime role does not apply: with the maximum" \
    "$above of the Server, 40 of the 40 reads have the status 200"
  run 0 sh "$deploy/install.sh" "$archive"
  await_server
  read_maximum server
  restored=$max
  [ "$restored" = "$server_max" ] || fail "after install.sh, the maximum of server.env is '$restored', not $server_max"
  status=$(read_projects)
  [ "$status" = 200 ] || fail "after install.sh, a read of the Project list has the status $status, not 200"
}
