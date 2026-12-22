# Установка и обновление

[Первый запуск](../README.md) рассчитан на Linux с Docker Engine 28+ и Docker Compose. Выполняй команды от `root` в каталоге проекта. Бот работает с одной группой и получает обновления через long polling. Для одного Telegram-токена запускай только одну копию бота.

## HTTPS

Для [мини-приложения Telegram](https://core.telegram.org/bots/api#webappinfo) нужен публичный адрес с действующим сертификатом. Compose открывает [локальный порт](https://docs.docker.com/engine/network/port-publishing/) `127.0.0.1:18743`.

1. Добавь A-запись для поддомена на публичный IP своего HTTPS-прокси. В `DOMAIN` запиши полное имя, например `tags.example.org`.
2. Настрой прокси на том же сервере. Передавай путь, параметры запроса, Host и Origin без изменений. Отключи запись содержимого запросов. Пробрасывать порт 18743 на роутере не нужно.
3. Если порт занят, укажи свободный в `.env` через `PROXY_PORT` и поменяй его на прокси.

Если используешь nginx, добавь это правило в блок `server` с HTTPS для своего домена.

```nginx
location / {
    proxy_pass http://127.0.0.1:18743;
    proxy_set_header Host $host;
    client_max_body_size 32k;
    proxy_read_timeout 120s;
    access_log off;
}
```

Если прокси сам в контейнере, его `127.0.0.1` ведёт в этот контейнер. В таком случае подключи прокси и бота к одной сети Docker и используй `http://bot:8080` внутри неё.

## Проверка

```bash
docker compose ps
curl -fsS https://tags.example.org/app -o /dev/null
```

Подставь свой домен. Если открыть `/app` в браузере, появится предложение перейти в Telegram. В личке участника, администратора или владельца кнопка из ответа на `/connect` откроет форму с названием группы. Для такой проверки токен банка не нужен.

Бот сам регистрирует меню и команды. Для привязки через `/setup` нужен личный ID отправителя в `OWNER_ID`. Если уже знаешь отрицательный ID группы, можешь вместо `OWNER_ID` задать `CHAT_ID=-1001234567890` и пропустить `/setup`. В обоих случаях боту нужно [право управления тегами](https://core.telegram.org/bots/api#setchatmembertag).

## Обновление

Сохрани каталог проекта, имя проекта Compose, `.env`, `secrets/` и том `database`. Перед обновлением сделай резервную копию. Команда `docker compose down -v` удалит том с данными.

**Переход со старой версии со встроенным прокси.** До обновления подготовь свой HTTPS-прокси. В старом каталоге выполни `docker compose down` без флага `-v`. Убери из `.env` старую настройку `COMPOSE_FILE` и перенеси в резервную копию `compose.override.yaml`, если он подключал прежний прокси. Продление сертификата теперь на стороне твоего прокси.

```bash
git pull --ff-only
bash scripts/init.sh
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose run --rm --no-deps ops verify
```

После привязки группы `ops verify` проверяет целостность базы, ключ и зашифрованные записи. Успешный ответ — `verified`.

Для старой установки `scripts/init.sh` создаёт отдельный ключ квизов `secrets/quiz_key`. Существующие ключи и токен сохраняются. Игровая статистика лежит в `/data/quiz.enc` и в резервную копию `ops backup` не входит. Для её переноса при остановленном боте сохрани этот файл и отдельно ключ квизов. Не восстанавливай удалённые профили из старой копии.

## Резервная копия и проверка восстановления

```bash
docker compose run --rm --no-deps -T -v "$PWD/backups:/backup" ops backup
```

Бота можно оставить включённым. Команда делает снимок базы, проверяет расшифровку и выводит имя каталога с копией. Ключ базы и токен Telegram в неё не входят. Храни их отдельно. Пропускай незавершённые копии `.pending-*`.

Для пробного восстановления подставь имя копии. Нужен ключ, который действовал на дату копии.

```bash
archive="$PWD/backups/ИМЯ_КОПИИ"
dest=$(mktemp -d "$PWD/backups/restore-XXXXXXXX")
chown 10001:10001 "$dest"
docker compose run --rm --no-deps -T -v "$archive:/backup:ro" -v "$dest:/data" ops restore
docker compose run --rm --no-deps -T -v "$dest:/data" ops verify
```

Проверка идёт в отдельном каталоге. Чтобы восстановить рабочую базу, останови бота и подготовь пустой том `database` с тем же ключом и ID группы. Выполни `ops restore` с тем же `/backup:ro`, убрав подмену `/data`. До запуска выполни `ops verify` и учти, какие подключения участники удалили после создания копии.

## Смена ключа базы

Сделай и проверь свежую копию базы. Сохрани старый ключ для предыдущих копий. Создай новый ключ.

```bash
set -euo pipefail
umask 077
test ! -e secrets/next-key
od -An -v -N32 -tx1 /dev/urandom | tr -d ' \n' > secrets/next-key
chown 0:10001 secrets/next-key
chmod 0440 secrets/next-key
```

Сохрани резервную копию нового ключа, затем продолжи в той же оболочке.

```bash
docker compose stop bot
docker compose run --rm --no-deps -T -v "$PWD/secrets/next-key:/run/secrets/next-key:ro" ops rotate
mv -T secrets/next-key secrets/key
docker compose run --rm --no-deps -T ops verify
docker compose up -d --no-deps --force-recreate bot
```

`rotate` проверяет записи с новым ключом в одной транзакции. Если операция прервалась, сохрани оба ключа. До перезапуска проверь, какой из них открывает базу. Для проверки нового ключа из `secrets/next-key` выполни команду.

```bash
docker compose run --rm --no-deps -T -v "$PWD/secrets/next-key:/run/secrets/key:ro" ops verify
```

## Тесты

Нужны Node.js 24 и Docker. Тесты работают на вымышленных данных без доступа к банку и Telegram.

```bash
node --test
docker build -t invest-tags:test .
docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v /data invest-tags:test node --input-type=module < scripts/check-container.mjs
```
