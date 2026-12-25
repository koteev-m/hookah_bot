# Hookah Bot & Mini App Monorepo

Монохранилище для Telegram-бота и Mini App агрегатора кальянных. Этот шаг содержит минимальный каркас backend (Ktor) и dev-frontend (Vite + TypeScript).

## Требования
- JDK 21
- Node.js LTS (для miniapp)
- Docker + Docker Compose

## Backend локально
```bash
./gradlew :backend:app:run
```

### Эндпойнты
- `GET /health` → `{ "status": "ok" }`
- `GET /version` → сведения о версии/окружении
- `GET /db/health` → проверка соединения с Postgres (возвращает `disabled`, если БД не настроена)
- `GET /metrics` → Prometheus-метрики приложения

На staging сверяйте в `GET /version` поля `service=backend`, `env=staging` и точный `version`.
`polling=running` подтверждает, что текущий процесс опроса активен и успешно получил
ответ `getUpdates` (в том числе пустой) за последние `longPollingTimeoutSeconds + 15` секунд.
До первого успеха, при ошибке, остановке или устаревании ответа возвращается `degraded`.
Включённый webhook также не подтверждает polling. Значение `disabled` допустимо только
при подтверждённом отключении Telegram. Отсутствующий или неизвестный статус не подтверждает
работу опроса. Чтение этого поля на staging не обращается к Telegram. Не запускайте второй
`getUpdates`. Сигнал не проверяет обработку отдельных сообщений или доставку ответов.

### Эксплуатационные метрики
`/metrics` экспортирует ключевые метрики для webhook/очередей:
- `inbound_queue_depth` — глубина очереди входящих Telegram webhook updates.
- `outbound_queue_depth` — глубина очереди Telegram outbox.
- `outbound_send_success_total` — количество успешных отправок outbox.
- `outbound_send_failed_total` — количество неуспешных попыток отправки outbox.
- `outbound_429_total` — количество ответов Telegram API с кодом `429` (rate limit).
- `webhook_processing_lag_seconds` — lag (гистограмма) между получением webhook и началом обработки worker-ом.

Быстрая проверка локально:
```bash
curl -s http://localhost:8080/metrics | rg "inbound_queue_depth|outbound_queue_depth|outbound_send|outbound_429|webhook_processing_lag_seconds"
```


## Runbook и migration policy
- Канонический release/deploy/runbook: [docs/DEPLOYMENT_RUNBOOK.md](docs/DEPLOYMENT_RUNBOOK.md).
- Минимальный эксплуатационный runbook: [docs/OPERATIONS.md](docs/OPERATIONS.md).
- Политика миграций Flyway (CI validate + production rollout): [docs/MIGRATION_POLICY.md](docs/MIGRATION_POLICY.md).

## Release validation matrix
CI проверяет backend маленькими release-батчами вместо одного широкого `:backend:app:test`: локально полный общий прогон может упираться в heap, а split сохраняет понятную диагностику без `continue-on-error`.

Минимальная матрица перед release/deploy:
```bash
./gradlew --no-daemon :backend:app:compileKotlin --console=plain

./gradlew --no-daemon :backend:app:test \
  --tests "GuestVenueRoutesTest" \
  --tests "GuestOrderRoutesTest" \
  --tests "GuestTableResolveRoutesTest" \
  --tests "VenueOrderRoutesTest" \
  --tests "PlatformVenueRoutesTest" \
  --console=plain

./gradlew --no-daemon :backend:app:test \
  --tests "VenueBookingRoutesTest" \
  --tests "VenueRbacRoutesTest" \
  --console=plain

./gradlew --no-daemon :backend:app:test \
  --tests "TelegramKeyboardsTest" \
  --tests "SendMessagePayloadTest" \
  --tests "StaffChatNotifierTest" \
  --tests "TelegramBotRouterLinkCommandTest" \
  --console=plain

./gradlew --no-daemon :backend:app:test \
  --tests "TelegramDialogStateMigrationTest" \
  --tests "TableSessionsMigrationV28PostgresTest" \
  --console=plain

cd miniapp && npm run build
cd miniapp && npm run e2e:smoke
docker compose config --quiet
docker build -f backend/Dockerfile .
```

