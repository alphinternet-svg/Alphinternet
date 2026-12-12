# Alpha Network ISP — Backup and Disaster Recovery Runbook

**Target platform:** Ubuntu 24.04 LTS, PostgreSQL 16, FreeRADIUS 3.2, Redis
**Scope:** PostgreSQL custom dumps, FreeRADIUS SQL objects, Redis RDB snapshots, sanitized config snapshots, encrypted offsite copies, and weekly isolated restore drills.

## Recovery objectives

| Objective | Target | Measurement / escalation |
| --- | --- | --- |
| PostgreSQL / Redis / configuration RPO | 1 hour | Hourly timer target. Use the timestamp of the newest checksum-valid offsite set as the actual recovery point. A failed, delayed, or unsynced run means the objective is missed and must be escalated. No WAL/PITR stream is configured by these scripts. |
| Core database RTO | 4 hours | Measured restore time in `DR_VERIFY_PASS.restore_duration_seconds` is the dump-restore duration only; add host provisioning, application validation, and network cutover time when reporting actual service RTO. |
| Full bare-metal RTO | 8 hours | Objective for a pre-provisioned replacement host, tested credentials, and reachable offsite storage. Rehearse the full recovery separately from the weekly database drill. |
| Daily retention | 30 days | Local daily artifacts; configure an equal or longer object-storage lifecycle policy. |
| Hourly retention | 72 hours | Local hourly artifacts; offsite lifecycle policy is independent and must not delete the only valid daily copy. |

These are operational objectives, not guarantees. Backup success is not proven until checksums, artifact validation, offsite sync, and periodic isolated restore all succeed.

## 1. Install and prepare on Ubuntu 24.04

Use a dedicated production backup host or the application host with enough protected disk space. Keep the DR restore target on a separate, isolated PostgreSQL 16 host. The weekly DR service must not receive the production `DATABASE_URL`.

```bash
sudo apt update
sudo apt install --yes postgresql-16 postgresql-client-16 freeradius freeradius-postgresql \
  redis-server redis-tools gnupg python3 tar coreutils rclone
# Install only when BACKUP_OFFSITE_TARGET uses s3://
sudo apt install --yes awscli
sudo apt install --yes shellcheck
pg_dump --version
pg_restore --version
psql --version
freeradius -v
redis-server --version
```

Install the application/deployment checkout at `/opt/alpha-network` (or change the absolute paths in the systemd units), then prepare protected directories:

```bash
sudo install -d -o root -g root -m 0700 /var/backups/alpha-network/postgres
sudo install -d -o root -g root -m 0700 /etc/alpha-network
sudo chmod 0750 /opt/alpha-network/deploy/scripts/backup-alpha-production.sh
sudo chmod 0750 /opt/alpha-network/deploy/scripts/verify-dr-restore.sh
```

The scripts do not source the application `.env` file. Create the backup unit's root-only environment file and enter the actual values with an approved secret-management process:

```bash
sudo install -o root -g root -m 0600 /dev/null /etc/alpha-network/backup.env
sudoedit /etc/alpha-network/backup.env
```

Set at least:

```ini
DATABASE_URL=postgresql://backup_role:URL_ENCODED_PASSWORD@127.0.0.1:5432/alpha_network?sslmode=verify-full
REDIS_URL=rediss://redis-backup:URL_ENCODED_PASSWORD@127.0.0.1:6379/0
BACKUP_DIR=/var/backups/alpha-network/postgres
BACKUP_ENCRYPTION_PASSPHRASE=REPLACE_WITH_A_LONG_RANDOM_SECRET
BACKUP_OFFSITE_TARGET=s3://alpha-network-dr/production
BACKUP_OFFSITE_TOOL=auto
BACKUP_SYNC_ATTEMPTS=4
WIREGUARD_CONFIG_DIR=/etc/wireguard
FREERADIUS_SQL_CONFIG=/etc/freeradius/3.0/mods-enabled/sql
REDIS_CONFIG_FILE=/etc/redis/redis.conf
```

