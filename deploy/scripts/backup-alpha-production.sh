#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/alpha-network/postgres}"
WIREGUARD_CONFIG_DIR="${WIREGUARD_CONFIG_DIR:-/etc/wireguard}"
FREERADIUS_SQL_CONFIG="${FREERADIUS_SQL_CONFIG:-/etc/freeradius/3.0/mods-enabled/sql}"
REDIS_CONFIG_FILE="${REDIS_CONFIG_FILE:-/etc/redis/redis.conf}"
BACKUP_OFFSITE_TARGET="${BACKUP_OFFSITE_TARGET:-${RCLONE_REMOTE:-}}"
BACKUP_OFFSITE_TOOL="${BACKUP_OFFSITE_TOOL:-auto}"
BACKUP_SYNC_ATTEMPTS="${BACKUP_SYNC_ATTEMPTS:-4}"
BACKUP_ENCRYPTION_PASSPHRASE="${BACKUP_ENCRYPTION_PASSPHRASE:-}"
TIER=""
DRY_RUN=false
WORK_DIR=""
CURRENT_STEP="startup"
FAILURE_LOGGED=false

log_event() {
  local status="$1"
  local event="$2"
  local code="${3:-0}"
  local line="${4:-0}"
  printf '{"timestamp":"%s","status":"%s","tier":"%s","event":"%s","exit_code":%d,"line":%d}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$status" "$TIER" "$event" "$code" "$line"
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
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf -- "$WORK_DIR"
    if [[ "$?" -ne 0 && "$code" -eq 0 ]]; then
      code=1
      log_event "failed" "temporary_cleanup_failed" "$code" >&2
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
Usage: backup-alpha-production.sh --tier hourly|daily [--dry-run]

Required environment: DATABASE_URL, REDIS_URL
Optional environment: BACKUP_DIR, BACKUP_ENCRYPTION_PASSPHRASE,
  BACKUP_OFFSITE_TARGET (or legacy RCLONE_REMOTE), BACKUP_OFFSITE_TOOL=auto|rclone|aws,
  BACKUP_SYNC_ATTEMPTS, WIREGUARD_CONFIG_DIR, FREERADIUS_SQL_CONFIG, REDIS_CONFIG_FILE.
EOF
}