## Mini App API

### Auth: `POST /api/auth/telegram`
`initData` — это строка, которую Telegram Mini App передаёт клиентскому приложению. Её нельзя «пересобирать» или менять — отправляйте на сервер ровно как есть. На сервере подпись `initData` проверяется с использованием `TELEGRAM_BOT_TOKEN` (даже если бот/поллинг не используются), плюс применяются ограничения по времени: `TELEGRAM_MINIAPP_INITDATA_MAX_AGE_SECONDS` и `TELEGRAM_MINIAPP_INITDATA_MAX_FUTURE_SKEW_SECONDS`.

Staging requires an explicit Telegram traffic policy. The public-pilot contract is
`TELEGRAM_TRAFFIC_POLICY=PRODUCT`: both static ID lists stay empty and any valid signed, fresh
Telegram identity may receive a Guest session. Venue and Platform APIs still require their exact
server-side membership/RBAC; a valid invite grants only its stored role and venue. `ALLOWLIST`
remains fail-closed implementation/test compatibility, but its operational isolated-smoke role is
superseded and has no current normal-staging, public-pilot, rollback or V126 authorization. Staging
rejects `UNRESTRICTED`, PRODUCT with static IDs, and PRODUCT without an explicit non-placeholder
`VENUE_STAFF_INVITE_SECRET_PEPPER`.

Пример запроса:
```json
{
  "initData": "<telegram-initData-from-miniapp>"
}
```

Пример ответа:
```json
{
  "token": "<session-token>",
  "expiresAtEpochSeconds": 1712345678,
  "user": {
    "telegramUserId": 123456789,
    "username": "hookah_user",
    "firstName": "Alex",
    "lastName": "Ivanov"
  }
}
```

#### Session token TTL
TTL session token задаётся переменной `API_SESSION_TTL_SECONDS`. Значение `expiresAtEpochSeconds` в ответе `POST /api/auth/telegram` соответствует времени истечения токена в epoch seconds. После истечения TTL нужно снова получить токен через `POST /api/auth/telegram`.

#### Обработка недоступных заведений в guest-эндпойнтах
Гостевые эндпойнты всегда скрывают недоступные/неопубликованные заведения: для browse-запросов ответ `NOT_FOUND` (404) вместо раскрытия причины. Исключение — бизнес-ограничения, где нужен явный 423.

Точное поведение по типам запросов:
- `GET /api/guest/table/resolve` возвращает 200 только для найденного `tableToken`, привязанного к опубликованному заведению. Если `tableToken` не найден **или** найден, но заведение не опубликовано, — `NOT_FOUND` (404). При 200 доступность отражается полями `available` и `unavailableReason` (например, `SUBSCRIPTION_BLOCKED`).
- `POST /api/guest/order/add-batch`, `GET /api/guest/order/active`, `POST /api/guest/staff-call` возвращают 423 только для `SUBSCRIPTION_BLOCKED` (UX требование); случаи `venue not available` и `token not found` остаются `NOT_FOUND` (404).
- `GET /api/guest/venue/{id}` и `GET /api/guest/venue/{id}/menu`: для недоступных/неопубликованных заведений всегда `NOT_FOUND` (404).
- `GET /api/guest/catalog` возвращает только опубликованные заведения; недоступные статусы в список не попадают (нет 423/404 на этом эндпойнте).

### Использование Bearer token для `/api/guest/*`
Все гостевые эндпойнты защищены `Authorization: Bearer <token>`, где `<token>` — результат `POST /api/auth/telegram`.

Основные маршруты:
- `GET /api/guest/catalog`
- `GET /api/guest/venue/{id}`
- `GET /api/guest/venue/{id}/menu`
- `GET /api/guest/table/resolve?tableToken=...`
- `GET /api/guest/order/active?tableToken=...`
- `POST /api/guest/order/add-batch`
- `POST /api/guest/staff-call`
- `GET /api/guest/_ping`

