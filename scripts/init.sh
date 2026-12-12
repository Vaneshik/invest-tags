#!/usr/bin/env bash
# Run in a trusted root-owned checkout on a dedicated Linux Docker host.
set -euo pipefail
set +x
umask 077
cd -- "$(dirname -- "$0")/.."
if (( EUID != 0 )); then
  printf '%s\n' 'Run as root, e.g. sudo bash scripts/init.sh' >&2
  exit 1
fi
if [[ -L secrets || -L secrets/key || -L secrets/telegram || -L backups ]]; then
  printf '%s\n' 'Expected local directories and files.' >&2
  exit 1
fi
install -d -m 0700 -o 0 -g 0 secrets
install -d -m 0700 -o 10001 -g 10001 backups
if [[ ! -e secrets/key ]]; then
  if [[ -e secrets/telegram ]]; then
    printf '%s\n' 'Missing key in an existing installation. Restore your key before continuing.' >&2
    exit 1
  fi
  od -An -v -N32 -tx1 /dev/urandom | tr -d ' \n' > secrets/key
fi
if ! grep -Eq '^[0-9a-fA-F]{64}$' secrets/key; then
  printf '%s\n' 'Invalid key file. Existing file preserved.' >&2
  exit 1
fi
if [[ ! -e secrets/telegram ]]; then
  read -rsp 'BotFather token (hidden): ' token
  printf '\n'
  if [[ ! "$token" =~ ^[0-9]+:[a-zA-Z0-9_-]+$ ]]; then
    printf '%s\n' 'Unexpected Telegram token format.' >&2
    exit 1
  fi
  printf '%s' "$token" > secrets/telegram
  unset token
fi
test -s secrets/telegram
chown 0:10001 secrets/key secrets/telegram
chmod 0440 secrets/key secrets/telegram
printf '%s\n' 'Ready. Keep a separate offline copy of secrets/key.'
