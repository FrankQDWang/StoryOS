#!/bin/sh
# The check of the scripts of the personal instance (issue 1855): make verify-personal-instance.
#
# It runs install.sh, secrets.sh, activate.sh, upgrade.sh, backup.sh, and backup-status.sh of deploy/personal-instance
# in an Ubuntu 24.04 container against a PostgreSQL container, with the Linux archive of the current commit in
# target/. It needs the network for the packages of Caddy and of the PostgreSQL client. With --inside, the script is
# the part that runs in the Ubuntu container. Usage: verify-personal-instance.sh [<archive>]
set -eu
if [ "${1:-}" != --inside ]; then
  repository_root=$(cd "$(dirname "$0")/.." && pwd)
  . "$repository_root/scripts/lib/controlled-postgres.sh"
  # An argument names another archive, for a run during development.
  commit=$(git -C "$repository_root" rev-parse --short=12 HEAD)
  archive=${1:-$repository_root/target/storyos-linux-x86_64-$commit.tar.gz}
  [ -f "$archive" ] || { echo "$archive is absent. Run make release-package-linux" >&2; exit 1; }
  check=storyos-personal-check-$$
  work=$(mktemp -d "${TMPDIR:-/tmp}/storyos-personal-check.XXXXXX")
  trap 'docker rm -fv "$check" "$check-db" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
  trap 'exit 143' TERM
  trap 'exit 130' INT
  mkdir "$work/deploy"
  cp "$repository_root"/deploy/personal-instance/* "$archive" "$archive.sha256" "$work/deploy/"
  cp "$repository_root/scripts/verify-personal-instance.sh" "$repository_root/scripts/lib/fake-systemctl.sh" \
    "$repository_root/scripts/lib/full-pool.sh" "$work/"
  # The deployment scripts of the commit of main that this commit starts from, from Git (ADR 0114). The scripts write
  # the environment files, and the programs do not, so the scripts of main use the package of this commit.
  mkdir "$work/base"
  git -C "$repository_root" archive "$(git -C "$repository_root" merge-base origin/main HEAD)" deploy/personal-instance \
    | tar -x -C "$work/base" --strip-components=2
  # The stream checks of the inner part send two events of a Run Watch: the golden event of the public release, then
  # the same event with a small change, as while the model writes. The file watch-path has the path of the watch.
  python3 - "$repository_root/generated/golden-wire/storyos-public-release-1/watch-agent-run.json" "$work" <<'PYTHON'
import json
import sys

answer = json.load(open(sys.argv[1], encoding="utf-8"))
scope = answer["project_scope"]
with open(f"{sys.argv[2]}/watch-path", "w", encoding="utf-8") as path:
    path.write(f"/api/v1/projects/{scope['project_id']}/agent-runs/{answer['run_id']}/watch")
for name, sent_at, status in (("1", "00.000", answer["status"]), ("2", "00.300", "claimed")):
    answer["status"] = status
    data = json.dumps(answer, separators=(",", ":"), ensure_ascii=False)
    with open(f"{sys.argv[2]}/watch-event-{name}", "w", encoding="utf-8") as event:
        event.write(f": 2026-12-05T00:00:{sent_at}Z\ndata: {data}\n\n")
PYTHON
  # Each secret is a value of this run. The admin password has the characters that a URL must encode.
  admin_password="a $(openssl rand -hex 8)%@:/?#"
  (umask 077 && printf '%s\n' "$admin_password" "p$(openssl rand -hex 12)" "m$(openssl rand -hex 16)" \
    "w$(openssl rand -hex 16)" "m$(openssl rand -hex 16)" "p$(openssl rand -hex 12)" > "$work/secrets")
  start_postgres "$check-db"
  docker exec -i "$check-db" psql -X -q -v ON_ERROR_STOP=1 -U postgres <<EOF
ALTER ROLE postgres PASSWORD '$admin_password';
EOF
  # --init reaps each stopped service, so that the fake systemctl sees that it ended. The inner part has a time
  # limit. At the limit, timeout sends TERM, then KILL after 10 s, and the container ends with the inner part.
  # timeout prints each signal that it sends.
  limit=1200
  status=0
  docker run --rm --init --name "$check" --platform linux/amd64 --network "container:$check-db" \
    --volume "$work:/check:ro" ${STORYOS_CHECK_RUN:+--label "storyos.check-run=$STORYOS_CHECK_RUN"} \
    ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b \
    timeout --verbose --kill-after=10 "$limit" sh /check/verify-personal-instance.sh --inside || status=$?
  case $status in
    124) echo "FAIL: the inner part of the check did not end in $limit s" >&2 ;;
    137) echo "FAIL: the inner part of the check ended with SIGKILL" >&2 ;;
  esac
  exit "$status"
fi

deploy=/check/deploy
archive=$(ls "$deploy"/storyos-linux-x86_64-*.tar.gz)
host=storyos.localhost
step() { printf '\n== %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
# Runs one script, keeps its output in /tmp/output, and fails when the exit status is not $1.
run() {
  expected=$1
  shift
  status=0
  "$@" > /tmp/last 2>&1 || status=$?
  cat /tmp/last
  cat /tmp/last >> /tmp/output
  [ "$status" = "$expected" ] || fail "$* exited with $status, not $expected"
}
admin_sql() {
  PGPASSWORD=$(cat /etc/storyos/secrets/database-admin-password) psql -X -At -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -U postgres -c "$1"
}
. /check/full-pool.sh
files_state() {
  find /etc/storyos /etc/systemd/system /etc/caddy /opt/storyos/deploy /usr/local/share/ca-certificates -type f \
    -exec stat -c '%n %U %a %Y' {} + | sort
}

step "Prepare the container"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q > /dev/null
apt-get install -y -q --no-install-recommends procps systemd zstd > /dev/null
install -m 755 /check/fake-systemctl.sh /usr/local/bin/systemctl
(set +e; while :; do ps -eo args >> /tmp/ps; sleep 0.1; done) &
watcher=$!

step "install.sh with no instance.env stops and writes the example"
run 1 sh "$deploy/install.sh" "$archive"
grep -q 'Set each value in /etc/storyos/instance.env' /tmp/last || fail "no message for instance.env"
printf '%s\n' "STORYOS_HOST=$host" STORYOS_PROXY_USER=author STORYOS_DATABASE_HOST=127.0.0.1 \
  STORYOS_DATABASE_PORT=5432 STORYOS_DATABASE_NAME=postgres STORYOS_DATABASE_ADMIN_USER=postgres \
  STORYOS_DATABASE_RUNTIME_USER=storyos_runtime STORYOS_DATABASE_TLS=none > /etc/storyos/instance.env

step "install.sh with no secrets installs the packages and stops"
run 1 sh "$deploy/install.sh" "$archive"
grep -q 'these secrets are absent: database-admin-password proxy-password' /tmp/last || fail "no message for secrets"
pg_dump --version | grep -q ' 17\.' || fail "the PostgreSQL 17 client is absent"

step "secrets.sh reads the secrets of the author from a pipe"
head -n 4 /check/secrets | run 0 sh "$deploy/secrets.sh"
run 0 sh "$deploy/secrets.sh"
grep -q basic_auth /etc/storyos/proxy-auth.caddy || fail "the proxy file has no hash"

step "install.sh with a CA certificate, and a second run that changes nothing"
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/ca.key -out /tmp/ca.crt -subj /CN=storyos-test-ca -days 1 \
  2> /dev/null
run 0 sh "$deploy/install.sh" "$archive" /tmp/ca.crt
[ -e /etc/ssl/certs/storyos-database.pem ] || fail "the CA certificate is not in the trust store"
before=$(files_state)
run 0 sh "$deploy/install.sh" "$archive" /tmp/ca.crt
[ "$(files_state)" = "$before" ] || fail "the second run of install.sh changed a file"

step "activate.sh and a second run"
run 0 sh "$deploy/activate.sh"
run 0 sh "$deploy/activate.sh"
[ "$(admin_sql 'SELECT count(*) FROM storyos.users')" = 1 ] || fail "activate.sh did not make one User row"

step "The database refuses connection $((connection_limit + 1)) of the runtime role"
# The first activation makes the role, so the limit comes after it. It applies to each later connection.
limit_runtime_role

step "secrets.sh for one secret, and install.sh restarts the Worker"
worker=$(cat /run/fake-systemd/storyos-worker.pid)
sed -n 5p /check/secrets | run 0 sh "$deploy/secrets.sh" model-key
run 0 sh "$deploy/install.sh" "$archive"
[ "$(cat /run/fake-systemd/storyos-worker.pid)" != "$worker" ] && ! kill -0 "$worker" 2>/dev/null \
  || fail "install.sh did not restart the Worker"
sed -n 5p /check/secrets > /tmp/model-key
grep -qFf /tmp/model-key /etc/storyos/worker.env || fail "worker.env has not the new model key"

step "install.sh gives the pool of the Server 8 connections and the pool of the Worker 4 (ADR 0114)"
grep -qx "STORYOS_DATABASE_MAX_CONNECTIONS='8'" /etc/storyos/server.env || fail "server.env has not the maximum 8"
grep -qx "STORYOS_DATABASE_MAX_CONNECTIONS='4'" /etc/storyos/worker.env || fail "worker.env has not the maximum 4"

step "Each file of /etc/storyos has mode 600"
[ -z "$(find /etc/storyos -type f ! -perm 600)" ] || fail "a file of /etc/storyos does not have mode 600"
[ "$(stat -c %U /etc/storyos/worker.env /etc/storyos/proxy-auth.caddy | tr '\n' ' ')" = "storyos-worker caddy " ] \
  || fail "worker.env must belong to storyos-worker and proxy-auth.caddy to caddy"

step "The Server and the Worker run as two users, and the user of the Server cannot read worker.env"
# The process of a service starts as root and changes its user, so the check waits at most 5 s for the user $2.
expect_user() {
  attempt=0
  until [ "$(ps -o user= -p "$(cat "/run/fake-systemd/$1.pid")")" = "$2" ]; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 50 ] || fail "$1 does not run as $2"
    sleep 0.1
  done
}
expect_user storyos-server storyos
expect_user storyos-worker storyos-worker
if setpriv --reuid=storyos --regid=storyos --init-groups cat /etc/storyos/worker.env >/dev/null 2>&1; then
  fail "the user of the Server can read worker.env"
fi

step "The Server answers through Caddy only with the password"
printf 'machine %s login author password %s\n' "$host" "$(sed -n 2p /check/secrets)" > /tmp/netrc
proxy() { curl -sk --resolve "$host:443:127.0.0.1" --resolve "$host:80:127.0.0.1" -o /dev/null "$@"; }
[ "$(proxy -w '%{http_code}' "https://$host/api/v1/protocol")" = 401 ] || fail "no 401 with no password"
[ "$(proxy -w '%{http_code}' --netrc-file /tmp/netrc "https://$host/api/v1/protocol")" = 200 ] \
  || fail "no 200 with the password"
proxy -D /tmp/headers --netrc-file /tmp/netrc "https://$host/"
grep -qi '^strict-transport-security: max-age=31536000' /tmp/headers || fail "no HSTS"
grep -qi '^set-cookie: storyos_session=.*Secure' /tmp/headers || fail "the document GET issued no Secure cookie"
[ "$(proxy -w '%{http_code}' "http://$host/")" = 308 ] || fail "port 80 does not redirect"
sed -n 6p /check/secrets | run 0 sh "$deploy/secrets.sh" proxy-password
run 0 sh "$deploy/install.sh" "$archive" /tmp/ca.crt
[ "$(proxy -w '%{http_code}' --netrc-file /tmp/netrc "https://$host/api/v1/protocol")" = 401 ] \
  || fail "the old proxy password still works"
printf 'machine %s login author password %s\n' "$host" "$(sed -n 6p /check/secrets)" > /tmp/netrc
[ "$(proxy -w '%{http_code}' --netrc-file /tmp/netrc "https://$host/api/v1/protocol")" = 200 ] \
  || fail "the new proxy password does not work"

# Reads the path $1 through Caddy with the password and the curl arguments after $1. The headers go to /tmp/headers
# and the body goes to /tmp/body, with no decompression.
read_through_proxy() {
  path=$1
  shift
  curl -fsSk --resolve "$host:443:127.0.0.1" --netrc-file /tmp/netrc -D /tmp/headers -o /tmp/body "$@" \
    "https://$host$path"
}
header_value() { tr -d '\r' < /tmp/headers | sed -n "s/^$1: *//Ip"; }
# install.sh restarts the Server with no wait when the Caddyfile changes, so a read waits until the Server answers.
await_server() {
  attempt=0
  until curl -fsS --max-time 5 -o /dev/null http://127.0.0.1:3000/api/v1/protocol 2>/dev/null; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 60 ] || fail "the Server does not answer on 127.0.0.1:3000"
    sleep 1
  done
}
# The first script of the page is the small file of the appearance. This is the main one.
script=$(grep -o '/assets/index-[^"]*\.js' /opt/storyos/current/web/index.html | head -n 1)
[ -n "$script" ] || fail "index.html names no Web script"

