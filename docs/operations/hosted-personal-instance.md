# Operate the Hosted Personal Instance

The personal instance of the author is the first deployment of StoryOS that holds data ([ADR 0104](../adr/0104-run-the-personal-instance-of-the-author-on-the-hosted-topology-with-a-proxy-password-the-model-key-on-the-server-and-a-frozen-baseline.md)). It has one hosted PostgreSQL 17 project and one Ubuntu 24.04 VPS (`x86_64`, 1 GB of memory) with the packaged Server, the packaged Worker, and Caddy. The scripts are in `deploy/personal-instance/`. This document gives the order of the steps. [Operate the Production Web Package](production-web.md) gives the package and the Server profiles.

The repository is public. Do not write the address of the VPS, the Host, the reference of the database project, a connection string, or a secret into a file of the repository, a commit, a pull request, or a comment. Each script takes these values from a parameter or from a file below `/etc/storyos/`.

## The layout on the VPS

| Path | Contents |
| --- | --- |
| `/opt/storyos/releases/<commit>/` | One release package. `<commit>` is the first 12 characters of the source commit. |
| `/opt/storyos/current` | The link to the package in use. Only `install.sh` (the first time) and `upgrade.sh` change it. |
| `/opt/storyos/deploy/` | The copy of `backup.sh` and `lib.sh` that the timer of the backup runs, and `backup-status.sh`, the status command of the backups. |
| `/etc/storyos/instance.env` | The parameters of the instance: the Host, the user name of the proxy, the database host, port, and name, the two user names of the pooler, and TLS. No value is a secret. |
| `/etc/storyos/secrets/` | One file for each secret. |
| `/etc/storyos/proxy-auth.caddy` | The user name of the proxy and the hash of its password, which the Caddyfile imports. It belongs to `caddy`. |
| `/etc/storyos/server.env` | The settings of the Server that systemd reads: the runtime URL, the session, and the session secret (`STORYOS_CHALLENGE_SECRET`). |
| `/etc/storyos/worker.env` | The env file of the Worker (`STORYOS_ENV_FILE`, ADR 0050): the runtime URL, the model key, and the web search key. It belongs to the user `storyos-worker` of the Worker. The Server runs as the user `storyos`, which cannot read it. |
| `/etc/storyos/user-id` | The ID of the one User. |
| `/var/backups/storyos/` | The daily dumps of the last 14 days. |

Each file of `/etc/storyos/` and each dump has mode 600. The service user `storyos` has no login shell. The units are `storyos-server.service`, `storyos-worker.service`, `storyos-backup.service`, and `storyos-backup.timer`. Their logs go to the journal: `journalctl -u storyos-server`.

The Server listens on `127.0.0.1:3000` in the public HTTPS profile, with `STORYOS_WORKER=0`. The Worker has the real model route (ADR 0104). Caddy asks for the proxy password on each path, sends HSTS, and redirects port 80 to `https`. It compresses the document, the style sheet, the Web script, the JSON responses, and the event streams (the Run Watch and the Project Activity Stream) with zstd or gzip. Each event goes to the browser when the Server sends it, also compressed (ADR 0113). The URLs of the binaries have `sslmode=require`. `psql`, `pg_dump`, and `pg_restore` of the scripts use `sslmode=verify-full` with `sslrootcert=system`.

## The certificate of the database

The hosted database gives a certificate chain with a private root. Thus the operating system of the VPS must trust that root before the first activation. Do not set `SSL_CERT_FILE` for the Worker: it would remove the roots that the model route needs.

1. Download the root certificate from the database settings page of the provider over HTTPS.
2. On the Mac, write down its SHA-256 fingerprint:

   ```sh
   openssl x509 -in <certificate file> -noout -fingerprint -sha256
   ```

3. `push.sh` copies the file to the VPS as `storyos-deploy/database-ca.crt`. On the VPS, run the same command on that file, and compare the two fingerprints. They must be equal.
4. `install.sh` puts the file into `/usr/local/share/ca-certificates/` and runs `update-ca-certificates`.
5. Check that the certificate chain and the host name verify with the trust store, with the host and the port of `instance.env`. The line `Verify return code: 0 (ok)` must appear:

   ```sh
   openssl s_client -starttls postgres -connect <database host>:<port> -verify_hostname <database host> -verify_return_error < /dev/null
   ```

