#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/alpha-network/postgres}"
DR_DATABASE_URL="${DR_DATABASE_URL:-}"
DR_VERIFY_ISOLATED_TARGET="${DR_VERIFY_ISOLATED_TARGET:-}"
BACKUP_ENCRYPTION_PASSPHRASE="${BACKUP_ENCRYPTION_PASSPHRASE:-}"
CURRENT_STEP="startup"
WORK_DIR=""
SCRATCH_DATABASE=""
SCRATCH_CREATED=false
FAILURE_LOGGED=false

log_event() {
  local status="$1"
  local event="$2"
  local code="${3:-0}"
  local line="${4:-0}"
  printf '{"timestamp":"%s","status":"%s","event":"%s","exit_code":%d,"line":%d}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$status" "$event" "$code" "$line"
}

on_error() {
  local code="$1"
  local line="$2"
  trap - ERR
  if [[ "$FAILURE_LOGGED" != true ]]; then
    log_event "failed" "$CURRENT_STEP" "$code" "$line" >&2
    FAILURE_LOGGED=true
  fi
  exit "$code"
}

cleanup() {
  local code=$?
  trap - EXIT
  set +e
  if [[ "$SCRATCH_CREATED" == true ]]; then
    if dropdb --if-exists --maintenance-db="$DR_DATABASE_URL" "$SCRATCH_DATABASE"; then
      SCRATCH_CREATED=false
    else
      log_event "failed" "scratch_database_cleanup_failed" 1 >&2
      code=1
    fi
  fi
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf -- "$WORK_DIR"
    if [[ "$?" -ne 0 ]]; then
      log_event "failed" "temporary_cleanup_failed" 1 >&2
      code=1
    fi
  fi
  exit "$code"
}

fail() {
  local event="$1"
  local code="${2:-1}"
  FAILURE_LOGGED=true
  log_event "failed" "$event" "$code" >&2
  exit "$code"
}

usage() {
  cat <<'EOF'
Usage: verify-dr-restore.sh [--dry-run]

Required for a real drill: DR_DATABASE_URL pointing to an isolated PostgreSQL 16
DR host, DR_VERIFY_ISOLATED_TARGET=YES, and BACKUP_DIR. The script creates and
drops only a uniquely named alpha_dr_verify_* database on that DR host.
EOF
}