# A stub in place of the Server answers only the route of the Run Watch of the two events. For each request, it sends
# the first event, and then it waits until the client has the complete first event. After 10 s with no client, it
# sends the second event anyway. Before the second event, it writes /tmp/second-sent. Then it ends the response.
watch=$(cat /check/watch-path)
cp /check/watch-event-1 /check/watch-event-2 /tmp/
cat /tmp/watch-event-1 /tmp/watch-event-2 > /tmp/watch-events
[ "$(wc -c < /tmp/watch-event-1)" -gt 256 ] || fail "the first event is not larger than the minimum of the encode block"
listening() { grep -q ':0BB8 00000000:0000 0A' /proc/net/tcp; }
start_stub() {
  systemctl stop storyos-server.service
  attempt=0
  while listening; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 50 ] || fail "the Server did not stop"
    sleep 0.1
  done
  STUB_PATH=$watch perl -MIO::Socket::INET -e '
    my $server = IO::Socket::INET->new(LocalAddr => "127.0.0.1:3000", Listen => 5, ReuseAddr => 1) or die "$!\n";
    sub text { local $/; open(my $file, "<", $_[0]) or die "$!\n"; return <$file> }
    while (my $client = $server->accept) {
      my $request = <$client>;
      while (my $line = <$client>) { last if $line =~ /^\r?\n$/ }
      $client->autoflush(1);
      if ($request !~ /^GET \Q$ENV{STUB_PATH}\E HTTP\/1\.1\r?\n$/) {
        print $client "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        close $client;
        next;
      }
      print $client "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\n\r\n",
        text("/tmp/watch-event-1");
      for (1 .. 200) { last if -e "/tmp/first-decoded"; select(undef, undef, undef, 0.05) }
      if (!-e "/tmp/first-decoded") { open(my $late, ">", "/tmp/first-late") or die "$!\n"; close $late }
      open(my $sent, ">", "/tmp/second-sent") or die "$!\n";
      close $sent;
      print $client text("/tmp/watch-event-2");
      close $client;
    }' &
  stub=$!
  attempt=0
  until listening; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 50 ] || fail "the stub does not listen"
    sleep 0.1
  done
}
stop_stub() {
  kill "$stub" 2>/dev/null || true
  wait "$stub" 2>/dev/null || true
  systemctl start storyos-server.service
  await_server
}
# The stub sends the second event only after the client decoded the first, so a buffering proxy cannot pass.
stream_case() {
  rm -f /tmp/first-decoded /tmp/first-late /tmp/second-sent
  : > /tmp/headers
  : > /tmp/raw
  curl -fsSk -N --resolve "$host:443:127.0.0.1" --netrc-file /tmp/netrc -D /tmp/headers -o /tmp/raw \
    -H "Accept-Encoding:${1:+ $1}" -H 'Accept: text/event-stream' "https://$host$watch" &
  client=$!
  attempt=0
  until tr -d '\r' < /tmp/headers | grep -q '^$'; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 400 ] || fail "with Accept-Encoding '$1', the response headers did not arrive in 20 s"
    sleep 0.05
  done
  encoding=$(header_value content-encoding)
  [ "$encoding" = "$2" ] || fail "with Accept-Encoding '$1', the Content-Encoding is '$encoding' and not '$2'"
  case $2 in
    gzip) decode='gzip -dc' ;;
    zstd) decode='zstd -dcq' ;;
    *) decode=cat ;;
  esac
  until $decode 2>/dev/null < /tmp/raw | cmp -s - /tmp/watch-event-1; do
    [ ! -e /tmp/second-sent ] || fail "with Accept-Encoding '$1', the first event did not arrive before the second"
    sleep 0.05
  done
  first_wire=$(wc -c < /tmp/raw)
  touch /tmp/first-decoded
  wait "$client" || fail "with Accept-Encoding '$1', the read of the stream failed"
  [ ! -e /tmp/first-late ] || fail "with Accept-Encoding '$1', the first event did not arrive before the second"
  $decode < /tmp/raw > /tmp/decoded || fail "with Accept-Encoding '$1', the decoder refused the body"
  cmp -s /tmp/decoded /tmp/watch-events || fail "with Accept-Encoding '$1', the body is not the two events"
  wire=$(wc -c < /tmp/raw)
}