## A new instance

The steps that have **(author)** need a secret of the author or an account of the author. Only the author does them. An agent gives the commands and does not run them on the VPS.

1. **(author)** Make the database project of the provider in the region nearest to the VPS. Note the host and the port of the session pooler and the project reference. The user names of the pooler are `postgres.<project reference>` and `storyos_runtime.<project reference>`.
2. **(author)** Point the DNS name of the instance to the VPS. Use a DNS record with no CDN proxy ([production-web.md](production-web.md), "Public HTTPS edge").
3. On the Mac, in a clean checkout of the release commit, build the Linux package:

   ```sh
   make release-package-linux
   ```

4. **(author)** Copy the archive, its checksum, the scripts, and the certificate to the VPS:

   ```sh
   deploy/personal-instance/push.sh target/storyos-linux-x86_64-<commit>.tar.gz <user>@<VPS address> <SSH port> <certificate file>
   ```

5. **(author)** On the VPS, run `install.sh` with the command that `push.sh` prints. The first run writes `/etc/storyos/instance.env` from `instance.env.example` and stops. Set each value in that file with `sudo editor /etc/storyos/instance.env`.
6. **(author)** Run `install.sh` again. It installs Caddy and the PostgreSQL 17 client from their package sources, makes the service user and the directories, extracts the package, and writes the units. It stops because the secrets are absent.
7. **(author)** Run `sudo sh storyos-deploy/secrets.sh` in a terminal. It asks for the password of the database admin login, the password of the proxy, the model key, and the web search key, with no echo. It makes the session secret (`challenge-secret`), the session token, and the password of the runtime role with `openssl rand`.
8. **(author)** Run `install.sh` a third time. It writes `server.env`, `worker.env`, and the Caddyfile, and Caddy gets the certificate of the Host. When `/etc/caddy/Caddyfile` has an earlier site, the script keeps a copy as `/etc/caddy/Caddyfile.before-storyos`. The scripts do not remove an earlier deployment.
9. **(author)** Run `sudo sh storyos-deploy/activate.sh`. It runs `storyos-storage` of the package with the admin URL until the Storage Activation is `Active`, sets the password of the runtime role, makes the one User row with the admin connection, and starts the two services. The first Create Project needs only the User row.
10. **(author)** Open `https://<Host>` in Google Chrome, and give the user name and the password of the proxy. The page sets the session cookie.

A second run of `install.sh`, `secrets.sh`, or `activate.sh` changes nothing that is correct.

To write one secret again, run `secrets.sh <name>` and then `install.sh`. The names are `database-admin-password`, `proxy-password`, `model-key`, `web-search-key`, `challenge-secret`, `session-token`, and `runtime-password`. For `runtime-password`, run `activate.sh` before `install.sh`, so that the role has the new password before the services restart with it. After `session-token`, remove the cookies of the Host in each browser, because the Server issues no cookie to a request with the old token.

## The session

The session token is the value of the `storyos_session` cookie. The Server issues the cookie on each document GET with the correct Host and no cookie. Thus the proxy password is the only gate in front of the session of the author.

The Server keeps the binding of the session in its memory. The start of the process makes the binding with an expiry of 8 hours. Each document GET with the matching cookie or with no cookie sets the expiry to 8 hours after that GET. A restart of the Server makes a new binding with the same token, so a cookie stays correct.

## The upgrade

