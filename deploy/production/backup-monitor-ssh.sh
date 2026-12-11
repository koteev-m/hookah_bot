#!/bin/sh
# Installed as the existing backup-read key's forced command, never supplied by the client.
set -eu
if [ "${SSH_ORIGINAL_COMMAND-}" = hookah-backup-monitor-v1 ]; then
    here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
    exec /usr/bin/python3 -B "$here/backup-monitor.py" receive
fi
exec /usr/bin/rrsync -ro /var/lib/hookah-production/scheduled