step "An upgrade from an instance of the scripts of main gives the maximum of each connection pool (ADR 0114)"
# The scripts of main install the instance with the package of this commit, and then the steps of "The upgrade" in the
# operations document run with the package and the scripts of this commit.
run 0 sh /check/base/install.sh "$archive"
await_server
if ! grep -q MAX_CONNECTIONS /check/base/install.sh; then
  ! grep -q MAX_CONNECTIONS /etc/storyos/server.env /etc/storyos/worker.env \
    || fail "the install.sh of main wrote a maximum of the connection pools"
fi
run 0 sh "$deploy/upgrade.sh" "$archive"
run 0 sh "$deploy/install.sh" "$archive"
await_server
grep -qx "STORYOS_DATABASE_MAX_CONNECTIONS='8'" /etc/storyos/server.env \
  && grep -qx "STORYOS_DATABASE_MAX_CONNECTIONS='4'" /etc/storyos/worker.env \
  || fail "the upgrade from an instance of main did not give the instance the maximum of each connection pool"

step "An instance with the Caddyfile of main does not compress an event stream"
# The Caddyfile of main is the template with no match of text/event-stream.
mkdir /tmp/main
find "$deploy" -maxdepth 1 -type f ! -name '*.tar.gz*' -exec cp {} /tmp/main/ \;
sed -i '/text\/event-stream/d' /tmp/main/Caddyfile.template
grep -q encode /tmp/main/Caddyfile.template && ! grep -q event-stream /tmp/main/Caddyfile.template \
  || fail "the Caddyfile of main is not the template with no match of text/event-stream"
