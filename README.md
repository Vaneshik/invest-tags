# Invest Tags

Бот показывает доходность за 30 и 365 дней в теге участника Telegram-группы — `М-2.4% Г+18.7%`.

1. Направь домен на сервер. На своём [HTTPS-прокси](docs/deploy.md) передавай все запросы с `https://tags.example.org` на `http://127.0.0.1:18743`.
2. На сервере с Linux, Git и Docker Compose выполни команды от `root`.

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

5. Добавь бота в группу админом с правом «Управление тегами». Напиши там `/setup` от своего имени.

В личке бота нажми «Подключить», вставь в форму [токен Т‑Инвестиций](https://developer.tbank.ru/invest/intro/intro/token) с правом «Только чтение» и проверь `/status`. Теги доступны участникам без прав админа. Владелец сервера может расшифровать токен.

[Команды и расчёт](docs/usage.md) · [Обновление и резервные копии](docs/deploy.md) · [Хранение токенов](docs/SECURITY.md)
