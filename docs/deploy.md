# Установка и обновление

[Первый запуск](../README.md) рассчитан на Linux с Docker Engine 28+ и Docker Compose. Команды ниже выполняются от root в каталоге проекта. Бот работает с одной группой и получает обновления через long polling. Для одного Telegram-токена запускай только одну копию бота.

## HTTPS

[Telegram Mini App](https://core.telegram.org/bots/api#webappinfo) нужен публичный адрес с действующим сертификатом. Бот слушает HTTP на `127.0.0.1:18743`. Для [публикации порта только на локальном адресе](https://docs.docker.com/engine/network/port-publishing/) используй Docker Engine 28 или новее.

1. Добавь A-запись для поддомена на публичный IP своего HTTPS-прокси. В `DOMAIN` запиши полное имя, например `tags.example.org`.
2. Настрой прокси на том же сервере. Передавай путь, параметры запроса, Host и Origin без изменений. Отключи запись содержимого запросов. Пробрасывать порт 18743 на роутере не нужно.
3. Если порт занят, укажи свободный в `.env` через `PROXY_PORT` и поменяй его на прокси.

Например, для nginx внутри существующего блока `server` с HTTPS для этого домена достаточно такого правила.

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

Подставь свой домен. В браузере появится предложение открыть Telegram. В личке обычного участника кнопка «Подключить» откроет форму с названием группы. Для такой проверки токен банка не нужен.

Бот сам регистрирует меню и команды. Для привязки через `/setup` нужен личный ID отправителя в `OWNER_ID`. Если уже знаешь отрицательный ID группы, можешь вместо `OWNER_ID` задать `CHAT_ID=-1001234567890` и пропустить `/setup`. В обоих случаях боту нужно [право управления тегами](https://core.telegram.org/bots/api#setchatmembertag).

## Обновление

Сохрани каталог проекта, имя проекта Compose, `.env`, `secrets/` и том `database`. Перед обновлением сделай резервную копию. Команда `docker compose down -v` удалит том с данными.

**Переход со старой версии со встроенным прокси.** До обновления подготовь свой HTTPS-прокси. В старом каталоге выполни `docker compose down` без флага `-v`. Убери из `.env` старую настройку `COMPOSE_FILE` и перенеси в резервную копию `compose.override.yaml`, если он подключал прежний прокси. Продление сертификата теперь на стороне твоего прокси.

```bash
git pull --ff-only
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose run --rm --no-deps ops verify
```

После привязки группы `ops verify` проверяет целостность базы, ключ и зашифрованные записи. Успешный ответ — `verified`.

## Резервная копия и проверка восстановления

```bash
docker compose run --rm --no-deps -T -v "$PWD/backups:/backup" ops backup
```

Команда работает при запущенном боте. Она создаёт согласованный снимок SQLite, проверяет расшифровку и выводит имя каталога с базой и ID. В копии нет ключа базы или токена Telegram. Переносите архивы в защищённое хранилище, отдельно от ключей. Установите срок хранения и регулярно проверяйте восстановление. Не используйте незавершённые папки `.pending-*`.

Для проверки подставьте имя конкретной копии. Восстановление требует пустой каталог. Копии, сделанные до смены ключа, требуют ключ, действовавший на тот момент.

```bash
archive="$PWD/backups/ИМЯ_КОПИИ"
dest=$(mktemp -d "$PWD/backups/restore-XXXXXXXX")
chown 10001:10001 "$dest"
docker compose run --rm --no-deps -T -v "$archive:/backup:ro" -v "$dest:/data" ops restore
docker compose run --rm --no-deps -T -v "$dest:/data" ops verify
```

Рабочий том при этом не меняется. При аварийном восстановлении остановите бот, проверьте копию и используйте отдельный пустой том `database` новой установки с той же группой и ключом. Вызовите `ops restore` с тем же монтированием `/backup:ro`, опустив замену `/data`. Учитывайте отключения, произошедшие после даты копии. Проверьте `ops verify` до запуска. Не запускайте две копии бота с одним Telegram-токеном.

## Смена ключа базы

Перед сменой сделайте свежую проверенную копию базы. Сохраните действующий ключ отдельно для старых копий. Во время операции бот должен быть остановлен. Создайте новый ключ и сохраните его защищённую копию перед перешифровкой.

```bash
set -euo pipefail
umask 077
test ! -e secrets/next-key
od -An -v -N32 -tx1 /dev/urandom | tr -d ' \n' > secrets/next-key
chown 0:10001 secrets/next-key
chmod 0440 secrets/next-key
```

После сохранения нового ключа выполните последовательно в той же оболочке.

```bash
docker compose stop bot
docker compose run --rm --no-deps -T -v "$PWD/secrets/next-key:/run/secrets/next-key:ro" ops rotate
mv -T secrets/next-key secrets/key
docker compose run --rm --no-deps -T ops verify
docker compose up -d --no-deps --force-recreate bot
```

`rotate` проверяет записи с новым ключом в одной транзакции. Если операция прервалась, сохраните оба ключа и выясните, какой подходит, до перезапуска. Для проверки с новым ключом можно выполнить `docker compose run --rm --no-deps -T -v "$PWD/secrets/next-key:/run/secrets/key:ro" ops verify`.

## Тесты

Нужны Node.js 24 и Docker. Тесты работают на вымышленных данных без доступа к банку и Telegram.

```bash
node --test
docker build -t invest-tags:test .
docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v /data invest-tags:test node --input-type=module < scripts/check-container.mjs
```
