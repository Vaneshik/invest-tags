# Invest Tags

Бот показывает доходность (TWR) за 30 и 365 дней в теге участника Telegram-группы — `М-2.4% Г+18.7%`.

1. Направь домен на сервер и настрой [HTTPS-прокси](docs/deploy.md#https). Адрес бота на этом же сервере — `http://127.0.0.1:18743`.
2. На Linux-сервере с Git, Docker 28+ и Compose скачай проект от `root`.

   ```bash
   git clone https://github.com/Vaneshik/invest-tags.git
   cd invest-tags
   cp .env.example .env
   ```

3. В `.env` подставь домен без `https://` и свой числовой Telegram ID.

   ```dotenv
   DOMAIN=tags.example.org
   OWNER_ID=123456789
   ```

4. Получи токен у [@BotFather](https://t.me/BotFather) командой `/newbot`. Вставь его, когда скрипт попросит. Ввод скрыт.

   ```bash
   bash scripts/init.sh && docker compose up -d --build
   ```

5. Добавь бота в группу админом с правом «Управление тегами». Разреши отправлять опросы. Напиши там `/setup` от своего имени.

В группе `/quiz` открывает прогноз на рынок, `/top` показывает рейтинг. Зачётка — `/badges` в личке. Играть можно без брокерского счёта.

В личке бота нажми «Подключить», вставь в форму [токен Т‑Инвестиций](https://developer.tbank.ru/invest/intro/intro/token) с правом «Только чтение» и подключи счета. В личке `/status` показывает прибыль в рублях, TWR, Modified Dietz и сумму дневных процентов. В группе `/profit` публикует только твой TWR. У админов и владельца эта команда заменяет тег. Владелец сервера может расшифровать токен.

[Команды и расчёт](docs/usage.md) · [Обновление и резервные копии](docs/deploy.md) · [Хранение токенов](docs/SECURITY.md)