run 0 sh /tmp/main/install.sh "$archive"
await_server
start_stub
stream_case gzip ''
stop_stub

step "install.sh, the step of the upgrade, gives the instance the compression of the template"
run 0 sh "$deploy/install.sh" "$archive"
await_server
# Decompresses /tmp/body with gzip and compares the result with the file $1. A damaged body makes gzip fail.
decompressed_body_is() { gzip -dc /tmp/body > /tmp/plain && cmp -s /tmp/plain "$1"; }
read_through_proxy "$script" -H 'Accept-Encoding: gzip'
[ "$(header_value content-encoding)" = gzip ] || fail "the Web script is not compressed"
decompressed_body_is "/opt/storyos/current/web$script" || fail "the decompressed Web script is not the script"
proxied_cache=$(header_value cache-control)
curl -fsS -D /tmp/headers -o /dev/null "http://127.0.0.1:3000$script"
[ "$proxied_cache" = "$(header_value cache-control)" ] || fail "Caddy changed the cache header of the Web script"
read_through_proxy "$script"
[ -z "$(header_value content-encoding)" ] || fail "a request with no Accept-Encoding got a compressed Web script"
cmp -s /tmp/body "/opt/storyos/current/web$script" || fail "the plain Web script is not the script"
read_through_proxy / -H 'Accept-Encoding: gzip'
[ "$(header_value content-encoding)" = gzip ] || fail "the HTML document is not compressed"
decompressed_body_is /opt/storyos/current/web/index.html || fail "the decompressed HTML document is not index.html"
read_through_proxy /api/v1/protocol -H 'Accept-Encoding: gzip'
[ "$(header_value content-encoding)" = gzip ] || fail "the JSON response is not compressed"
curl -fsS -o /tmp/direct.json http://127.0.0.1:3000/api/v1/protocol
decompressed_body_is /tmp/direct.json || fail "the decompressed JSON response is not the response"