while (($#)); do
  case "$1" in
    --tier)
      (($# >= 2)) || { usage >&2; exit 64; }
      TIER="$2"
      shift 2
      ;;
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

if [[ "$TIER" != "hourly" && "$TIER" != "daily" ]]; then
  fail "invalid_tier" 64
fi
if [[ "$BACKUP_SYNC_ATTEMPTS" =~ ^[0-9]+$ ]]; then
  BACKUP_SYNC_ATTEMPTS=$((10#$BACKUP_SYNC_ATTEMPTS))
else
  fail "invalid_sync_attempts" 64
fi
((BACKUP_SYNC_ATTEMPTS >= 1 && BACKUP_SYNC_ATTEMPTS <= 10)) || fail "invalid_sync_attempts" 64

if [[ "$DRY_RUN" == true ]]; then
  printf '{"timestamp":"%s","status":"dry_run","tier":"%s","database_dump":true,"redis_rdb":true,"sanitized_config_archive":true,"encryption_configured":%s,"offsite_sync_configured":%s}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$TIER" \
    "$([[ -n "$BACKUP_ENCRYPTION_PASSPHRASE" ]] && printf true || printf false)" \
    "$([[ -n "$BACKUP_OFFSITE_TARGET" ]] && printf true || printf false)"
  exit 0
fi

[[ -n "${DATABASE_URL:-}" ]] || fail "database_url_required"
[[ -n "${REDIS_URL:-}" ]] || fail "redis_url_required"
[[ -d "$REPO_ROOT/deploy/nginx" ]] || fail "nginx_template_directory_missing"
[[ -r "$FREERADIUS_SQL_CONFIG" ]] || fail "freeradius_sql_config_unreadable"

for command in pg_dump pg_restore psql redis-cli redis-check-rdb python3 tar sed sha256sum find sort head; do
  command -v "$command" >/dev/null 2>&1 || fail "missing_required_command"
done
if [[ -n "$BACKUP_ENCRYPTION_PASSPHRASE" ]]; then
  command -v gpg >/dev/null 2>&1 || fail "gpg_required_for_encryption"
fi
if [[ "$BACKUP_OFFSITE_TOOL" != "auto" && "$BACKUP_OFFSITE_TOOL" != "rclone" && "$BACKUP_OFFSITE_TOOL" != "aws" ]]; then
  fail "invalid_offsite_tool" 64
fi

SYNC_TOOL=""
if [[ -n "$BACKUP_OFFSITE_TARGET" ]]; then
  case "$BACKUP_OFFSITE_TOOL" in
    rclone)
      [[ "$BACKUP_OFFSITE_TARGET" != s3://* ]] || fail "rclone_target_must_use_remote_path" 64
      SYNC_TOOL="rclone"
      ;;
    aws) SYNC_TOOL="aws" ;;
    auto)
      if [[ "$BACKUP_OFFSITE_TARGET" == s3://* ]]; then
        command -v aws >/dev/null 2>&1 || fail "aws_cli_required_for_s3_uri"
        SYNC_TOOL="aws"
      elif command -v rclone >/dev/null 2>&1; then
        SYNC_TOOL="rclone"
      else
        fail "rclone_required_for_remote_path"
      fi
      ;;
  esac
  command -v "$SYNC_TOOL" >/dev/null 2>&1 || fail "offsite_sync_tool_missing"
  if [[ "$SYNC_TOOL" == "aws" && "$BACKUP_OFFSITE_TARGET" != s3://* ]]; then
    fail "aws_target_must_be_s3_uri" 64
  fi
fi

pg_dump_version="$(pg_dump --version)"
pg_client_major="$(sed -E 's/.*PostgreSQL\) ([0-9]+)\..*/\1/' <<<"$pg_dump_version")"
[[ "$pg_client_major" == "16" ]] || fail "pg_dump_client_must_be_postgresql_16"
CURRENT_STEP="verify_postgresql_server_version"
server_version="$(psql --no-psqlrc --tuples-only --no-align "$DATABASE_URL" -c 'SHOW server_version_num')"
[[ "$server_version" =~ ^[0-9]+$ ]] || fail "postgresql_server_version_unreadable"
((server_version >= 160000 && server_version < 170000)) || fail "postgresql_server_must_be_version_16"

mkdir -p -- "$BACKUP_DIR"
chmod 700 -- "$BACKUP_DIR"
WORK_DIR="$(mktemp -d "$BACKUP_DIR/.alpha-backup.XXXXXXXX")"
chmod 700 -- "$WORK_DIR"
GPG_HOME="$WORK_DIR/gnupg"
mkdir -m 700 -- "$GPG_HOME"

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
artifact_base="alpha-production-${TIER}-${timestamp}"
dump_source="$WORK_DIR/${artifact_base}.dump"
redis_source="$WORK_DIR/${artifact_base}.redis.rdb"
config_source="$WORK_DIR/${artifact_base}.config.tar.gz"
snapshot_root="$WORK_DIR/config"
mkdir -p -- "$snapshot_root"

CURRENT_STEP="postgresql_dump"
pg_dump --dbname="$DATABASE_URL" -Fc --no-owner --no-acl --file="$dump_source"
CURRENT_STEP="verify_postgresql_dump"
pg_restore --list "$dump_source" >/dev/null

CURRENT_STEP="redis_read_only_snapshot"
python3 - "$redis_source" <<'PY'
import os
import subprocess
import sys
from urllib.parse import unquote, urlsplit

parsed = urlsplit(os.environ["REDIS_URL"])
if parsed.scheme not in ("redis", "rediss") or not parsed.hostname:
    raise SystemExit("REDIS_URL must be a redis:// or rediss:// URL with a host")
child_env = os.environ.copy()
child_env.pop("REDIS_URL", None)
if parsed.password is not None:
    child_env["REDISCLI_AUTH"] = unquote(parsed.password)
args = ["redis-cli", "-h", parsed.hostname, "-p", str(parsed.port or (6380 if parsed.scheme == "rediss" else 6379))]
if parsed.username:
    args.extend(["--user", unquote(parsed.username)])
if parsed.scheme == "rediss":
    args.append("--tls")
args.extend(["--rdb", sys.argv[1]])
subprocess.run(args, check=True, env=child_env, stdout=subprocess.DEVNULL)
PY
redis-check-rdb "$redis_source" >/dev/null

CURRENT_STEP="sanitize_configuration_snapshot"
nginx_files=()
mapfile -d '' -t nginx_files < <(find "$REPO_ROOT/deploy/nginx" -type f -print0)
((${#nginx_files[@]} > 0)) || fail "nginx_templates_empty"
for source_file in "${nginx_files[@]}"; do
  relative_path="${source_file#"$REPO_ROOT/"}"
  destination="$snapshot_root/$relative_path"
  mkdir -p -- "$(dirname -- "$destination")"
  sed -E \
    -e 's#^([[:space:]]*((proxy_)?ssl_certificate_key)[[:space:]]+).*#\1/etc/ssl/private/REPLACE_FROM_VAULT.key;#I' \
    -e '/(password|secret|private[_-]?key|token|credential|api[_-]?key|access[_-]?key|authorization|bearer)/Id' \
    "$source_file" >"$destination"
done

freeradius_destination="$snapshot_root/freeradius/mods-enabled/sql"
mkdir -p -- "$(dirname -- "$freeradius_destination")"
sed -E '/(password|secret|private[_-]?key|certificate[_-]?key|token|credential|api[_-]?key|access[_-]?key|authorization|bearer)/Id' \
  "$FREERADIUS_SQL_CONFIG" >"$freeradius_destination"

redis_snapshot_dir="$snapshot_root/redis"
mkdir -p -- "$redis_snapshot_dir"
if [[ -r "$REDIS_CONFIG_FILE" ]]; then
  sed -E \
    -e '/^[[:space:]]*(requirepass|masterauth|masteruser|tls-key-file|tls-key-file-password)[[:space:]]+/Id' \
    -e '/^[[:space:]]*user[[:space:]].*[>][^[:space:]]+/Id' \
    -e '/(password|secret|private[_-]?key|token|credential|api[_-]?key|access[_-]?key|authorization|bearer)/Id' \
    "$REDIS_CONFIG_FILE" >"$redis_snapshot_dir/redis.conf"
else
  printf 'Redis config file not readable at snapshot time: %s\n' "$REDIS_CONFIG_FILE" \
    >"$redis_snapshot_dir/CONFIG_NOT_CAPTURED.txt"
fi

wireguard_snapshot_dir="$snapshot_root/wireguard"
mkdir -p -- "$wireguard_snapshot_dir"
wireguard_files=()
if [[ -d "$WIREGUARD_CONFIG_DIR" ]]; then
  mapfile -d '' -t wireguard_files < <(find "$WIREGUARD_CONFIG_DIR" -maxdepth 1 -type f -name '*.conf' -print0)
fi
if ((${#wireguard_files[@]} == 0)); then
  printf 'No WireGuard interface config files found in %s at snapshot time.\n' "$WIREGUARD_CONFIG_DIR" \
    >"$wireguard_snapshot_dir/NOT_CONFIGURED.txt"
else
  for source_file in "${wireguard_files[@]}"; do
    destination="$wireguard_snapshot_dir/$(basename -- "$source_file").topology"
    {
      printf '# Sanitized topology only; private and preshared keys are omitted.\n'
      awk '
        function trim(value) {
          sub(/^[[:space:]]+/, "", value)
          sub(/[[:space:]]+$/, "", value)
          return value
        }
        /^[[:space:]]*\[[^]]+\][[:space:]]*$/ {
          section = $0
          gsub(/[[:space:]\[\]]/, "", section)
          print "[" section "]"
          next
        }
        /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
        {
          line = trim($0)
          key = line
          sub(/[[:space:]]*=.*/, "", key)
          if ((section == "Interface" && key ~ /^(Address|ListenPort|MTU|Table)$/) ||
              (section == "Peer" && key ~ /^(PublicKey|AllowedIPs|Endpoint|PersistentKeepalive)$/)) {
            print line
          }
        }
      ' "$source_file"
    } >"$destination"
  done
fi

printf 'Snapshot generated at %s UTC. Secrets and private keys are deliberately excluded.\n' \
  "$timestamp" >"$snapshot_root/SNAPSHOT-INFO.txt"
tar -C "$snapshot_root" -czf "$config_source" .
tar -tzf "$config_source" >/dev/null

artifacts=()
publish_artifact() {
  local source_file="$1"
  local plaintext_name="$2"
  local validator="$3"
  local output_name="$plaintext_name"
  local output_file
  local candidate
  local verify_file

  if [[ -n "$BACKUP_ENCRYPTION_PASSPHRASE" ]]; then
    output_name="${plaintext_name}.gpg"
    candidate="$WORK_DIR/${output_name}.partial"
    verify_file="$WORK_DIR/${plaintext_name}.verified"
    CURRENT_STEP="encrypt_artifact"
    gpg --no-options --homedir "$GPG_HOME" --batch --yes --pinentry-mode loopback \
      --passphrase-fd 3 --symmetric --cipher-algo AES256 \
      --output "$candidate" "$source_file" 3<<<"$BACKUP_ENCRYPTION_PASSPHRASE"
    CURRENT_STEP="verify_encrypted_artifact"
    gpg --no-options --homedir "$GPG_HOME" --batch --yes --pinentry-mode loopback \
      --passphrase-fd 3 --decrypt --output "$verify_file" "$candidate" \
      3<<<"$BACKUP_ENCRYPTION_PASSPHRASE"
    case "$validator" in
      postgres) pg_restore --list "$verify_file" >/dev/null ;;
      redis) redis-check-rdb "$verify_file" >/dev/null ;;
      config) tar -tzf "$verify_file" >/dev/null ;;
      *) fail "unknown_artifact_validator" ;;
    esac
    output_file="$BACKUP_DIR/$output_name"
    [[ ! -e "$output_file" ]] || fail "backup_artifact_collision"
    mv -- "$candidate" "$output_file"
    rm -f -- "$verify_file"
  else
    output_file="$BACKUP_DIR/$output_name"
    [[ ! -e "$output_file" ]] || fail "backup_artifact_collision"
    mv -- "$source_file" "$output_file"
  fi
  chmod 600 -- "$output_file"
  local manifest_name="${output_name}.sha256"
  (cd -- "$BACKUP_DIR" && sha256sum "$output_name") >"$WORK_DIR/$manifest_name"
  mv -- "$WORK_DIR/$manifest_name" "$BACKUP_DIR/$manifest_name"
  chmod 600 -- "$BACKUP_DIR/$manifest_name"
  artifacts+=("$output_file" "$BACKUP_DIR/$manifest_name")
}

CURRENT_STEP="publish_verified_artifacts"
publish_artifact "$dump_source" "${artifact_base}.dump" postgres
publish_artifact "$redis_source" "${artifact_base}.redis.rdb" redis
publish_artifact "$config_source" "${artifact_base}.config.tar.gz" config

sync_file() {
  local source_file="$1"
  local attempt=1
  local delay=1
  local destination="${BACKUP_OFFSITE_TARGET%/}/$(basename -- "$source_file")"
  while ((attempt <= BACKUP_SYNC_ATTEMPTS)); do
    if [[ "$SYNC_TOOL" == "rclone" ]]; then
      if rclone copyto --retries 1 "$source_file" "$destination"; then
        return 0
      fi
    elif aws s3 cp "$source_file" "$destination" --only-show-errors; then
      return 0
    fi
    if ((attempt < BACKUP_SYNC_ATTEMPTS)); then
      sleep "$delay"
      if ((delay < 30)); then
        delay=$((delay * 2))
      fi
    fi
    attempt=$((attempt + 1))
  done
  return 1
}

if [[ -n "$BACKUP_OFFSITE_TARGET" ]]; then
  CURRENT_STEP="offsite_sync"
  for artifact in "${artifacts[@]}"; do
    sync_file "$artifact"
  done
fi

CURRENT_STEP="retention_pruning"
if [[ "$TIER" == "hourly" ]]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'alpha-production-hourly-*' -mmin +4320 -delete
else
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'alpha-production-daily-*' -mmin +43200 -delete
fi

log_event "success" "backup_verified_and_synced" 0 0