Use a PostgreSQL role with read access to the full database, including RADIUS relations and trigger definitions. Backups and sidecars are mode `0600`; the directory is mode `0700`. If `BACKUP_ENCRYPTION_PASSPHRASE` is set, all three data artifacts (dump, Redis RDB, and config archive) are encrypted with GPG AES-256 before publication. Keep the passphrase in an approved vault and escrow a recovery copy separately from the backup destination. Without a passphrase, artifacts are stored unencrypted; production offsite backups should normally be encrypted.

For `rclone`, provision a root-readable config outside `/root` (for example `/etc/alpha-network/rclone.conf`) and set `RCLONE_CONFIG=/etc/alpha-network/rclone.conf` in `backup.env`. Use a remote path such as `offsite:alpha-network/production`. For AWS CLI, install/configure the AWS CLI and set `AWS_SHARED_CREDENTIALS_FILE` and `AWS_CONFIG_FILE` to root-only files under `/etc/alpha-network`; use an `s3://bucket/path` target. The service is sandboxed with `ProtectHome=yes`. `BACKUP_OFFSITE_TOOL=auto` selects AWS CLI for `s3://` targets and rclone for rclone remote paths. The legacy `RCLONE_REMOTE` setting is still accepted as a fallback.

The Redis RDB is fetched with `redis-cli --rdb`; the command does not change application keys. The config archive redacts credential-like lines from Nginx, FreeRADIUS SQL, and Redis config files; Nginx TLS private-key directives are replaced with a `REPLACE_FROM_VAULT` path. WireGuard snapshots include only interface/peer topology fields; private and preshared keys are never archived. Recreate secrets from the vault during recovery.

## 2. Dry run, manual backup, and timer installation

The dry run validates CLI selection and prints the planned artifact classes without connecting to PostgreSQL/Redis or writing a backup:

```bash
sudo env BACKUP_DIR=/var/backups/alpha-network/postgres \
  /usr/bin/bash /opt/alpha-network/deploy/scripts/backup-alpha-production.sh --tier hourly --dry-run
sudo env BACKUP_DIR=/var/backups/alpha-network/postgres \
  /usr/bin/bash /opt/alpha-network/deploy/scripts/verify-dr-restore.sh --dry-run
```

For the first real backup, verify environment permissions and available disk, then run one controlled job:

```bash
sudo systemctl start alpha-backup-hourly.service
sudo systemctl --no-pager --full status alpha-backup-hourly.service
sudo journalctl -u alpha-backup-hourly.service --since "15 minutes ago" --no-pager
sudo find /var/backups/alpha-network/postgres -maxdepth 1 -type f -printf '%f %s bytes\n' | sort
```

A successful script run emits a JSON status line. Each artifact has a sibling `.sha256` manifest. The backup script verifies the PostgreSQL custom archive with `pg_restore --list`, verifies the Redis RDB and config tarball, and (when encrypted) decrypts into a private temporary directory and repeats validation before publishing. Offsite copies are retried with bounded exponential delay.

Install the hourly, daily, and weekly DR units:

```bash
cd /opt/alpha-network
sudo install -o root -g root -m 0644 deploy/systemd/alpha-backup-hourly.service /etc/systemd/system/
sudo install -o root -g root -m 0644 deploy/systemd/alpha-backup-hourly.timer /etc/systemd/system/
sudo install -o root -g root -m 0644 deploy/systemd/alpha-backup-daily.service /etc/systemd/system/
sudo install -o root -g root -m 0644 deploy/systemd/alpha-backup-daily.timer /etc/systemd/system/
sudo install -o root -g root -m 0644 deploy/systemd/alpha-dr-verify-weekly.service /etc/systemd/system/
sudo install -o root -g root -m 0644 deploy/systemd/alpha-dr-verify-weekly.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now alpha-backup-hourly.timer alpha-backup-daily.timer alpha-dr-verify-weekly.timer
systemctl list-timers --all 'alpha-*'
```

The timer schedules hourly backups, daily backups at approximately 02:15 UTC/local system time (subject to configured system timezone and random delay), and the restore drill Sunday at approximately 04:00. Set Ubuntu's timezone and NTP policy deliberately; timers use host local time.

## 3. Weekly isolated DR restore drill

Provision a separate PostgreSQL 16 DR restore server. Use a DR-only administrative URL with `CREATEDB` capability, stored in a separate root-only file:

