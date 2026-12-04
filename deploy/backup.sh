#!/bin/sh
# Nightly compressed PostgreSQL dump with retention. Copy /backups off-site
# (e.g. `aws s3 sync /backups s3://your-backup-bucket`) for disaster recovery.
set -eu
while true; do
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  pg_dump -h db -U portal -d portal -Fc -f "/backups/portal-$stamp.dump" && echo "backup ok: $stamp"
  find /backups -name 'portal-*.dump' -mtime +"${RETENTION_DAYS:-14}" -delete
  sleep 86400
done
