# Деплой на Render (ручной, без GitHub App)

Render API не может создать сервис из публичного репозитория, если в воркспейсе не подключён
GitHub (`build-sources = []`). Поэтому сервис создаётся в дашборде за минуту:

1. Открой <https://dashboard.render.com/select-repo?type=web> →
   вкладка **Public Git repository**.
2. URL репозитория: `https://github.com/reo889537-ui/countrywars`
   (репозиторий публичный, доступ выдавать не нужно).
3. Заполни поля:

   | Параметр | Значение |
   |---|---|
   | Name | `countrywars` |
   | Region | Frankfurt (EU Central) или Singapore — ближе к игрокам |
   | Branch | `main` |
   | Runtime | Node |
   | Build Command | `npm install` |
   | Start Command | `node server/index.js` |
   | Health Check Path | `/health` |
   | Instance Type | Free |

4. **Create Web Service** → первый билд 1–2 минуты.
5. Сайт будет на `https://countrywars-XXXX.onrender.com` (точный адрес Render покажет в шапке сервиса).

## Что важно знать про free-план

- Инстанс засыпает после 15 минут без трафика; первый запрос после сна — 30–50 секунд.
- Диск эфемерный: `data/db.json` (аккаунты, балансы, статистика) обнуляется при каждом
  деплое и рестарте. Для постоянного хранения добавь **Render Disk** (mount path `/data`,
  переменная `DATA_DIR=/data`) или перейди на Postgres.
- WebSocket'ы на free-плане работают; при засыпании соединения рвутся, клиент переподключается сам
  (в `public/app.js` — авто-reconnect через 2.5 с).

## Переменные окружения

| Ключ | Значение | Зачем |
|---|---|---|
| `PORT` | подставляет Render | сервер слушает `process.env.PORT` |
| `DATA_DIR` | `/data` | путь к JSON-хранилищу (нужен при подключении диска) |
| `NODE_VERSION` | `22.11.0` | фиксирует версию Node |

## Автодеплой

После создания в Settings → **Build & Deploy** включи **Auto-Deploy: On Commit**
(или оставь как есть — Render включит по умолчанию). Дальше любой `git push` в `main`
пересобирает и перезапускает сервис.

## Проверка после деплоя

```bash
curl -s https://<адрес>.onrender.com/health
# {"ok":true,"uptime":12,"users":0}

curl -s -X POST https://<адрес>.onrender.com/api/register \
  -H 'Content-Type: application/json' \
  -d '{"nick":"Tester","pass":"1234"}'
# {"token":"...","user":{"coins":25000,...}}
```

### Хранение аккаунтов

Приложение пишет состояние в Postgres, если задан `DATABASE_URL`.
На Render переменная уже подключена к базе `countrywars-db` (free, Frankfurt),
поэтому аккаунты не пропадают после сна и передеплоя.

Проверка: `GET /health` → `"storage":"postgres"`.

Если `DATABASE_URL` не задан, данные пишутся в `data/db.json` и живут только
до перезапуска контейнера.

У бесплатной базы Render есть срок жизни — до 2027-01-01. После этой даты
базу нужно пересоздать и заново прописать `DATABASE_URL`.