DRY_RUN=false
while (($#)); do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 64
      ;;
  esac
done

trap 'on_error "$?" "$LINENO"' ERR
trap cleanup EXIT

if [[ "$DRY_RUN" == true ]]; then
  latest_count=0
  if [[ -d "$BACKUP_DIR" ]]; then
    latest_count="$(find "$BACKUP_DIR" -maxdepth 1 -type f \
      \( -name 'alpha-production-hourly-*.dump' -o -name 'alpha-production-hourly-*.dump.gpg' \
         -o -name 'alpha-production-daily-*.dump' -o -name 'alpha-production-daily-*.dump.gpg' \) \
      | wc -l | tr -d '[:space:]')"
  fi
  printf '{"timestamp":"%s","status":"dry_run","backup_candidates":%s,"scratch_database":"alpha_dr_verify_<timestamp>","database_mutation":false}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${latest_count:-0}"
  exit 0
fi

[[ -n "$DR_DATABASE_URL" ]] || fail "dr_database_url_required"
[[ "$DR_VERIFY_ISOLATED_TARGET" == "YES" ]] || fail "isolated_dr_target_acknowledgement_required"

for command in createdb dropdb pg_restore psql sha256sum find sort python3 tar redis-check-rdb date sed awk cp wc tr; do
  command -v "$command" >/dev/null 2>&1 || fail "missing_required_command"
done
pg_restore_version="$(pg_restore --version)"
pg_client_major="$(sed -E 's/.*PostgreSQL\) ([0-9]+)\..*/\1/' <<<"$pg_restore_version")"
[[ "$pg_client_major" == "16" ]] || fail "pg_restore_client_must_be_postgresql_16"
[[ -d "$BACKUP_DIR" ]] || fail "backup_directory_missing"

if [[ -n "${DATABASE_URL:-}" ]]; then
  export DATABASE_URL DR_DATABASE_URL
  same_server="$(python3 - <<'PY'
import os
from urllib.parse import urlsplit

live = urlsplit(os.environ["DATABASE_URL"])
dr = urlsplit(os.environ["DR_DATABASE_URL"])
live_port = live.port or 5432
dr_port = dr.port or 5432
print("yes" if live.hostname and live.hostname == dr.hostname and live_port == dr_port else "no")
PY
)"
  [[ "$same_server" != "yes" ]] || fail "dr_target_matches_live_server"
fi

CURRENT_STEP="verify_dr_postgresql_version"
server_version="$(psql --no-psqlrc --tuples-only --no-align "$DR_DATABASE_URL" -c 'SHOW server_version_num')"
[[ "$server_version" =~ ^[0-9]+$ ]] || fail "dr_postgresql_server_version_unreadable"
((server_version >= 160000 && server_version < 170000)) || fail "dr_postgresql_server_must_be_version_16"

mapfile -t candidates < <(
  find "$BACKUP_DIR" -maxdepth 1 -type f \
    \( -name 'alpha-production-hourly-*.dump' -o -name 'alpha-production-hourly-*.dump.gpg' \
       -o -name 'alpha-production-daily-*.dump' -o -name 'alpha-production-daily-*.dump.gpg' \) \
    -printf '%T@ %p\n' | sort -nr
)
((${#candidates[@]} > 0)) || fail "no_verified_backup_dump_found"
latest_dump="${candidates[0]#* }"

encrypted=false
if [[ "$latest_dump" == *.dump.gpg ]]; then
  encrypted=true
  artifact_base="${latest_dump%.dump.gpg}"
  suffix=".gpg"
elif [[ "$latest_dump" == *.dump ]]; then
  artifact_base="${latest_dump%.dump}"
  suffix=""
else
  fail "unsupported_dump_filename"
fi

latest_redis="${artifact_base}.redis.rdb${suffix}"
latest_config="${artifact_base}.config.tar.gz${suffix}"
for artifact in "$latest_dump" "$latest_redis" "$latest_config"; do
  [[ -f "$artifact" ]] || fail "backup_set_incomplete"
  [[ -f "${artifact}.sha256" ]] || fail "backup_checksum_missing"
  CURRENT_STEP="verify_backup_checksum"
  (cd -- "$BACKUP_DIR" && sha256sum -c "$(basename -- "${artifact}.sha256")") >/dev/null
done

if [[ "$encrypted" == true ]]; then
  [[ -n "$BACKUP_ENCRYPTION_PASSPHRASE" ]] || fail "backup_decryption_passphrase_required"
  command -v gpg >/dev/null 2>&1 || fail "gpg_required_for_decryption"
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/alpha-dr-verify.XXXXXXXX")"
chmod 700 -- "$WORK_DIR"
GPG_HOME="$WORK_DIR/gnupg"
mkdir -m 700 -- "$GPG_HOME"
restore_dump="$WORK_DIR/restore.dump"
restore_redis="$WORK_DIR/restore.redis.rdb"
restore_config="$WORK_DIR/restore.config.tar.gz"

copy_or_decrypt() {
  local source_file="$1"
  local destination="$2"
  if [[ "$encrypted" == true ]]; then
    gpg --no-options --homedir "$GPG_HOME" --batch --yes --pinentry-mode loopback \
      --passphrase-fd 3 --decrypt --output "$destination" "$source_file" \
      3<<<"$BACKUP_ENCRYPTION_PASSPHRASE"
  else
    cp -- "$source_file" "$destination"
  fi
}

CURRENT_STEP="decrypt_and_verify_backup_artifacts"
copy_or_decrypt "$latest_dump" "$restore_dump"
copy_or_decrypt "$latest_redis" "$restore_redis"
copy_or_decrypt "$latest_config" "$restore_config"
pg_restore --list "$restore_dump" >/dev/null
redis-check-rdb "$restore_redis" >/dev/null
tar -tzf "$restore_config" >/dev/null

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
SCRATCH_DATABASE="alpha_dr_verify_${timestamp}_$$_${RANDOM}"
[[ "$SCRATCH_DATABASE" =~ ^alpha_dr_verify_[0-9]{8}T[0-9]{6}Z_[0-9]+_[0-9]+$ ]] || fail "invalid_scratch_database_name"

CURRENT_STEP="create_scratch_database"
database_exists="$(psql --no-psqlrc --tuples-only --no-align "$DR_DATABASE_URL" \
  -c "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = '$SCRATCH_DATABASE')")"
[[ "$database_exists" == "f" ]] || fail "scratch_database_name_already_exists"
createdb --maintenance-db="$DR_DATABASE_URL" "$SCRATCH_DATABASE"
SCRATCH_CREATED=true
export SCRATCH_DATABASE
scratch_url="$(python3 - <<'PY'
import os
from urllib.parse import quote, urlsplit, urlunsplit

url = urlsplit(os.environ["DR_DATABASE_URL"])
if url.scheme not in ("postgres", "postgresql") or not url.hostname:
    raise SystemExit("DR_DATABASE_URL must be a PostgreSQL URL")
print(urlunsplit(url._replace(path="/" + quote(os.environ["SCRATCH_DATABASE"], safe=""))))
PY
)"

started_at_ms="$(date +%s%3N)"
CURRENT_STEP="restore_postgresql_dump"
pg_restore --dbname="$scratch_url" --no-owner --no-acl --exit-on-error "$restore_dump"
finished_at_ms="$(date +%s%3N)"
restore_duration_ms=$((finished_at_ms - started_at_ms))

CURRENT_STEP="verify_radius_relations"
for relation in radcheck radreply radacct; do
  exists="$(psql --no-psqlrc --tuples-only --no-align "$scratch_url" \
    -c "SELECT to_regclass('$relation') IS NOT NULL")"
  [[ "$exists" == "t" ]] || fail "freeradius_relation_missing"
  psql --no-psqlrc --quiet --tuples-only --no-align "$scratch_url" \
    -c "SELECT EXISTS(SELECT 1 FROM \"$relation\" LIMIT 1)" >/dev/null
done

CURRENT_STEP="verify_immutability_triggers"
trigger_count="$(psql --no-psqlrc --tuples-only --no-align "$scratch_url" -c "
  WITH expected(table_name, trigger_name) AS (VALUES
    ('Invoice', 'Invoice_issued_tax_immutable'),
    ('InvoiceItem', 'InvoiceItem_issued_tax_immutable'),
    ('CreditNote', 'credit_note_no_update'),
    ('CreditNote', 'credit_note_no_delete')
  )
  SELECT COUNT(*) FILTER (WHERE trigger_row.tgname IS NOT NULL AND trigger_row.tgenabled = 'O')
  FROM expected
  LEFT JOIN pg_class relation ON relation.relname = expected.table_name
  LEFT JOIN pg_namespace namespace
    ON namespace.oid = relation.relnamespace AND namespace.nspname = current_schema()
  LEFT JOIN pg_trigger trigger_row
    ON namespace.oid IS NOT NULL
   AND trigger_row.tgrelid = relation.oid
   AND trigger_row.tgname = expected.trigger_name
   AND NOT trigger_row.tgisinternal
")"
[[ "$trigger_count" == "4" ]] || fail "mushak_immutability_trigger_check_failed"

CURRENT_STEP="verify_core_row_counts"
counts="$(psql --no-psqlrc --quiet --tuples-only --no-align --field-separator=' ' "$scratch_url" -c '
  SELECT
    (SELECT COUNT(*) FROM "Customer"),
    (SELECT COUNT(*) FROM "CustomerService"),
    (SELECT COUNT(*) FROM "Invoice"),
    (SELECT COUNT(*) FROM "ResellerWallet")
')"
read -r customer_count service_count invoice_count wallet_count <<<"$counts"
for count in "$customer_count" "$service_count" "$invoice_count" "$wallet_count"; do
  [[ "$count" =~ ^[0-9]+$ ]] || fail "core_row_count_unreadable"
  ((count > 0)) || fail "core_table_empty"
done

orphan_counts="$(psql --no-psqlrc --quiet --tuples-only --no-align --field-separator=' ' "$scratch_url" -c '
  SELECT
    (SELECT COUNT(*) FROM "CustomerService" service
      LEFT JOIN "Customer" customer ON customer."id" = service."customer_id"
      WHERE customer."id" IS NULL),
    (SELECT COUNT(*) FROM "Invoice" invoice
      LEFT JOIN "Customer" customer ON customer."id" = invoice."customer_id"
      WHERE customer."id" IS NULL),
    (SELECT COUNT(*) FROM "ResellerWallet" wallet
      LEFT JOIN "Reseller" reseller ON reseller."id" = wallet."reseller_id"
      WHERE reseller."id" IS NULL)
')"
read -r orphan_services orphan_invoices orphan_wallets <<<"$orphan_counts"
for count in "$orphan_services" "$orphan_invoices" "$orphan_wallets"; do
  [[ "$count" =~ ^[0-9]+$ ]] || fail "core_relationship_count_unreadable"
  ((count == 0)) || fail "core_relationships_inconsistent"
done

CURRENT_STEP="drop_scratch_database"
dropdb --if-exists --maintenance-db="$DR_DATABASE_URL" "$SCRATCH_DATABASE"
SCRATCH_CREATED=false
restore_seconds="$(awk -v ms="$restore_duration_ms" 'BEGIN { printf "%.3f", ms / 1000 }')"
CURRENT_STEP="remove_temporary_plaintext"
rm -rf -- "$WORK_DIR"
WORK_DIR=""
printf '{"timestamp":"%s","status":"DR_VERIFY_PASS","scratch_database":"%s","restore_duration_seconds":%s,"rto_metric":"postgres_restore_only","customer_count":%s,"customer_service_count":%s,"invoice_count":%s,"reseller_wallet_count":%s,"immutability_triggers_enabled":%s,"backup_encrypted":%s}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$SCRATCH_DATABASE" "$restore_seconds" \
  "$customer_count" "$service_count" "$invoice_count" "$wallet_count" "$trigger_count" "$encrypted"