#### tableToken format
Валидация `tableToken` (query или body) одинаковая для всех гостевых маршрутов:
- `trim()` перед проверками
- максимальная длина — 128 символов
- допустимы только ASCII символы `0x21..0x7E` (без пробелов)
- при нарушении правила — 400 `INVALID_INPUT`

### Ошибки и envelope
Ответы об ошибках возвращаются в формате `ApiErrorEnvelope`:
```json
{
  "error": {
    "code": "INVALID_INPUT",
    "message": "Invalid input"
  },
  "requestId": "..."
}
```

Ожидаемые коды ошибок и статусы:
- `UNAUTHORIZED` (401) — отсутствует или невалидный Bearer token.
- `INITDATA_INVALID` (401) — `initData` не прошла проверку подписи/срока.
- `FORBIDDEN` (403) — signed Mini App identity не разрешена текущей traffic policy.
- `INVALID_INPUT` (400) — некорректные параметры (например, `tableToken`, `reason`, `comment`).
- `NOT_FOUND` (404) — неизвестный `tableToken` и т.п.
- `SUBSCRIPTION_BLOCKED` (423) — подписка past_due/suspended/suspended_by_platform.
- `DATABASE_UNAVAILABLE` (503) — база данных недоступна.

### Security note
**Не логируйте и не шарьте `initData` и session token**, не кладите их в багрепорты или тикеты. Все примеры в README содержат только placeholder-значения.

## Billing (MVP)
Минимальная схема биллинга:
- Таблицы: `billing_invoices`, `billing_payments`, `billing_notifications`.
- Статусы инвойсов: `DRAFT`, `OPEN`, `PAID`, `PAST_DUE`, `VOID`. Статусы платежей: `SUCCEEDED`, `FAILED`, `REFUNDED`.
- `BillingProvider` определяет создание инвойса и обработку вебхуков; для dev доступен `FakeBillingProvider`, для карт можно включить `GenericHmacBillingProvider` через `BILLING_PROVIDER=generic_hmac`.
- `BillingService` хранит инвойс/платёж и применяет события оплаты через идемпотентные provider event id.
- `SubscriptionBillingEngine` + `SubscriptionBillingJob` периодически создают инвойсы, рассылают напоминания, переводят просроченные счета в `PAST_DUE` и замораживают подписку. При оплате через `BillingHooks` подписка возвращается в `ACTIVE`.

Platform/billing product status is tracked in `docs/PLATFORM_COCKPIT.md`. The smoke-closed MVP is manual/fake-provider billing with explicit invoice/checkout ensure, manual mark-paid, advance next invoice and courtesy days. `GenericHmacBillingProvider` is an integration base; real acquiring provider rollout, Telegram Stars and recurring automatic payments are separate future milestones unless explicitly implemented and smoked.

Order/session/tab core product status is tracked in `docs/ORDER_SESSION_TAB_CORE.md`. Active order scoping by `tableSessionId`/`tabId`, Guest History and Post-Visit Feedback are closed and stay in regression. Force-close policy, personal-tab integrity, persistent repeat, preorder and broader analytics remain open; current Nth Hookah loyalty code is a substantial but not yet product/release-reconciled foundation, not a blank future feature.

Analytics/events product status is tracked in `docs/ANALYTICS_EVENTS.md`. Analytics events, audit/event boundaries, KPI formulas, role dashboards and privacy rules are `SPEC UPDATED`; implementation and Platform analytics dashboards remain partial/future unless specific event emission and payload safety are verified.

Security/RBAC product status is tracked in `docs/SECURITY_RBAC_MATRIX.md`. Roles, scopes, permissions, surface parity, dangerous actions, auth/trust boundaries and security smoke checklist are `UPDATED`; permission parity and dangerous-action audit remain partial unless route tests/smoke prove them.

