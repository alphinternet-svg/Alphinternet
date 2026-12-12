#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

DATABASE_URL="${DATABASE_URL:-}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/alpha-network/postgres}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"
partial=""

if [[ -z "$DATABASE_URL" ]]; then
  printf 'DATABASE_URL is required.\n' >&2
  exit 1
fi
if [[ ! "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  printf 'RETENTION_DAYS must be a non-negative integer.\n' >&2
  exit 1
fi
for command in pg_dump pg_restore; do
  if ! command -v "$command" >/dev/null 2>&1; then
    printf '%s is required.\n' "$command" >&2
    exit 1
  fi
done
if [[ -n "$RCLONE_REMOTE" ]] && ! command -v rclone >/dev/null 2>&1; then
  printf 'rclone is required when RCLONE_REMOTE is configured.\n' >&2
  exit 1
fi

cleanup() {
  if [[ -n "$partial" ]]; then
    rm -f -- "$partial"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
filename="alpha-network-${timestamp}.dump"
partial="$BACKUP_DIR/.${filename}.partial"
backup="$BACKUP_DIR/$filename"

pg_dump --dbname="$DATABASE_URL" --format=custom --file="$partial"
pg_restore --list "$partial" >/dev/null
mv -- "$partial" "$backup"
partial=""

find "$BACKUP_DIR" -maxdepth 1 -type f -name 'alpha-network-*.dump' \
  -mtime +"$RETENTION_DAYS" -delete

if [[ -n "$RCLONE_REMOTE" ]]; then
  rclone copyto "$backup" "${RCLONE_REMOTE%/}/$filename"
fi

printf 'PostgreSQL backup verified: %s\n' "$backup"