step "Caddy compresses an event stream, and each event leaves Caddy when the Server sends it"
start_stub
stream_case gzip gzip
# The compression keeps the bytes that it sent before, so the second event costs less than one half of its text.
second_wire=$((wire - first_wire))
[ $((2 * second_wire)) -lt "$(wc -c < /tmp/watch-event-2)" ] \
  || fail "the second event has $second_wire bytes on the wire, not less than one half of its text"
stream_case zstd zstd
stream_case '' ''
stop_stub

step "At a full pool of the Server, the sessions of the runtime role stay in the limit $connection_limit (ADR 0114)"
full_pool_step

step "With a maximum of the Server above the limit, the database refuses a connection of the full pool"
over_limit_step

step "backup.sh removes the dumps older than 14 days, and a failed dump keeps the older dumps"
install -m 600 /dev/null /var/backups/storyos/storyos-old.dump
install -m 600 /dev/null /var/backups/storyos/storyos-recent.dump
touch -d '15 days ago' /var/backups/storyos/storyos-old.dump
touch -d '13 days ago' /var/backups/storyos/storyos-recent.dump
run 0 sh "$deploy/backup.sh"
[ ! -e /var/backups/storyos/storyos-old.dump ] && [ -e /var/backups/storyos/storyos-recent.dump ] \
  || fail "backup.sh did not remove only the old dump"
[ -z "$(find /var/backups/storyos -type f ! -perm 600)" ] || fail "a dump does not have mode 600"
cp -a /etc/storyos /tmp/broken-etc
sed -i 's/^STORYOS_DATABASE_PORT=.*/STORYOS_DATABASE_PORT=1/' /tmp/broken-etc/instance.env
dumps=$(ls /var/backups/storyos)
run 1 env STORYOS_ETC=/tmp/broken-etc sh "$deploy/backup.sh"
[ "$(ls /var/backups/storyos)" = "$dumps" ] || fail "a failed dump changed the dumps"

step "backup-status.sh fails with no dump and with a dump older than 48 hours, and passes with a dump of today"
install -d -m 700 /tmp/status-dumps
run 1 env STORYOS_BACKUP_DIR=/tmp/status-dumps sh "$deploy/backup-status.sh"
grep -q 'no dump is in /tmp/status-dumps' /tmp/last || fail "backup-status.sh gave no reason for no dump"
grep -q '^No finished run of storyos-backup.service is recorded since the start of the host$' /tmp/last \
  || fail "backup-status.sh did not say that no run of the unit is recorded"
install -m 600 /dev/null /tmp/status-dumps/storyos-old.dump
touch -d '49 hours ago' /tmp/status-dumps/storyos-old.dump
run 1 env STORYOS_BACKUP_DIR=/tmp/status-dumps sh "$deploy/backup-status.sh"
grep -q '^The newest dump: /tmp/status-dumps/storyos-old.dump, 0 bytes, written at ' /tmp/last \
  || fail "backup-status.sh did not print the old dump"
grep -q 'the newest dump is older than 48 hours' /tmp/last || fail "backup-status.sh gave no reason for the old dump"
run 0 systemctl start storyos-backup.service
# The installed copy is the status command of the manual.
run 0 sh /opt/storyos/deploy/backup-status.sh
grep -q '^The last run of storyos-backup.service: result success, end [A-Z][a-z][a-z] 20' /tmp/last \
  || fail "backup-status.sh did not print the result of the unit"
newest=$(ls -t /var/backups/storyos/storyos-*.dump | head -n 1)
written=$(date -u -d "@$(stat -c %Y "$newest")" +%Y-%m-%dT%H:%M:%SZ)
grep -q "^The newest dump: $newest, $(stat -c %s "$newest") bytes, written at $written$" /tmp/last \
  || fail "backup-status.sh did not print the dump of today"