Menu/options/stop-list product status is tracked in `docs/MENU_OPTIONS_STOPLIST.md`. Selected-option parity, Staff availability, Shift Check Phase 1, shared bootstrap and multiple bounded mutation-audit families are smoke-closed. Descriptions, featured/top-list, advanced constructor/modifiers, media and the exact remaining concurrency/RBAC/audit gaps stay open under the master inventory.

Venue Mode operations product status is tracked in `docs/VENUE_OPERATIONS.md`. Venue dashboard, orders, batches, tabs/bill, staff calls, bookings, menu/stop-list, tables/QR, staff/invites, staff-chat, settings, stats and operational smoke are `SPEC UPDATED`; Venue Mode is source of truth and staff-chat is radar/shortcut only.

Booking lifecycle product status is tracked in `docs/BOOKING_LIFECYCLE.md`. Queue/hold/list/chat, confirmed arrival and booking `SEATED` → Guest History/Feedback paths are implemented by slice; reminder rollout, no-show semantics, conversation uniqueness, real two-account isolation and preorder remain open.

Telegram fallback/staff-chat product status is tracked in `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md`. Staff-chat is radar/shortcut only. The bounded Platform Owner Guest-QR test escape is smoke-closed; Platform menu parity still needs an exact audit, and real fallback/staff-chat pilots, personal notification policy and delivery history remain open.

Testing/QA smoke strategy is tracked in `docs/TESTING_QA_SMOKE_STRATEGY.md`. Local validation, GitHub Actions expectations, change-type test matrix, manual smoke suites, staging deploy policy, failure reporting and Codex handoff rules are `UPDATED`; docs-only changes do not require staging deploy.

Guest growth/retention product status is tracked in `docs/GROWTH_RETENTION.md`. History, Post-Visit Feedback, venue favorites, simple promotions and Happy Hours are closed by bounded releases; Repeat Phase 1 is locally validated with deferred manual smoke, and Gift still needs release gates. Favorite-item and placement backend/Telegram foundations exist but need Mini App/product parity; Nth Hookah loyalty has substantial runtime that requires a dedicated product/release audit. Consent, campaigns, promo codes, referrals, paid-ad productization and advanced recommendations remain open/deferred.

## Telegram payments: Stars vs external billing
Telegram поддерживает оплату Stars и внешние платежи, это разные потоки:
- Stars API: https://core.telegram.org/api/stars
- Payments for bots: https://core.telegram.org/bots/payments

## Database (Postgres + Flyway)
- Скопировать переменные окружения: `cp .env.example .env`
- Для локальной разработки PostgreSQL: `docker compose up -d postgres`
- Загрузить переменные окружения в shell (bash): `set -a; source .env; set +a`
- Запустить backend: `./gradlew :backend:app:run`
- Проверить: `curl -f http://localhost:8080/db/health`
- В Docker backend подключается к `postgres:5432`, снаружи Docker локальный `.env.example` использует `localhost:5433`.

## Deployment (MVP)
Ниже — минимальный набор шагов и параметров для безопасного деплоя. Все значения — placeholder, реальные секреты не храните в репозитории.

### Обязательные переменные окружения
База данных:
- `DB_JDBC_URL=jdbc:postgresql://<db-host>:5432/<db-name>`
- `DB_USER=<db-user>`
- `DB_PASSWORD=<db-password>`

JWT/сессии Mini App:
- `API_SESSION_JWT_SECRET=<session-jwt-secret>`
- `API_SESSION_TTL_SECONDS=3600`

Billing webhook:
- `BILLING_WEBHOOK_SECRET=<billing-webhook-secret>`
- `BILLING_WEBHOOK_IP_ALLOWLIST=<cidr-or-ip-list>` (опционально, через запятую)
- `BILLING_WEBHOOK_IP_ALLOWLIST_USE_X_FORWARDED_FOR=true|false` (включать только за доверенным прокси)