1. On the Mac, run `make check-full` one time on the release commit ([Delivery](../agents/delivery.md#check-evidence-line)). After a fix, the whole check does not run again unless the fix has `area=whole`, so the release commit can be later than the commit of the whole check. Then build the new Linux package, and run `push.sh` with the new archive.
2. **(author)** On the VPS, run `sudo sh storyos-deploy/upgrade.sh storyos-deploy/<archive>`.
3. **(author)** On the VPS, run the `install.sh` command that `push.sh` prints. `upgrade.sh` does not write the Caddyfile, and `install.sh` writes it from the template of the new scripts and reloads Caddy. When the Caddyfile changes, `install.sh` also restarts the Server and the Worker. When nothing changed, the run changes nothing. `make verify-personal-instance` runs this step on an instance with the Caddyfile that does not compress the event streams (ADR 0113).

`upgrade.sh` reads the open Runs, verifies the SHA-256, extracts the package, and checks its Web root. It then stops the Worker and the Server, reads the open Runs again, prints the status of the backups with `backup-status.sh`, makes one dump with `backup.sh`, runs `storyos-storage` of the new package, changes the link `/opt/storyos/current`, and starts the two services. When `storyos-storage` fails, the script runs it a second time, because the edge can commit and lose its result: a second run of a committed upgrade answers `Active`, and the script continues with the new package. A failed status does not stop the upgrade, because the upgrade makes a new dump. When the backup fails, or `storyos-storage` fails on the second run too, the script starts the old package again and exits with an error. The earlier package stays in `/opt/storyos/releases/`.

When a Run is open at the first read, the script prints the Project ID, the Run ID, the kind, and the status of each open Run, changes nothing, and exits with an error. An open Run is a Run that is queued, claimed, or paused, or a cancelled Run whose cancellation duty the Worker did not do. A `waiting` Run and a Run that the recovery of an unknown model result paused do not stop the upgrade, because nothing continues them. Then wait for each Run to end, or stop it in the panel, and run the upgrade again. A paused Run continues with a message of the author, or stops in the panel. `upgrade.sh --allow-open-runs <archive>` continues with the open Runs. After the upgrade, the new package refuses at its admission each of them whose Model Registration it removed, and the work of that Run is lost (ADR 0097). A Run whose Create Attempt was claimed and has no Decision and no recovery mark is not refused: the Worker claims it again and again. Thus do not use the option on the instance. After an upgrade that removes the Model Registration of a Project, the background work of the Project (a capture, a consolidation pass, and an intent pass) does not start: each start is refused, and no Run is made. The next Run of the author binds the Project to the new Registration, and then the background work starts with no other action (ADR 0097). When the first read fails, the script changes nothing and exits with an error. The second read finds a Run that started between the two reads. When the second read fails, or when it finds an open Run and the option is absent, the script starts the old package again and exits with an error.

The edge of `storyos-storage` applies the new migrations (ADR 0104). After the edge, it prints a second line `STORYOS_STORAGE_UPGRADE=from <n> files to <m> files`. After a migration, the old package cannot use the database. To go back to the old package after that, restore the dump of the upgrade into a new database project ("The restore"), and before you start the services, point the link to the old package: `sudo ln -sfn /opt/storyos/releases/<old commit> /opt/storyos/current`.

## The backup

`storyos-backup.timer` starts `/opt/storyos/deploy/backup.sh` each day at 03:00 UTC, and after a start of the VPS when that time is missed. The script makes one `pg_dump` of the schema `storyos` in the custom format with the admin connection. It writes the dump to `/var/backups/storyos/storyos-<UTC time>.dump` with mode 600, and it then removes each dump that is older than 14 days. A failed dump leaves the older dumps and makes the unit fail.

```sh
sudo sh /opt/storyos/deploy/backup-status.sh
systemctl list-timers storyos-backup.timer
journalctl -u storyos-backup
sudo /opt/storyos/deploy/backup.sh
```

`backup-status.sh` prints the result and the end time of the last run of `storyos-backup.service`, and the time and the size of the newest dump. It exits with an error when no dump exists, or when the newest dump is older than 48 hours, which is two runs of the timer. A failed result of the unit does not make it fail while the newest dump is new enough. Then read `journalctl -u storyos-backup`. `install.sh` copies the script to `/opt/storyos/deploy/`.

The dump is a backup of the whole instance, and not Project Restore. The dumps stay only on the VPS, and the hosted project is the copy of the data on another host.

## The release inventory

Use [the inventory command](../../scripts/release_inventory.py) on demand with Python 3.11 or later and the PostgreSQL 17 client. Run it on the VPS outside a backup or upgrade so the files stay the same. Keep its JSON on the host. The deployment scripts do not install this tool.

1. On the Mac, use the trusted StoryOS checkout. Set `commit` to the full ID of the approved release that supplies the tool. Set `port` and `destination` to the SSH port and destination that you use for `push.sh`. Copy the tracked script. Keep the SHA-256 value on the Mac.

   ```sh
   file=$(mktemp)
   git show "$commit:scripts/release_inventory.py" >"$file" &&
     shasum -a 256 "$file" &&
     scp -P "$port" "$file" "$destination:storyos-inventory.py"
   rm "$file"
   ```

2. On the VPS, set `digest` to the SHA-256 value from the Mac. Put the copy in a file that only root can change. Verify that copy before use. Stop on any failure. The copy in `/run` does not stay through a reboot.

   ```sh
   sudo install -o root -g root -m 600 "$HOME/storyos-inventory.py" /run/storyos-inventory.py &&
     printf '%s  /run/storyos-inventory.py\n' "$digest" | sudo sha256sum --check -
   ```

3. Read the backup status, the inventory and the total journal use separately. The inventory runs no installed release binary and no SQL.

   ```sh
   sudo sh /opt/storyos/deploy/backup-status.sh
   sudo /usr/bin/python3 -I -B /run/storyos-inventory.py
   sudo journalctl --disk-usage
   ```

The target of `/opt/storyos/current` gives the active release. Use `--rollback` with the 12-character release ID from the last verified switch. Its default is `unspecified`. A rollback reference records a package to keep. After a migration it can need a restore into a new database. For each known dump, give its file name with `--daily` from the timer record or `--upgrade` from the upgrade record. Both scripts use the same name format. A date alone cannot identify a release or an upgrade. The next command uses fictional values.

```sh
sudo /usr/bin/python3 -I -B /run/storyos-inventory.py --rollback 0123456789ab \
  --daily storyos-20261219T030000.000000001Z.dump \
  --upgrade storyos-20261219T090000.000000002Z.dump
```

- `unique_bytes` counts regular file lengths once per device and inode in the releases tree and directly in the backup directory. It excludes directory and link overhead, archives outside these paths, database storage and the host journal. The journal also holds other services.
- At build time, `storyos-storage --print-identity` reads the packaged Storage Activation identity without a database connection. Only a call with no arguments can activate storage. `storage-identity.json` binds the identity to the package layout and file bytes. Keep the trusted archive and checksum. A local binding detects changes and does not authenticate an untrusted package.
- A verified package has the expected source prefix, binaries, layout and digest. The check requires read permission in each mode class and execute permission in each class for directories and binaries, from the installation root down. It can reject a more restrictive installation. It cannot prove access through parent directories, ACLs, host policies or mount options. A failed check gives `stale`. An old package without a descriptor gives `unknown`. Never add a descriptor by hand.
- The inventory uses `pg_restore` to read only the activation proof table. A compatible candidate matches all nine identity fields of the active proof. The match does not prove the whole dump loads. No match with all identities available gives `missing`. An unreadable or unrecognized proof, or a gap with unknown package identities, gives `unknown`.
- Multiple compatible releases give `selection: ambiguous` with all candidates. This alone does not fail the command. Keep each candidate. A release without a reference has an empty list. A matching dump of unknown origin gives `unclassified_backup`. Conflicting origin records give `conflicting_backup`. No result permits deletion.
- The command exits with a nonzero status for an unverified active or requested rollback package, a missing dump reference, no dumps, conflicting origins or a dump without a verified compatible package. The age flag is per dump. Keep using `backup-status.sh` for the service result and the age of the newest dump.

To test with fictional data in a clean local checkout, run `make release-package` and then `sh scripts/verify-personal-instance-restore.sh`. Use Python with assertions enabled. The drill checks a missing release first. It uses the matching copy for the restored Server and Worker. Check the original Chapter, the next save and the text of the human-readable export. Keep real dumps and exports out of this drill. To stop using the inventory, omit this command. The backup and restore formats, health checks and retention stay unchanged.

## The restore

`restore.sh` loads one dump into a database of a new database project. The database must have no schema `storyos`, and it must have all or none of the four roles of `0000_roles.sql`. The script does not examine other relations, because the dump loads only the schema `storyos`. It loads: the roles of `0000_roles.sql`, the schema `extensions` with `vector`, the dump, the grants outside the schema `storyos`, and the password of the runtime role. The dump holds the activation proof. Thus the Server of the same package starts with no run of `storyos-storage`.

1. **(author)** Make a new database project. The roles of PostgreSQL are in the cluster, so the database must be in a new project.
2. **(author)** Stop the services: `sudo systemctl stop storyos-worker storyos-server`.
3. **(author)** Set the database values of the new project in `/etc/storyos/instance.env`. Run `secrets.sh database-admin-password` for its admin password.
4. **(author)** Run `sudo sh storyos-deploy/restore.sh /var/backups/storyos/<dump>`. When the load fails, the transaction leaves no table, and a second run into the same database uses the roles of the first run.
5. **(author)** Run `install.sh`, which writes the new runtime URL, and start the services: `sudo systemctl start storyos-server storyos-worker`.

`make check-full` runs the same scripts in the drill `scripts/verify-personal-instance-restore.sh`: it writes one Chapter through the packaged Server, runs `backup.sh`, runs `restore.sh` into a second new database with the restore step of `scripts/lib/personal-instance-restore.sh`, prints the counts of that step, runs `scripts/restore-personal-instance-dump.sh` with the same dump, and checks the restored Chapter, the next save and its export. `make verify-personal-instance` runs the other scripts in an Ubuntu 24.04 container with the Linux package of the commit. It needs the network, and a fake `systemctl` starts the commands of the units, because a container has no systemd.

## The restore of a real dump

This procedure restores one dump of the instance on the Mac into a disposable local database, and it prints the count of the Projects, the count of the Chapters, and the time of the newest Revision. It changes nothing on the VPS and in the hosted database. The dump has the whole manuscript, so remove each copy of it at the end.

1. **(author)** On the VPS, copy the newest dump to the home directory of the SSH user: `sudo install -m 600 -o "$USER" /var/backups/storyos/<dump> ~/storyos-restore.dump`. `backup-status.sh` prints the name of the newest dump.
2. **(author)** On the Mac, copy it: `scp -P <SSH port> <user>@<VPS address>:storyos-restore.dump /tmp/storyos-restore.dump`. Then remove the copy on the VPS: `ssh -p <SSH port> <user>@<VPS address> rm storyos-restore.dump`.
3. **(author)** On the Mac, with Docker, run in the repository: `sh scripts/restore-personal-instance-dump.sh /tmp/storyos-restore.dump`. The script loads the dump with `restore.sh` into a container of the PostgreSQL image of the provider, and prints three lines: `Projects: <count>`, `Chapters: <count>`, and `Newest Revision: <UTC time or none>`. It prints no title, no text, and no secret, and the database publishes no port. At its end, also after an error, it removes its container and its work directory; when the removal fails, it prints the name of the container and the command that removes it, and exits with an error. When Docker does not run or the dump file is absent, it changes nothing. When the load fails, the script prints only `restore.sh did not load the dump`, because the output of the load can have text of the dump: copy the dump again, compare its size with the size that `backup-status.sh` prints, and run the script again.
4. **(author)** Remove the dump on the Mac: `rm /tmp/storyos-restore.dump`. The script does not remove it.

## The connection budget

The session pooler of the database project allows 15 connections of the runtime role ([ADR 0114](../adr/0114-give-the-connection-pool-a-maximum-and-let-a-store-operation-wait-for-a-connection.md)). `install.sh` writes the maximum of each connection pool, `STORYOS_DATABASE_MAX_CONNECTIONS`, and the budget is:

| Process | Connection pool | Listener connection | Sum |
| --- | --- | --- | --- |
| The Server (`server.env`, `STORYOS_WORKER=0`) | 8 | 1 | 9 |
| The Worker (`worker.env`) | 4 | 1 | 5 |
| Both | 12 | 2 | 14 |

- A request that finds no free connection in its pool waits for one. It does not open a connection above the maximum, and it does not get `503`.
- The pool of a Server with the in-process Worker counts one time more. The instance does not run it.
- The start gate of each process opens one short connection before its pool and its listener connection exist.
- A one-time command of the Worker binary is a third process. `--rebuild-passage-index` opens a pool with the maximum of `worker.env`. `--listen` opens a listener connection and a pool with the maximum of `worker.env`, and it uses one pooled connection for each read of the queue use. Each one also opens the short connection of its start gate. Before a one-time command, **(author)** stop the Worker: `sudo systemctl stop storyos-worker`. After the command, start it again: `sudo systemctl start storyos-worker`.

## The notification queue

The Worker and the Server each keep one listener connection with the runtime URL ([ADR 0112](../adr/0112-wake-the-worker-and-the-server-with-a-database-notification-and-push-the-run-read-to-the-page.md)): the Worker for `storyos_work`, and the Server for the Run Watches on `storyos_run`. The Server of the instance runs with `STORYOS_WORKER=0`, so it listens on `storyos_run` only. A listener connection must keep one database session, so the runtime URL must use the session pooler, and not a pooler in transaction mode. The listener connection opens no transaction. A listener connection writes each loss (`listener connection lost` with its `reason`), each completed `LISTEN` (`listener connection listens` with its `channel`), and a use of the notification queue above 0.1 (`notification queue use is high` with `queue_usage_permille`) to stderr of its process. Read these events in the journal of the service: `journalctl -u storyos-worker` or `journalctl -u storyos-server`.

A session of another client that listens and stays in one transaction holds back the cleanup of the notification queue. When the queue is full, PostgreSQL refuses each commit that sends a Wake Notification, and the Run start, the export request, and other writes fail. Do these steps when the log shows a high queue use or such failures:

1. **(author)** Find the warning of PostgreSQL in the log of the database project. PostgreSQL writes it when the queue is half full, and it names the process ID of a session that holds back the queue. Use only that process ID.
2. **(author)** With the admin connection, confirm that the session with that process ID is in a transaction: `SELECT pid, state, xact_start FROM pg_stat_activity WHERE pid = <process ID>;`. The `state` is `idle in transaction` or `active`, and `xact_start` is not empty.
3. **(author)** End that session: `SELECT pg_terminate_backend(<process ID>);`. Do not end a session that the warning does not name. The oldest open transaction of the database can be of a session that does not listen, and the end of that session cleans nothing.
4. **(author)** Read the use of the queue: `SELECT pg_notification_queue_usage();`. Confirm that the value falls. When it does not fall, the next warning names the next session: do steps 1 to 4 again.
5. A write that failed at its commit succeeds when the browser or the Worker sends it again after the use fell.

`storyos-worker --listen <seconds>` listens on `storyos_work` for the given number of seconds and claims no work. It prints one line to stdout for each completed `LISTEN`, with the time of the answer in UTC (`listen_completed at=<time>`). It prints one line for each Wake Notification, with the arrival time in UTC and the use of the queue (`wake_notification at=<time> queue_usage=<use>`). `--no-liveness` turns off the liveness statement. When it cannot read the use of the queue for a Wake Notification in 10 seconds, it stops with an error and a status that is not 0.

## Checklist of the acceptance run

Do these checks on the real instance in the acceptance run (S12-07), and record the result of each one with no secret:

1. The SHA-256 fingerprints of the certificate on the Mac and on the VPS are equal, and the `openssl s_client` check gives `Verify return code: 0 (ok)`.
2. `activate.sh` prints `STORYOS_STORAGE_ACTIVATION=Active` and `The Server answers on 127.0.0.1:3000`.
3. Each file of `/etc/storyos/` has mode 600: `sudo find /etc/storyos -type f ! -perm 600` prints nothing.
4. A request with no password gets `401` from Caddy: `curl -s -o /dev/null -w '%{http_code}' https://<Host>/api/v1/protocol`.
5. `http://<Host>/` redirects to `https`, and a response has the header `Strict-Transport-Security`.
6. In Google Chrome, after the proxy password: the home page opens, a new Project opens, a saved Chapter text stays after a reload, the Project Activity Stream shows a Run of the assistant, and a download of an export completes.
7. A Run uses the real model route, and the Worker log has no refusal of its settings: `journalctl -u storyos-worker`.
8. `sudo /opt/storyos/deploy/backup.sh` writes one dump, and `systemctl list-timers storyos-backup.timer` shows the next run.
9. The earlier deployment is removed, and `/etc/caddy/Caddyfile.before-storyos` is kept or removed by a decision of the author.
