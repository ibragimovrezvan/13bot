# Деплой бота на Render (24/7)

Этот вариант нужен, чтобы бот работал всегда, даже когда ПК выключен.

## 1) Подготовь GitHub
1. Создай новый репозиторий на GitHub.
2. Залей туда файлы проекта (кроме `.env` и `data/` — они уже в `.gitignore`).

## 2) Создай сервис на Render
1. Зайди на [Render](https://render.com/) и войди.
2. Нажми **New +** -> **Web Service**.
3. Подключи свой GitHub-репозиторий.
4. Настройки сервиса:
   - **Environment**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`

## 3) Добавь переменные окружения
В Render -> твой сервис -> **Environment** добавь:

- `BOT_TOKEN` = токен твоего бота
- `REPORT_CHAT_ID` = (опционально) твой chat id
- `DAILY_REPORT_CRON` = `0 21 * * *`
- `SALARY_REPORT_CRON` = `0 22 5,20 * *`
- `TG_PROXY_URL` = оставить пустым (или добавить, если понадобится)

## 4) Запусти деплой
1. Нажми **Create Web Service** (или **Deploy latest commit**).
2. Подожди завершения.
3. В логах должно быть:
   - `Starting bot process...`
   - `Connecting to Telegram API...`
   - `Bot started.`

## 5) Проверка
1. Открой Telegram и отправь боту `/start`.
2. Отправь тестовое фото с подписью `1000`.
3. Нажми кнопки отчета.

## Важно
- На бесплатном плане Render сервис может засыпать.
- Для стабильной 24/7 работы лучше платный план Render или VPS.