Card checkout (Generic HMAC provider):
- `BILLING_PROVIDER=generic_hmac`
- `BILLING_GENERIC_CHECKOUT_BASE_URL=https://payments.example.com/checkout`
- `BILLING_GENERIC_MERCHANT_ID=<merchant-id>` (опционально)
- `BILLING_GENERIC_CHECKOUT_RETURN_URL=https://miniapp.example.com/billing/return` (опционально)
- `BILLING_GENERIC_SIGNING_SECRET=<provider-webhook-signing-secret>`
- `BILLING_GENERIC_SIGNATURE_HEADER=X-Billing-Signature` (опционально, по умолчанию это значение)

Webhook `POST /api/billing/webhook/generic_hmac` должен содержать подпись HMAC SHA-256 в заголовке `BILLING_GENERIC_SIGNATURE_HEADER` и JSON с полями `event_id`, `payment_status`, `invoice_id`, `amount_minor`, `currency`.

Telegram webhook (если используете webhook-режим бота):
- `TELEGRAM_BOT_ENABLED=true`
- `TELEGRAM_BOT_TOKEN=<telegram-bot-token>`
- `TELEGRAM_STAFF_CHAT_LINK_SECRET_PEPPER=<staff-chat-link-secret-pepper>`
- `TELEGRAM_WEBHOOK_SECRET_TOKEN=<telegram-webhook-secret>`
- `TELEGRAM_WEBHOOK_PATH=/telegram/webhook`

Публичный пилот Telegram на staging:
- `TELEGRAM_TRAFFIC_POLICY=PRODUCT`
- `TELEGRAM_ALLOWED_USER_IDS=`
- `TELEGRAM_ALLOWED_CHAT_IDS=`
- `VENUE_STAFF_INVITE_SECRET_PEPPER=<restricted-non-placeholder-secret>`

Персонал подключается через действующее приглашение, а не через редактирование статических списков
ID. Активный pepper хранится только в server-side `.env` с ограниченным доступом и никогда не
попадает в Git; его замена делает все ожидающие ссылки недействительными. Историческая
`ALLOWLIST`-процедура с restricted `.env` и
`/etc/hookah-bot/staging/telegram-allowlist.manifest` сохранена только как совместимость/
свидетельство; она операционно устарела и не авторизует normal staging, public pilot,
rollback или V126.

### HTTPS termination через reverse proxy
Backend слушает HTTP, TLS завершается на edge. Пример для Nginx:
```nginx
server {
  listen 443 ssl http2;
  server_name example.com;

  ssl_certificate     /etc/ssl/certs/fullchain.pem;
  ssl_certificate_key /etc/ssl/private/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

Пример для Caddy:
```caddy
example.com {
  reverse_proxy 127.0.0.1:8080 {
    header_up Host {host}
    header_up X-Real-IP {remote_host}
    header_up X-Forwarded-For {remote_host}
    header_up X-Forwarded-Proto {scheme}
  }
}
```

### X-Forwarded-For и IP allowlist для billing webhook
Если вы используете `BILLING_WEBHOOK_IP_ALLOWLIST`, то сервис может проверять IP запроса. За proxy/ingress реальный IP приходит в `X-Forwarded-For`, поэтому включайте `BILLING_WEBHOOK_IP_ALLOWLIST_USE_X_FORWARDED_FOR=true` **только** если edge гарантированно очищает/перезаписывает этот заголовок. Иначе злоумышленник сможет подставить IP в `X-Forwarded-For`. Не используйте `$proxy_add_x_forwarded_for` для allowlist, если входной `X-Forwarded-For` не очищается: он сохраняет первый IP из клиентского заголовка.

### Минимальный security checklist
- **Не логировать** `initData` и session token (см. секцию Auth: `POST /api/auth/telegram`).
- **Не коммитить** секреты и реальные токены (`.env`, `BILLING_WEBHOOK_SECRET`, `TELEGRAM_BOT_TOKEN`, `API_SESSION_JWT_SECRET` и т.д.).
- **Ограничить доступ** к `POST /api/billing/webhook` на уровне сети (firewall, security groups, allowlist).
- **Включить rate limits** на edge (Nginx/Caddy/ingress), если возможно.

## Mini App локально
```bash
cd miniapp
npm ci
npm run dev
```

Переменная `VITE_BACKEND_PUBLIC_URL` управляет URL backend для запросов из miniapp. Для Telegram Mini App smoke используйте постоянный dev origin `https://dev.hookahtootah.club` через SSH reverse tunnel; подробный порядок описан в `docs/LOCAL_TELEGRAM_MINIAPP.md`. Для обычной проверки в браузере можно временно поставить `http://localhost:8080`.