```bash
sudo install -o root -g root -m 0600 /dev/null /etc/alpha-network/dr-verify.env
sudoedit /etc/alpha-network/dr-verify.env
```

Example (use the real isolated DR endpoint; URL-encode credentials):

```ini
BACKUP_DIR=/var/backups/alpha-network/postgres
DR_DATABASE_URL=postgresql://dr_restore_role:URL_ENCODED_PASSWORD@dr-postgres.internal:5432/postgres?sslmode=verify-full
DR_VERIFY_ISOLATED_TARGET=YES
BACKUP_ENCRYPTION_PASSPHRASE=REPLACE_WITH_THE_ESCROWED_BACKUP_SECRET
```

The DR script refuses to run without the explicit isolated-target acknowledgment and rejects an exact same-host match if a production `DATABASE_URL` is also present in the environment. Keep the weekly systemd environment file separate; do not put production `DATABASE_URL` in it. The script checksums the newest complete backup set, decrypts and validates PostgreSQL/Redis/config artifacts in a private temporary workspace, restores PostgreSQL to a unique `alpha_dr_verify_<timestamp>_*` database, verifies RADIUS relations, the four enabled (`tgenabled = 'O'`) immutability triggers, core row counts and foreign-key consistency, then drops the scratch database in a trap. It never restores Redis or writes to the live database.

Manual dry-run and drill:

```bash
sudo /usr/bin/bash /opt/alpha-network/deploy/scripts/verify-dr-restore.sh --dry-run
sudo systemctl start alpha-dr-verify-weekly.service
sudo systemctl --no-pager --full status alpha-dr-verify-weekly.service
sudo journalctl -u alpha-dr-verify-weekly.service --since "2 hours ago" --no-pager
```

Treat anything other than `DR_VERIFY_PASS` as a failed recovery control. Record the reported restore duration, checksum result, trigger count, core table counts, and corrective-action owner. Do not copy a production database URL into the DR unit to make the script pass; fix the isolated DR endpoint or its grants.

## 4. Bare-metal full-server restore

Declare an incident, identify the latest checksum-valid backup set, record its tier and timestamp, and verify that the offsite object is complete before replacing hardware. Keep the original failed host and disk images untouched where possible.

1. Install Ubuntu 24.04 LTS on replacement hardware. Patch it, restore networking/firewall/VPN access, synchronize time, mount protected backup storage, and install PostgreSQL 16, FreeRADIUS 3.2, Redis, GPG, `rclone`/AWS CLI, and application dependencies using the installation section above.
2. Retrieve the matching dump, Redis RDB, config archive, and `.sha256` sidecars from offsite storage. Verify each manifest before decryption:

   ```bash
   cd /var/backups/alpha-network/postgres
   sha256sum -c alpha-production-daily-YYYYMMDDTHHMMSSZ.dump.gpg.sha256
   sha256sum -c alpha-production-daily-YYYYMMDDTHHMMSSZ.redis.rdb.gpg.sha256
   sha256sum -c alpha-production-daily-YYYYMMDDTHHMMSSZ.config.tar.gz.gpg.sha256
   ```

   Use the actual hourly/daily timestamp and suffix. For unencrypted artifacts remove the `.gpg` suffix. Do not use a backup whose checksum fails.
3. Decrypt into a restricted recovery directory (GPG prompts if no passphrase is supplied by the approved vault workflow), then inspect archives before restoring:

   ```bash
   sudo install -d -o root -g root -m 0700 /var/tmp/alpha-recovery
   sudo gpg --no-options --decrypt \
     --output /var/tmp/alpha-recovery/alpha.dump \
     /var/backups/alpha-network/postgres/alpha-production-daily-YYYYMMDDTHHMMSSZ.dump.gpg
   sudo gpg --no-options --decrypt \
     --output /var/tmp/alpha-recovery/redis.rdb \
     /var/backups/alpha-network/postgres/alpha-production-daily-YYYYMMDDTHHMMSSZ.redis.rdb.gpg
   sudo gpg --no-options --decrypt \
     --output /var/tmp/alpha-recovery/config.tar.gz \
     /var/backups/alpha-network/postgres/alpha-production-daily-YYYYMMDDTHHMMSSZ.config.tar.gz.gpg
   sudo pg_restore --list /var/tmp/alpha-recovery/alpha.dump >/dev/null
   sudo redis-check-rdb /var/tmp/alpha-recovery/redis.rdb
   sudo tar -tzf /var/tmp/alpha-recovery/config.tar.gz
   ```

   For unattended decryption use the same protected passphrase-FD method as the scripts; never put the passphrase on a command line or in shell history.