# A failed run of the unit does not make the status fail while a dump of today exists.
cp -a /etc/storyos/instance.env /tmp/status-instance.env
sed -i 's/^STORYOS_DATABASE_PORT=.*/STORYOS_DATABASE_PORT=1/' /etc/storyos/instance.env
run 1 systemctl start storyos-backup.service
cp -a /tmp/status-instance.env /etc/storyos/instance.env
run 0 sh "$deploy/backup-status.sh"
grep -q '^The last run of storyos-backup.service: result exit-code, end ' /tmp/last \
  || fail "backup-status.sh did not print the failed result of the unit"

step "upgrade.sh with no open Run, and a second run"
run 0 sh "$deploy/upgrade.sh" "$archive"
[ "$(grep -c '^No Run is open$' /tmp/last)" = 2 ] || fail "upgrade.sh did not read the open Runs two times"
status_line=$(grep -n '^The newest dump: ' /tmp/last | cut -d : -f 1)
backup_line=$(grep -n '^Backup: ' /tmp/last | cut -d : -f 1)
[ -n "$status_line" ] && [ "$status_line" -lt "$backup_line" ] \
  || fail "upgrade.sh did not print the status before the backup"
run 0 sh "$deploy/upgrade.sh" "$archive"

step "upgrade.sh continues and makes a dump when the status of the backup fails"
install -d -m 700 /tmp/no-dumps
run 0 env STORYOS_BACKUP_DIR=/tmp/no-dumps sh "$deploy/upgrade.sh" "$archive"
grep -q 'no dump is in /tmp/no-dumps' /tmp/last || fail "upgrade.sh did not print the failed status"
grep -q '^The status of the backup failed. The upgrade continues and makes a new dump$' /tmp/last \
  || fail "upgrade.sh did not say that it continues"
grep -q '^Backup: /tmp/no-dumps/storyos-' /tmp/last || fail "upgrade.sh did not make a dump after the failed status"
current=$(readlink -f /opt/storyos/current)

# Makes the archive /tmp/<$1>/storyos-linux-x86_64-<$1>.tar.gz of the current package, with a storyos-storage that
# is the shell script $2.
storage_package() {
  package=storyos-linux-x86_64-$1
  mkdir "/tmp/$1"
  cp -a "$(readlink -f /opt/storyos/current)" "/tmp/$1/$package"
  printf '#!/bin/sh\n%s\n' "$2" > "/tmp/$1/$package/storyos-storage"
  (cd "/tmp/$1" && tar -czf "$package.tar.gz" "$package" && sha256sum "$package.tar.gz" > "$package.tar.gz.sha256")
}

step "upgrade.sh with a package that storyos-storage refuses on each run keeps the old package"
storage_package refused 'echo STORYOS_STORAGE_ACTIVATION=Refused; exit 1'
run 1 sh "$deploy/upgrade.sh" /tmp/refused/storyos-linux-x86_64-refused.tar.gz
[ "$(grep -c '^STORYOS_STORAGE_ACTIVATION=Refused$' /tmp/last)" = 2 ] \
  || fail "upgrade.sh did not run storyos-storage two times"
[ "$(readlink -f /opt/storyos/current)" = "$current" ] || fail "the refused upgrade changed the link"
curl -fsS -o /dev/null http://127.0.0.1:3000/api/v1/protocol || fail "the old package does not answer"

# A package of this build refuses each database of an earlier package (the ledger of #1852), so the upgrade line
# comes from a storyos-storage that prints it.
step "upgrade.sh accepts the upgrade line of storyos-storage"
storage_package upgraded \
  "printf '%s\n' STORYOS_STORAGE_ACTIVATION=Active 'STORYOS_STORAGE_UPGRADE=from 2 files to 3 files'"
run 0 sh "$deploy/upgrade.sh" /tmp/upgraded/storyos-linux-x86_64-upgraded.tar.gz
grep -q '^STORYOS_STORAGE_UPGRADE=from 2 files to 3 files$' /tmp/last || fail "upgrade.sh did not print the upgrade line"
[ "$(readlink -f /opt/storyos/current)" = /opt/storyos/releases/upgraded ] || fail "the upgrade did not change the link"
curl -fsS -o /dev/null http://127.0.0.1:3000/api/v1/protocol || fail "the upgraded package does not answer"

# A second run of a committed upgrade answers Active, so this fake fails only on its first run.
step "upgrade.sh continues when the second run of storyos-storage answers Active"
storage_package lost '[ -f /tmp/lost/ran ] || { : > /tmp/lost/ran; echo "the connection ended"; exit 1; }
echo STORYOS_STORAGE_ACTIVATION=Active'
run 0 sh "$deploy/upgrade.sh" /tmp/lost/storyos-linux-x86_64-lost.tar.gz
grep -q '^the connection ended$' /tmp/last || fail "upgrade.sh did not print the output of the first run"
[ "$(readlink -f /opt/storyos/current)" = /opt/storyos/releases/lost ] || fail "the upgrade did not change the link"
curl -fsS -o /dev/null http://127.0.0.1:3000/api/v1/protocol || fail "the new package does not answer"

