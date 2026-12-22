#!/usr/bin/env bash
# Run in a trusted root-owned checkout on a dedicated Linux Docker host.
set -euo pipefail
set +x
umask 077
cd -- "$(dirname -- "$0")/.."
if (( EUID != 0 )); then
  printf '%s\n' 'Запусти от root — sudo bash scripts/init.sh' >&2
  exit 1
fi
if [[ -L secrets || -L secrets/key || -L secrets/quiz_key || -L secrets/telegram || -L backups ]]; then
  printf '%s\n' 'Вместо каталогов или файлов найдены символические ссылки. Проверь secrets/ и backups/.' >&2
  exit 1
fi
install -d -m 0700 -o 0 -g 0 secrets
install -d -m 0700 -o 10001 -g 10001 backups
if [[ ! -e secrets/key ]]; then
  if [[ -e secrets/telegram ]]; then
    printf '%s\n' 'У этой установки нет ключа базы. Восстанови secrets/key из резервной копии.' >&2
    exit 1
  fi
  od -An -v -N32 -tx1 /dev/urandom | tr -d ' \n' > secrets/key
fi
if ! grep -Eq '^[0-9a-fA-F]{64}$' secrets/key; then
  printf '%s\n' 'Неверный формат secrets/key. Файл оставлен без изменений.' >&2
  exit 1
fi
if [[ ! -e secrets/telegram ]]; then
  read -rsp 'Вставь токен от @BotFather и нажми Enter (ввод скрыт) > ' token
  printf '\n'
  if [[ ! "$token" =~ ^[0-9]+:[a-zA-Z0-9_-]+$ ]]; then
    printf '%s\n' 'Проверь формат токена от @BotFather.' >&2
    exit 1
  fi
  printf '%s' "$token" > secrets/telegram
  unset token
fi
if [[ ! -e secrets/quiz_key ]]; then
  od -An -v -N32 -tx1 /dev/urandom | tr -d ' \n' > secrets/quiz_key
fi
grep -Eq '^[0-9a-fA-F]{64}$' secrets/quiz_key
test -s secrets/telegram
chown 0:10001 secrets/key secrets/telegram secrets/quiz_key
chmod 0440 secrets/key secrets/telegram secrets/quiz_key
printf '%s\n' 'Готово. Сохрани копии secrets/key и secrets/quiz_key отдельно от базы.'