## Прокси Mini App через backend
```bash
export MINIAPP_DEV_SERVER_URL=http://localhost:5173
./gradlew :backend:app:run
# открыть http://localhost:8080/miniapp/
```

## Сборка miniapp
```bash
cd miniapp
npm ci
npm run build
```

## Запуск через Docker
```bash
cp .env.example .env
docker compose up --build
curl http://localhost:8080/health
curl http://localhost:8080/version
```

Docker build собирает production Mini App и копирует статику в backend image. По умолчанию контейнер отдаёт Mini App через `http://localhost:8080/miniapp/`; `MINIAPP_DEV_SERVER_URL` нужен только для локального Gradle/Vite dev-прокси вне staging.

## Mini App статика
- Если нет dev-сервера, можно собрать `npm run build` и указать `MINIAPP_STATIC_DIR=miniapp/dist`, после чего открыть `http://localhost:8080/miniapp/`.

## Staging
Канонический deploy/release runbook: [docs/DEPLOYMENT_RUNBOOK.md](docs/DEPLOYMENT_RUNBOOK.md).
Минимальный one-VPS staging runbook: [docs/STAGING_DEPLOYMENT.md](docs/STAGING_DEPLOYMENT.md).
Текущий staging URL: `https://staging.hookahtootah.club`, Mini App: `https://staging.hookahtootah.club/miniapp/`.

One-command deploy from local machine:
```bash
BACKEND_IMAGE=hookah_bot_ant-backend:<candidate-sha> \
EXPECTED_BACKEND_IMAGE_ID=sha256:<reviewed-image-id> \
./scripts/deploy-staging.sh hookah-staging
```

This defaults to the public-pilot `PRODUCT` profile. The fail-closed
`STAGING_ADMISSION_PROFILE=isolated-allowlist` implementation/test compatibility path is retained,
but is operationally superseded and has no current normal-staging, public-pilot, rollback or V126
authorization.

If fresh SSH connections are unreliable during deploy, use the explicitly opt-in persistent SSH wrapper documented in the staging runbook:
```bash
BACKEND_IMAGE=hookah_bot_ant-backend:<candidate-sha> \
EXPECTED_BACKEND_IMAGE_ID=sha256:<reviewed-image-id> \
./scripts/deploy-staging-controlmaster.sh hookah-staging
```

## Telegram Bot (long polling / webhook)
- Скопировать `.env.example` → `.env` и заполнить переменные `TELEGRAM_*` (токен не коммитить).
- Для long polling: `set -a; source .env; set +a; ./gradlew :backend:app:run`.
- Для webhook: нужен публичный HTTPS. Запустить backend, затем вручную вызвать setWebhook:
  ```bash
  curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
    -d "url=https://your-domain/telegram/webhook" \
    -d "secret_token=<TELEGRAM_WEBHOOK_SECRET_TOKEN>"
  ```
- Проверка: в Telegram отправить `/start` и `/start <table_token>` — должно показать меню или контекст стола.
- Для локальной проверки table_token (при поднятой БД `docker compose up -d postgres`):
  ```sql
  INSERT INTO venues(name, status, staff_chat_id) VALUES ('Demo Hookah', 'PUBLISHED', NULL) RETURNING id;
  -- возьмите id из предыдущего шага
  INSERT INTO venue_tables(venue_id, table_number) VALUES (<venue_id>, 5) RETURNING id;
  INSERT INTO table_tokens(token, table_id) VALUES ('demo-token', <table_id>);
  ```