# Runs the SQL of the standard input as the login $1 with the password $2.
login_sql() { PGPASSWORD=$2 psql -X -q -At -v ON_ERROR_STOP=1 -h 127.0.0.1 -d postgres -U "$1"; }
superuser_sql() { login_sql postgres "$(cat /etc/storyos/secrets/database-admin-password)"; }
# Prints the SQL that inserts the Run $1 with the status $2, wakeup_pending $3, and the settlement kind $4 (or none).
# The replica role skips the foreign keys.
run_sql() {
  settlement=NULL
  [ -z "${4:-}" ] || settlement="jsonb_build_object('kind', '$4')"
  printf '%s\n' "SET session_replication_role = replica;" \
    "INSERT INTO storyos.agent_runs (owner_user_id, project_id, run_id, project_agent_id, grant_id,
       project_model_use_binding_revision, status, model_registration_revision, run_kind, wakeup_pending, settlement)
     VALUES (gen_random_uuid(), gen_random_uuid(), '$1', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
       '$2', gen_random_uuid(), 'memory_capture', $3, $settlement);"
}
wakeup_pending=true
no_wakeup_pending=false
server_pid() { cat /run/fake-systemd/storyos-server.pid; }
# Proves that the package $1 is in use and that the Server and the Worker run.
old_package_runs() {
  [ "$(readlink -f /opt/storyos/current)" = "$1" ] || fail "upgrade.sh changed the link"
  curl -fsS -o /dev/null http://127.0.0.1:3000/api/v1/protocol || fail "the old package does not answer"
  systemctl is-active --quiet storyos-worker.service || fail "the Worker does not run"
}
paused_run=018f0000-0000-7001-8000-0000002271a1
cancelling_run=018f0000-0000-7001-8000-0000002271a2
cancelled_run=018f0000-0000-7001-8000-0000002271a3
completed_run=018f0000-0000-7001-8000-0000002271a4
late_run=018f0000-0000-7001-8000-0000002271a5
waiting_run=018f0000-0000-7001-8000-0000002271a6
recovery_paused_run=018f0000-0000-7001-8000-0000002271a7
storage_package guarded 'echo STORYOS_STORAGE_ACTIVATION=Active'
guarded=/tmp/guarded/storyos-linux-x86_64-guarded.tar.gz

step "upgrade.sh changes nothing while a Run is open, also with an admin login that Row Level Security limits"
# This login has no BYPASSRLS, as the admin login of a hosted database, so its read must use the Worker scope.
check_password=c$(openssl rand -hex 12)
superuser_sql <<SQL
CREATE ROLE storyos_check_admin LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$check_password';
GRANT storyos_owner TO storyos_check_admin WITH INHERIT TRUE;
SQL
cp -a /etc/storyos /tmp/check-etc
sed -i 's/^STORYOS_DATABASE_ADMIN_USER=.*/STORYOS_DATABASE_ADMIN_USER=storyos_check_admin/' /tmp/check-etc/instance.env
printf '%s\n' "$check_password" > /tmp/check-etc/secrets/database-admin-password
{
  run_sql "$paused_run" paused "$no_wakeup_pending"
  run_sql "$cancelling_run" cancelled "$wakeup_pending"
  run_sql "$cancelled_run" cancelled "$no_wakeup_pending"
  run_sql "$completed_run" completed "$wakeup_pending"
  run_sql "$waiting_run" waiting "$no_wakeup_pending" outcome_unknown
  run_sql "$recovery_paused_run" paused "$no_wakeup_pending" unknown_create_successor
} | superuser_sql
[ "$(echo 'SELECT count(*) FROM storyos.agent_runs;' | superuser_sql)" -ge 6 ] || fail "the Runs of the step are absent"
[ "$(echo 'SELECT count(*) FROM storyos.agent_runs;' | login_sql storyos_check_admin "$check_password")" = 0 ] \
  || fail "Row Level Security does not limit the check login, so the step cannot find a read that it hides"
before=$(server_pid)
link=$(readlink -f /opt/storyos/current)
run 1 env STORYOS_ETC=/tmp/check-etc sh "$deploy/upgrade.sh" "$guarded"
grep -q "^[0-9a-f-]* $paused_run memory_capture paused$" /tmp/last || fail "upgrade.sh did not print the paused Run"
grep -q "^[0-9a-f-]* $cancelling_run memory_capture cancelled$" /tmp/last \
  || fail "upgrade.sh did not print the cancelled Run with a cancellation duty"
! grep -q -e "$cancelled_run" -e "$completed_run" -e "$waiting_run" -e "$recovery_paused_run" /tmp/last \
  || fail "upgrade.sh printed a Run that is not open"
grep -q 'the upgrade changed nothing, because a Run is open' /tmp/last || fail "upgrade.sh gave no reason"
[ ! -e /opt/storyos/releases/guarded ] || fail "upgrade.sh with an open Run installed the package"
[ "$(server_pid)" = "$before" ] || fail "upgrade.sh with an open Run stopped the Server"
old_package_runs "$link"