4. Create an empty application database with the approved owner and restore the custom dump. Substitute a root-protected admin URL and the actual DB/role names:

   ```bash
   sudo -u postgres createdb --owner=alpha_app alpha_network
   sudo -u postgres psql -d postgres -c 'GRANT CONNECT, CREATE, TEMP ON DATABASE alpha_network TO alpha_app;'
   sudo -u postgres psql -d alpha_network -c 'GRANT USAGE, CREATE ON SCHEMA public TO alpha_app;'
   sudo -u postgres pg_restore --dbname=alpha_network --role=alpha_app --no-owner --no-acl \
     /var/tmp/alpha-recovery/alpha.dump
   ```

   If roles or extensions are not yet present, recreate them from the infrastructure/secret-management source before restore. Ensure `alpha_app` has `CONNECT`, `CREATE`, and `TEMP` on the database and `USAGE`/`CREATE` on the target schema. `--role=alpha_app` makes restored objects owned by the application role while preserving the no-owner/no-ACL backup policy. The dump contains PostgreSQL tables, `radacct`, `radcheck`/`radreply` SQL view definitions, and the Mushak-6.3/credit-note triggers. Do not disable triggers or use `--disable-triggers`.
5. Restore only the sanitized config archive into a staging directory and review before installing:

   ```bash
   sudo install -d -o root -g root -m 0700 /var/tmp/alpha-recovery/config
   sudo tar -xzf /var/tmp/alpha-recovery/config.tar.gz -C /var/tmp/alpha-recovery/config
   ```

   Recreate PostgreSQL, FreeRADIUS, Redis, WireGuard private keys, TLS keys, API credentials, and gateway secrets from the vault. The archive intentionally does not contain those secrets. Install reviewed templates, validate with `nginx -t`, `freeradius -XC`, and the appropriate Redis config test before enabling services.
6. During the approved maintenance window only, restore Redis state while Redis is stopped. Keep the prior RDB aside until validation:

   ```bash
   sudo systemctl stop redis-server
   sudo install -o redis -g redis -m 0600 /var/tmp/alpha-recovery/redis.rdb /var/lib/redis/dump.rdb
   sudo redis-check-rdb /var/lib/redis/dump.rdb
   sudo systemctl start redis-server
   redis-cli PING
   ```

   Confirm the active Redis `dir` and `dbfilename` settings first; do not overwrite a healthy Redis instance during ordinary triage.
7. Restore the application release and protected environment from the approved deployment/secret store, then start PostgreSQL, Redis, FreeRADIUS, API, and worker in the documented order. Validate DB view access, active RADIUS accounting, invoice immutability triggers, payment reconciliation backlog, provisioning queue and network reachability. Run the application live-triage CLI and complete a controlled subscriber/authentication smoke test before traffic cutover.
8. Re-enable timers only after verifying backup/offsite credentials and isolation:

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now alpha-backup-hourly.timer alpha-backup-daily.timer alpha-dr-verify-weekly.timer
   systemctl list-timers --all 'alpha-*'
   ```

## 5. Routine validation and handover

At each daily handover, record the latest successful local and offsite backup timestamps, hourly/daily artifact counts, checksum status, encryption status, offsite retry failures, free disk space, last DR drill result/RTO, and any outstanding restore issue. Alert immediately if the latest offsite set is older than the one-hour RPO target, if encryption is unexpectedly disabled, if any `.sha256` verification fails, or if the weekly DR service does not emit `DR_VERIFY_PASS`.

Check script syntax and optional lint after deployment changes:

```bash
bash -n deploy/scripts/*.sh
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck deploy/scripts/*.sh
fi
```
