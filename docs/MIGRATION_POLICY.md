# Migration policy (Flyway)

Canonical general release/deploy and rollback policy is `docs/DEPLOYMENT_RUNBOOK.md`. The single
historical PostgreSQL V125→V126 policy/state-machine order and recovery boundary are
`docs/V126_STAGING_CUTOVER_CONTRACT.md`; executable authority is only
`scripts/v126-cutover.sh`. This file remains the Flyway migration detail policy and does not
authorize migration execution.

Отдельный утверждённый [CR-1](CLEAN_REINSTALL_CONTRACT.md) задаёт EMPTY→V126 и
последующие совместимые forward migrations **новой независимо принятой установки**.
HT33 реализует controller transitions; HT34 добавляет disposable Docker runtime
с реальными bootstrap/app/forward tests. Production enrollment/runtime adapters
ещё отсутствуют. Обновление major версии PostgreSQL Engine не входит в этот workflow. Это не альтернативный вход в старый cutover/INIT/R0.
Нижеописанные исторические V126 guards остаются неизменными.

Документ описывает безопасный процесс валидации и обычного применения миграций без даунтайма;
контролируемое окно V126 на staging является явно описанным исключением ниже.

## Результат начисления льготных дней

V143 PostgreSQL и V144 H2 добавляют в billing_adjustments nullable operation_key (UUID,
уникальный при наличии) и operation_response (снимок ответа). Строки прежних версий
сохраняют NULL. До запуска V143 проверяются backup и восстановление V142 на отдельной БД.
Переход сохраняет таблицы, суммы и прежние даты. После начала начислений старый backend
обходит обязательный ключ: возвращать его в трафик нельзя. Используйте согласованный
forward fix. Восстановление рабочей БД требует отдельного решения владельца.

## Suspension provenance — PostgreSQL V152 / H2 V153

Adds nullable constrained source columns on `venues` and `venue_subscriptions`.
There is no default, historical rewrite, backfill, or change to prior SQL bytes.
Existing states, invoices, coverage and audit rows are preserved. New writers
commit provenance with the existing state transition and preserve it on a same-state
request. Both writers can hold independent restrictions for the same venue.

An old binary does not write these facts. Mixed-version writers cannot provide
complete provenance. Use a reviewed single-writer transition or a compatible
forward fix and qualify the exact manifest through the current operator runbook.
The application PR neither registers the production V152 operator profile nor
authorizes deployment.

## Hall/seating append-only migration candidate (HT-HALLS-SEATING-TABLE-BOOKING-01)

The verified base has PostgreSQL V131 and H2 V132. New tails are PostgreSQL
`V132__halls_seating_table_booking.sql` and H2 `V133__halls_seating_table_booking.sql`.
Historical SQL bytes/checksums are unchanged. Forward tests start from the preceding head with
existing users, table/QR, booking, visit/session/order and a closed financial report; they verify
identity, NULL unknown values and report preservation after migrate + validate.

New hall/rule/media/seating/movement/idempotency tables extend the existing physical table,
booking and visit models. Existing rows receive neither fake capacity nor fabricated end/guest.
The guest user FK becomes nullable only with the explicit offline identity/source contract.
Both new features default OFF. PostgreSQL row locks and H2 functional tests have distinct roles;
H2 tests are not evidence for concurrent PostgreSQL writers.

Once offline reservations or new physical seating exist, an old application that assumes every
booking/visit has a Telegram user or ignores physical occupancy is not a compatible rollback.
Use a reviewed compatible forward fix. A release requires exact migration compatibility review,
backup/readiness, current exact-SHA CI and separate deploy authorization. Local release manifest
fixtures accepting this exact tail are tests, not approval of a live migration or mixed-version
rollout. No Flyway repair, historical SQL edits or real data changes are authorized here.

## Open table reservation migration (PR #331)

PostgreSQL V153 and H2 V154 append `open_table_reservations`. The new check permits
a NULL end for a table reservation and still requires a finite end to follow the start.
A separate flag records a deliberately open period for new bookings. Existing rows
keep their original times and assignments; historical NULL ends are not classified by
the migration. Earlier migration files and Flyway history remain unchanged.

The previous application does not enforce the new open-period contract. Do not run
old and new booking writers together on the migrated schema. Once the database holds
a table reservation with no end, the previous check cannot be reinstalled over it.
Use a forward fix or an authorized recovery that preserves subsequent writes. Any
pre-write restoration requires the normal qualified backup and separate release
authorization.

## Operational visit migration

PostgreSQL V154 and H2 V155 add nullable operational arrival and departure timestamps to
`visits`. A check requires a recorded arrival and chronological order before a departure
can be stored. Earlier rows and Flyway history retain their original values. Existing
unreleased physical seating is read from its explicit evidence.

The previous writer cannot honor an arrived reservation that is waiting for physical seating.
Admit the release with a single compatible writer. A return to an older writer with such
reservations requires explicit reconciliation or a compatible forward fix. The tests authorize
no live migration.

### Staff orders before physical seating

PostgreSQL V155 and H2 V156 add visit-scoped staff submissions and allow a physical table
and session to be absent together on an explicit visit order. Old order, session, tab and
Flyway rows are retained. The venue and visit must agree, and only one active order can
use the same operational visit. The original order and shift are retained on seating.
Once off-table orders exist, the previous runtime cannot safely list or settle them.
Release needs the schema-changing path and a qualified recovery point. An app-only
rollback with these new writes is unsupported.

### Раздельные счета