step "upgrade.sh changes nothing when the read of the open Runs fails"
cp -a /tmp/check-etc /tmp/no-read-etc
# The database of the check trusts each local connection, so a closed port makes the read fail.
sed -i 's/^STORYOS_DATABASE_PORT=.*/STORYOS_DATABASE_PORT=1/' /tmp/no-read-etc/instance.env
run 1 env STORYOS_ETC=/tmp/no-read-etc sh "$deploy/upgrade.sh" "$guarded"
grep -q 'the read of the open Runs failed, so the upgrade changed nothing' /tmp/last || fail "no message for the read"
[ ! -e /opt/storyos/releases/guarded ] || fail "upgrade.sh with a failed read installed the package"
[ "$(server_pid)" = "$before" ] || fail "upgrade.sh with a failed read stopped the Server"
old_package_runs "$link"

step "upgrade.sh --allow-open-runs prints the open Runs at the two reads and continues"
run 0 sh "$deploy/upgrade.sh" --allow-open-runs /tmp/upgraded/storyos-linux-x86_64-upgraded.tar.gz
[ "$(grep -c " $paused_run memory_capture paused$" /tmp/last)" = 2 ] || fail "upgrade.sh did not print the Run two times"
[ "$(readlink -f /opt/storyos/current)" = /opt/storyos/releases/upgraded ] || fail "the upgrade did not change the link"
curl -fsS -o /dev/null http://127.0.0.1:3000/api/v1/protocol || fail "the upgraded package does not answer"
echo "DELETE FROM storyos.agent_runs WHERE run_id::text LIKE '018f0000-0000-7001-8000-0000002271a_';" | superuser_sql

# This systemctl runs /tmp/at-stop.sql one time at the stop of the services, which is between the two reads.
mv /usr/local/bin/systemctl /usr/local/bin/systemctl.fake
cat > /usr/local/bin/systemctl <<'WRAPPER'
#!/bin/sh
if [ "$1" = stop ] && [ -f /tmp/at-stop.sql ]; then
  PGPASSWORD=$(cat /etc/storyos/secrets/database-admin-password) psql -X -q -At -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -d postgres -U postgres -f /tmp/at-stop.sql
  rm /tmp/at-stop.sql
fi
exec /usr/local/bin/systemctl.fake "$@"
WRAPPER
chmod 755 /usr/local/bin/systemctl

step "upgrade.sh starts the old package again when a Run opens before the stop of the services"
run_sql "$late_run" queued "$no_wakeup_pending" > /tmp/at-stop.sql
run 1 sh "$deploy/upgrade.sh" "$guarded"
[ ! -f /tmp/at-stop.sql ] || fail "upgrade.sh did not stop the services"
grep -q '^No Run is open$' /tmp/last || fail "the first read did not print its result"
grep -q " $late_run memory_capture queued$" /tmp/last || fail "the second read did not print the Run"
grep -q 'a Run started before the stop of the services' /tmp/last || fail "upgrade.sh gave no reason"
old_package_runs /opt/storyos/releases/upgraded
echo "DELETE FROM storyos.agent_runs WHERE run_id = '$late_run';" | superuser_sql

step "upgrade.sh starts the old package again when the second read of the open Runs fails"
echo 'ALTER ROLE storyos_check_admin NOLOGIN;' > /tmp/at-stop.sql
run 1 env STORYOS_ETC=/tmp/check-etc sh "$deploy/upgrade.sh" "$guarded"
[ ! -f /tmp/at-stop.sql ] || fail "upgrade.sh did not stop the services"
grep -q '^No Run is open$' /tmp/last || fail "the first read did not print its result"
grep -q 'the read of the open Runs failed. The package' /tmp/last || fail "no message for the second read"
old_package_runs /opt/storyos/releases/upgraded
mv /usr/local/bin/systemctl.fake /usr/local/bin/systemctl
echo 'ALTER ROLE storyos_check_admin LOGIN;' | superuser_sql

step "The units pass systemd-analyze verify"
systemd-analyze verify /etc/systemd/system/storyos-server.service /etc/systemd/system/storyos-worker.service \
  /etc/systemd/system/storyos-backup.service /etc/systemd/system/storyos-backup.timer

step "No secret is in the output of a script or in a process argument"
kill "$watcher" || fail "the watcher of ps stopped before the end"
grep -q 'storyos-storage' /tmp/ps || fail "the watcher of ps saw no run of storyos-storage"
for name in database-admin-password model-key web-search-key challenge-secret session-token runtime-password; do
  value=$(cat "/etc/storyos/secrets/$name")
  ! grep -qF -- "$value" /tmp/output /tmp/ps || fail "the secret $name is in the output or in ps"
done
for line in 1 2 3 4 5 6; do
  ! grep -qF -- "$(sed -n "${line}p" /check/secrets)" /tmp/output /tmp/ps || fail "test secret $line is visible"
done
# The URLs have the admin password in the percent encoding of lib.sh.
encoded=$(sed -n 1p /check/secrets | tr -d '\n' | od -An -v -tx1 | tr -d ' \n' | sed 's/../%&/g')
! grep -qiF -- "$encoded" /tmp/output /tmp/ps || fail "the encoded admin password is visible"
echo "The scripts of the personal instance passed their checks"