PostgreSQL V156 и H2 V157 сохраняют прежние счета и финансовые события.
Исторические оплаты остаются без привязки к конкретному счёту. В production
применяется [строгий переход V155 → V156](PRODUCTION_PILOT.md#строгий-переход-v155--v156)
с одним совместимым writer. Старый backend не учитывает анонимные счета,
фиксированный состав при расчёте и адресные оплаты. Восстановление рабочей
V156 должно сохранить эти данные и журнал идемпотентности. При проверке
изменений сверяйте обе цепочки Flyway с реестрами CI и манифестом PostgreSQL
из релизного JAR.

## Политика для CI

1. Любое изменение схемы должно идти через Flyway-миграции (`classpath:db/migration/...`).
2. В CI обязательно выполняются:
   - `./gradlew :backend:app:ktlintCheck`
   - `./gradlew :backend:app:test` (включая Testcontainers-сценарии, требуется Docker)
3. Валидация миграций в CI выполняется тестами, которые запускают Flyway `validate + migrate` на H2/Postgres.
   Минимальная проверка локально:
   - `./gradlew :backend:app:test --tests "*Migration*"`

> Даже если SQL-миграции в PR не менялись, `:backend:app:test` остаётся обязательным, чтобы поймать рассинхрон схемы и кода.

## Применение миграций в production

1. Миграции применяются автоматически на старте backend через `DatabaseFactory` (Flyway).
2. Для обычной совместимой миграции:
   - сначала запустить один инстанс новой версии (canary/pre-deploy),
   - дождаться успешного завершения Flyway в логах,
   - затем раскатывать остальные инстансы.
3. После старта проверить `GET /db/health` и отсутствие ошибок Flyway в логах.

### Исключение для PostgreSQL V126 на staging

Общий canary/rolling порядок выше к V126 не применяется. PostgreSQL V126 меняет семантику курсора
непрочитанных сообщений; старый V125 backend обновляет только `last_read_at`, поэтому смешанная
работа V125/V126 может повторно создавать или искажать unread-индикаторы. V126 разрешён только через
20 последовательных receipt-gated состояний `scripts/v126-cutover.sh` по политике
`docs/V126_STAGING_CUTOVER_CONTRACT.md`: публичный generic `503` drain, остановленный V125 backend,
нулевые writer/unidentified/idle-in-transaction sessions, prepared transactions и replication
slots, обе проверенные backup/rehearsal точки и финальный preflight предшествуют отдельно
разрешённому запуску ровно одного V126 backend под `PRODUCT` + временным `V126_SMOKE`.
Baseline дополнительно требует content hashes restricted database/identity files, полного staging
`.env` и ordinary Caddyfile, а также побайтовое совпадение удалённых `docker-compose.yml`,
maintenance guard и admission guard с exact `RELEASE_SHA` Git objects. Каждая зависимая remote
операция повторно проверяет точное baseline- или завершённое maintenance/Caddy receipt-состояние;
частичный переход без receipt допустим только в точной recovery-позиции, если его детерминированное
обратное преобразование восстанавливает immutable source bytes. Это отдельная предпосылка подготовки
HT-13; sequencer не загружает и не исправляет execution surface. Запуск backend выполняется
create-only/`--no-build`, с restart policy `no`, `RestartCount=0` и ровно одним явным start; runtime
gate требует один long-polling V126 backend, global V125 zero и project old-image zero.

Точный main `ecb09601975678a41d89e5c824cc7812c7876481` (tree
`8c97996e317f0182b4871d2a2537a732d4830f64`, родители по порядку
`9f51ebbd2dae0702b4b2f6333c1b42fc94cd1fc1` и
`d9c656b1c5feb757b79558209f130c08cba81cf5`) является базой HT-12P, а не финальным release SHA.
Финальный SHA выбирается только после отдельной авторизации интеграции HT-12P в main и нового
успешного exact-SHA main Actions run. До этого миграционные tree/blob identities должны оставаться
побайтно равны базе; любое расхождение блокирует release identity.

После применения V126 нельзя запускать V125 поверх этой базы и нельзя использовать частичный
restore, `flyway repair`, ручное редактирование `flyway_schema_history`, cursor rows или domain data.
Каждая recovery branch классифицирует Flyway до изменения Caddy/backend. Основной ответ на ошибку —
выполнить bounded post-V126 stop: сохранить публичный drain, остановить exact V126, уже
остановленное, неожиданное V125 или unknown/multiple состояние до доказанного backend zero, явно
запретить V125 и потребовать отдельно reviewed V126-compatible forward fix. Pre-V126 recovery может
завершить только проверенную частичную Caddy activation перед безопасным V125 rollback. Full-DR
sequencer проверяет backup/session prerequisites и фиксирует принятую точку
восстановления/data-loss boundary, но всегда останавливается до отдельной restore-авторизации.
Частичный или автоматический restore запрещён.

## Правила безопасности миграций

В новом CR-1 lifecycle ordinary release допускает неизменную схему либо append-only
forward migration с независимым exact compatibility review, CI, owner approval и
текущей backup/recovery readiness. Старые SQL SHA-256/checksums/history не меняются;
ожидаемый DDL fingerprint квалифицируется до dispatch. Destructive/incompatible
изменения требуют отдельного expand/backfill/contract решения. FAILED/UNKNOWN
запрещают повтор до reconciliation; нет автоматического repair, restore, downgrade
или V125 rollback. Реализация и ограничения — только в CR-1.

- Не редактировать уже применённые versioned-миграции (`V*__*.sql`), добавлять только новую версию.
- Для потенциально долгих DDL использовать совместимую, поэтапную стратегию (expand/contract).
- Любые destructive-операции (`DROP`, массовые `UPDATE`) предварительно прогонять на staging/restore-копии.
- Никогда не изменять уже зафиксированные V126/H2 V127 blobs или checksums для подготовки релиза;
  исправление после применённой V126 оформляется новой reviewed forward migration.
