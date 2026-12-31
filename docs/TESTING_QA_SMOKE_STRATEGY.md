# Testing / QA Smoke Strategy

## Гостевой Web · HT-WEB-003

Для staging использовать HTTPS, независимые профили и синтетические данные.
Входить через действующие ссылки заведения. В полном личном входе проверить
заметность самостоятельной регистрации без приглашения, повторную авторизацию
и возврат к тому же заведению. При нескольких заявках открыть именно созданную.
Сверить границу суток у визита и срока удержания. Во время медленной проверки
столов изменить форму и убедиться, что без повторного действия записи нет.
При потере ответа на сообщение перезагрузить вкладку, добавить пробел в конце
и повторить. В теме должна остаться одна реплика. Измерять задержки на заранее
открытых экранах, отдельно проверять возврат сети и вкладки из фона.

1. Открыть прямую ссылку и старый псевдоним без Telegram. Сверить поиск, часы,
   исключения, фотографии, меню, стоп-лист, варианты и публичные сведения о команде.
   Проверить запрет снятой публикации и доступ по ссылке при скрытии из каталога.
2. Войти новым личным профилем. Проверить `guestOnly`, смену профиля, чужую бронь,
   обновление после возврата из фона и сохранность корзины другого активного визита.
3. Для заявки со столом и без стола потерять ответ после записи, перезагрузить и
   повторить. Проверить один ID и одну запись. Затем отправить независимую заявку.
   Повторить ночной, 24/7, закрытый день и конфликт занятости из HT-BOOKING-001.
4. Проверить обе очереди на открытых экранах. Измерить время до появления заявки,
   изменения условий и ответа. Проверить черновик и неопределённую отправку при
   одновременной смене статуса, отмену, историю и повторный вход. Сверить доступ
   владельца без Telegram, управляющего и сотрудника. Отдельно пройти связанный аккаунт.
5. На физических iOS и Android проверить клавиатуру, возврат в браузер, Telegram,
   QR/NFC, подтверждение за столом, заказ и личные счета. Проверить медиа из реального
   разрешённого хранилища. Эмуляция не закрывает эти пункты.

Локальные регрессии включают `PublicGuestRoutesTest`, `BrowserAccessPostgresTest`,
`BookingScheduleInterleavingPostgresTest` и `web-guest.spec.ts` в Chromium и WebKit.

## Синхронизация заказов · HT-WEB-001

1. На локальных HTTPS, Ktor и PostgreSQL откройте четыре независимых контекста.
   Поставьте персонал Web и Mini App в очередь до первого заказа. Чередуйте
   гостей Web и Mini App. Сопоставляйте отправку по `batchId`, включая дозаказы.
   Для сравнения со старой сборкой разнесите минимум 30 отправок в каждом
   направлении по фазам опроса. Отдельно измеряйте клик до ответа и фиксацию
   транзакции до видимой строки после отрисовки. Учитывайте пропуски, число
   HTTP-запросов и работу БД. Не начинайте отсчёт при получении сигнала.
2. Проверьте принятие, отказ, выдачу, запрос счёта, вызов и его обработку.
   Откройте на соседнем устройстве форму с вводом. При изменении остатка
   проверьте блокировку старого подтверждения. Повторите потерю ответа, гонку
   принятия и возврат в сеть. Новых команд от автоматической сверки быть не должно.
   С активной рабочей сессией STAFF дождитесь закрытия кассы на другом устройстве.
   Сверните и верните экран стола, повторите для ссылки на конкретную смену.
   Проверьте доступность навигации, отсутствие прежних сумм и запросов архива.
   Отличайте успешный ответ об отсутствии текущей смены от отказа или сбоя сети.
3. Два личных счёта на 700 и 350 ₽ дают продажу 1 050 ₽. После первой оплаты
   остаются 350 ₽ и занятый стол. После ухода проверьте оба старых доступа,
   новую посадку и архив. Отдельно проверьте частичную оплату одного счёта
   и приглашение в общий. Сосед, другой пользователь и другое заведение не
   должны получать ревизию чужого счёта. Отзовите доступ во время ожидания.
4. Проверьте обычную переписку с ботом и живую карточку рабочего чата через
   реальные обработчики с локальной подменой доставки. Задержите приём
   Telegram. Убедитесь, что Web продолжает работать. Закройте вкладку, отключите
   канал изменений, перезапустите тестовый сервер и проверьте штатное чтение.
   Проверку настоящих устройств, сети и уведомлений ведите отдельно.
5. Проверьте независимые первые заказы и дозаказы разных столов. При спокойной
   работе и коротком всплеске фиксируйте запросы, транзакции, пиковую занятость
   пула, CPU и память. Отдельно сравните изменение числа гостей, продление,
   заказ без стола, пересадку и освобождение при ожидающих читателях второй
   точки. Считайте пропуск каждого конкретного ID, даже если затем пришёл
   более новый пакет. Время ответа API и кадр отрисовки измеряйте раздельно.
6. На коротком экране проверьте кнопку «Добавить позиции», навигацию,
   подтверждение брони и принятие вызова в середине списка. Повторите
   при быстрой перерисовке, с клавиатурой, отступами Telegram и в обеих темах.
   Изменившееся действие нельзя случайно выполнить повторным нажатием Enter.
7. До выпуска через фактический прокси проверьте независимый GET ожидания
   без кеширования, сохранение X-Visit-Table и X-Order-Revision, ответ за 12 с
   плюс запас на проверки и сеть (клиент отменяет ожидание через 18 с), обрыв
   и повторное открытие. При откате на #373 проверьте повторное открытие
   старого комплекта без повторных записей. Не записывайте значения заголовков
   или данные визита в журнал и доказательства.
8. Перезапустите один локальный процесс Ktor с открытыми ожиданиями гостя
   и персонала. При остановке не должно появиться мнимой ревизии, команд
   записи или ошибок отправки ответа уже остановленным сетевым обработчиком.
   Проверьте новую отправку после переподключения и резервный опрос при обрыве.
9. Для брони на границе местной даты проверьте обычные часы и исключение
   на дату. Меняйте часовые пояса JVM и SQL-сессии независимо. Часы работы
   читаются как местное время заведения, а `agreed_end_at` сравнивают с точным
   моментом, включая дату. Разный текст смещения не меняет момент окончания.

### Гостевой браузер при параллельном чтении · #1017

- В `public-table.spec.ts` меняйте порядок доставки ответов, сохраняя
  исходные таймауты. После потери ответа на выход дождитесь отказа
  перепроверки завершённого визита и перезагрузите страницу. Подтверждение
  видно, старый доступ закрыт, при новой посадке сообщения уже нет.
- Между нажатием и отпусканием кнопки вызова доставьте ревизию.
  Верните старый пустой список после подтверждения нового вызова.
  Проверьте одну отправку, один вызов у сотрудника и смену статуса
  у гостя при принятии и завершении. Повторите приглашение на разных
  этапах чтения `tabs` и `order/active`. Число участников должно обновиться
  даже при неизменных позициях.
- На релизной сборке повторите `two confirmed browser guests` в Chromium
  и WebKit с H2 и PostgreSQL. После личного выхода третьего гостя первые
  двое продолжают заказывать. Сверьте личные счета, приглашение, вызов,
  число заказов и отправок. Физическую проверку на iPhone ведите отдельно.

## Cross-platform acceptance

For each [required client](PRODUCT_SPEC.md#cross-platform-access), record build,
environment, OS version, browser or Telegram and WebView versions where available, device,
authenticator type, test data source and result. Track PASS, FAIL and NOT RUN per scenario.
Distinguish live staging, isolated HTTPS with real services and controlled responses. Keep
native browser runs, virtual authenticators, viewport or SDK emulation and physical device
results separate. A passing engine or viewport check leaves the untested client open.

Check navigation, readable controls with the keyboard open, narrow and landscape layouts,
touch and pointer input. Cover invitation, password plus TOTP without passkeys, supported
platform passkeys, recovery, sleep, reconnect, reload, concurrent tabs and device revocation.
Check that private data disappears on account switch and access loss. Verify off-duty views,
same-role actions, venue isolation and that work and cash sessions remain independent.
Compare one order across browser and Mini App through late items, split bills, partial and
mixed payment, concurrent retries and release. Check server totals and absence of duplicate
effects. Record OS-specific differences and any outstanding physical checks.

## HT-UX-001-03 Рабочий кабинет заведения

См. [карту входов](VENUE_OPERATIONS.md#куда-перешли-функции). Для старых проверок
используйте актуальные входы по роли. Сохраните проверку самих операций, полномочий
и прямых ссылок при переходе от прежней главной к «Обзору» и «Сегодня».

- Одна точка с приглашением на пустой локальной БД. Владелец без Telegram и
  управляющего проходит рабочий вход, настраивает часы, стол и чай за 350 ₽.
  Проверить публикацию и потерю ответа. Просмотр карточки, код визита и отправка
  заказа проверяются отдельно. Касса открывается при первой отправке.
- В другом контексте подтвердить отсутствие заказа после привязки гостя. Отправить
  две порции. На открытой очереди измерить от получения события с идентификатором
  отправки до соответствующей видимой строки. Зафиксировать отдельно задержку
  самого события. Не подменять проверку ручным обновлением списка.
- Сверить один заказ, одну отправку, один счёт. После выдачи должно быть
  700 ₽ начислено, 0 ₽ оплачено и 700 ₽ осталось. Записать 700 ₽ наличными
  с завершением обслуживания. Проверить прекращение доступа гостя, одну продажу,
  одну оплату и нулевой остаток в архиве после закрытия кассы и повторного входа.
- Из Web и Mini App сверить заказ и дозаказ, одновременное принятие, отдельные счета
  и повторное открытие. Гостевая заявка на вечер не подтверждает текущую посадку.
  Проверить разрешённые переходы к событиям и пустые очереди.
- Владелец с двумя точками, общий и личный браузер, приоритет ссылки, возврат,
  черновик, задержанный ответ, отзыв прав. Управляющий вне смены, сотрудник
  с правом изменения наличия и без него. Проверить ручной показ, правку,
  отмену и восстановление смены, ночной интервал и независимость решения спора.
- Проверить две полные недели и разрыв в данных, две смены в один день, валюту,
  нулевую базу и одну закрытую смену. Для графика обязательна сверка с недельными
  итогами. В двух темах проверить контраст, размер 320, 390, 820 и 1440,
  экранную клавиатуру, возврат и возобновление после потери сети.

Профильные сценарии клиента находятся в `venue-overview.spec.ts`,
`venue-order-refresh.spec.ts`, `venue-shell.spec.ts`, `web-access.spec.ts`,
`venue-duty.spec.ts`, `venue-stats.spec.ts` и `guest-smoke.spec.ts`.
Они дополняют полный набор и portable-проверку. Эмуляцию SDK, имитации API
и локальный сервер фиксируют отдельно от приёмки на физических устройствах.

### Проверка первого заказа и двух счетов

Дополнительные сценарии HT-UX-001, этап 03.1.

1. После публикации сразу запросить код со страницы стола. При отказе сохранить
   обе страницы в один момент без кода и ключей. Отдельно сверить публикацию,
   гостевую выдачу, наличие записи подписки, посадку и отсутствие заказа.
   Не приписывать HTTP 423 конкретную причину. Проверить отказ с кодом
   `SERVICE_SUSPENDED` и без кода. После штатной активации и посадки продолжить
   в той же корзине. При потере ответа на успешную запись проверить повторный
   клик и обновление вкладки. Новая запись без явного действия запрещена.
2. Сотрудник меняет наличие одной позиции. Проверить собственный стоп-лист,
   скрытую категорию и оба ограничения вместе, смену состояния во время записи,
   удаление позиции другим пользователем, отказ PATCH вместе с отказом чтения,
   сверку после повторного входа в Web и Mini App. Правка цены управляющим
   не изменяет цену в ранее отправленном заказе.
3. В «Сегодня» открыть вызов из отфильтрованной очереди. Сверить причину,
   комментарий, число позиций, ожидание и время будущей заявки. После возврата
   и обновления проверить положение строки. Повторить с правом просмотра и
   после начала смены. Проверить отсутствие отдельных запросов на каждую строку,
   повторных сигналов, устаревших подписей и задержки до планового опроса.
   В двух вкладках проверить общий сигнал и квитанцию после одновременного обновления.
   Отдельно вернуть устаревший первый снимок журнала, включая вкладку без звука
   и запись ещё не завершённой доставки. Сверять после завершения обновления.
   Удерживая блокировку звука, проверить, что очередь, счётчик и список событий
   уже показывают новый заказ. При медленном чтении дважды запросить обновление.
   Допускается одна дополнительная сверка. Даже при её отказе исходное событие
   должно остаться в списке с отметкой об устаревании данных и одним сигналом.
   В тестах с переводом времени дожидаться завершения текущей сверки и давать
   таймерам координации вкладок выполняться между переводами часов.
4. На релизной сборке, локальном HTTPS, Ktor и PostgreSQL использовать четыре
   контекста. Две порции по 350 ₽ у гостя Web и ещё одна у гостя Mini App
   в том же заказе на другом личном счёте. Проверить предварительную сумму до
   подтверждения, параллельное принятие, выдачу у сотрудника и владельца.
   Первый расчёт оставляет 350 ₽ и активный стол. Повтор того же платежа не
   создаёт запись. Второй доводит сумму оплат до 1 050 ₽ и остаток до нуля.
   Сверить завершение доступа обоих гостей, две отправки, два счёта, одну
   продажу и две оплаты после закрытия кассы и повторного входа. Без реальных
   платежей. Локальная имитация Telegram не заменяет физическую приёмку.

## Automatic venue time zone

Run `VenueTimezoneTest`, the onboarding, card, booking and staff module HTTP tests, the
focused Bot location tests, and the Mini App build and browser smoke. Run the PostgreSQL
V147→V148 case with an existing accounting period and confirm the original UTC instant,
stored zone and card survive a refused move. Exercise a booking near midnight in a UTC
test process and a venue east of Moscow. Check exact city matches, geographic homonyms,
unknown inputs, updates without location, and retry after a refused save.

On an authorized staging release, create an unpublished venue through each onboarding
channel. Verify a same-zone card edit and a cross-zone move before any operations.
Publish a test venue and verify the cross-zone denial. Open its Mini App on a device
configured in a different zone and compare booking, seating, staff schedule, promotion
times and accounting to the venue clock. Verify that no operational history is rewritten.

## Venue staff-chat notification settings

Run the Venue notification HTTP integration in `GuestOrderRoutesTest`, the
`StaffChatNotifierTest` suite, the Bot notification callback tests, and the
Playwright cases matching `venue notification settings`. Use synthetic venues and a
local outbox. Check Owner-only access, per-venue persistence, independent flags and
retained order, call and booking operations with delivery disabled. Verify that a lost
save response is recovered by reloading settings and that device sound is separate.

Build the production Mini App and execute the opt-in `VenueNotificationParityPostgresTest`
with `RUN_VENUE_NOTIFICATION_BROWSER=1`, Chromium and a disposable PostgreSQL 17 database.
The test verifies migration V148, drives real loopback Ktor HTTP and signed synthetic
Telegram updates, and inspects committed settings, operational rows, outbox and mock Bot API
deliveries. Include the focused `TelegramOutboxWorkerTest` cases for a pending first card
and a rejected edit. On Docker 29 run Testcontainers with process-local
`JAVA_TOOL_OPTIONS=-Dapi.version=1.44`.

On a separately authorized staging build, verify both settings entry points and
new delivery to a test group with the switches on and off. Confirm existing queued
messages are unaffected and check the Venue queues in real Telegram WebView.

## Production R2, PDF worker and media recovery

Run the production Python contracts and the existing PDF admission contracts. The PG media lifecycle
suite executes the production inventory against migrated PostgreSQL and checks hide and delete.
Both SDK storage tests send signed requests to a loopback S3 fixture. Use synthetic fixtures only.
On a Linux Docker host, verify the same-image worker on its private IPC volume, read the effective
cgroup v2 limits and submit one valid synthetic PDF before and after stopping the worker.
Exercise the encrypted restore in a network-disabled PostgreSQL 17 container with an independently
pinned byte point and a later pinned PostgreSQL point on the same timeline. Retain the private DB,
restart it, verify tombstones and SHA-256 for the matching objects, and check that the application
cannot log in. Deletion, replacement, hidden profiles, team flags and new keys must leave other
candidates recoverable. Test rejected receipts, corrupt age ciphertext and strict open after a
worker-independent close. CI requires executed StaffPhotoStorageTest JUnit cases and the real age test.
For the synthetic two-point Linux Docker regression, build `:backend:app:installDist`, then run
`python3 -B scripts/test-production-media-restore.py "$APPROVED_PG_DIGEST"` with Java 21, age and
a locally cached PostgreSQL 17 linux/amd64 image. The fixture removes its source before recovery
and checks retained bytes and refused application login after restart. Repeat with only the stale
pre-revocation point. Exercise replacement admission, stale grants, and closed guest/owner HTTP
paths for staff photos, photo/PDF sections and hall plans. Check the new session/role, upload and
explicit guest publication. The Compose cutover CI job runs both backup scenarios. The mandatory
PostgreSQL media route test covers guest and authenticated reads and explicit publication.
Production CI requires the exact disaster hold JUnit testcase and a successful Python first-open
test, including SIGKILL with both tickets prepared. Exercise the empty Telegram queue boundary
without acknowledgements, closed historical tabs, a concurrent write between inventory and
pg_dump, and the same-container cold backup restart. Check the named recovery, polling,
booking-command and PostgreSQL outbox cases in JUnit and the named successful Python cases.
Include deferred bot enablement and a backlog that expires before operator reconciliation.
With the source database intact, the two-point fixture also repairs a missing object
and rejects overwrite, wrong bytes, hidden records and tombstones. For the offline first-install
and compatible rollback rehearsal, run `python3 -B scripts/test-production-first-launch.py
"$LOCAL_AMD64_BACKEND" "$APPROVED_PG_DIGEST" "$LOCAL_CADDY_DIGEST"` after installDist.
The rehearsal requires a free loopback port 18080. It uses a test CA and synthetic
signed Telegram login. It runs the traffic CLI against disposable Compose releases,
including a NEW worker that fails its healthcheck before OLD backend replacement.
Require rollback to reject a mismatched image and incompatible schema, restore the
compatible pair, and retain the same PostgreSQL and closed HTTPS.
[Production operator procedure](PRODUCTION_PILOT.md#копия-и-восстановление-production-media).

## Structured menu item photos

Build Mini App and run `MenuItemPhotoPostgresTest` with `RUN_MENU_PHOTO_BROWSER=1` on
PostgreSQL 17 and loopback Ktor. Chromium uses signed synthetic Telegram identities and the
real HTTP routes. The test uploads through Venue Mini App, replaces and deletes through Bot,
and verifies the Guest thumbnail and full image, an item without a photo, stale URLs, scope,
menu shift-check, stop-list and subscription restrictions. The repository test exercises
concurrent upload, stale delivery, failed replacement and seven-day cleanup with a test clock.
Run `MenuPhotoThumbnailsTest` for bounded decoding, alpha, cache limits and concurrent readers.
Check authenticated thumbnail and full GETs, bodyless conditional reads and denial after replacement
or revocation in `MenuItemPhotoPostgresTest`. Run `favorite-menu-items.spec.ts` and the structured
menu photo and guest branding cases in Chromium and WebKit, including a slow full image, transient
failure, return to a category, account change and deletion. Run `VenueInfoMediaStorageTest` for
signed loopback S3 requests and the optional Bot read deadline. For restore, the existing production media restore fixture includes exact V147/V148
compatibility plus V149 photo inventory, archive checksums, later metadata and guarded repair.

## Portable Mini App release — HT-PORTABLE-RELEASE-SAME-ORIGIN-01

Release auth/API/media resolve against `window.location.origin`; launch/query parameters and
`VITE_BACKEND_PUBLIC_URL` cannot select another backend. Vite dev retains an explicit HTTPS or
loopback HTTP override (origin only, no credentials/path/query/fragment); local default remains
`http://localhost:8080`. Server RBAC/initData validation, CORS, bot URLs and tenant rules are unchanged.

```bash
VITE_BACKEND_PUBLIC_URL=https://unexpected-api.invalid NODE_ENV=production npm --prefix miniapp run build
npm --prefix miniapp run e2e:portable -- --reporter=list,json
python3 -B scripts/check_portable_release_results.py miniapp/playwright-portable-results.json
```

Set `PLAYWRIGHT_JSON_OUTPUT_FILE=playwright-portable-results.json` for that browser run. The existing
`miniapp` CI job builds once with a deliberately wrong dev override, then runs the separate
portable suite in Chromium/WebKit and rejects missing/duplicate/skipped/flaky/retried cases. The
full Chromium smoke inventory runs across `miniapp` and `miniapp-e2e-smoke` and excludes portable tests.
The portable suite serves identical `dist` bytes at two synthetic HTTPS browser origins and mocks
API/Telegram transport without contacting staging/production. Redirect cases use an ephemeral
local TLS server/proxy and an OpenSSL-generated certificate (no system trust changes); installed
Playwright browsers and `openssl` are required. It covers all three entry modes,
session expiry/re-auth/account isolation, scoped image/PDF loading, foreign-media denial and
auth/API/binary redirect rejection (no forwarding of launch credentials to another origin),
invalid/missing launch/configuration and local dev ports. This does not verify public TLS, server auth/RBAC,
Telegram iPhone smoke, a Docker runtime proof or production admission. Those remain later gates.

## HT-VENUE-STATISTICS-UX-REDESIGN-01 — financial presentation

Local implementation; independent review, hosted CI and Telegram iOS acceptance remain separate.
The nine `stats financial redesign` cases in venue-stats.spec.ts are mandatory in the existing
PR/main full-browser inventory. Parser negatives reject each missing/skipped case.
Run the affected statistics/product/navigation/payment-statistics contracts in Chromium/WebKit,
TypeScript/Vite, full final Chromium and current CI parsers. Keep existing context/revoke/late-response,
invalid draft/current refresh, timezone/DST and exact ISO/Long money assertions. Capture full mobile
and desktop before/after Overview/Finance current/closed/empty/partial screens. Receipt methods must
be visible without disclosure; secondary coverage warnings remain visible with details closed.
Check radio keyboard/focus at short viewport and no requests from disclosures. Backend/API/SQL and
financial writers are unchanged: backend evidence may be reused only after exact input/XML hashes
are checked; this frontend task does not require a fresh backend run for an unchanged dependency set.

HT-VENUE-STATISTICS-FIRST-VIEWPORT-FIX-01 adds six mandatory `stats shell` cases (retained; current floor1025).
Enter through mountVenueApp → More → Statistics, preserving the real header, venue selector,
navigation and parent styles. Chromium/WebKit at390×844 and360×780, light/dark, check bounding
rectangles against visualViewport, clipping ancestors and hit tests, with scrollY=0. Statistics,
selected financial mode/period, received total and CASH/CARD/TRANSFER must fit. Isolated renderer
tests cannot prove this criterion. At390×650 preserve scrolling, readable amounts, separate
currencies, visible partial/UNKNOWN warnings, keyboard focus, date submission and Telegram Back;
period disclosure must not issue requests. Physical Telegram iOS remains separate acceptance.

HT-VENUE-STATS-OVERVIEW-DIFFERENTIATION-01 adds nine mandatory `stats overview panel` cases:
six full-shell viewport/theme combinations plus independent periods/navigation, truthful empty/partial/
unknown/multicurrency and background/late/denied contracts. PR/main inventory floor1025 rejects
missing/skipped results. At390×844 an operational label and its authoritative value must be inside
visualViewport without disclosure; all three counts are outside details. Received/methods stay visible,
one copy per currency. Keep the full Finance composition, exact amount/mean tests and its existing
shell bounds/clipping/hit-test assertions. Older full-financial assertions explicitly select Finance;
they must not disappear when those fields leave Overview. Capture full before/after Overview and
Finance separately in both engines. Operational dates come from the same all snapshot and retain
calendar/DST definitions when current finance spans an older shift. No new server request for counters.

## HT-VENUE-PRODUCTS-CATEGORY-UX-01 — category report validation

LOCAL IMPLEMENTED / REVIEW PENDING. Summary and category totals must precede pagination, merge only
compatible item ID/currency sources and preserve historical gross, gift uncertainty and exact strings.
Shared KpiReadModelsH2Test/PostgresTest require the three named product category/grouped cases
(minima 30/32). They cover >50 items, identical category/item names with different IDs, full totals,
search/filters/pages, missing price/history, gifts, source dedupe and unlinked historical manual rows.
Existing accounting EDIT, promotion/loyalty, cancellation/exclusion and query-plan cases stay mandatory.
R1/R2 add two exact mandatory shared cases: merged item search retains digital/manual aliases,
separate currencies and distinct IDs through category filters/sort/pages; currency filters keep scoped
UNKNOWN uncertainty without assigning its units or gross to a known currency. Both assert fingerprints.
HTTP captures and required live clicks exercise 5 units/500 minor after search and partial RUB/USD;
UNKNOWN/clear/search/category/zero remain distinct. Browser regressions require real category buttons,
aria-expanded, first Enter after invalid sort, 400/500/timeout and successful retry at 360/390 px,
plus rapid disclosure clicks with an ignored-abort stale response. Failed filter application retains
last successful DOM/scope; access/period boundaries continue to clear private/old data.


VenueProductsCategoryPostgresHttpTest (one mandatory exact case) commits real batch writers into
PostgreSQL, serves real Ktor HTTP and verifies OWNER/MANAGER, denied Staff/Guest/foreign/revoked/
Platform roles, invalid filters and all-table read-only fingerprints. Its 65 sold items plus unsold
items exercise full/category/page equalities and different currencies. Live browser handoff uses the
same unique ignored `VENUE_PRODUCTS_CATEGORY_LIVE_DIR` for the backend test and
`product categories real PostgreSQL Ktor adapter click through full range` Chromium case. A ready.json
contains only ephemeral synthetic test context; done releases the backend fingerprint assertion.
This live run is required in addition to deterministic captured real HTTP fixtures, not replaced by mocks.

All nineteen `venue-products-category.spec.ts` cases are mandatory in PR/main browser inventories with
missing/skipped negatives in test_analytics_billing_ci.py. Cover initially closed categories, real
click/category/item/close/other category, page totals, >50 rows, zero/partial/unknown, empty/error/retry,
search scope, precise large money, long names, keyboard/focus, reload, ignored-abort period races,
account/venue/revoke. Capture and inspect 360/390/1440 light/dark initial/category/item/partial/empty
screenshots, including narrow large amounts and long names. No DOM-only visual acceptance.

After stabilization run fresh full backend and Chromium, compile/ktlint, TypeScript/build, seven
native CI result gates, parser positive/negative checks, portable 72/24/18, exact migration identity
checks and diff sanity. Keep source hashes and per-run XML/browser provenance. No migration/writer,
operational monitor/audio, staff-chat, additions or Platform Analytics change is in this task.

## HT-VENUE-OPERATIONS-STATS-UX-01 — local validation contract

LOCAL IMPLEMENTED / REVIEW PENDING. Required scenarios: A shift tasks + tab-scoped first/append +
Bot claim/outbox/callback parity; B two tabs, 0/2 completed additions and 1/2 share; C stable IDs,
qty/gift split, snapshots, manual/projection dedupe, excluded/canceled/missing data; D 360/390/1440,
light/dark, small viewport/focus/context/revoke and screenshots; E device sound test/toggle/zero volume,
blocked/suspended context, foreground/reload, two tabs and lease recovery. Physical iPhone sound and
Telegram delivery remain OPEN; no real sends or hosted/staging actions in this task.

Run existing KpiReadModels H2/PostgreSQL, VenueDashboardRoutes/CapacityPostgres, VenueStatsUiContract,
StaffChatNotifier/OutboxVenueAuthority, AnalyticsFoundation and affected writers first. New mandatory
VenueOperationsPostgresHttpTest exercises real PG transitions -> real Netty/Ktor GET. For live Chromium,
set VENUE_OPERATIONS_LIVE_DIR to the same ignored local directory for the test and the matching
`operations PostgreSQL HTTP response passes the real adapter and merchandise DOM` browser case.
The fixture publishes ready.json with synthetic test context and waits for done; no real token/data.
Full backend/Chromium on the final candidate, compile/ktlint, TypeScript/build, all seven CI result gates,
portable 72/24/18 and exact migration inventories remain mandatory. No old XML mixture as fresh full PASS.
PG V139 / H2 V140 inventories must preserve V126 and reject unknown/modified SQL. CI includes the new
PostgreSQL HTTP suite, minima and named new KPI/browser cases, plus missing/skipped negative parser tests.
Outbox authority regression must exercise claim and pre-dispatch checks after a chat is rebound to
another venue, preserve the original activity-card id after radar delivery, and reject an orphan
radar marker without an order link. No real Telegram dispatch is performed by these tests.
F1–F5 fixes require real AccountingRepository EDIT (full line gift + replay), ambiguous allocation
null/PARTIAL, promotion/loyalty overlap, mixed currencies and no double quantities on H2/PostgreSQL.
TAB ACTIVE/CLOSED must be independent from order state; no fabricated PAID status or tab completion date.
Booking-message tests use the real writer, late commit, guest/read/thread/venue/role boundaries and overflow.
The PostgreSQL HTTP fixture feeds products, additions and dashboard through real adapters into Chromium DOM;
all-table fingerprints must remain unchanged by GET. Real Chromium AudioContext and a genuinely held Web Lock
prove timeout -> recovery -> receipt=1 and truthful suspended/zero-volume/reload/two-tab states.
Reconciliation must retain booking highlight while preserving external focus and avoiding repeated scroll.
Required PR/main inventories include all four new H2/PG cases and three new browser cases; absent/skipped
cases must fail the real result parsers. Full backend/Chromium belong to the final frozen source hashes.
The independently observed concurrent updateByVenue(CONFIRMED) race is separate and is not fixed here.
HT-VENUE-BOOKING-ATTENTION-DEEPLINK-FIX-01 adds mandatory VenueBookingAttentionPostgresHttpTest:
real booking-message writer -> Ktor Dashboard -> Mini App adapter -> actual click -> exact Messages
read, with bookingId != threadId, >100 newer threads, absent SEATED queue row and CLOSED/RESOLVED exclusion.
Check OWNER/MANAGER, Staff/Guest/foreign/revoked/Platform denial, unchanged dashboard fingerprints,
actor-only read cursors and the existing real PostgreSQL read/write concurrency suite. Live browser
handoff uses VENUE_BOOKING_ATTENTION_LIVE_DIR and the matching permanent browser case; a fixture control
file commits a new Guest message after the open snapshot and verifies it stays unread. No real messages.
Browser checks include 360/390/1440, keyboard, reload/Back, exact failure/revoke and no adjacent-thread fallback.
The new backend suite/name and all five browser cases are mandatory in existing PR/main selectors/gates;
missing/skipped negatives remain required. Reuse existing Messages/account/venue/stale-response regressions.

ONBOARDING-H2-001 remains separate; fixture helpers do not prove packaged H2 upgrade acceptance.


## Final Analytics billing CI coverage — HT-ANALYTICS-FINAL-CI-COVERAGE-FIX-01

Stages 1–4 are locally implemented and independently checked (owner-supplied final review).
Analytics & Statistics: **FINAL REVIEW FINDING FIXED / TARGETED REVIEW PENDING**.
Hosted CI: **NOT RUN FOR ANALYTICS CANDIDATE**. Staging/device acceptance: **OPEN**.

The existing `backend-release-critical-routes` job (PR to main and push to main) must select:
- `com.hookah.platform.backend.analytics.PlatformBillingKpiH2Test`: at least **5 executed tests**;
- `com.hookah.platform.backend.analytics.PlatformBillingKpiPostgresTest`: at least **6 executed tests**,
  including exactly one `dense PostgreSQL snapshot preserves results without a payment scan per invoice`.

Docker availability is mandatory; the PostgreSQL suite uses the existing PostgreSQL 17 Testcontainers
fixture, with no H2 fallback. Dense coverage retains 12,012 invoices / 10,010 payments, old/new aggregate
and full DTO equality, read-only fingerprints and plan assertions against per-invoice full payment scans.
No new absolute runner timing threshold or weakened regression is introduced.

The route/security inventory checks both exact suite and testcase class identities, actual unique
executed testcase counts against summary/minimums, the dense testcase name, and zero failures/errors/skips
at both suite and testcase level. Missing, malformed, truncated, duplicate or unexecuted evidence fails.
Before Gradle, a UTC marker binds evidence to GitHub run ID, attempt and SHA. XML timestamps and file
mtime must belong to this invocation; missing/wrong markers and stale/cached XML fail closed.
`test --rerun` and `--no-build-cache` force fresh execution; existing selectors/minimums remain intact.

Run `PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_analytics_billing_ci.py` in CI and locally.
It exercises the actual workflow parser in isolated synthetic JUnit directories. For native-copy
negative controls, set `BILLING_CI_TEST_REPORTS` to a complete verified report set with fresh billing XML
and `BILLING_CI_TEST_MARKER` to its matching run marker. No original report is edited. Cases cover absent
H2/PG/both, minima 5/6, absent dense, skips/failures/errors, wrong classes, stale timestamps/mtime/run identity,
malformed metadata and previous mandatory gates. All seven CI result gates still apply.
Full backend/Chromium evidence may be reused for this CI-only fix after source/hash verification;
both billing suites must run fresh through the exact CI selectors. Local checks do not prove hosted CI.

**ONBOARDING-H2-001** remains separate: legacy packaged H2 onboarding needs forward-only repair.
No onboarding migration/helper is changed here, no packaged upgrade PASS is inferred, and the existing
PostgreSQL staging is not blocked by this separate limitation per the final integration review.


## Platform Analytics samples correction — targeted regression

`HT-ANALYTICS-PLATFORM-SAMPLES-FIX-01`: stage 4 stays **LOCAL IMPLEMENTED / REVIEW PENDING**.
The `platform analytics samples real HTTP` Chromium case runs via the existing live Ktor/H2 handoff
below: check guest availability and both paid-through cards on unchanged JSON. Their default samples
must not appear as a sample size; observed count, unknown and partial warning remain visible.
Also run COUNT zero/null, period/reload/re-entry, measured WAAV/active-age/TTFR positive and zero samples,
unknown basis, all existing account/revoke/mobile/theme/navigation tests, and the full Chromium suite.
Keep before/after live evidence and verify source hashes before reusing prior full backend results.
**ONBOARDING-H2-001 remains separate:** the fixture helper does not prove packaged H2 upgrade acceptance.

## Platform Analytics UI — stage 4 local regression contract

`HT-ANALYTICS-PLATFORM-DASHBOARD-IMPLEMENT-01`: **LOCAL IMPLEMENTED / REVIEW PENDING**.
Stages 1–3: **INDEPENDENT REVIEW PASS** per owner-supplied review. Overall block:
**LOCAL / FINAL INTEGRATION REVIEW PENDING**. Nothing is published or accepted on hosted/staging/device.

Run `PlatformAnalyticsUiContractTest`, `KpiRoutesTest`, `VenueStatsUiContractTest`, compile/ktlint,
TypeScript/Vite, targeted Platform + Venue browser/navigation tests, then the full Chromium suite
on final frontend hashes. Keep all earlier mandatory inventories and add exact new test names.
Run current local CI result parsers with provenance-checked backend XML and fresh browser JSON;
portable staging/runtime/release contract tests and `git diff --check` remain required.

The new HTTP test starts real Netty/Ktor on loopback and an isolated H2 database. It uses the existing
`migrateH2OnboardingFixture` workaround for the documented unnamed V36 status check; it does not claim
that unmodified packaged H2 onboarding migrations are repaired. Capture empty/populated/legacy-partial/
active-support responses and compare all DTO fields; normalize asOf, and validate volatile oldest-active
age against actual response asOf rather than a golden clock. Assert whole-domain fingerprints unchanged
by GET, OWNER/MANAGER/STAFF/Guest denial, invalid filters and no implicit Venue accounting grant.

For direct browser → live HTTP evidence, set `PLATFORM_ANALYTICS_LIVE_DIR` to an isolated ignored temp
directory for the new backend test. After its `ready.json` is created, run `platform-analytics.spec.ts`
with the same variable and `--grep 'real Ktor H2 JSON'`. The test forwards the actual request to Ktor
and returns its untouched HTTP JSON to the real adapter/screen; `done` releases the backend test, which
asserts no DB writes. The synthetic session expires with this test environment; ready.json is deleted.
This loopback run is separate from capture-based mocks used for deterministic error/race cases.

Browser cases cover the five groups, UTC/custom/presets, independent WAAV window, lifecycle versus
availability, missing/unknown subscriptions, paid-through/courtesy, invoice warnings and mixed currencies,
human TTFR/active age, null/partial/zero, unsupported capabilities/filters, 400/401/403/500, slow/timeout/retry,
ignored-abort races, account switch/logout/re-entry/backgrounding, real shell navigation, keyboard/focus,
360 dark/1440 light and private-data exclusion. Keep screenshots and inspect layout. Extremely large
money uses decimal-string boundary values in the existing DTO; real invoice fixtures retain INT storage
and demonstrate aggregates beyond INT, without rewriting accounting or inventing another money schema.

Product backend/KPI/SQL/migrations and previous Venue Stats/ISO formatter stay hash-identical.
The prior full backend may be reused only after verifying frozen source/build/test/fixture and XML hashes;
fresh HTTP tests are reported separately. No full fresh backend claim from combined XML inventories.
Evidence/report/accumulated manifest: `backend/build/HT-ANALYTICS-PLATFORM-DASHBOARD-IMPLEMENT-01-REPORT.md`.

## Venue Stats Advanced UI — stage 3 local regression contract

`HT-ANALYTICS-VENUE-STATS-UI-IMPLEMENT-01`: **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS**,
including the ISO money correction (owner-confirmed targeted review, no findings).
Stages 1 and 2 are **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS** per owner-supplied review;
stage 4 Platform UI is **LOCAL IMPLEMENTED / REVIEW PENDING**. All remain unpublished.

Run `VenueStatsUiContractTest` and `KpiRoutesTest` for the real versioned GET, legacy `/stats`
compatibility and server RBAC. The former compares browser fixtures with serialized Ktor responses
for empty/complete/partial data, exact large currencies, a Berlin DST period, multiple batches,
WALK_IN/MOVE, frozen/open reports and operator/automatic calls. Only the fixture's volatile asOf
is normalized; values/defaults/coverage come from the server. Product backend/SQL/writers remain
unchanged. Earlier full backend evidence may be reused only after checking its frozen source,
build/dependency inputs and XML hashes; fresh targeted contracts are reported separately, never
as a new full backend invocation.

Run TypeScript/Vite, targeted `venue-stats.spec.ts` and existing statistics navigation smoke,
then the **complete Chromium suite on the final frontend candidate**. Cover calendar presets,
custom inclusive dates/exclusive GET, 23/25-hour DST days, range errors, four metric groups,
BigInt currency formatting, mean vs ratio/null, complete zero, partial observed values, unknown
capability, safe error/retry/timeout, ignored-abort stale responses, venue/account switch,
revoked grants, shell reopen/reload, keyboard explanations, 360 px and real dark/light themes.
Capture desktop/mobile screenshots and inspect them; no device/Telegram smoke is implied.
Execute current mandatory local CI result parsers with provenance-bound native backend XML and
fresh full browser JSON. Preserve negative migration/V126 gates and user files; run diff sanity.
Commands, screenshots, source/reused-evidence hashes and accumulated stage1+2+3 manifest live in
`backend/build/HT-ANALYTICS-VENUE-STATS-UI-IMPLEMENT-01-REPORT.md`. Hosted CI/staging/device
acceptance is outside this local task and requires separate authorization.

For `HT-ANALYTICS-VENUE-MONEY-FORMAT-FIX-01`, reproduce IQD/MGA through the real Ktor/H2
money capture before changing the formatter. `VenueStatsUiContractTest` additionally compares
`venue-stats-money-http.json` (unscaled integer strings, mixed currencies, Long maximum).
`venue-money-format.spec.ts` covers the pinned SIX projection/hash, 0/2/3/4 exponents, zero,
one minor unit, negatives, Long limits, unknown/N.A. currency and varying Intl defaults/locales.
`venue-stats.spec.ts` feeds that exact response through the real adapter/screen, verifies IQD/MGA,
mixed currency cards and Long maximum at 360 px dark and desktop light. Run formatter tests first,
then fresh HTTP/browser contracts, the full current Chromium suite, build and existing CI parsers.
No product backend changes: reuse earlier full backend evidence only with verified source/test/
fixture hashes; fresh added HTTP tests remain separately reported. The correction subsequently passed targeted review (owner-supplied result); stage 3 is
LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS. No publication is implied.

## Analytics stage 2 — local regression contract

`HT-ANALYTICS-KPI-READMODELS-IMPLEMENT-01`: **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS**.
Run KpiReadModelsH2Test, KpiReadModelsPostgresTest and KpiRoutesTest first, then a **fresh full
backend invocation on the final stage-2 candidate**, compile/ktlint, existing migration/HTTP/Bot
and portable CI contracts. Do not substitute old XML or a merged targeted report for that full run.
New tests cover domain aggregates, repeated/late/legacy transitions, half-open boundaries/DST,
read-only snapshots, financial currencies/frozen vs open, attendance, seating MOVE, operator vs
automatic calls, invoice reconciliation, courtesy, human TTFR and API RBAC/old stats compatibility.
PostgreSQL EXPLAIN ANALYZE plans use populated synthetic tables; their timings are local workload
evidence, not a production capacity promise. No stage-2 migration or historical checksum change.
Mini App production build and complete Chromium regression retain the existing shared API gates;
no frontend implementation is added. Deferred manual/device/Telegram smoke is not performed.
Final commands/native XML hashes/query plans and accumulated stage1+2 manifest:
`backend/build/HT-ANALYTICS-KPI-READMODELS-IMPLEMENT-01-REPORT.md`.

For `HT-ANALYTICS-KPI-REVIEW-FIX-01`, additionally run `PlatformBillingKpiH2Test` and
`PlatformBillingKpiPostgresTest`: shared-baseline courtesy grants in both save orders, ties,
sequential extensions, exclusive asOf, missing paid period, repeated read-only snapshots,
payment identity/mismatch/status/currency/retry cases. The real PostgreSQL fixture retains
12,012 invoices / 10,010 payments and captures old/new EXPLAIN ANALYZE BUFFERS, aggregate equality,
full Platform snapshot equality and absence of per-invoice payment scans. `KpiRoutesTest`
exercises both corrections through authenticated GET while retaining all denial/legacy checks.
Run a fresh complete backend invocation after the final code, then the mandatory local result
parsers. The prior 765-case Chromium evidence may be reused only with verified unchanged frontend
inputs; it is not a fresh browser run. Fix evidence and the cumulative manifest are recorded in
`backend/build/HT-ANALYTICS-KPI-REVIEW-FIX-01-REPORT.md`. Stage 2 subsequently passed independent
review without open findings (owner-supplied result).


## Analytics foundation — HT-ANALYTICS-FOUNDATION-IMPLEMENT-01

**LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS.** D1–D4 are APPROVED in `ANALYTICS_EVENTS.md`.
Permanent `AnalyticsFoundationH2Test`/`AnalyticsFoundationPostgresTest` cover legacy nonempty
upgrade/validate/re-migrate, single/bulk/whole-order/reject, retained first times, actual reentry,
compatible one-row canonical alias, operator and automatic calls, no-op and injected transaction
rollback. PostgreSQL uses independent real connections and controlled locks for competing
single/bulk/call writers and order completion; H2 is not concurrency evidence.

Run affected Guest/Venue HTTP and Telegram writers, tenancy/revoked role regressions, checkout,
accounting, loyalty, promotions and receipts, exact migration inventories (including runtime
fixtures and V126 historical/negative controls), compile and ktlint. Use local full-test heap
6 GiB and Docker API 1.44 when needed. Order/session/tab risk also requires Mini App build and
Chromium regressions, even though public DTOs/UI are unchanged. Historical test reports are not
fresh PASS. Hosted Linux fixture execution, staging and real Telegram/device smoke are separate
release evidence; no delayed Menu/Dashboard/Loyalty device smoke is part of this local task.


Fresh local evidence: `backend/build/HT-ANALYTICS-FOUNDATION-IMPLEMENT-01-REPORT.md`,
`ht-analytics-foundation-manifest.json`, `ht-analytics-foundation-results.json` and
`ht-analytics-foundation-evidence/latest-suite-provenance.json`.
Full native run: 2729 tests, 8 failures in exact migration expectations/new call-field snapshot,
zero errors/skips. After updating only those four test files, all five affected suites passed
39/39. The unchanged production/SQL inputs and remaining native suites are reused with hashes;
the latest per-suite evidence covers 2729 tests with zero failures/errors/skips. This is a full
run plus targeted repeat, not a second all-green full Gradle invocation. All seven local workflow
result gates pass against these unchanged native XML files; Chromium 765/765, no flaky/skips;
compile/ktlint and Mini App build pass. Strict V126 lineage, 72 simple-staging, 24 portable runtime
and 18 release-CI contract tests pass. Hosted Linux/SSH/cutover and staging/device acceptance
remain unexecuted and require a separately authorized environment. No production readiness claim.

## Loyalty confirmation history — HT-GROWTH-LOYALTY-CONFIRM-HISTORY-FIX-01

**LOCAL IMPLEMENTED / REVIEW PENDING**. The targeted-review-02 PostgreSQL/browser evidence found
CONFIRM absent: two delivery operations plus one cancellation produced two visible entries.
The literal acceptance test is **one CONFIRM → one CORRECT → one CANCEL**, not two corrections.
Permanent PostgreSQL/H2 tests must prove two delivery operation receipts, one cancellation and
exactly three ordered history entries, actual action/result/actor/time, no invented CONFIRM reason,
linked reward position, reload/reopen and no duplicates on replay. Use a STAFF confirmer distinct
from the OWNER/MANAGER correction actor, without changing writers. Read-only table snapshots,
source receipts, paid neighbors and bills remain unchanged. Keep the separate multi-cycle test.

HTTP/RBAC verifies own OWNER/MANAGER access and Staff/Guest/foreign/revoked omission or denial,
including that the confirming STAFF has no management-history privilege. Chromium checks the
three readable action labels and absent CONFIRM reason after reopening. Preserve APPLIED-only
Guest visibility and conditional cancellation copy tests; their implementation files remain unchanged.
Run relevant DB/HTTP/Bot/browser selectors, compile/ktlint, TypeScript/Vite and current CI result gates,
then the required full backend/Chromium regression for the changed projection/UI. Use the confirmed
6 GiB local full-test heap, never production changes. Old 2712/765 results are baseline, not a fresh
PASS. Native results, input hashes and limits are in
`backend/build/HT-GROWTH-LOYALTY-CONFIRM-HISTORY-FIX-01-REPORT.md` and
`ht-loyalty-confirm-history-result.json`. Hosted CI, staging and real-device smoke remain OPEN.

## Nth Hookah targeted review fixes — HT-GROWTH-LOYALTY-REVIEW-FIX-01

**LOCAL IMPLEMENTED / REVIEW PENDING**. Confirm the three original P2 against the hash-matched
independent review evidence; old 003 totals are baseline only, not validation of this candidate.
Permanent PostgreSQL/H2 tests cover committed confirmation/correction/cancellation history without
`order_audit_log`, DB actor/time/reason equality, deterministic ties, reload/replay, venue scope and
no financial writes on read. HTTP verifies OWNER/MANAGER access, STAFF omission, Guest/foreign/
revoked denial and private DTOs. The list regression earns N=3, applies the only reward, verifies
zero current counters plus APPLIED=1 in general/specific reads, then next earn/multiple applications,
status visibility and other-user isolation. Existing concurrent financial tests remain required.

Bot/Chromium cover applied-only visibility, conditional cancellation copy, ordinary valid return
versus invalid compensation, OWNER/MANAGER history after keyboard action/reload/reopen, STAFF privacy,
plain-text reasons and narrow/dark layout. Run targeted checks before fresh full backend/Chromium,
compile/ktlint, TypeScript/Vite and seven current CI result gates. Full backend uses the confirmed
6 GiB **local test** heap; production settings stay unchanged. SQL/migration inventory hashes are
unchanged: no new migrations or financial writers are part of this fix.

Fresh commands/native results/file hashes are recorded in
`backend/build/HT-GROWTH-LOYALTY-REVIEW-FIX-01-REPORT.md` and `ht-loyalty-review-fix-result.json`.
Independent targeted review, hosted CI/full Linux fixtures, staging and Telegram/device acceptance
remain OPEN. Menu/Dashboard deferred manual smoke is not executed.

## Nth Hookah financial lifecycle — HT-GROWTH-LOYALTY-PRODUCTIZE-002 / 003

Status: **LOCAL IMPLEMENTED / REVIEW PENDING** under `GROWTH-LOYALTY-PRODUCTIZE-001`.
The 003 owner decision closes the former closed/multi-unit RESERVED correction gap.
Keep all 002 qualification, frozen-term, legacy, reserve/issue/session-slot and compatibility cases.
Permanent H2/PostgreSQL suites additionally require nonzero zero-skip execution for:

- exact paid-unit correction at `qty > 1`, fully paid CLOSED source and closed reward quote;
  unchanged paid neighbors, orders, bill/receipt/history snapshots; permanent exclusion on reconcile;
- RESERVED venue-funded promise, APPLIED expense on actual issue, no pre-issue expense; cancel
  before issue without invalid AVAILABLE restoration, debt or withholding other/future rewards;
- same/different unit corrections, correction vs issue/cancel/checkout, actual PostgreSQL blocked
  writers under deterministic venue-first locks, no deadlock, durable replay in separate JVMs;
- exact operation replay, changed-payload refusal, already-corrected conflict, missing snapshot
  refusal; ledger/audit/expense failures roll back all dependent facts;
- expense exactly once per physical-issue version, receipt restoration/reactivation and erroneous
  issue correction history; canceled discounted free unit never earns;
- Owner/Manager same-venue authority and role revocation on every retry, Staff direct API/Bot denial,
  Guest/Staff DTO privacy, real actor/source and management-only reasons.

`LoyaltyPaidMigrationTest` validates nonempty PostgreSQL V135→V136 and V136→V137,
H2 V136→V137 and V137→V138. It preserves legacy balance/timestamps/ledger, existing paid
sales/discounts/expense amounts and all old Flyway checksums. The reviewed exact migration inventory
includes the new tail; mutation/removal/unknown SQL/executable/symlink/historical drift must reject.
Immutable V126 release and production guard are unchanged; full Linux runtime/cutover is a hosted gate.

Chromium covers exact unit/reason/confirmation, conflict/denied/Unicode validation, preserved draft
and stable operation id across lost response/reload, private-role rendering, actor/venue switch and
late responses, narrow/dark layout, issue confirmation and cancel without changing closed bills.
Telegram tests require meaningful actor-bound confirmation, role recheck, bounded callback data,
forged financial callback denial and existing Guest text/checkout parity.
Run targeted tests first, then fresh full backend/Chromium, compile/ktlint, TypeScript/Vite and the
current local CI result gates. Use the previously measured 6 GiB local full-backend test heap;
production settings are unchanged. Previous 002 totals (2663 backend/753 Chromium) are baseline
only. Fresh 003 native results, commands and hashes are in
`backend/build/HT-GROWTH-LOYALTY-PRODUCTIZE-003-REPORT.md` and `ht-loyalty3-result.json`.

Independent review, exact-SHA hosted CI/full Linux fixtures, authorized staging and actual
Telegram/device smoke remain OPEN. Local Chromium mocks are not live financial/device acceptance.
The cash report has no separate bonus expense row; verify the truthful noncash loyalty fact in
management order detail. Menu/Dashboard deferred manual smoke is not executed by this task.

Current evidence boundary (2026-11-10, `HT-MENU-DESCRIPTIONS-FEATURED-FIX-01`): the PR #256 /
HT70 release metadata below supersedes the earlier `HT-PRODUCT-DOCS-RECONCILIATION-01` staging
V132 checkpoint. This task runs local menu regression only and performs no server/device actions.
Prior automated counts retain their original scope; current implementation/release boundaries are
recorded in [roadmap Section 13.0](UPDATED_PRODUCT_AI_ROADMAP.md#130-current-evidence-boundary--2026-11-09).
The deferred phone checklist below and accounting/auto-open live acceptance remain NOT EXECUTED.
Run them within `QA-PILOT-READINESS-001`, alongside existing `QA-TG-FALLBACK-SMOKE-001`,
`QA-STAFF-CHAT-PILOT-001` and two-account `QA-BOOKING-ISOLATION-001`, when separately authorized.
Do not treat the 2570/703 prior automated results, installed migration head or health checks as
product acceptance. Preserve `REPEAT-MANUAL-001`, `CATALOG-SEARCH-MANUAL-001` and
`STAFF-IDENTITY-MANUAL-001` with their exact fixture/cleanup requirements.

VENUE-DASHBOARD-001 / Alerts are merged in main through PR #256 and, according to the
owner-supplied HT70 release report, installed on staging at
`07a78d7cdb01af795de9ec36b268c4f240158088`, PostgreSQL Flyway V133, technical smoke PASS.
Real Telegram/device smoke, including sound, remains **OPEN**. This task performs no server or
device actions; that release SHA is metadata, not the local implementation HEAD/BASE.

## Menu P2 fixes — HT-MENU-DESCRIPTIONS-FEATURED-FIX-01

Status: **LOCAL IMPLEMENTED / REVIEW PENDING**. Prior R1 2599/738 results below are historical
inputs and do not validate this changed contract. Review evidence is the supplied Chromium and
ABA failures plus successful baseline H2 pin migration. Permanent regression coverage lives in
`MenuContentH2Test` / `MenuContentPostgresTest`, `VenueMenuRoutesTest` and `guest-smoke.spec.ts`.

- P2-1: untouched/price-only/same-value description omitted; explicit empty clear; failed retry keeps input;
  restored untouched forms retain intent even after a concurrent description edit.
- P2-2: A→B→A replay after response loss and a fresh repository/pool; stale version with identical
  ids; operation-id payload binding; durable no-op/empty receipts; same-op and different-op races;
  current-state response vs historical applied version; pinned deletion and immutable previous SQL.
  PostgreSQL observes an actual CAS waiter through `pg_blocking_pids` while a separate transaction
  holds the venue version row; release gives one winner, no deadlock. H2 also executes the contract.
  Keep the existing unpinned delete-before-cart-validation PG test unchanged; pinned deletion/order
  concurrency additionally observes the real blocker and preserves the committed order snapshot,
  pin/version and audit when the existing order-item FK rejects deletion.
- P2-3: initial Featured picker, three category/Back cycles, options/cart, one ordinary add per click
  and venue change with preserved active table scope. No extra ordering mechanism is introduced.
- New PostgreSQL V135 / H2 V136 upgrade preserves nonempty V134/V135 menus, descriptions/prices/pins,
  starts version 0/empty ledger, validates and repeats without migrations. Current-state snapshot
  and BIGINT-as-string API precision are checked. Old unversioned writes must fail explicitly.
- Run focused tests first, then fresh full backend (TZ=UTC, max-workers=1, Docker API 1.44) and
  Chromium, compile/ktlint, TypeScript/Vite and all seven local CI result parsers. CI requires both
  15-case content suites without skips and all new P2 Chromium regressions. Portable exact-manifest
  and runtime fixture contracts advance to V135 without changing pinned V1–V134 SQL bytes.

Fresh fix evidence (2026-11-10, HEAD `24e3d73…` plus the uncommitted fix): final full backend
**2613 tests / 216 suites**, zero failures/errors/skips; full Chromium **750/750**, zero
unexpected/flaky/skipped and one attempt per test. Final targeted lock/CAS coverage is **87/87**,
including the unchanged delete-before-cart-validation case and new pinned-delete/order rollback
case. Content contracts execute **15 PostgreSQL + 15 H2** tests; Venue menu routes **48** and
Guest order concurrency **13** pass. Kotlin compile/ktlint and TypeScript/Vite PASS; portable
contracts **72/72**, runtime diagnostics **24/24**, all **7/7** current CI result parsers PASS locally.
Two separate JVMs on the final backend classes also validate PostgreSQL **17.11** V134→V135 and
persisted ABA replay/current-state/audit-once behavior. The first full run found one deletion-lock
regression (2612 tests, one failure); limiting the extra version lock to pinned deletion fixed it
without weakening the original test. The final full run above supersedes that failed run.
Native XML/JSON, commands, exact file/status lists and input hashes are recorded in
`backend/build/ht-menu-fix-result.json` and `backend/build/HT-MENU-DESCRIPTIONS-FEATURED-FIX-01-REPORT.md`.

No staging/deploy, hosted Linux runtime-image CI or real Telegram/device smoke is claimed.
`PROJECT_STATUS.md` checkpoint remains deferred because it contains user changes.

## Menu descriptions and recommendations — HT-MENU-DESCRIPTIONS-FEATURED-01-R1

`MENU-DESCRIPTIONS-001` / `MENU-FEATURED-001`: **LOCAL IMPLEMENTED / REVIEW PENDING**.

Prior R1 local automated evidence (2026-11-09, starting HEAD `24e3d73…`, R1 working diff): full backend
**2599 tests / 216 suites**, zero failures/errors/skips, using `TZ=UTC` and
`_JAVA_OPTIONS='-Xmx4g -Dapi.version=1.44'` with the offline Gradle command below. Content contracts
execute **9 PostgreSQL + 9 H2** cases; Bot router **583** and presentation **2** pass. Kotlin
compile/ktlint and TypeScript/Vite pass. Portable staging/manifest **72/72** and runtime diagnostics
**24/24** pass. The compiled Java current-head fixture also executes nonempty V133→V134 on actual
PostgreSQL **17.11**, validates exact applied count/checksums and preserves the legacy row; repeat
migration is a no-op. Hosted Linux/native runtime-image CI is not executed by this local task.
Full Chromium on the final UI/normalization code: **738/738**, zero unexpected/flaky/skipped and
no browser retries. All **7/7** current CI result parsers execute locally PASS, using the native
JUnit XML and Playwright JSON (only the local report path is mapped). `git diff --check` and the
seven canonical docs sanity checks pass. These are local checks, not hosted Actions or live smoke.

```bash
TZ=UTC _JAVA_OPTIONS='-Xmx4g -Dapi.version=1.44' ./gradlew --offline --no-daemon --max-workers=1 :backend:app:compileKotlin :backend:app:ktlintCheck :backend:app:test --console=plain
npm --prefix miniapp run build
MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke -- --reporter=list,json
```

Original R1 local gate: shared `MenuContentH2Test` / `MenuContentPostgresTest` contracts (no PG
skips), Venue/Guest routes, Bot router/keyboards/presentation, unchanged order/options/gift/repeat/
accounting regression, Kotlin compile/ktlint, TypeScript/Vite, focused then full Chromium and CI XML
result gates. Migration checks include nonempty PostgreSQL V133→V134 / H2 V134→V135 with existing
description/price preservation, no seeded recommendations, validate and second-migrate no-op.

Check Unicode 500/501, omitted/null/empty/clear and legacy edits, role revocation/cross-venue,
transactional audit rollback/privacy/no-op, 0/1/6/7 pins, concurrent/stale ordering, move/delete,
stop-list/category hide/restore, options from Featured, plain-text/XSS, reload, account/venue
isolation and narrow mobile light/dark layout. CI explicitly selects both content contracts and
rejects missing/below-nine/skipped/failed XML suites. No previous result count is this task's PASS.

After a separately authorized publication/deploy, smoke real Telegram/device Venue authoring,
Guest/Bot descriptions and recommendations, stale editor with two accounts, stop-list restoration,
options/cart/confirmation and unchanged historical bills. These live checks remain **NOT EXECUTED**;
Dashboard/Alerts real-device sound smoke remains **OPEN**. `PROJECT_STATUS.md` is user-owned in
this task and its checkpoint update is deferred.

## Venue dashboard and operational alerts — HT-VENUE-DASHBOARD-ALERTS-FINDINGS-FIX-01

Merged through PR #256 and installed on staging V133 with HT70 technical smoke PASS; real
Telegram/device smoke including sound remains OPEN. The previous
2575/714 automated evidence belongs to the pre-fix implementation and does not close these
findings. Run fresh full backend and Chromium after shared API/shell changes, plus Kotlin
compile/ktlint, TypeScript/Vite, local result gates and affected migration/release contracts.
Docker 29 may require `_JAVA_OPTIONS='-Xmx4g -Dapi.version=1.44'`; PG skips are not evidence.

Fresh local fix evidence (2026-11-09, HEAD `1e43a8f` plus the uncommitted fix tree): full
backend **2576 tests / 213 suites**, full Chromium **727/727**, zero failures/errors/skips/flaky
or browser retries; all seven current CI result gates executed locally PASS. Kotlin compile/
ktlint and TypeScript/Vite PASS. Eight portable contract suites executed **360**, with one
explicit opt-in Docker installer smoke skipped; runtime diagnostics **24/24** and the bounded
migration identity/negative-lineage function PASS. These local checks do not replace hosted
Linux installer, staging or device acceptance. PG 200000/400000 historical batches (plus the
same number of DONE calls) each returned **1729 bytes** for four current events; batch SQL
was **0.074/0.146 ms**, **26/25 shared hits**, with indexed current reads and one-row prefix
lookups. Eight full snapshot/serialization samples had medians **4.322/4.498 ms**. Chromium
legacy 400000-ID storage failed quota, yet the new event sounded; v2 value sizes were **241/365
UTF-8 bytes** for the sequential 200000/400000 cases. Stress peaked at **255280 UTF-8 bytes**
(plus 22-byte key), four scopes, 512 receipts/scope, with explicit capacity errors. Full SQL
plans, samples, storage outputs and commands are recorded in the local task report
`/private/tmp/HT-VENUE-DASHBOARD-ALERTS-FINDINGS-FIX-01-REPORT.txt` and adjacent evidence files.

CI explicitly requires `VenueDashboardRoutesTest` (2), `VenueDashboardPostgresTest` (1),
`VenueDashboardCapacityPostgresTest` (1), zero skipped/error/failed cases, and all 24 exact
alert browser titles. Retain all existing suite minima and anti-skip/flaky/failed-attempt gates.
The read-only HTTP tests cover membership/role/tenant boundaries, revocation/deletion, exact old
call reads, first/append batches and no financial/audit/Telegram side effects. PG transactions
hold smaller IDs uncommitted while higher IDs commit, then verify still-NEW lower IDs appear;
handled-before-observation absence is the explicit v2 boundary, not durable-log proof.

`VenueDashboardCapacityPostgresTest` seeds **200000 and 400000 DELIVERED batches**, the same
number of DONE calls, and 100000/200000 CLOSED orders, with current NEW events and another venue.
Use exact production SQL and EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON), normal planner settings,
8 snapshot+serialization samples and actual encoded response bytes. Fail sequential history
scans **and historical index/filter walks**, not only slow wall-clock thresholds. Also verify
lower-ID delayed commit after 400000 rows, terminal-before-observation absence and explicit
257th-row overflow with <=256 returned rows. Output: `backend/app/build/venue-dashboard-capacity.json`.
The real Ktor response capture is `backend/app/build/venue-dashboard-http.json`, used by
`miniapp/e2e/fixtures/venue-dashboard-http.json`; synthetic fixtures supplement wire evidence.

Chromium regressions in `venue-dashboard-alerts.spec.ts` must include:

1. Confirmed 403 while /me is held: immediately remove all guest names/comments/cards/actions;
   release old private HTTP 200 and stale /me 200, and keep the revoked context invalid.
2. Old dashboard response across venue change/403; ordinary allowed role/venue/account switches;
   stale mismatched /me actor cannot restore the previous account.
3. First batch + append of one order, another order and several calls between polls; repeated
   responses/reload, offline/timeout recovery and visibility/Telegram foreground reconciliation.
4. Silent tab discovers first, enabled tab delivers; two enabled tabs concurrently reserve once;
   owner closes before acknowledgement and another enabled consumer recovers the expired lease.
5. Stalled Web Lock has a bounded wait, keeps enabled preference and recovers after holder closes.
   Failed autoplay/playback does not become a delivery receipt; manual enable retries pending audio.
6. Maximum two normal reminders, local mute saved before advancing time, volume/off controls,
   no server ACK/order mutation, generic click-permission-gated system notifications.
7. Server sentinel/oversized/incompatible response shows limited/unknown monitoring, not empty
   success. Rapid receipt capacity preserves preference and recovers pending events after grace.
8. Actual origin localStorage on 200000/400000 legacy IDs: record old quota outcome, compact v2
   bytes, refresh time and new-batch sound. Record four-context/current/retired byte pressure;
   assert global bytes/scopes/receipt ceilings and explicit failure without silent recent eviction.

Browser capacity outputs are `capacity-browser.json` and `capacity-ledger.json` under Playwright's
own output directory. They measure actual serialized storage and mocked HTTP/browser execution,
not production PostgreSQL/network or exact browser heap. Body cap is 128 KiB; global ledger
key+value cap is 256 KiB UTF-8 / 512 KiB UTF-16, <=4 contexts, <=512 receipts/context. Do not relax
these checks or silently cap IDs. PostgreSQL timings are local synthetic measurements, not SLOs.

PostgreSQL V133 / H2 V134 are index-only additions. Run cursor/media/seating forward-preservation
and complete migration suites. Keep historical 265 SQL files byte-identical, append exact reviewed
tail identities/checksums, and reject a missing/altered/reordered/new unreviewed migration.
Current-runtime Java fixture must validate exact PostgreSQL V133, all 133 rows and zero pending;
old/wrong/partial marker outputs remain invalid. Local diagnostics are not hosted runtime proof.

Deferred separately authorized staging/device checklist — **NOT EXECUTED**:

- Apply the coordinated backend/client and index release only after review and green required CI.
  Measure index build/lock duration and representative current backlog, then verify cards/RBAC,
  two accounts/windows, delayed access revalidation, foreground recovery and device quota policy.
- On Telegram iOS/Android/desktop, test gesture/autoplay, actual volume/mute, interrupted owner,
  OS notification support and privacy. Browser fakes do not prove physical audio or OS delivery.
- Verify existing Staff Chat sends/outbox dedup/replay/inline actions and order/session/tab,
  accounting, booking and physical seating flows. No live smoke has been inferred from migration
  head, automated PASS or mock notices. Closing Mini App offers no guaranteed background push.

Дата актуализации: 2026-09-17.

Статус: **current product reference / UPDATED**. This document is the canonical QA/smoke strategy for the Telegram bot + Mini App platform. It consolidates local validation, GitHub Actions expectations, area-specific smoke suites, staging policy, failure reporting and Codex handoff rules. Deployment and incident operations are defined in `docs/DEPLOYMENT_RUNBOOK.md`.

## Halls, seating and table booking — HT-HALLS-SEATING-TABLE-BOOKING-01

In main and the reported staging image; device/product acceptance remains open. For future
behavior changes, run Kotlin compile/ktlint and backend tests,
including `SeatingRepositoryTest`, `SeatingLifecycleTest`, `SeatingHttpContractTest`,
`SeatingMediaTest`, `SeatingMigrationTest`, `SeatingConcurrencyPostgresTest`,
`SeatingFixRegressionTest` (8 cases), `SeatingFixConcurrencyPostgresTest` (4 cases),
`SeatingReviewFixRegressionTest` (4), `SeatingReviewFixHttpTest` (2), and
`SeatingReviewFixPostgresTest` (3 tests, 14 controlled operation orders). Retain existing
Booking/Bot/RBAC/Table/Session/Order/Visit/Feedback/Accounting/Extension regressions and the
complete `*Migration*` selection. The real Ktor HTTP test captures `seating-http.json`; the
browser fixture must exactly match that response, including false, 0, null and empty arrays.
Never use a manually populated fixture as the sole serialization evidence.

PostgreSQL tests use independent connections, latch barriers and observed `pg_blocking_pids`
waits, not random sleeps. Exercise guest/guest, manual/manual, guest/manual, booking/seating,
booking/extension, competing and reciprocal moves, release/seating, deactivation/booking and
rules/booking in controlled operation orders; assert final reservations, seating uniqueness,
rollback/audit and independent venue progress. Mixed Bot/Mini App order creation shares the
venue-first lock order and retains its separate PostgreSQL regression. H2 proves functional
behavior and forward preservation, not concurrent PostgreSQL behavior.
F1/F3/F5/F6 regressions additionally interleave release/manual and release/guest booking,
Mini App/Bot call/release, cancel/update and move/call-completion in both orders. Require distinct
backend PIDs, exact observed blocking relationship, no deadlock, final complete rows/audit/outbox,
rollback and unrelated-venue progress. F2 checks foreign/ambiguous/offline legacy visits and retry;
F4 checks buffer 10 retained after settings change to 0 or 30. Use the independent review's
negative evidence as baseline; record any test-harness corrections separately from product fixes.

For HT-BOOKING-001 run `BookingScheduleInterleavingPostgresTest` against real PostgreSQL.
Queue a calendar writer and a guest request in each order with observed blocking PIDs.
Check rejection without a booking or successful notification, preservation of saved terms,
and progress at another venue. In `SeatingReviewFixPostgresTest` exercise six calendars
in both confirmation/assignment orders. On mobile reload after changing the table and
verify the period and guest count. Repeat first assignment on a physical Telegram client
after a separately authorized staging deployment. Browser fixtures cannot close that check.

For ordinary create, queue two requests with the same UUID. Check the identical receipt
and exactly one booking, display number, audit, operation, staff claim and outbox entry.
Replay after calendar removal and a timezone change. Verify 409 for a changed payload,
a new number for a deliberate new command, scoped access and no effects on rollback.
In both mobile engines lose the first response, reload and retry. Verify the primary
retry is visible without scrolling. Check «Мои брони», cancel a new request and retry
after a 401 with the original key. Switch users and check draft isolation. Only an
explicitly confirmed new form followed by submit may issue another key. Run the PostgreSQL
booking writer in `venue-booking-attention.spec.ts` with `VENUE_BOOKING_ATTENTION_LIVE_DIR`
for each engine and verify the unread boundary across reloads. On staging repeat a lost
reply and a Telegram confirmation button, then inspect «Мои брони» and staff notifications.

Forward migration tests start from PostgreSQL V131 / H2 V132 with existing data; validate the
new heads V132/V133 and preserved table IDs/QR, nullable unknown capacity/end, bookings/users,
visits/sessions/orders and closed financial reports. Keep reviewed-tail checks in release
contracts and migration-lineage negative tests; never alter historical SQL or reduce minima.
The complete backend test task remains a release/CI requirement.

Browser acceptance: run `npm --prefix miniapp run build`, then the complete
`MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke -- --workers=2 --retries=0`.
`halls-seating.spec.ts` covers real-wire defaults, mobile light/dark operation forms, hall/table
editing, normalized dragging/zoom/reload, image preview and explicit replacement, manual/guest
booking, conflict input retention, exact retry after an unknown response/reload, flags, role
denial, draft separation, revoked access and late responses. The full suite also retains shared
routing, Telegram BackButton, account/venue switches, QR, orders, payments and history coverage.
F7 uses two browser clients against one authoritative mock revision, confirmed conflict, fresh
revision, preserved draft and explicit new-key retry; reload, real Venue router Telegram BackButton,
account/venue isolation and late/revoked refresh are separate assertions.
R1–R4 add controlled MOVE/RELEASE versus order closing, SEAT versus UPDATE/CANCEL and competing
time proposals. Require the waiter to block on the venue before taking context/order locks; retain
actual separate PostgreSQL PIDs and final rows. Extend-after-MOVE tests retain snapshots and exact
preparation/future-booking boundaries. HTTP checks real guest outbox recipients and stale SEAT 409;
browser tests cover both manual and guest SEAT drafts after revision conflict.
CI explicitly requires the hall specs and the fifteen backend module classes; existing
minimum/skip/flaky/failed-attempt gates are retained. A browser mock is not an executed real
Telegram or live R2 test.

The settings UX follow-up uses `halls-seating.spec.ts` and `halls-settings-ux.spec.ts` in
Chromium and mobile WebKit. Check inline visibility on long lists, discard/cancel, same-hall
geometry preservation and no implicit placement, empty/error/retry states, native file chooser
activation, replacement confirmation, scheme enablement with guest choice off, tap and drag,
form conflicts and role/venue denial. Compare the list, add form, table form, empty scheme and
placement editor on both themes using a built Mini App and synthetic image/API fixtures.
For iPhone Telegram acceptance, use an authorized test venue. As Owner or Manager, choose a
JPEG/PNG from Photos or Files, enable the scheme, place an existing table, drag it, save and reopen
the editor. Verify the original QR, booking and seating identities and check Staff denial. Record
the exact build and device result separately from simulated WebKit.


The FIX-02 final evidence must be one full backend run and one full Playwright run after the last
source/test changes, plus compile/lint/build and local release contracts. Earlier targeted passes
must not be presented as a replacement for either full run. Live R2/Telegram/staging remain separate.

### P1/P2 checkout and seating agreement regression

Retain all F1–F7 / R1–R4 cases. `SeatingCheckoutFixTest` checks exact/matching SEAT conditions,
atomic chat rollback/replay, stale session/table/tab and revoked QR. `SeatingCheckoutFixHttpTest`
checks real STAFF HTTP denial and unchanged rows/audit, successful agreed seating and walk-in.
`SeatingCheckoutConcurrencyPostgresTest` checks both checkout overloads against RELEASE/MOVE in
both orders, Bot/Mini App overlap for same and separate companies, exact request replay and
independent venue progress. Require exact blocking PIDs, final session/tab/order/batch/idempotency,
Hall audit, table availability and unchanged closed accounting report. No sleeps determine order.
Bot router tests retain frozen context/key on uncertain results and forbid success on rejection.
Quick-order lifecycle regressions also run the router with real PostgreSQL order/dialog repositories:
MOVE away/refusal/MOVE back and RELEASE/refusal/new seating cannot revive an old callback;
fresh orders have fresh UUIDs, and old confirm/edit/cancel cannot affect them. Simulate a committed
transaction with a lost commit acknowledgement: keep the exact dialog, refresh legacy buttons
without executing, then replay with no second batch or duplicate notification. Check conditional
dialog transitions and preserve context when editing. Confirmed Platform Guest denial and database
unavailability must remain distinct.
Browser SEAT tests assert read-only actual booking values, editable walk-in, manager assignment,
STAFF restriction, current revision, explicit conflict acknowledgement and fresh request UUID.
Run complete backend and Chromium suites after final changes with zero retries/skips; keep all
existing CI minima. Test screenshots use their own Playwright output paths.

For the bounded HT-CHECKOUT-CALLBACK-RACE-FIX-01 correction, run
`TelegramQuickOrderConcurrencyPostgresTest` and the existing quick-order, checkout, idempotency,
seating F/R and accounting regressions, then compile/ktlint and the complete backend suite.
The new router probes pause a callback before venue lock, commit refusal in another instance,
MOVE back (or RELEASE/reseat), and require no batch from the delayed callback. Confirm/edit/cancel
run in both orders with independent connections and observed `pg_blocking_pids`; include parallel
confirm, another guest/venue progressing, rollback before commit, lost commit acknowledgement and
restart replay. Assert dialog, session/tab, order/batch/idempotency and audit/outbox preservation.
Reuse the prior complete Chromium/build evidence only after verifying unchanged Mini App source,
fixtures, configuration and API response contracts; this Bot-only correction does not require an
automatic full browser rerun. Required hosted release/CI and later staging gates remain unchanged.

### Deferred phone smoke for this module — NOT EXECUTED

Use a separately authorized test venue and synthetic guests/images; retain the initial QR.
Record device/Telegram versions, test date, venue timezone and each result. The following
checklist is preparation, not authorization to deploy or mutate a live venue.

1. OWNER: create halls «Основной» and «Тихий», assign old tables, set capacities, upload two
   synthetic JPEG/PNG plans. Save rectangle/oval sizes/rotation, drag a marker, zoom and fit.
   Reload: geometry and hall assignment persist, the original QR still resolves the same table.
2. Configure an open service interval including 18:00–23:00 in the venue timezone, duration
   120 and buffer 0. Resolve confirmed unassigned commitments, enable scheme and guest choice. STAFF
   uses «Бронирования → Добавить бронь» for synthetic offline guest, table №3, 20:00–22:00.
   Expect CONFIRMED in the common queue, correct author/source and no Telegram registration.
3. Guest: choose the same date, 20:00 and party size. Table №3 is unavailable; another table
   submits PENDING. Two browser/Telegram accounts submitting an overlapping free table produce
   one reservation and one conflict with retained form values. STAFF cannot confirm guest
   requests or edit rules; OWNER/MANAGER keeps existing approval permissions. A guest can let
   the venue pick the table. That pending request leaves the plan usable. Confirm it with a table
   in one action, then check return to the exact booking from the attention filter.
4. At 18:00 seat a walk-in at №3 until 20:00. At 18:30 use a fresh test seating: standard two
   hours must conflict; explicit 20:00 plus shortened-time acknowledgement succeeds. With
   buffer 10, the previous end must be 19:50. Extension to 20:30 is refused without changes.
5. Move the company to a free suitable table. Verify the same visit/order/tab, unchanged totals,
   old QR context refusal and safe re-entry at the new table. Old table QR for a different
   guest must show none of the moved company's order/chat/bill. Verify own history remains.
6. Try release with an active order: guidance requires normal completion. Complete it normally,
   retain an unpaid amount, then release. Debt and closed report stay unchanged; the next QR
   company gets a new session. Repeat an unknown HTTP result with the same key, not a new action.
7. Disable duration and check that finite service reserves until closing, including overnight.
   For continuous 24/7 service verify a table guarantee with an explicitly agreed open period.
   A historical booking missing both the end and this flag still needs review. Passing a finite
   agreed end shows overdue occupancy and never causes automatic release.
   Disable guest choice and confirm and mark arrival for a new unassigned booking. Existing
   bookings/seating remain, and the new arrival creates no physical seating, session, order or tab.
   Reopen/back/reload, switch accounts and
   venues, and revoke access: drafts stay scoped and delayed responses cannot restore private data.

Staging deploy/smoke and real phone/R2 acceptance are required later under separate authorization.
Evidence and current local verdict belong in the task report/checkpoint, not in this checklist.

## Direct Mini App entry regression — HT-BOT-MINIAPP-ENTRY-UX-01

Local tests must cover the global MenuButtonWebApp payload (no chat_id, exact label and
HTTPS home URL), commands fallback for disabled/missing/invalid configuration, API refusal
and transport exception, maintenance denial and unchanged traffic policy. Verify short
private `/start` with ReplyKeyboardRemove, hidden-but-supported `/menu`, `/support`, QR/channel
choice, Platform guest confirmation and exit, old callbacks, inline links and group staff-chat.

Browser smoke uses synthetic nonempty initData and mocked backend responses, not real Telegram
authorization evidence. Cover home Guest/STAFF/MANAGER/OWNER/Platform selection, multi-role
switching (including blocked Venue saves/uploads), multi-venue selection, revoked membership,
denied auth, failed access/context reads,
active Guest/confirmed Platform visit priority, explicit exit, QR confirmation denial, old modes
and Telegram BackButton/return/reopen. With an active visit in A, explicitly enter a permitted
cabinet B and return to the same order, writable shared bill and cart. Check a failed rights
read, revoked membership, blocked cart save and a frozen bill. Compare persisted guest and
accounting data across a real Ktor/PostgreSQL mode change. Re-run the complete Playwright suite when main routing
changes, plus TypeScript/Vite build, relevant backend Telegram/auth/Guest/RBAC tests and Kotlin
compile/ktlint. No weakened assertions, retries or skipped failures count as acceptance.

Separate authorized staging/iPhone acceptance remains required: startup applies the correct
private-chat global button, one tap opens Mini App with nonempty validated initData and no chat
command; Guest/Venue/Platform and multi-venue transitions match current server rights; an active
QR visit and confirmed Platform Guest test survive close/reopen, blocked exit and successful exit;
old inline links, `/menu`, `/support`, staff-chat and Telegram BackButton still work. Verify an
existing keyboard is removed only outside the table flow and check any per-chat menu override.
Actual Telegram API availability/failure, iPhone WebView lifecycle and staging deployment have
**not** been exercised by local mocks. No live API/configuration mutation is authorized here.

UX08 local regression scope (`HT-VENUE-TEAM-SCHEDULE-ROLE-UX08`): optional normalized card
`displayName` in from-member creation, legacy default, Unicode/length/blank boundaries, GET and
nickname independence, exact linkage, hidden draft, protected/foreign/Staff denials, PostgreSQL
one-winner concurrency and transactional audit rollback. No migration. Run Kotlin compile/ktlint,
VenueStaff/StaffInvite/RBAC/Guest/Preview tests and the real PostgreSQL link concurrency suite;
skips are not PostgreSQL PASS.

Frontend: collapsed 0/1/2/6/10-shift days, distinct computed-status counts, stable toggle/refresh
focus, no expansion fetch, week/venue reset, date-specific add and existing common/individual/
restore/CAS scenarios. Cover confirmation→form→week via Telegram, screen and Browser Back/Forward,
raw draft retention, explicit discard, direct/stale panel links, pending and stale async responses,
noncancelable exits and offscreen completion, cancel-only confirmation, typed mutation rejection,
role/venue changes and Owner history parity. Exercise separate Owner/Manager/Staff fixtures, allowed
routes and direct denials, compact settings, notification/unread and empty/loading/error states.
Run TypeScript, production build, focused and full Playwright smoke. Inspect synthetic screenshots
for each role home, collapsed week, 6/10 expanded shifts, form/confirmation and name editing at
390px, 390×568 and desktop. Real Telegram iPhone keyboard/WebView and staging acceptance remain
separate, authorized release checks. E is implemented locally by the subsequent
`HT-UX08-STAFF-PHOTOS-R2-IMPLEMENT-01` task; its test and live-admission boundary is below.

`HT-UX08-CI-PLAYWRIGHT-STABILITY-01`: hold the first public-card GET and verify that all
editor controls remain disabled until its snapshot is loaded; a failed initial read must leave
them disabled. After loading, a rejected save preserves the manual city/address and an explicit
second save sends the same draft. For noncancelable photo Back/Forward, wait for access bootstrap
to pin `venueId` in the initial history entry before navigating to Staff. Verify selected preview,
the retained-session link before and during upload, offscreen completion and subsequent reload.
Use controlled API barriers, separate browser contexts and explicit bounded repetitions with zero
retries. A green repeat alone does not establish the cause of an earlier failure.

**Guest visit after a new WebView (`HT-GUEST-VISIT-RESTORE-FIX-01`).** The focused browser tests
close the first browser context and open another through the chat menu or Main Mini App entry.
The second launch starts without the previous URL, history or sessionStorage. Run Chromium and
WebKit for an empty visit, an unsent local cart, a submitted order, an active visit after order
closure and the controlled Platform Guest visit. Keep only same-origin cart and visit storage
for the draft case. The backend regression verifies the actual read-only discovery with and
without a bill, including after order closure and with a rejected Platform Guest binding.
Run the `shared WebView visit selection` cases in Chromium and WebKit. They use separate windows
with the same origin and native IndexedDB. The API fixture controls response order for repeat
scans, A → C → A, retry after 503, cancellation, account changes and explicit exit. Deliver the
exit reply both before and after the confirmed rejoin to the same physical session. Verify the
old draft is gone and the new draft survives. After an unrelated rejected QR, a temporary
restore failure must retain the old pointer and draft. A definitive rejection must clear that
visit's draft. Check the other account's draft byte for byte throughout.

Run the QR denial and personal-link cases in Vite dev. The personal-link assertions import the
live table, tab and cart modules from the development server.
Verify QR entry and cold restore with Web Locks disabled. Abort the first IndexedDB migration,
then retry and check the legacy pointer, both drafts and the exact restore request. Interrupt
publication or exit cleanup and reopen twice after storage recovers. The completed visit must
stop appearing in exact restore requests. A newer confirmed visit must survive.

The updated client coordinates each account in one IndexedDB object store. Overlapping
read/write transactions on that store are serialized. Telegram iOS uses WKWebView. Verify the
actual device retains its website data when Telegram closes using the manual smoke below.
[IndexedDB transaction scheduling](https://www.w3.org/TR/IndexedDB-3/#transaction-scheduling),
[Telegram iOS WebAppWebView](https://github.com/TelegramMessenger/Telegram-iOS/blob/master/submodules/WebUI/Sources/WebAppWebView.swift).

Delay the first IndexedDB open while another window confirms a new choice. Release the open
and verify the new choice survives. Deliver positive and negative restore responses after an
exit and a table switch. Suspend service for a still-active participant and verify the draft
returns when service resumes. Abort the IndexedDB transaction during initial LocalStorage import,
reading and editing. Verify the retry action, original bytes before import commits, and the visible
cart after recovery. Seed an unversioned
historical draft and check it remains separate from the visible generation-zero basket.

The Playwright failure cases cover HTTP 408, 429, 503, a stalled request, offline retry, reload, a new
WebView and explicit exit. The local API fixtures for those cases inject the listed failures.

#### Guest participation and order continuity

With a disposable guest, prepare a preview, end and rejoin the same physical table in
Telegram. Deliver the earlier batch and verify HTTP 409 and unchanged orders, TTL, bills
and analytics. A fresh submit must succeed once, including after loss of its response.
Repeat a versioned exit and confirm that the original rejoin challenge still works. Verify
the expired Platform Guest binding can be cleared only with the matching version.
Open two WebViews for the same guest. Add from each, edit separate lines, then edit the
same comment differently. Verify the combined quantities and explicit conflict choice
after reopening. Interrupt draft writes, return focus, then retry. Check another actor's draft.
With the shipped client verify HTTP 428 and the server update message before unsafe commands.
The already loaded preview screen displays its own generic error. Close and reopen the app,
match the new build to its release assets, and verify one successful fresh checkout.
Check that the updated client shows explicit guidance for HTTP 428. With an unmarked
restore response from the old server verify retry and preservation of the exact pointer and cart.
Retain physical iPhone acceptance as pending until exercised on the released candidate.

For REVIEW-07, withhold the response **after** PostgreSQL commits add-batch. Open a second window on the same draft, retry explicitly, close both windows and reopen. Verify zero automatic sends, identical payload and key on retry, the original batch ID, and unchanged order and batch counts. Then add the same item deliberately and check that a different key creates one new batch. Edit a separate line while submission is pending and check that it survives acknowledgment.

For REVIEW-09, submit an unavailable item, observe the committed refusal, restore availability
and resend the original request. Verify that only a deliberate submission with a new key creates a
batch. Reverse the order and verify a committed batch replays even when the item is now unavailable.
Try a different payload with the same key and keep the reservation after an unverifiable response.

For REVIEW-10, display the 60-minute 50 ₽ quote, update the venue settings to
120 minutes and 100 ₽, and submit the old confirmation. Verify HTTP 409, unchanged
visit timestamps and no request or charge. Submit a fresh confirmation and
approve it after another tariff change. Verify one charge on the original order
at the accepted amount. A request with a missing or blank key returns HTTP 428.
Run the supported operational reset and prove the old order address stays closed.
For Bot, repeat the exact old confirmation and verify the actual pending,
approved or rejected status. Force both outbox writes to fail in turn. Restart
the worker after committing a legacy prepared checkout and expiring its session.
Check the original batch survives, its staff and guest rows are recovered, the
session stays closed, and the guest receipt has no table keyboard. Force a
failure between downstream staff enqueue and worker acknowledgement to check
batch deduplication. Run the Mini App checkout with a rejected outbox write to
check that the batch and all associated changes roll back.

For REVIEW-11, approve two different bills on one physical session concurrently. With a limit
of one, check one saved-price charge and one duration of extra time. With a limit of two,
check both charges and the sum of both durations. Repeat both decisions and compare the
stored service deadlines and charges. Change only the quote revision on replay. On a
staff-recorded seating, check guest extension visibility, the registered-seating count,
floor extension against the next booking, and normal release.

On a disposable local database, race dev reset against checkout. Replay old basket, Bot
preparation and extension commands after a fresh QR entry. Check the adjacent venue
retains its data. Exercise quick text and direct reorders for Guest and Platform Guest,
fail the staff handoff, then retry after commit with the original key. Compare batches and
outbox rows. Rebind the chat before both rendering and external dispatch. Compare staff
receipt prices, currency, discount and total with immutable order lines after a menu edit.

Open two independent WebViews and submit an extension with distinct keys. Withhold both replies after
commit. After the staff decision, close and reopen and explicitly retry each operation. Verify one
request and one charge on approval, zero charges on rejection and a new ID for a deliberate subsequent
extension. In Bot, rehearse prepared checkout recovery following menu changes and notification queue
failure. Confirm a stale Platform Guest ticket reply and status action cannot write after rejoin.
Verify that a current ordinary Mini App participation can open quick order in an unbound Bot chat.

For REVIEW-08, revoke shared-bill membership before submission and after the server commits a batch while its response is withheld. Verify the final refusal or original batch ID, then restore membership and resend the rejected key. Check that the key creates no batch when membership returns. Keep a generic access error unresolved. Submit the retained draft with a new key on an accessible bill. Repeat with concurrent deliveries and compare order, batch, audit and idempotency records.

For Bot checkout, withhold the commit acknowledgment, add a new item, reopen the cart and explicitly retry the original operation. Restart the Bot after an uncertain response and repeat from the current menu. Verify one original batch, preservation of subsequent local draft items during the live process and a separate intentional add-on. Check stale Web App Data, old draft buttons, and a delayed exit keyboard after rejoin. Reissue a short invite code for a different shared bill and verify that the old confirmation joins neither wrong bill.

For extension, withhold the response after commit and let staff approve the request. Close and reopen the Mini App. Retry the original request explicitly and verify one request and one charge. Move to a new order on the same bill and verify the previous charge is absent from the extension screen. On the Platform Guest account, attempt a table-linked ticket from the previous generation and check that support threads and messages stay unchanged.


Pause and republish a disposable venue for ordinary Guest and Platform Guest. Verify that ordering is disabled during the pause and the exact basket is available afterwards. From two windows, change the same item's option, quantity or removal state. Check the visible conflict and total quantity. Interrupt a comment write, verify that the accepted text remains visible, editing is blocked and retry saves it.

Deliver a payment request addressed to the previous order and a bill command addressed to the previous participation. Verify the refusal, unchanged TTL, membership, order and staff-call rows. Open an old Bot button after rejoin. Only an explicit confirmation for the current table may perform its action. Deliver cleanup for the old participation after rejoin and check the new Bot cart and bill. Keep physical iPhone acceptance open until exercised.

To exercise the full browser startup against real Ktor routes and PostgreSQL, build the Mini App,
install the project’s Playwright Chromium and WebKit, and run the existing PostgreSQL fixture
with Docker available. Force test execution when turning on the optional browser check.

```sh
npm --prefix miniapp run build
HT_GUEST_VISIT_BROWSER_TEST=1 ./gradlew :backend:app:test --rerun --tests '*GuestTableResolveAvailabilityPostgresTest'
```

For Guest and controlled Platform Guest, both engines open a clean WebView against the loopback
server. The fixture retains a bill at A, confirms B, and checks before the first bill and after
a closed order at B. It waits for the actual status, tabs and applicable active-order responses.
The Bot-link retry regression starts with A saved, opens the pinned B link and injects one
HTTP 503. Both pointers must still select A until Ktor confirms the retry. Close that WebView
and open a fresh one from the menu. Its exact restore must select B, with A’s draft and the
other guest’s draft intact.
For response-loss coverage, forward the real exit or rejoin to Ktor, wait for HTTP 200, then
drop the response before it reaches the Mini App. Rejoin once through the Bot lifecycle and
once through the Mini App. Open a fresh WebView, check the empty basket, and compare the
other actor's stored draft byte for byte. Race a stale versioned exit against the transaction
consuming the exit event. Expect HTTP 409 for the stale request and an unchanged database.
PostgreSQL snapshots include IDs, activity and expiry timestamps, orders, batches, memberships,
Bot bindings, exit markers and participation generations. Verify that the database tests executed without skips. The
[manual iPhone smoke](DEFERRED_MANUAL_SMOKE_BACKLOG.md#guest-visit-cold-restart-manual-001) remains open.

**Table QR rotation (`HT-TABLE-QR-ATOMIC-ROTATION-01`).** `VenueTableRoutesTest` covers single,
selected and all-table rotation, audit contents, role/venue boundaries and guest resolution after
a rejected audit insert. `TelegramBotRouterTableTokenTest` covers the owner prompt, cancellation,
replay, wrong actor or chat, missing-token provisioning, repeat viewing, rollback before delivery
and loss of membership before confirmation. `TableQrReissueConfirmationsTest` checks expiry.
`VenueTableBatchPostgresTest` checks audit rejection, competing API rotations and two confirmations
for the same QR on PostgreSQL. The legacy H2 V6 unique index permits only one inactive token per table.

Manual staging smoke is pending. Use disposable tables in two test venues and a fresh guest flow
for each scan. Save only table IDs and outcomes as evidence.

1. **Mini App, one table.** As Owner, cancel «Переиздать токен». The original QR still opens the
   table and there is no rotation event. Repeat and confirm. The old QR is rejected, the new QR
   opens that table, and one `TABLE_TOKEN_ROTATE` identifies it.
2. **Mini App, all tables.** Cancel «Переиздать токены (все)» and verify the original codes and
   audit are unchanged. Repeat and confirm. All replaced codes are rejected, their replacements
   open the correct tables, and one `TABLE_TOKEN_ROTATE_ALL` lists the affected IDs and count.
3. **API, selected tables.** Submit `POST /api/venue/tables/rotate-tokens?venueId=…` with explicit
   `tableIds`. Check the returned IDs and count against one `TABLE_TOKEN_ROTATE_BATCH` event.
   Each old selected code must be rejected, each replacement must open its table, and the
   original code of an unselected table must still work.
4. **Telegram, one table.** Tap the Owner’s «Перевыпустить QR». Verify that the prompt warns about
   replacing the printed card. Cancel and verify the original QR still opens the table and there
   is no rotation event. Open a new prompt, confirm and verify the delivered QR opens the intended
   table, the previous code is rejected and exactly one `TABLE_TOKEN_ROTATE` exists. Repeat the
   confirmation and verify the new QR and audit count are unchanged.

Check the actor and venue on each event, verify a control QR in the second venue still works,
and confirm Staff cannot rotate.

UX03 local regression scope (`HT-VENUE-MENU-TABLES-QR-UX03`): native collapsed hookah flavors,
90-flavor fixture, keyboard/mobile layout, mutation/retry draft retention and venue isolation;
sequential/individual table numbers, strict validation, late conflict and audit rollback, table/token
identity, Staff/foreign denial; PNG decoding, PDF page labels, ZIP regression, confirmed mocked
Telegram multipart delivery, policy/size/recipient/error/rate checks and browser URL lifetime/fallback.
Run TypeScript, production build, full Playwright, Kotlin compile/ktlint and focused table/Telegram,
Venue RBAC/Menu/shift-check and Guest table/session tests. `VenueTableBatchPostgresTest` additionally
checks competing batches on PostgreSQL when Docker is available; a skipped test is not PostgreSQL PASS.
UX03 P2 regressions additionally cover successful create/edit followed by repeated GET failures,
no duplicate mutation, unchanged-form submission guard, newer/independent drafts and late-response
venue isolation; category rename and item create/edit share this refresh lifecycle. QR delivery covers
mocked Telegram acceptance followed by audit failure, lost Telegram/HTTP responses, warning without
automatic resend, confirmed success and definite RBAC/validation rejection. Testcontainers with newer
Docker may require process-local `_JAVA_OPTIONS='-Xmx4g -Dapi.version=1.44'`; no daemon configuration change.

UX04 frontend regression scope (`HT-VENUE-QR-TELEGRAM-DOWNLOAD-UX04`, P1 context correction):
shared `hasTelegramLaunchData` uses non-empty raw SDK initData / existing hash tgWebAppData fallback,
not SDK presence, platform, functions or start/query parameters. It selects one bulk PDF send and
one PNG send per table for authenticated-flow launch data, regardless of iPhone/desktop user-agent.
No QR-package request, Blob URL, download, popup or screen navigation occurs inside Telegram.
Success, private-chat failure and the retained UX03 uncertain-delivery/definite-denial cases stay
on Tables/QR with no automatic resend or download fallback. Export-denied controls remain absent
in both contexts. Ordinary browser PDF/PNG/ZIP retain authenticated downloads, filenames, Blob
lifetime/manual fallback and existing explicit send actions. Run TypeScript, production build,
targeted `telegram-context.spec.ts`, `venue-tables-qr.spec.ts` / UX03 tests and full Playwright smoke;
backend is unchanged. Cover no SDK, SDK bootstrap with empty initData/platform unknown, SDK data,
hash fallback with/without SDK, unchanged start/table context, auth rejection despite raw launch
data, BackButton/scanner/chat capabilities with empty/populated data, reopening and venue changes.
The deterministic SDK bootstrap fixture keeps CI independent of the CDN; an optional local
`UX04_TELEGRAM_SDK_PATH` supplies the official script to the same browser regression tests.
Empty-data keyboard-button/inline launches are not authenticated Venue launches; the legacy
SDK-presence flag and capability handling remain unchanged.

UX04 bounded acceptance (source: user's UX05 task, 2026-10-27): PR #228 merged at release
`0a70795d1a3b6fb0ba89f2061c10fe7c63a8bbcd`; supplied CI `40503171235`, attempt 1;
previous Codex HT70 report operation `207c31b248114e239b1588930545fc0b` SUCCESS.
The user confirmed real iPhone common PDF/PNG sending, retained screen and navigation. This is
user smoke, not a new Codex device run. Desktop ZIP was not manually checked. Remaining checks
below retain their own evidence requirements; UX04 acceptance does not cover UX05.

UX05 local regression scope: invite/profile/member pending guards; previous invite result after
failure; confirmed revoke followed by GET failure; profile raw drafts across collapse, switching
cards, GET retry and unrelated mutations; create-from-member hidden draft and duplicate prevention;
separate membership, publication and Today visibility; module off/on, MANUAL/SCHEDULE, overnight
times, Staff own schedule, protected Manager cards and tenant isolation. Staff-chat mocks cover
unknown/load-error state, explicit code lifecycle, live expiry, lost regeneration response,
clipboard failure, queued test result, no automatic mutation/retry, unlink confirmation and late
venue responses. Run TypeScript, production build, targeted and full Playwright smoke. Backend
contracts/schema remain unchanged; source review is not fresh PostgreSQL/concurrency test evidence.

UX06 local regression scope (`HT-VENUE-STAFF-INVITES-UX06`): additive create-response opaque
handle equals the same pending API row across successive STAFF/MANAGER creations and GET refresh;
pending exact keys remain secret-free. One handle has one card and retains its own link through
Done/reopen/GET/next creation, including identical metadata on distinct handles. Creation without
sending, canceled share and clipboard copy never claim delivery. Expiry/confirmed revoke disable
sharing; post-revoke expiry does not repeatedly rebuild the row or lose focus. A failed GET
keeps links with a stale-status warning, and an absent handle never invents
acceptance or an accepter. Older no-handle create responses degrade safely without correlation.
Accepted members link existing cards without duplicates; own-account inert actions are removed;
Manager/protected/foreign restrictions, drafts and venue-switch races remain in regression.
MANUAL primary visibility has no schedule prerequisite; both sources read Guest Preview IDs and
public/private mode, including overnight presence, failed reads and stale publish/hide responses.
Check mobile 390px, reduced-height and desktop; screenshots use synthetic fixtures. Run TypeScript,
production build, focused/full Playwright, VenueStaffRoutesTest, Kotlin compile and ktlint. No SQL,
RBAC or accept/revoke logic change; H2 route tests do not claim fresh PostgreSQL concurrency proof.
Separate authorized staging/iPhone smoke remains required; no real send/revoke/member mutation is
authorized by local tests. Addressed invites and durable photo upload remain design proposals.

UX07 local regression scope (`HT-STAFF-INVITE-REISSUE-SCHEDULE-UX07`): exact-handle atomic reissue,
Owner Staff/Manager and Manager Staff only, current membership demotion/removal, foreign/OWNER
rejection, old-code invalidation, new-code one-time use, same create limiter and pending cap,
default TTL and secret-free pending/audit. `StaffInviteReissuePostgresTest` must execute (no skips):
observed blocked backend PIDs for accept/revoke/reissue, two replacement handles plus create at cap,
actor loss and expiry during waits; second-audit failure leaves old invite and no partial audit.
Run StaffInvite*, VenueStaff*, VenueRbacRoutesTest, GuestVenueRoutesTest, VenueGuestPreviewRoutesTest,
AuditLogRepositoryTest and MiniAppAbuseProtectionTest, plus compileKotlin/ktlintCheck.

Browser coverage: confirmation/cancel, one POST, GET during POST, lost response plus failed GET,
read-only recovery and old-action blocking; one/common/multiple/individual schedule times, retained
separate drafts, 2→1 interval preservation, explicit saved/new canceled restore, full-batch conflict,
venue defaults/manual times, overnight 14:00–00:00, stale preflight date roundtrip/close, boundary
weeks, Staff/Manager/venue isolation, unknown batch outcome and BackButton. Run TypeScript,
production build, focused and full Playwright. Inspect synthetic 390px, 390×568 and desktop
screenshots; browser focus checks do not establish actual iOS keyboard/WebView behavior.
Schedule API/schema, lifecycle, CAS, batch audit, timezone/DST and Guest sources remain unchanged.
No migration or deployment belongs to local validation; separately authorized staging and real
Telegram iPhone smoke are required before acceptance. Addressed invites/photos remain future.

UX06 CI regressions: compare create/pending handles exactly. For the H2 route fixture,
compare expiry as an Instant rounded to TIMESTAMP(6) microseconds; creation retains JVM
nanoseconds and pending reads persisted precision. Fixed-clock repository samples cover
round-down, half-microsecond round-up and carry into the next second, without changing the API.
Run `scripts/test-v126-prerequisite-timeout.py` on Linux for signal/deadline fixtures. Its child
installs explicit INT/TERM dispositions before atomically publishing its PID; the timeout mock
separately acknowledges installed handlers. Test inherited ignored SIGINT and delayed parent
setup, keeping exit codes 130/143, the two-second forwarding assertion and descendant cleanup.
Readiness/communication failure regressions must also leave each recorded child group inactive
before a subsequent subtest can replace its PID file; success-path cleanup assertions stay independent.
This is local test-harness evidence, not deployment signal or release acceptance evidence.

The remaining broader release smoke requires separate authorization and an authorized test venue:
open Owner menu on iPhone Telegram, expand one of ten hookahs, edit a flavor and verify retention
and other categories; create a batch with individual free numbers and verify conflict creates none;
request one PNG through **Отправить QR в Telegram** and all PDF through **Отправить все QR в Telegram**,
verify the Mini App stays on **Столы и QR** without opening files, then open the private-chat files,
check readable table numbers and scan a QR into the correct Guest table/session. Test blocked bot /
missing private chat, repeat clicks, Staff/foreign denial, and desktop PDF/ZIP saving. Verify existing
printed QR and visits remain unchanged; never use token reissue just to test a download. UX02 Settings
navigation and shift-check remain mandatory regressions. Browser mocks do not prove iOS WebView or
real Telegram behavior; no real send is authorized by this local task.

Current merged feature checkpoint: PR #198 is merged at authoritative `main`
`465ce33c4a9e244ad5f9771beadf35cfa7b8d9d4`; CI #504, CI #505 and post-merge CI #506
passed, and the remote PR branch was deleted. Automated merge/CI gates are closed, but the
environment-dependent order/session/tab smoke remains open as
`ORDER-CONTEXT-MANUAL-001 = BLOCKED_BY_ENVIRONMENT`. Staging still runs runtime
`f577934691a1a7a79ba327c54e2055425142b7be` at Flyway V125, with V126 absent and the
current-main candidate not deployed. Green CI is not staging privacy/order release evidence.

Latest release-closed bounded menu audit blocks: option hard delete with atomic base-profile
normalization, option rename, option price and **DANGEROUS ACTION AUDIT SLICE / MENU ITEM
AVAILABILITY AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. The broader Menu and Dangerous Action
Audit programs remain partial; keep each bounded gate in regression. Menu item create is
**DANGEROUS ACTION AUDIT SLICE / MENU ITEM CREATE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**. The current category/item management closure is **VENUE MENU MANAGEMENT /
EXISTING-CONTRACT AUDIT AND TRANSACTION CLOSURE / DONE / MVP / STAGING-SMOKE-PASSED**. This
completes only its bounded release gates. Shared initial menu bootstrap is **VENUE MENU ONBOARDING /
SHARED INITIAL MENU BOOTSTRAP / DONE / MVP / STAGING-SMOKE-PASSED**; user-confirmed green Actions,
staging deploy and the bounded cross-surface smoke close only that bootstrap slice.

Latest onboarding release closure: **PLATFORM & VENUE ONBOARDING / OWNERSHIP COCKPIT / DONE / MVP /
STAGING-SMOKE-PASSED** for release HEAD `e35def99ea8429462e5fdaaeee914f57da72e775`, with user-confirmed
green Actions, staging deploy, consolidated smoke and cleanup. At that historical closure, local
GitHub CLI authentication was invalid, so its Actions result was recorded as user-confirmed evidence.

Historical HT-12T build/release QA checkpoint: **HT-12T / CANONICAL DOCKER-SAVE RELEASE ARTIFACT EXPORT /
EXACT MAIN AND 12/12 MAIN ACTIONS VERIFIED / RETAINED HT-13 ARCHIVE FAILURE CLASSIFIED AS
`ARCHIVE_VALIDATOR_CONTRACT_MISMATCH` / ATOMIC EXPORT, STRICT ARCHIVE VERIFICATION AND NO-PREEXISTING-
IMAGE LOAD PROOF IMPLEMENTED / COMPLETE LOCAL VALIDATION, INDEPENDENT READ-ONLY REVIEW AND EXACT GREEN
FEATURE-BRANCH ACTIONS ARE MANDATORY BEFORE INTEGRATION / NO MAIN INTEGRATION, STAGING ACCESS OR
CUTOVER AUTHORIZED**. That checkpoint's final task stop was
`HT12T_MAIN_INTEGRATION_AUTHORIZATION_REQUIRED`.

Preserved preceding build/release QA slice: **HT-12R / TRACKED V126 PRE-GATE-A PREREQUISITE SYNC /
TRACKED ORCHESTRATOR, HELPER, 40-CHECK MAP AND LOCAL-ONLY MOCKED HARNESS IMPLEMENTED / COMPLETE LOCAL
VALIDATION AND MAIN INTEGRATION CLOSED / NO CURRENT STAGING OR CUTOVER AUTHORIZATION**. The
prerequisite command must stop with `GATE_A=NOT_STARTED`.

Preserved preceding build QA slice: **HT-12Q / REPRODUCIBLE GRADLE ARCHIVE AND DETERMINISTIC V126 IMAGE /
PRE-FIX DEFECT REPRODUCED / MINIMAL BACKEND-APP ARCHIVE CONFIGURATION IMPLEMENTED /
POST-FIX ARCHIVE, INSTALLDIST AND TWO-BUILD IMAGE EQUALITY PROVED LOCALLY /
INDEPENDENT READ-ONLY REVIEW PASSED WITH NO FINDINGS / FEATURE-BRANCH COMMIT AND EXACT GREEN ACTIONS REQUIRED /
NO MAIN INTEGRATION OR STAGING EXECUTION AUTHORIZED**. The dedicated
`backend-archive-reproducibility` job is a required dependency of the `backend` aggregate.

Preserved preceding predeploy QA slice: **HT-12P / V126 EXECUTABLE CUTOVER CONTRACT AND SEQUENCER CLOSURE /
HARDENED CANDIDATE IMPLEMENTED / LOCAL ADVERSARIAL VALIDATION PASSED / INDEPENDENT READ-ONLY
RE-REVIEW REQUIRED BEFORE COMMIT AND PUSH / EXACT GREEN FEATURE-BRANCH ACTIONS REQUIRED AFTER PUSH /
NO EXECUTION GATE PASSED**. Exact required main is
`ecb09601975678a41d89e5c824cc7812c7876481`, tree
`8c97996e317f0182b4871d2a2537a732d4830f64`, ordered parents
`9f51ebbd2dae0702b4b2f6333c1b42fc94cd1fc1` then
`d9c656b1c5feb757b79558209f130c08cba81cf5`; exact main CI run `33536142005` passed `11/11` jobs.
This is the HT-12P base, not the final V126 release SHA. HT-13 stopped before run-namespace and
sealed-input creation with `PREDEPLOY_CONTRACT_NOT_PROVABLE`; no package or staging mutation exists.
Final release identity requires later authorized HT-12P main integration and a new exact green main
Actions run. PostgreSQL V126, staging access and real Guest/Owner/Telegram smoke remain
execution-time work. Command authority is `scripts/v126-cutover.sh`; policy/state-machine authority
is `docs/V126_STAGING_CUTOVER_CONTRACT.md`.

Historical implementation slice: **BOOKING CONVERSATION INTEGRITY / THREAD UNIQUENESS AND REAL
MULTI-TENANT ISOLATION / IMPLEMENTED ON HT-12C BASE / RELEASE EXECUTION STILL REQUIRED**. Its
V124/V125 preflight, migration and two-account staging requirements remain regression/release
evidence; it is not the current slice and is not marked staging-complete.

## Owner workspace UX02 regression (local frontend)

For `HT-VENUE-OWNER-UX02`, run TypeScript, production build and the entire configured frontend
Playwright suite. Existing operational assertions remain; navigation assertions follow the new
Owner catalog and five-entry More page. Required deterministic coverage:

- DRAFT/PUBLISHED work home, restricted lifecycle/unknown states, actual call counts, failed-load
  states, unread badge and preserved four-entry navigation/permissions;
- all eight catalog destinations, isolated forms, team-module configuration versus work schedule,
  direct links, browser/Telegram back and saved preview returning to its exact subsection;
- public card/review URL, booking, extension and team settings saves; failed saves and dirty/in-flight
  navigation/venue-switch protection; late responses cannot replace another venue's data;
- cancellable native Back/Forward and app/Telegram navigation: stay or explicitly discard; unchanged
  history entries/keys/length, save clears only its draft, no automatic/duplicate writes;
- unindexed/invalid-state history in both directions, two rapid native Back calls, overlapping Back
  with a compensation trap (must receive zero calls), and multi-entry traversal. The six original
  hardening regressions remain tests: fallback follows URL/screen and restores draft on return;
- Navigation API enabled and hidden: cancellation only with `cancelable=true`; real Chromium
  browser-UI repeated Back produces `cancelable=false, canIntercept=true` and must use fallback.
  Programmatic History API Back and browser-UI Back are distinct fixtures; do not infer one from
  the other or replace native events with synthetic popstate;
- all five settings sections retain raw form state in-memory across repeated fallback traversal,
  with no refetch on draft return, one write per explicit save, failed/pending write behavior,
  confirmed discard, independent review/date-exception fields and full reload without persistence;
- two venues including second-kept-selected navigation, query-only same-document traversal,
  OWNER/MANAGER separation, matching URL/selector/fields and no draft text in browser storage;
- direct-form document Back with native discard cancellation/acceptance, saved preview return,
  visible memory-only notice and 390px draft layout; never claim native Telegram from Chromium;
- seven compact weekdays, unconfigured/closed/24-hour/overnight state, dirty collapse/reopen,
  another-day/exception saves preserving drafts, and date/range exception creation/edit/removal;
- existing MANAGER/STAFF, RBAC denial, portfolio/application history and authoritative conversation
  unread/thread regressions;
- 390×844, 390×420 keyboard-sized viewport and desktop; focused fields/save buttons reachable,
  no horizontal overflow; inspect local PNGs of DRAFT/PUBLISHED home, catalog, card, week and More.

Fixture-backed Chromium is local evidence only. A separately authorized staging/real iPhone Telegram
smoke is still needed before release; no backend/API/DB changes are part of this UI task.

## Core Rule

Quality gates must match the blast radius of the change. Do not claim a feature is release-ready from local-only checks when it changes backend runtime, Mini App behavior, Telegram bot, staff-chat, billing/security or migrations. Do not run staging deploy for docs-only changes.

### Required test and fixture impact check

- Before implementation, trace the affected contracts to existing tests, shared fixtures and
  dependent scenarios, including consumers in files outside the planned diff.
- When behavior changes, update dependent data and expectations in the same change against
  the canonical requirements. Reuse established fixture factories and named scenarios where
  applicable. Preserve deliberate inconsistencies that exercise rejection or recovery.
- When combining parallel changes, recheck shared contracts and fixtures on the integrated
  candidate. Before publication, run the affected existing suites alongside new regressions.
  Keep checks proportional to the impact. Small edits do not require a full project run
  unless an existing gate requires one. All mandatory CI gates still apply.
- During independent review, check coverage of affected paths and the reason for each test
  change against the contract. In the report, name the dependent suites checked and any
  significant scenarios left unverified.

### HT-12S Gradle archive and full-image reproducibility quality gate

The Docker backend build consumes `:backend:app:installDist`. Its current task graph has exactly one
archive-producing dependency, `:backend:app:jar`. Every `AbstractArchiveTask` in that application
project must disable file timestamp preservation and enable reproducible file order; configuring
only the current `jar` task name is insufficient because a later backend-app archive could otherwise
silently reintroduce the same defect.

Local and CI validation must run:

```bash
bash -n scripts/check-gradle-archive-reproducibility.sh
bash scripts/check-gradle-archive-reproducibility.sh
```

The guard must perform two separate `clean` plus `installDist` executions with `--no-build-cache`
and `--rerun-tasks`, separated beyond ZIP timestamp granularity. It must fail unless:

- raw backend application JAR SHA-256 values are equal;
- JAR entry names are equal, unique and in the same order;
- every JAR entry has Gradle's fixed reproducible timestamp;
- complete `installDist` regular-file SHA-256/type/mode manifests are equal;
- generated and installed application JAR bytes are identical;
- both launcher files have the expected executable mode and library files remain non-executable;
- only the expected `bin`/`lib` regular-file layout exists, with no symlink or special file.

The script may copy each independently generated JAR only into a run-created temporary evidence
directory for comparison. It must not normalize, touch, repack, replace or reuse either build output,
must remove only that run-created evidence directory and must print only sanitized relative paths,
labels and hashes. Dependency caches are permitted; Gradle task-output build-cache reuse is not.

The HT-13 failure proved that `SOURCE_DATE_EPOCH` alone fixed the image/config creation time but did
not rewrite filesystem mtimes. The first differing filesystem layer was one-based layer 8,
`RUN groupadd -r appuser && useradd -r -g appuser appuser`: the first differing byte was the `mtime`
field in the `etc` tar header. Eight account-layer entries differed only in mtime. All 100 backend
`installDist` entries and all six Mini App entries in the next two layers also differed only in
mtime; their path order, types, modes, owners, sizes, link/device/PAX/xattr/whiteout metadata and
regular-file content hashes were equal. The exact internal classification is
`BUILDKIT_EXPORTER_OR_TIMESTAMP_CONTRACT`.

Every backend image build must use the immutable base indexes and reviewed `linux/amd64` platform
manifests recorded beside the three `FROM` instructions in `backend/Dockerfile`. Release and CI
builds use the explicit BuildKit exporter contract
`type=docker,oci-mediatypes=true,rewrite-timestamp=true`, `SOURCE_DATE_EPOCH` derived from the exact
Git commit, `--provenance=false`, `--pull`, and the exact revision/source labels. The separate OCI
output made by the guard is restricted comparison evidence from the same build, not a registry or
staging export.

Local validation from a clean exact Git worktree and the mandatory Docker CI job run:

```bash
bash -n scripts/check-backend-image-reproducibility.sh
PYTHONPYCACHEPREFIX="${TMPDIR:-/tmp}/ht12s-pycache" \
  python3 -m py_compile \
    scripts/backend-image-reproducibility.py \
    scripts/docker-save-archive.py
bash -n scripts/backend-image-release-artifact.sh
bash scripts/check-backend-image-reproducibility.sh --self-test
bash scripts/check-backend-image-reproducibility.sh
```

The release build reads the literal canonical version from `build.gradle.kts` and passes
`PACKAGED_VERSION`. Inside Docker, Gradle's `verifyImageVersion` checks that value against
the evaluated project version; the Dockerfile fallback for other build callers is subject
to the same check. The final OCI image must have title `Hookah_Tootah backend` and a
version matching the packaged `app-<version>.jar`. Missing, inherited or mismatched
labels fail the image parser, and the archive load proof rechecks the proven labels.
This packaged software version is separate from the exact Git revision label and from
runtime `APP_VERSION`; neither is rewritten to satisfy the packaged version check.

The full-image guard creates two unique Docker-container builders with no shared cache, builds
`linux/amd64` twice, and fails unless the application JAR, complete `installDist` and Mini App trees,
generated launchers, dependency JARs, complete ordered history, history-to-DiffID mapping, every
rootfs DiffID, every compressed layer descriptor, config digest, manifest digest, loaded final image
ID, OCI labels and complete per-layer inventory are exactly equal. It also rejects an unpinned or
unexpected base index/platform manifest and a root runtime user. Its fixture harness independently
mutates content, tar metadata, compression bytes, config, history, labels, manifest and final image
identity so the comparator cannot silently false-PASS. Builders, tags and temporary evidence are
owned by a unique run namespace and removed by default; setting `PRESERVE_REPRO_EVIDENCE=true`
preserves the mode-restricted local evidence directory, including useful partial evidence after a
failure. The guard never contacts staging or a release registry.

### HT-12T canonical Docker-save artifact quality gate

The same double-build guard creates the deployment archive only after complete image equality; it
never performs a third build or reconstructs the image from either OCI comparison archive. Image A
receives one run-owned canonical tag ending in the exact full `HEAD` SHA. `docker image save` writes
only that tag to a unique mode-0600 temporary file. The guard flushes and validates the file,
removes every run-owned image tag, proves the tag and image ID are absent, loads the exact fixed
archive bytes, and rechecks the loaded ID, sole RepoTag, platform, `appuser`, revision/source labels
and ordered rootfs DiffIDs. The archive SHA-256 is fixed before load and unchanged afterward.

`scripts/docker-save-archive.py` is the standard-library-only verification authority used by the
release guard. Its fixture corpus proves valid one-image input and rejects wrong/missing/multiple
tags, wrong/missing/config-digest data, empty/duplicate/missing layers, duplicate or unsafe tar
members, links, multiple manifests, wrong platform/user/labels, DiffID mismatch and layer-order
mismatch. It also covers pre-existing output and interruption before publication. The self-test
executes the exact verifier embedded in `scripts/v126-cutover.sh` against the same corpus and
requires identical accept/reject results.

Config-ID Docker-save archives bind the expected image ID directly to the config filename and config
bytes; incidental OCI side metadata does not change that proven identity mode, but must still be
complete and internally bind the exact config and equivalent ordered layer bytes. Docker's containerd
image store emits a hybrid form whose daemon-facing image ID can instead be the OCI manifest digest
and whose config filename uses the separate config digest. When those proven IDs differ, the
one-entry OCI index, manifest bytes, config descriptor, ordered layer descriptors, compressed layer
bytes and DiffIDs must prove both identities exactly. This explicit final-ID/config discriminator
fixes the retained HT-13 false rejection without weakening either format or accepting a malformed
sidecar.

Normal CI validates and deletes the archive. A preserved deployment artifact requires an explicit
new absolute output path; any pre-existing path is an unconditional stop. Publication uses a
flushed same-directory temporary file, mode 0600 and a no-replace atomic link. Run cleanup may
remove only recorded builders, tags, temporary files/images and evidence; it never removes the
published archive or an unowned path. Example:

```bash
scripts/check-backend-image-reproducibility.sh \
  --release-tag "hookah_bot_ant-backend:$(git rev-parse HEAD)" \
  --docker-save-output "/absolute/new/path/backend-$(git rev-parse HEAD).docker-save.tar"
```

### Permanent public-pilot Telegram admission quality gate

The historical authoritative V125 admission hotfix is
`b4e13da3179438fad69d2344e1cb136a56f95f6c..be5d62a5e9058f89cd72be6c313c71fa46ccdbf2`.
HT-INC-02 ported that admission contract onto main without changing either migration tree. The
successfully deployed HT-12M V125 candidate
`f577934691a1a7a79ba327c54e2055425142b7be` adds the separate maintenance overlay and currently runs
on staging with `PRODUCT`, `STAGING_MAINTENANCE_MODE=OFF` and empty PRODUCT and maintenance lists.
The HT-12M main port is complete on exact HT-12C base
`9f51ebbd2dae0702b4b2f6333c1b42fc94cd1fc1`; its evidence remains in
`docs/HT12M_IDENTITY_MAINTENANCE_MAIN_PORT_EVIDENCE.md`. Runtime `ALLOWLIST` compatibility and its
tests remain, but permanent `ALLOWLIST` staging isolation is superseded: normal public-pilot staging
and the V126 rollback target are `PRODUCT` with maintenance `OFF` and empty static lists, while V126
isolation uses the temporary identity-gated `V126_SMOKE` overlay. Every future main/V126 release
must keep this matrix and the deployment guards below mandatory:

- `TelegramTrafficPolicyStartupTest`, `TelegramTrafficPolicyConfigTest` and
  `TelegramTrafficPolicyTest`: staging accepts only explicit `ALLOWLIST` or `PRODUCT` and rejects
  missing, unknown and `UNRESTRICTED`. `ALLOWLIST` retains exact canonical list parsing and
  fail-closed identity behavior. `PRODUCT` rejects nonempty static lists, permits positive matching
  private actor/chat identities without manifest membership and admits only the narrow supported
  staff-group bootstrap/operational shapes.
- `TelegramLongPollingWorkerTest`, `TelegramInboundUpdateWorkerTest`,
  `TelegramBotRouterIdempotencyTest` and `TelegramWebhookRoutesTest`: allowed/denied private and
  group updates, callback actor/chat combinations, missing actor/chat and unsupported update shapes;
  direct long-polling/webhook ingress denial occurs before router, idempotency, enqueue or any
  database write. A denied long-polling update advances only the process-local offset. A historical
  queued webhook row is first claimed and then marked processed by the defense-in-depth worker gate,
  but never reaches router/idempotency/domain/outbox writes; future activation still requires zero
  pending/claimed inbound rows. The same-token restart/redelivery composition test
  starts the first worker, waits for its batch, cancels and joins its job/scope, then starts a distinct
  worker with the same router/token configuration and redelivers the batch. With the shared
  idempotency and outbox mocks, the denied update reaches neither dependency, while the replayed
  allowed update makes two idempotency acquisition attempts (`true`, then `false`) and exactly one
  outbound side effect. This is deterministic interaction evidence, not a database restore/restart
  test; the long-polling path does not write the webhook inbound queue. Runtime configuration starts
  only the selected long-polling or webhook path, never both. Product group tests additionally prove
  unrelated traffic is state-free, valid link bootstrap remains role/code/group checked and a linked
  callback must match the exact current staff chat and venue.
- `TelegramAuthRouteTest`, `SessionAuthTest`, venue RBAC and Platform route tests: valid fresh signed
  initData for a previously unknown positive user upserts and issues a Guest session without static
  IDs. Public Guest reads work; Venue and Platform APIs remain denied until exact server-side role
  authority exists. Protected routes keep checking membership/RBAC on every request.
- Staff invite/router/repository and Platform owner-access tests prove the complete
  Platform Owner -> new Venue Owner -> new external Staff/Manager chain. OWNER, MANAGER and STAFF
  are previewable and acceptable by previously unknown identities and are derived only from valid
  active invite rows; expired, revoked, malformed, used and concurrent double acceptance creates
  no extra membership or audit. Invite create/accept audit is committed in the same transaction.
  A second operational Owner invitation preserves the venue's existing commercial owner account
  and creates no commercial account for the invitee; an unlinked venue retains the first-owner
  preparation path.
  Injected audit failure rolls back membership creation, role change, invite use and Owner
  preparation. Each membership is exact-role, exact-venue and tenant isolated, and audit JSON
  contains no raw Telegram identity fields.
- `TelegramProductAbuseLimiterTest` and Router tests prove bounded limits for unknown/private
  traffic, invite attempts, group link/operations and spam without logging raw keys or payloads.
- `TelegramOutboxWorkerTest`, `StaffChatNotifierTest` and
  `BookingMessageStaffChatNotifierTest` and `TelegramApiClientTrafficPolicyTest`: `ALLOWLIST` claim
  behavior remains unchanged. `PRODUCT`
  private recipients require a current server-authoritative user/workflow record and group
  recipients require the exact current venue staff-chat link at enqueue, claim and dispatch.
  Unlink/relink cancels stale authority/live targets; payload/envelope mismatch remains terminal and
  there is no raw-client bypass or cross-venue delivery.
- Captured-log assertions are explicit and scoped: `TelegramTrafficPolicyConfigTest` and
  `TelegramTrafficPolicyLoggingTest` prove invalid
  raw identity values are neither logged nor echoed in errors; `TelegramLongPollingWorkerTest`
  captures a provider/preflight failure sentinel, while `TelegramInboundUpdateWorkerTest` and
  `TelegramWebhookRoutesTest` capture queued and direct-webhook denial payload sentinels; each asserts
  that logs retain only safe source/reason/error-type metadata;
  `TelegramAuthRouteTest` captures the denied initData request and verifies that user IDs, bot token,
  raw initData and user payload are absent; `TelegramApiClientTrafficPolicyTest` does the same for
  provider error payloads. These tests do not claim that arbitrary third-party logging outside the
  tested application paths is redacted.

The mandatory PRODUCT admission contract is the following complete matrix; future changes may add
coverage but may not silently remove any item:

1. Unknown private user receives normal Guest bot behavior in `PRODUCT`.
2. Unknown valid signed and fresh Mini App identity receives a Guest session.
3. Guest remains denied from Venue and Platform APIs without exact server-side authority.
4. Unknown user can preview and accept the exact stored Staff invitation.
5. Unknown user can preview and accept the exact stored Manager invitation.
6. Unknown user can preview and accept the exact stored Owner invitation; a second operational
   Owner preserves the existing commercial owner account across audit rollback and retry.
7. Platform Owner -> new Venue Owner -> new external Staff/Manager succeeds without static IDs.
8. Invite expiry, revocation, one-time use and concurrency remain enforced.
9. Invite creation/acceptance and its audit commit in one transaction.
10. Audit failure rolls back membership creation, role change, invite use and Owner preparation.
11. Audit JSON contains no raw Telegram identity fields.
12. Foreign-venue and Platform escalation remain denied.
13. Unknown group traffic is harmless and creates no product state.
14. Linked staff-chat actions require exact actor, venue and current-chat authority.
15. Outbound authority never falls back to an arbitrary chat ID.
16. Abuse-limit and privacy-log assertions remain green.
17. `ALLOWLIST` remains exact and fail-closed, including state-free denial.
18. `PRODUCT` never requires static user/chat IDs.
19. Staging rejects PRODUCT with static IDs, missing/blank/normalized-placeholder invite pepper,
    and every `UNRESTRICTED` configuration.

CI enforces exact JUnit XML presence, zero skipped/failures/errors, pinned security-critical test
names and these minimum floors: route/security `VenueStaffRoutesTest 34`,
`StaffInviteRepositoryTest 11`, `PlatformVenueRoutesTest 16`,
`TelegramBotRouterTableTokenTest 560`, `TelegramOutboxWorkerTest 18`,
`TelegramOutboxVenueAuthorityTest 2`, `VenueRepositoryTest 7`; lightweight
`HttpAccessLogPrivacyTest 1`, `MiniAppAbuseProtectionTest 3`,
`TelegramBotRouterLinkCommandTest 23`, `TelegramProductAbuseLimiterTest 7`,
`TelegramRateLimiterTest 2`, `TelegramTrafficPolicyStartupTest 4`,
`TelegramTrafficPolicyConfigTest 9`, `TelegramTrafficPolicyTest 8`,
`TelegramWebhookRoutesTest 5`, and `TelegramAuthRouteTest 11`. The Compose job must also run
syntax checks for `scripts/validate-staging-admission.sh`, both ordinary deploy wrappers and both
V126 sequencer scripts, the tracked prerequisite-sync scripts and its Python helper, then execute
`bash scripts/validate-staging-admission.sh --self-test docker-compose.yml` and
both `bash scripts/test-v126-cutover.sh` and
`bash scripts/test-v126-staging-prerequisite-sync.sh`.

Run focused groups first, then the relevant extended Telegram suite and backend compile/lint:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*TelegramTrafficPolicyStartupTest*' \
  --tests '*TelegramTrafficPolicyConfigTest*' \
  --tests '*TelegramTrafficPolicyTest*' \
  --tests '*TelegramProductAbuseLimiterTest*' \
  --tests '*TelegramTrafficPolicyLoggingTest*' \
  --tests '*TelegramLongPollingWorkerTest*' \
  --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*TelegramInboundUpdateWorkerTest*' \
  --tests '*TelegramBotRouterIdempotencyTest*' \
  --tests '*TelegramWebhookConfigTest*' \
  --tests '*TelegramWebhookRoutesTest*' \
  --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*TelegramAuthRouteTest*' \
  --tests '*SessionAuthTest*' \
  --tests '*VenueRbacRoutesTest*' \
  --tests '*PlatformVenueRoutesTest*' \
  --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*TelegramOutboxWorkerTest*' \
  --tests '*StaffChatNotifierTest*' \
  --tests '*BookingMessageStaffChatNotifierTest*' \
  --tests '*TelegramApiClientTrafficPolicyTest*' \
  --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*TelegramBotRouter*' \
  --tests '*StaffInvite*' \
  --tests '*VenueStaff*' \
  --tests '*MiniApp*Auth*' \
  --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
git diff --check
git status --short
```

The completed HT-12M main-port gate retained the full backend suite, PostgreSQL-backed
integration/concurrency selectors, compile, ktlint, the unchanged Mini App production build and
complete structured Playwright smoke, Compose validation, deploy-script syntax/fixture guards and an
empty migration diff. That historical proof is a prerequisite, not V126 execution evidence. HT-12P
must keep the same migration trees and prove the sequencer with bounded static/fixture tests. Exact
JUnit XML files must exist, meet or exceed their declared floors and report zero
skipped/failures/errors; a selector name alone is not coverage.

### HT-12M identity-gated V126 maintenance prerequisite quality gate

This completed runtime/security prerequisite started from exact V125 staging source
`be5d62a5e9058f89cd72be6c313c71fa46ccdbf2` and produced reviewed candidate
`f577934691a1a7a79ba327c54e2055425142b7be` without a PostgreSQL or H2 migration change. Its
authorized staging deploy passed under `PRODUCT` with `STAGING_MAINTENANCE_MODE=OFF`, empty
maintenance lists, Flyway V125 and V126 absent. Its main port is included in HT-12P base
`ecb09601975678a41d89e5c824cc7812c7876481` through ancestor
`9f51ebbd2dae0702b4b2f6333c1b42fc94cd1fc1` and is closed as
`IDENTITY_GATED_MAINTENANCE_PREREQUISITE_COMPLETE`. Client IP/CIDR attribution was not part of the
proof and remains prohibited as V126 authority. The historical port restriction against staging
redeploy, Flyway/V126 and Caddy mutation is superseded by the still-stricter HT-12P implementation
boundary and, later, by the separately authorized canonical cutover contract.

Required focused proof:

- `StagingMaintenancePolicyTest` and `StagingMaintenanceStartupTest`: OFF default/ignored lists,
  canonical active identities, exact positive private chat/user equality, optional negative groups,
  staging-only/product-only activation, fail-before-DB malformed/incomplete configuration,
  restricted-value privacy, process-lifetime immutability, autonomous-writer and command setup
  disablement.
- `TelegramLongPollingWorkerTest`, `TelegramWebhookRoutesTest`,
  `TelegramInboundUpdateWorkerTest`, `TelegramBotRouterIdempotencyTest` and Router group/link suites:
  denial before Router/queue/idempotency/user/domain/outbox, webhook and queue defense in depth,
  denied/malformed queue rows byte-for-byte unchanged, a later allowed row processed, exact private
  and group admission, and PRODUCT staff-chat/role authority after maintenance admission.
- `TelegramAuthRouteTest`, `SessionAuthTest`, `MiniAppRoutesTest`, `VenueRbacRoutesTest` and
  `PlatformRoutesTest`: signature/freshness precedes the auth overlay; valid allowed initData creates
  a session, valid excluded initData creates no user/session and gets generic `503`; old allowed JWT
  works and old excluded JWT is rechecked on Guest/Venue/Platform; missing auth is also generic `503`
  while active; billing webhook and public Telegram-media API are disabled; health/version/static
  remain readable; admitted users still cannot cross venue or Platform RBAC.
- `TelegramOutboxWorkerTest`, `StaffChatNotifierTest` and
  `TelegramApiClientTrafficPolicyTest`: exact allowed user and linked staff-group enqueue/claim/send,
  excluded `NEW`/retry/`SENDING` state unchanged with no attempts/error/timestamp mutation, later
  eligible rows not starved, direct sends/member/chat/delete/media/callback paths non-bypassable and
  separately typed bot-global operations bounded.
- Existing `StaffInvite*`, venue staff and public PRODUCT tests remain the OFF-mode regression proof:
  arbitrary fresh Guest and valid exact-role OWNER/MANAGER/STAFF invite acceptance never requires a
  maintenance ID. Full Router and backend suites must remain green.
- Captured-log tests must assert that startup failures, direct/webhook/queued/Router denials and API
  failures expose at most bounded source/reason/error-type metadata: no raw IDs, lists, initData,
  JWT, bot token, webhook secret, payload or message text.

Run the focused groups before broad regression:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*StagingMaintenance*' \
  --tests '*TelegramAuthRouteTest*' \
  --tests '*SessionAuthTest*' \
  --tests '*MiniAppRoutesTest*' \
  --tests '*VenueRbacRoutesTest*' \
  --tests '*PlatformRoutesTest*' \
  --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*TelegramLongPollingWorkerTest*' \
  --tests '*TelegramWebhookRoutesTest*' \
  --tests '*TelegramInboundUpdateWorkerTest*' \
  --tests '*TelegramBotRouterIdempotencyTest*' \
  --tests '*TelegramApiClientTrafficPolicyTest*' \
  --tests '*TelegramOutboxWorkerTest*' \
  --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouter*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*StaffInvite*' --tests '*VenueStaff*' --tests '*GuestOrder*' \
  --tests '*VenueOrder*' --tests '*Support*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
bash scripts/check-staging-maintenance-config.sh --self-test
bash scripts/check-staging-image-identity.sh --self-test scripts/deploy-staging.sh
docker compose config --quiet
git diff --check
```

Run relevant production-migration/Testcontainers PostgreSQL concurrency and integrity selectors from
the current CI matrix even though this branch adds no migration. Prove migration identity with a
name/blob comparison of both migration trees between the exact base and candidate; any difference
is a STOP. Branch Actions, including Mini App build/browser smoke, Compose, migration sanity and
Docker, must be green. An independent read-only security reviewer must inspect the complete final
diff and report unclassified mutation paths, pre-gate writes, outbound bypasses, unsafe old-image
rollback or sensitive logging before commit/release evidence is accepted.

The V126 cutover consumes the already reviewed and sealed image; it never builds. Image transfer and
the first V126 start are separate receipt-gated states. The sequencer rejects a malformed or
different image ID before remote mutation and does not fall back to an ordinary deploy wrapper. Its
actual macOS execution fixture must prove Bash 3.2 and the installed openrsync can copy the exact
unlinked descriptor bytes with mode 0600; unsupported modern-only FD or rsync syntax is a STOP.

The later authorized smoke follows the exact state machine in
`docs/V126_STAGING_CUTOVER_CONTRACT.md`, executed only through `scripts/v126-cutover.sh`. Gate A
authorizes cutover only after the baseline receipt, Gate B opens the manual-smoke window only after
the V126 schema/runtime receipt, and Gate C authorizes the OFF transition only after sealed smoke
evidence. After full PASS, the sequencer reactivates the public drain, stops V126, verifies PRODUCT /
OFF with empty maintenance values, starts final V126, restores ordinary Caddy, and proves the final
public gates. An active maintenance mode left after cutover is a release failure, not degraded
success.

### HT-12R tracked pre-Gate-A prerequisite-sync quality gate

`scripts/v126-staging-prerequisite-sync.sh` is the only prerequisite-sync command authority;
`scripts/test-v126-staging-prerequisite-sync.sh` is its local-only fixture authority. HT-13 R1-R5
packages are rejected historical evidence, and no temporary dispatcher, R6 or external dispatcher
is permitted. The exact ordered post-sync manifest is
`scripts/v126-staging-prerequisite-sync-checks.tsv`. Local and CI validation must run:

```bash
bash -n scripts/v126-staging-prerequisite-sync.sh
bash -n scripts/test-v126-staging-prerequisite-sync.sh
python3 -m py_compile scripts/v126-staging-prerequisite-sync-helper.py
python3 -m py_compile scripts/test-v126-health-headers.py
python3 -m py_compile scripts/test-v126-process-guard.py
python3 scripts/test-v126-process-guard.py
bash scripts/test-v126-staging-prerequisite-sync.sh
bash scripts/test-v126-cutover.sh
bash scripts/check-staging-maintenance-config.sh --self-test
bash scripts/check-staging-image-identity.sh --self-test \
  scripts/deploy-staging.sh scripts/deploy-staging-controlmaster.sh
bash scripts/validate-staging-admission.sh --self-test docker-compose.yml
docker compose config --quiet
git diff --check
```

The prerequisite fixture must use only a local mocked PATH and fail if SSH, SCP/rsync, Docker,
PostgreSQL, Caddy, systemd, Telegram or a staging/production endpoint escapes isolation. It proves a
complete success that stops before Gate A; a failure before writes; during/after failures for each
of four writes; first-failure stop at each of 40 named post-sync checks; exact source/helper/check
closure; zero/partial transfer rejection; duplicate/stale/symlink/wrong-mode evidence rejection;
natural health/version `curl`, read-only database, TLS-1.3 client, `docker logs` and `ss` execution
errors in both prewrite and their named post-sync checks, including exact-looking output followed
by a nonzero producer status;
an active remote write interrupted by SIGINT/SIGTERM, quiescence before rollback and repeated-trap
handling; rollback failure without losing the original failure identity; an independent prefix and
suffix oracle for exact unrelated `.env` byte preservation; absent/empty/mixed PRODUCT-list zero
semantics with nonempty/malformed rejection; and the full semantic Caddy matrix through both the
helper and actual inline prewrite parser (`2.6.2`, optional lowercase `v`, explicitly parsed safe
metadata, wrong/substring/empty/malformed/ambiguous cases).

The harness also runs `scripts/test-v126-health-headers.py` against a real loopback-only HTTP
server (GET health 200/healthy JSON, HEAD 405). It proves the old HEAD refusal and new GET success,
case-insensitive Alt-Svc refusal, strict status/header parsing, redirect/timeout/connection/partial
transfer rejection, curl failure after exact-looking output, and body/sensitive-header privacy.
The full mocked controller separately verifies header failures before any of the four config
writes, natural producer failures at checks 32/34, and restored-baseline/rollback-once behavior.

HT-12V adds a separate mandatory `python3 scripts/test-v126-process-guard.py` CI step with real
Linux `ps` and owned inert Python/Bash/awk processes. It executes the exact embedded production
function through Bash stdin, including conditional invocation with errexit disabled. Fixtures cover
all existing predicate categories, interpreter/child competitors, valid versus empty/partial/
malformed/duplicate inventory, failed producer with valid-looking stdout, parser failure and privacy.
The old predicate is extracted from base `55721216febf00111db26ad6e37cdd02728424a5`; FIFO readiness
and release barriers keep its awk alive during the real snapshot, without retry-until-pass races.
On macOS, the old-predicate reproduction uses full-width BSD ps and equivalent BEGIN bindings
because BSD awk rewrites `-v` argv. The new production path is identical on Linux and macOS.
No deploy/backup/restart argument is executed; tests clean up only their owned processes. Run this
standalone test separately from the prerequisite/cutover harnesses, whose real command names are
intentionally competitors under the contract. A local sandbox that forbids ps or loopback bind
must fail visibly; it is not a skip or a successful absence check.

The controller harness now supplies positive structured observer/collector rows instead of the old
empty-success ps mock. Seven natural process conflict/error cases fail at L06 with zero configuration
writes, no remote allocation or rollback and no secret marker in persisted evidence. Existing
four-write, 40 post-sync failure, rollback-once and unchanged health-header gates remain required.

Every meaningful local/remote phase and each post-sync check requires STARTED plus PASSED/FAILED
records bound to the run, exact ordinal/name, release and script, expected sanitized result and
predecessor hash. Raw result files and records use same-directory durable no-replace promotion; file
presence is never PASS. All SSH argv is represented as one shell-quoted remote command. Remote
actions are timeout-bounded, run under a minimal environment and share an exclusive per-run lock;
the controller terminates and waits for its local process group, while rollback waits for remote
lock release. Rollback requires a canonical first-failure record bound to the exact original status,
treats no-write/write/indeterminate evidence as distinct states, and removes the create-only
admission guard through the real helper's parent-directory `fsync` path. The first failure precedes
at most one rollback, restored-baseline proof is
mandatory after any write, and the original nonzero status is returned. Successful prerequisite
sync does not authorize backup/rehearsal, drain, Caddy change, image load/transfer, container
start/restart, `V126_SMOKE`, Flyway/V126 or product/database/Telegram writes. After HT-12R main
integration, reselect and prove the exact release SHA and V126 image tag/ID.

### HT-12W release CI / prerequisite-to-cutover regressions

`python3 scripts/test-v126-release-ci.py` sources the real sequencer validator, proof writer and
receipt consumer; it is mandatory inside the existing complete cutover harness/`compose` CI gate.
The confirmed 12-job main projection is independent of the embedded tracked release job contract;
a bounded workflow-shape check rejects drift or unsupported matrix/name syntax. Regressions reject
every missing required job, duplicates, same-length substitutions, unexpected jobs, failed/skipped/
in-progress jobs, wrong or absent run fields, malformed data and plausible stdout with command
failure. Rechecksummed receipt/log fixtures must still reject old or forged local proof and invalid,
missing, unsealed or symlinked Actions evidence. Required existing CI/image gates remain unchanged.

Synthetic metadata exercises actual prerequisite `atomic_install` and the actual cutover owner
predicate: preserving 501:0 is not root readiness. The real remote-baseline fixture separately
accepts agreed metadata and rejects owner/group/mode/symlink/byte mismatches and missing protected
inputs; existing receipt-bound authority substitutions cover unbound database/identity hashes.
These are local fixtures, not staging readiness evidence. No server ownership or protected file is
changed for tests. Run process-sensitive cutover/prerequisite/real-process harnesses serially.

### HT-12X libpq service/pass serialization gate

`python3 scripts/test-v126-libpq.py` is mandatory inside the complete
`scripts/test-v126-cutover.sh` harness and the existing `compose` CI job. It executes the exact
embedded production derivation; the before case executes the entire producer from immutable
base `5b205a8c53dfb374eed2803b7a120fe593149ddd`. The previous
`test_sensitive_consumer_secret_redaction` checked file presence, a password marker and
`passfile=` using a bash/grep consumer, so it could accept syntactically wrong service values.
Those privacy/boundary tests remain and now also reject producer failure and a consumer that
prints plausible PASS output but exits nonzero.

The new gate verifies values after `PQconndefaults` reads the service, without DNS or a network
connection. It covers every allowed option and host/port/dbname/user/passfile; literal spaces,
quotes, backslashes, colons, percent/plus, Unicode and byte-length boundaries; strict rejection
of malformed input, controls, injection, duplicate/unknown options, hash mismatch and conflicting
paths. Pgpass literal wildcard/comment matching is checked with real libpq against a reserved
non-listening loopback port. Error output is checked for synthetic secret canaries without
printing the canaries or raw client diagnostics.

A disposable `postgres:17` container binds an ephemeral loopback port and uses SCRAM host auth.
Only fixture provisioning uses the container bootstrap role; consumer proof uses generated files,
`PQconnectionUsedPassword=1`, exact password equality in memory and psql SELECT inside a read-only
transaction with exact database/role/server-major assertions. Wrong password, missing pgpass and
connection failure must fail. Client environment is rebuilt without inherited PG settings.
Owned container, tmpfs database, bootstrap input and credential files are cleaned. No staging
inputs/secrets or user database are used.

Linux CI installs psql 17 with libpq 18 on its ephemeral runner and sets
`HT12X_REQUIRE_LIBPQ_MAJOR=18`; missing/wrong versions fail, never skip. `ldd` (Linux) or `otool`
(macOS) resolves psql's actual linked library and `PQlibVersion` records its loaded version.
`--parse-only` is an explicit smaller diagnostic requiring local libpq; it is not the mandatory
harness result or authenticated evidence. A local older-client pass does not prove libpq 18.
Run process-sensitive harnesses serially. Existing image/archive, CI provenance and release
job-name gates remain mandatory and unchanged.

### HT-12Y real remote-envelope stdin regression

`scripts/test-v126-remote-stdin.py` is mandatory within `scripts/test-v126-cutover.sh` and
the existing Linux `compose` CI job; the exact 12-job contract is unchanged. It executes the
production builder with synthetic receipt bindings, replaces only the SSH/process boundary
with a local pipe into real `bash -s`, and retains production dispatcher validation while
substituting safe leaf actions. No SSH, host database, Docker, Caddy or cutover operation is
called by this regression. Its immutable before source requires full Git history, already
provided by the existing job.

The unchanged base must fail with exit4 before dispatch. A separately instrumented copy
must identify the first read as `loader_read action`. The repaired stream must preserve every
envelope field, valid argument and complete body byte (including trailing newlines), and
dispatch exactly once. Coverage includes all three recovery actions; bad magic, count,
run/release/path/image/action/receipt bindings; truncated envelope/arguments/body; changed
body/hash; NUL rejection in every field/argument and body; tab/CR/LF argument rejection;
literal shell metacharacters; EOF with zero/one/multiple body newlines; producer/protection/transport
failures under conditional invocation; a failing hash command with plausible stdout; zero
leaf calls after rejection; canary-free diagnostics; and cleanup of the producer's temporaries.

The older loader test runs `bash loader.sh` with independently assembled data on stdin.
It remains useful for buffer identity but cannot prove the production `bash -s` code/data
boundary. The new before/after regression uses actual Bash stdin on both local macOS and
Linux CI and prints the executed Bash version. Local HT-12Y evidence uses Apple Bash
3.2.57; Linux coverage must come from the exact candidate CI, not that local result.
These are local transport fixtures, not an SSH/session, successful live baseline or HT-13
completion. Run process-sensitive cutover/prerequisite/process-guard checks sequentially.

### HT-12AA PostgreSQL17 globals and backup regression

`python3 scripts/test-v126-backup.py` is mandatory inside the complete cutover harness
and existing `compose` CI job, without a Docker/PG skip. The workflow's exact 12 jobs and
all image/archive gates remain unchanged. It sources the complete production backup
function, including the immutable before source from `724dbe931c0af969b761cc174eb289a3e46b17ca`.
The before case must fail at pg_dumpall's conninfo parser after a real custom dump,
inventory and checksum, leaving empty globals and no rehearsal/PASS. The old
`run_real_backup_rehearsal_cleanup_fixture` exercised only quiesced, omitted globals,
and returned strings for dump/inventory/restore; it could not detect this client misuse.
The static database-target scanner also grouped pg_dumpall with psql/pg_dump, accepting
the wrong `-d` and rejecting `-l`. It now checks `-l`/`--database` for pg_dumpall only,
with positive/negative selector fixtures and the existing unset-variable guard retained.

The positive path runs real container pg_dump, pg_restore --list, sha256sum, pg_dumpall,
isolated restore and production verification/ownership cleanup for both phases. Additional
oracles check rows, sequence state, known global roles/comment/membership, actual password
verifier presence in the source and its absence from globals/logs. Globals is never applied.
The source forbids connections to postgres/template1; real connection logs must identify
the specified database and role. A database containing spaces, both quote types and shell
metacharacters must remain literal. The verbatim extracted production globals call also
checks a complex role, missing/empty/unset databases, unavailable defaults and a wrong role.
The full rehearsal uses a normal bootstrap-role name: arbitrary quoted initdb role names
are not claimed by this regression.

Negative cases cover utility failure, empty success output, a truncated custom archive,
partial globals with nonzero exit, real plausible stdout followed by nonzero exit, dump
and globals checksum mismatch, restore failure and wrong-owner cleanup refusal. They must
stop before later backup/rehearsal work, emit no PASS artifacts, preserve existing output
and leave the task-owned foreign-owner sentinel untouched. Existing lifecycle fixtures
continue to cover cleanup errors and post-create failures. Source/rehearsal containers use
no network or published ports; test inventory and final cleanup are scoped to a random
task label. Host paths and authority prerequisites are synthetic bindings; no Gate A,
Caddy, bot, staging connection or cutover initialization is executed. Diagnostics are
asserted without printing captured secrets on failure.

Record actual server/client versions and image ID/digest/platform from each execution.
A local or CI PG17 result is not a new live PostgreSQL17.10 observation, a Gate A PASS
or HT-13 completion. Run process-sensitive harnesses sequentially.

The 2026-09-16 [CI 498 failure](https://github.com/koteev-m/hookah_bot/actions/runs/35061726837/job/104683280720)
reached `database-create` in `test_02_full_production_both_phases` (pre-drain, exit 1).
The same script/fixture blobs and PG17 image passed in
[CI 497](https://github.com/koteev-m/hookah_bot/actions/runs/35056988168/job/104669132092).
The image's temporary init server accepts Unix sockets before shutdown/restart;
socket-only readiness can therefore admit `createdb` into that transition. Rehearsal
now probes `127.0.0.1` **inside** its network-none container, where only the final
server listens on TCP. The existing 60-attempt bound, ownership cleanup, restore
checks and fail-closed proof remain unchanged. The deterministic
`BackupTest.test_02_init_server_is_not_rehearsal_readiness` holds the real init server
and shutdown with bounded FIFO barriers, proves socket-ready/TCP-unready, and checks
both phases finish with exactly one database-create and complete resource cleanup.
Both FIFO releases run as the image's OS user `postgres`, independently of the
PostgreSQL role selected by the fixture. Each writing shell records its actual UID
and the FIFO owner's UID; the regression compares both handoffs with the image's
`postgres` UID. Thus default-root writers fail the contract even on a local kernel
with `fs.protected_fifos=0`; no numeric UID is pinned.

Fixture-only `HT12AA_INIT_TRANSITION` diagnostics preserve the first failed boundary,
an allowlisted outcome and the observed command exit status. A subprocess timeout
reports `exit=UNAVAILABLE`, not an invented status. Probe observations/pending
handoffs are not completion, and this JSON is never production proof authority.
Fault injection covers each release failing, persistence across later readiness
polls/driver failure, and redaction of raw output. This is a boundary contract test,
not reproduction of a kernel permission denial.

CI 499/500 on `be32509` passed the ordinary positive backup but failed the new
transition regression at `readiness`, exit 4. Their actual FIFO-release error and
kernel setting were not recorded. The root writer opening a postgres-owned FIFO
under `/tmp` is a confirmed portability defect; attribution of those CI failures
to `fs.protected_fifos=1` remains unproven. Local passes with protection disabled
do not close the protected-FIFO or full GitHub-hosted Linux verification boundary.

CI 489 (`34712708666`) also failed this backup test, but its older diagnostics cannot
prove the exact failing operation; do not attribute every historical failure to this race.
The later `container-cleanup` diagnostic in CI 498 is secondary: the fixture's data
oracle rejects a database that was never created. Class cleanup reported no owned
containers/volumes remaining. Compare source/image identity when investigating recurrence.

### HT-RELEASE-REPAIR-01 combined regression gate

The existing complete cutover/compose job now requires the actual attempt/status,
readiness, runtime-consumer, configuration, database-evidence and remote-operation regressions in addition
to every existing test. No job, gate or floor is removed. The exact release CI validator
must continue to agree with the unchanged twelve job names. The compose job installs
PG17 server/tools, psql/pg_restore18 and OpenSSH only on its disposable Linux runner.

`test-v126-database-evidence.py` requires real PG17 and both clients: extracted immutable
before vs current full safe/unsafe SQL and consumer, semantic DB/schema mismatches,
TOC timezone/client checks and whole-DB synthetic roles/owners/ACL/settings/auth restore.
`test-v126-configuration.py` runs real guards+Compose for all four env transitions and
actual Bash Caddy callers with explicit external process fixtures. `test-v126-readiness.py`
uses real loopback HTTP and mocked Docker inventory for three phases, delayed/hung/error
and wrong-identity cases; it is not Docker/JVM readiness evidence.
`test-v126-runtime-consumers.py` preserves nonzero producers and actual nested Bash guards
under command substitution/conditional callers, including symlink/checksum failures.
`test-v126-remote-operation.py --require-linux-ssh` requires real Linux subreaper and its
own SSH endpoint, with synthetic leaf effects only. No shared or staging daemon is used.
Missing runtime is a failing mandatory gate; optional local unit selections/skips must
be reported separately and cannot be called a complete harness PASS.

Process-sensitive suites run serially. Local targeted Kotlin/H2 tests, or synthetic
Telegram/HTTP fixtures, never replace worker-progress evidence and the seventeen live
manual assertions. Retain historical records and each failed local validation attempt.
Do not publish CI or perform staging actions during local-only repair.

### HT-QR-01-POLICY-B attended authority and dispatch regressions

Run the affected stdlib suites serially with `python3 -B scripts/<suite>.py`:
`test-v126-policy-b-adapter`, `test-v126-policy-b-dispatch`,
`test-v126-policy-b-authority`, `test-v126-policy-b-init`, and
`test-v126-policy-b-client`; retain existing consumer/custody, bindings/native-receipt,
reconciliation and sequencer checks. Both `test-v126-policy-b-transport.py --require-linux-ssh`
and `test-v126-policy-b-linux.py --require-linux-ssh` require the separately provisioned
test-owned Linux/OpenSSH environment with external network denied and capture-only leaf
commands. Run `test-v126-policy-b-attended.py` there for actual foreground PTY, cancellation
and timeout behavior; retain the complete `test-v126-remote-operation.py --require-linux-ssh`
gate with its pinned historical negative control. A portable subset or skipped Linux class
is not a full PASS; retain exact commands, numeric exits and before/after source hashes.

The compose job also runs authority/client/INIT directly and invokes
`bash scripts/test-v126-policy-b-isolated.sh TEST_RUNTIME_IMAGE`. The latter copies only
public test sources into a disposable readonly, network-none Linux container, then runs
both mandatory owned-SSH suites and attended PTY tests. Its temporary test image is not
a release artifact. Do not mount Git credentials, HOME, an agent or Docker socket.

Compose fixtures must carry current synthetic source bindings, existing registry/owner
and exact INIT completion; gated baseline additionally uses the real R0/G consumer and
canonical action budget. INIT metadata completion has no leaf `children` field: cleanup
validates its closed schema through `binding_result`, while leaf outcomes still require
REAPED (or the existing bounded UNKNOWN handling). Keep legacy and INIT-bearing lifecycle
coverage. Archive/manual/stage8 unit seams validate the actual attended caller/envelope;
owned SSH separately proves exact valid legacy/blob upload bytes, action order and lock.
Raw STAGE remains forbidden. Run the entire cutover harness, including later envelope,
manual-smoke and recovery groups; stopping at the first fixture failure is incomplete.
Missing PostgreSQL17/libpq18, private dockerd, real systemd/Caddy/JVM or genuine hosted
runner prerequisites leaves the corresponding full integration gate OPEN. Portable or
network-none arm64 fixture PASS cannot replace those hosted amd64 checks.

Existing-lock contention is a typed `target_busy` refusal only for flock
EAGAIN/EWOULDBLOCK; preserve other errno/path/permission failures and FD cleanup.
Run the daemon self-test on Linux for actual interprocess busy/free/duplicate callers
and every later UNKNOWN refusal, alongside the full hosted interruption/persistence
fixture. Synthetic lost-result histories do not qualify a real daemon restart.
The poststate collector excludes only the exact accepted INIT tuple from stage artifact
ancestry; the locked native inventory still validates its entire request/completion.
Retain malformed INIT refusal before observation and the complete synthetic reconciled
terminal → approved handoff → ordinary result → next-owner chain; external runtime
observations and ordinary leaf proofs in that regression are explicitly synthetic.

Authority tests execute real AP-01/AP-07 consumers against independently manufactured
synthetic C/P/clock sources and a prior U anchor; forging readiness/internal hashes does
not update those pins. Test root provenance, C foreground-console/nonces, full ledger and
high-water/revocation, native own-run chain/artifact/log matching, clock/action budgets,
all expiry-vector boundaries, late changes, and COPY_ONLY without R0 or a second writer.
Actual caller→launcher→supervisor coverage must verify real SSH session principal/host,
root-controlled single-key source, Linux flock/FD ownership, EARLY/LATE at INIT/baseline/
stages8/9/11/13/18/19, one-use result and EOF/backpressure/cancellation before dispatch.
Test actual foreground TTY handling through the Bash tracked caller, not only direct
Python transport. INIT crash/lost-ACK/partial-writer cases preserve UNKNOWN and immutable
history; completion is bound before any later stage. Read-only/status and historical
recovery must remain usable within their prior scope.

Correction regressions PB-AI-R1/R2/R3 additionally exercise real owned-SSH host-key rejection
for extra plain/comment/wildcard/comma-list/CA trust and post-check known_hosts replacement;
nonempty preflight/image payloads through the actual caller/launcher/supervisor under the
same lock; zero request/spool/bytes before admission and UNKNOWN after transfer loss; and
the actual outer `prepare-init` → delayed independent approval → `init` path with exact
manifest bytes, drift/duplicate/existing-state/lost-completion refusals. A direct lower
Python client test does not cover that outer proposal boundary.

Remove individual checks only in disposable test copies: corresponding regressions
must fail, including omitted gates, source/session/console provenance, native-chain,
lock/history and completion checks. Positive cases assert exact inert actions after
all required checks, not merely a checker call. Synthetic clean-Git/clock/observer inputs
must be explicit; they do not qualify the actual dirty candidate or real DR assets.
The [attended contract](V126_STAGING_CUTOVER_CONTRACT.md#ht-qr-01-policy-b--attended-authority-and-same-lock-dispatch)
permits local validation only; actual enrollment, R0/G/Q and post-V126 qualification
remain operational prerequisites. Final Linux/end-to-end results belong to retained
run evidence; do not infer PASS from implementation, unit counts or CI alone.

### HT-OPS-04 Policy B local evidence and restore regressions

AP-01 only: no provider/staging/network tests, operational DR/V126 gate, secret
custody writes, schedule installation or fence activation. Focused checks:

```bash
python3 scripts/test-v126-dr-evidence.py
python3 scripts/test-v126-database-evidence.py --unit
git diff --check
```

The new pure suite tests complete synthetic evidence/ledger/R0/Q decisions and
negative cases: exact24h/uncertainty/rollback, failed-new/old-success, pending/unknown,
incomplete or replayed ledgers, source/tool/schema/runtime drift, unknown/duplicate/
missing fields, corrupt/missing/zero/truncated artifacts, credentials in locators,
wrong object version/read-back, forged receipts/age, unavailable custody/bytes,
unsafe archive/path/link/special-file substitution, bootstrap/catalog drift,
synthetic-vs-operational auth, R0≠Q, wrong-run/stage7 and all readiness thresholds.

For the owned local Docker integration, an existing local PostgreSQL17 image and
Unix-socket Docker context are prerequisites; no image pull/install is attempted:

```bash
python3 scripts/test-v126-dr-evidence.py --postgres-docker
```

It pins the local image ID, creates two labelled network-none/tmpfs containers with
no published ports or host mounts, and removes only those exact owned containers.
It uses shared whole-DB fixture/semantic queries from `test-v126-database-evidence.py`,
downloads exact fake object-version bytes, preserves roles/grantors/owners/ACL/
settings/sequences/Flyway/durable queues, rejects injected catalog drift and checks
synthetic SCRAM/read/denial. Fixture credentials are generated in memory and sent
through stdin, never stored in evidence or argv. It waits for the final PostgreSQL
process, not the transient image-initialization server. Missing Docker/image or
cleanup errors fail this explicitly selected test; no silent skip.

Default `test-v126-database-evidence.py` retains mandatory PG17/18 full coverage
in the existing cutover/compose CI harness. Its whole-DB test now uses the shared
strict bootstrap transform and seven semantic vectors. The pure Policy B suite
is added to that existing harness, without a new CI framework/job or reduced floor.
Local PG17 ARM64 and pure tests are not PG18, Linux/amd64 functional app restore,
real crypto/custody, live smoke or operational DR evidence. AP-01 needs no staging
deploy; any future live tooling application/gate remains separately approved.

### HT-OPS-25 / HT-OPS-31 AP-00 adapter security regressions

The [AP-00 foundation contract](DR_AP00_ADAPTER_FOUNDATION.md#dependencies-and-local-validation)
owns the optional pinned DR venv and test commands. Run
`python scripts/test-v126-dr-adapters.py` and `python scripts/test-v126-dr-workers.py`
inside that unchanged venv, then the existing pure DR suite without site-packages
(`python3 -S scripts/test-v126-dr-evidence.py`). The adapter suite preserves real SDK
serialization/signing, current-key conditional PUT/retention/VersionId/UNKNOWN,
exact-read retries, AEAD negatives/4096 nonces and provisioning checks. The worker
suite owns subprocess runtime admission, bounded closed IPC, parent SDK-free imports
and operations, runtime negatives, canary safety through actual urllib3 malformed
headers, write crash/timeout ambiguity, one-child counts, reaping/concurrency, parent
logging/reload independence and actual worker/IPC source-byte binding negatives.
Network connections are forbidden by synthetic fixtures; no provider calls occur.
HT-OPS-29 in-process logging ownership tests are superseded by this child boundary.
For this bounded change, reuse HT-OPS-25 PG17/database/diagnostic evidence after
checking unchanged AP-01/database/Docker/diagnostic sources and evidence hashes; no
automatic whole-DB or Docker rerun is required. Retain focused logs, lifecycle/count
matrices and exact pre/post/delta evidence outside the repository. Local
synthetic 64 MiB tests are not operational capacity proof: AP-03 real transfer requires
PASS of the [mandatory capacity gate](DR_AP00_ADAPTER_FOUNDATION.md#mandatory-pre-ap-03-capacity-compatibility-gate);
current compatibility is NOT_PROVEN (`AP03_CAPACITY_COMPATIBILITY_NOT_PROVEN`).
Local PG17 synthetic restore remains test evidence only. AP-02/AP-03/AP-06/AP-07,
provisioning, publication and operational DR remain separate gates; no V126 command
or existing workflow behavior changes.

### HT-OPS-41 AP-07 custody foundation

The [AP-07 contract](DR_AP07_CUSTODY_FOUNDATION.md) adds closed local declarations
and independently pinned retrieval-observation validation. Run offline stdlib checks:

```bash
python3 -S scripts/test-v126-dr-custody.py
python3 -S scripts/test-v126-dr-evidence.py
python3 -S scripts/test-v126-database-evidence.py --unit
git diff --check
```

Exercise missing assets/copies, every shared failure-domain dimension, replayed
versions, revoked/retained keys, historical exact-vs-regenerable material, bound
source/tools/config/images, closed/canonical parsing and accidental secret/digest
fields. Retrieval tests must reject self-declared proof, wrong pins, stale clocks,
wrong assets and non-independent environments; one surviving route is degraded
retrieval only. Fixed error output must not echo input canaries. No network, real
secret, provider, Docker/DB restore, staging or external mutation is needed.
Synthetic observations are not operational proof. Existing AP-01/R0/Q interfaces
and AP-00 crypto/S3 behavior are unchanged; AP-07 is included by the existing
`v126-*` tooling inventory, so later bindings must include its exact bytes.

### HT-12P executable V126 cutover quality gate

The local `HT-V126-ONE-VPS-SAFE-IMPLEMENT-01` changes additionally require accepted
V125 baseline/INIT/envelope/rollback regressions and ordinary/genesis mutual exclusion:

```bash
python3 -B -m unittest discover -s scripts -p test_staging_release.py
python3 -B scripts/test-v126-genesis-history.py --portable-safety
python3 -B scripts/test-v126-current-baseline.py
python3 -B scripts/test-v126-database-evidence.py --unit
python3 -B scripts/test-v126-isolated-inventory.py
python3 -B scripts/test-v126-policy-b-client.py
python3 -B scripts/test-v126-policy-b-transport.py
python3 -B scripts/test-v126-bindings.py
python3 -B scripts/test-v126-reconciliation.py
python3 -B scripts/test-v126-reconcile-poststate.py
python3 -B scripts/test-v126-ordinary-deploy.py
```

Use synthetic accepted registration/state and exact source/image/DB identities; reject
old-baseline substitution, arbitrary rollback, malformed/unapproved/uncertain state,
changed snapshot hashes, omitted/changed run baseline and missing applied handoff.
The review-fix regressions additionally join actual Compose/URI/backend target evidence
to the accepted database and reject network-ID drift before backup/preflight/startup.
V3 recovery ordinary transfer must refuse before append until canonical-tag provenance
is implemented. The existing isolated harness copies `staging_release.py`; its inventory
regression imports and runs consumers from that copied source, and a disposable fixture
without the module must fail. Portable execution covers OrdinaryExclusion; Linux also
runs the new Genesis cases, with the existing full Genesis gate retained.
Both enrolled R0/Q runtime identities must match the selected baseline; a historical
data runtime or mismatched restore runtime refuses before admission transport.
Ordinary V125 must retain its release/rollback behavior while schema126 flags cannot
open new-image V126 authority. The retained V126 ordinary consumer's positive result
means accepted-image recreation under its full transfer, not new-image selection.
Portable tests use real filesystem/flock/process contention; the Linux full-genesis
suite additionally checks exclusion before mkdir through ACK and late uncertainty.
Both updated executors must be exercised together. Missing Linux/Docker/PG capabilities
are an unexecuted integration gate, never a skipped operational PASS. Existing legacy,
Policy B/DR, runtime and recovery regressions below remain mandatory; no new admission
producer or real writer-exclusion evidence is supplied by these fixtures.

`scripts/test-v126-cutover.sh` is the executable fixture authority for the sequencer; the canonical
policy and state meanings remain in `docs/V126_STAGING_CUTOVER_CONTRACT.md`. Local and CI validation
must run:

```bash
bash -n scripts/v126-cutover.sh
bash -n scripts/test-v126-cutover.sh
bash scripts/test-v126-cutover.sh
bash scripts/check-staging-maintenance-config.sh --self-test
bash scripts/check-staging-image-identity.sh --self-test \
  scripts/deploy-staging.sh scripts/deploy-staging-controlmaster.sh
bash scripts/validate-staging-admission.sh --self-test docker-compose.yml
docker compose config --quiet
git diff --check
```

The fixture suite must fail closed unless all 20 markers exist exactly once and in canonical order;
the run manifest and predecessor receipts are intact; an intent precedes each state action; and the
correct Gate A/B/C token is bound to its immutable anchor receipt. Every state must have its exact
artifact-name inventory plus the real operation log. Tests must mutate/rechecksum substituted,
missing and additional artifact receipts and prove rejection through canonical operation-log hash
and `ARTIFACT`-line replay. Stale, duplicate, out-of-order and retry attempts must also be rejected.

The remote surface tests must reject a public helper invocation, a direct internal-dispatch bypass
and an envelope with the wrong script/run/stage/intent/predecessor/authorization or action tuple.
Lock fixtures must cover signal exit, live and dead owners, live/pending orphan children and one-winner
atomic concurrent recovery takeover. Baseline fixtures must swap each restricted database/identity
file, exact-release Compose/maintenance/admission source, complete `.env` and ordinary Caddyfile
independently and prove fail-closed content-hash binding without leaking secret canaries. Caddy and
maintenance fixtures must mutate the current bytes and immutable receipt-bound proofs, exercise the
only exact inverse-reconstructable partial transitions, and prove arbitrary drift is rejected. They
must also swap `.env`/identity bytes between outer validation and candidate derivation and reject a
Caddy source swap whose captured original no longer matches the baseline receipt. The
baseline fixture must also reject a running V125 container whose eight critical Config.Env values
do not match the sealed PRODUCT/OFF `.env`. The stage-17 exact-OFF/no-receipt chain must remain valid
through terminal post-V126 stop and its one-way,
post-stop-receipt-bound full-DR prerequisite escalation.

Runtime fixtures must prove backend-specific rendered Compose identity, create-only `--no-build`,
restart policy `no`, `RestartCount=0`, exactly one explicit start, one total/running exact-image
backend configured for long polling, and saved-archive tag/config-name/config-content identity before
the first remote action. They must prove that one mode-0400 unlinked descriptor supplies the exact
local parse/hash/upload bytes and one independent remote descriptor supplies the exact
parse/hash/`docker load` bytes despite post-capture pathname swaps. Unsafe, linked, device, wrong or
duplicate archive members must fail before image preparation, transfer or load; a remote checksum
mismatch must fail before Docker mutation. First/final-start fixtures must reject `.env` drift during
create and wrong stopped-container PRODUCT/poller/V126_SMOKE-or-OFF values before any start. Runtime
fixtures also require
state 12 and the state-13 public-window transition to reject a same-image running container with
stale critical Config.Env values. They also require zero global V125 and zero project old-image backend. Every
Compose/Docker inventory command failure must fail closed rather than appearing as an empty set;
competing default/override Compose filenames must never alter the explicitly bound
`docker-compose.yml` execution surface. Every
recovery must stop only the scoped backend and refuse if a matching outside-project container
remains. Gate B
must require exactly these 17 `PASS` assertions with no extra/missing key:

- `MATRIX_GUEST`, `MATRIX_OWNER`, `MATRIX_MIX`, `MATRIX_MIX_STAFF_CHAT`;
- `TENANT_RBAC_NEGATIVES`, `LINKED_STAFF_CHAT_DELIVERY`;
- `NULL_AUTHOR_UNREAD_CREATE_CLEAR_RESURRECT`, `WRONG_SURFACE_MARKERS_UNCHANGED`,
  `EXACT_SURFACE_ONLY_CLEAR`, `SUPPORT_CONVERSATIONS_SEPARATION`, `LABEL_COLLISION`;
- `LIVE_ONE_GUEST_REPLY`, `LIVE_ONE_PERSISTED_GUEST_MESSAGE`,
  `LIVE_EXACTLY_ONE_TELEGRAM_OUTBOX_DELIVERY`,
  `LIVE_OWNER_EXACT_THREAD_UNREAD_CREATED_AND_CLEARED`,
  `LIVE_NO_DUPLICATE_OR_RESURRECTED_MARKER`,
  `LIVE_NO_OTHER_THREAD_CLIENT_OR_NON_MIX_MUTATION`.

State 13 and 14 fixtures must retain the unauthenticated protected generic-`503` probe while public
health is live. Caddy tests must prove derive/validate/install/reload while the marker is absent,
then marker activation. Recovery tests must prove Flyway classification precedes any Caddy/backend
mutation, validated partial-activation completion, pre-V126 `.env` drift rejection both before and
during create, exact stopped-container PRODUCT/OFF/long-polling values before start, all four post-
V126 safe-stop classifications and no restore operation in the full-DR verifier. PRODUCT/OFF/
V126_SMOKE fixtures, broad no-build scanning, database-client target enumeration—including a URL
swap immediately before libpq-file derivation—placeholder/missing-input rejection, migration
identity equality, booking-preflight extraction from the immutable release Git object despite a
mutated working-tree copy, and release/object verification despite inherited Git directory,
worktree, index, object-store/config variables and replacement refs, and secret-canary exclusion
from output/run state are
fatal gates. These are static/fixture assertions only: they do not pass any execution-time V126 gate.

#### Recorded public-pilot staging acceptance

Historical read-only reconciliation on 2026-08-30 confirmed admission baseline
`be5d62a5e9058f89cd72be6c313c71fa46ccdbf2`, runtime `PRODUCT`, empty static lists, restricted
non-placeholder invite pepper, one backend/long poller, Flyway V125 with V126 absent, healthy
inactive queues and unchanged Caddy TLS 1.2 mitigation. Alias-only transactional evidence
corroborates the two reported external acceptance identities; later explicit audited membership
changes remain separate events and do not rewrite the acceptance ledger.

The later authorized HT-12M V125 deploy now runs exact candidate
`f577934691a1a7a79ba327c54e2055425142b7be` and image ID
`sha256:6a8aed7c85374efd89aa2db2e3dbcbed6d84f63087a757ad077856b78bce24a8`, with one backend/poller,
underlying `PRODUCT`, maintenance `OFF`, empty PRODUCT and maintenance lists, Flyway V125, V126
absent, healthy inactive queues and unchanged Caddy. Authenticated Guest, Venue and Platform
read-only checks plus foreign-venue and Platform-escalation denials passed. No fresh mutating Guest or
invite smoke was repeated; exact-head automated coverage remains authoritative for those mutations.

`LIVE_EXTERNAL_NEW_USER_INVITE_ACCEPTANCE = PASS`

This historical evidence closes HT-INC-01E. Do not create another coordinated client window merely
to repeat it. Runtime behavior changes still require the normal green-Actions/staging-smoke policy;
during the now-completed HT-12M main port, staging redeploy, Flyway/V126, production access and
Caddy restart/reload were prohibited. Those restrictions remain historical evidence; HT-12P and
any later authorized V126 execution follow the stricter boundaries in the current cutover contract.

### Booking test-only release hygiene

`BOOKING-TEST-SUBSCRIPTION-WORKER-ISOLATION-001 = INTEGRATED_ON_HT12C_BASE`. Before booking
assertions, `SubscriptionBillingJob` could race a strict `seedSubscription` fixture insert by
creating a TRIAL row. H2 then reported SQLState `23505`, duplicate `venue_subscriptions` primary
key. Every fixture-bearing `GuestBookingRoutesTest` and `VenueBookingRoutesTest` configuration now
sets `billing.subscription.intervalSeconds=0`. The same isolation contract remains the default for
`GuestOrderRoutesTest` configurations that use its strict fixture; its two inventoried
non-fixture configurations explicitly retain normal worker behavior. Non-fixture booking configs
are also unchanged. The fixture remains a strict `INSERT`, so an accidental background insert
still fails fast. Production billing defaults, runtime and schema are unchanged.

`BOOKING-TIMEZONE-ATTENDANCE-SINGLE-RESOLUTION-001 = INTEGRATED_ON_HT12C_BASE`. Guest attendance
staff-chat coverage deliberately omits a venue timezone and must also pass with the host timezone
set to UTC. The route resolves one operation zone with the deterministic booking product fallback,
then passes that exact `ZoneId` to both the staff-chat formatter and response DTO. The focused test
retains the one-row outbox, safe guest label, copy and Telegram-ID privacy assertions. Bot `/my`
and reminder attendance callbacks likewise reuse one resolved zone for the staff alert and refreshed
guest message.

`BOOKING-TIMEZONE-STAFF-NOTIFIER-PROPAGATION-001 = INTEGRATED_ON_HT12C_BASE`. Booking lifecycle
staff notifications require their caller's resolved operation `ZoneId`; `notifyBookingNow` cannot
re-read venue timezone independently. Guest Mini App create/update/cancel and Bot
create/update/cancellation paths reuse their one operation zone for persisted/local semantics,
labels and notifier delivery. The unrelated order live-card timezone resolver and the separate
transactional fact-only booking-message radar path keep their existing contracts.

`BOOKING-TIMEZONE-FALLBACK-CONSISTENCY-001 = INTEGRATED_ON_HT12C_BASE`. Attendance, Guest
create/update and Venue confirm/change now resolve one canonical booking zone per operation and
reuse it for booking-hours validation, local-time interpretation, service/display date and number,
hold/deadline presentation, reminder scheduling and response/notification labels. A valid persisted
venue timezone still wins; missing, blank or invalid settings use `Europe/Moscow` through
`defaultBookingDisplayZoneId()`, so the host timezone no longer changes those booking semantics.
UTC production-route regressions assert persisted instants, display dates/numbers, deadlines,
reminder due times and labels at UTC/Moscow calendar boundaries. The exact HT-12C base and its
successful main Actions include this implementation, but no V126 deploy/staging evidence is claimed.
The billing-race isolation above remains strictly test-only; production billing defaults and runtime
behavior are unchanged.

The bounded timezone findings are integrated on the exact HT-12C base and remain release
regressions:

- `BOOKING-TIMEZONE-TELEGRAM-CREATE-UPDATE-DOUBLE-RESOLUTION-001 = INTEGRATED_ON_HT12C_BASE`.
  Telegram Bot booking create/update resolves the authoritative venue zone exactly once before the
  first timezone-dependent range check, then reuses it for the local instant, persisted schedule,
  service date/number, deadline, reminder, response and staff-chat notification.
- `BOOKING-CI-TZ-UTC-GATE-001 = INTEGRATED_ON_HT12C_BASE`. The affected release-critical
  route/security and booking/RBAC GitHub Actions test steps declare and log `TZ=UTC`; unrelated
  jobs retain their existing timezone environment.
- `BOOKING-CI-STAFF-NOTIFIER-XML-FLOOR-001 = INTEGRATED_ON_HT12C_BASE`.
  `backend-release-critical-routes` parses the exact
  `TEST-com.hookah.platform.backend.telegram.StaffChatNotifierTest.xml` report at minimum `40` and
  fails on a missing/below-minimum/zero, skipped, failed or errored suite.
- `BOOKING-TIMEZONE-REREAD-RACE-EVIDENCE-001 = INTEGRATED_ON_HT12C_BASE`. A single Bot booking
  operation uses a resolver prepared to return Zone A and then Zone B, requires exactly one
  resolver call and proves every range/persistence/deadline/Telegram/staff-chat result remains in
  Zone A. Bot create preserves the lifecycle's `PENDING` state, so its authoritative reminder
  result is no `due_at`/status row and zero scheduling calls; the valid-zone Venue-confirm
  regression separately proves the actual pending reminder's due time and status.
- `BOOKING-TIMEZONE-VALID-PRECEDENCE-EVIDENCE-001 = INTEGRATED_ON_HT12C_BASE`. With host
  `TZ=UTC`, a valid persisted non-Moscow venue zone wins over the Moscow fallback for the persisted
  instant, display date/number, deadline, pending reminder, response label and notification label.
- `BOOKING-TIMEZONE-ATTENDANCE-CONTRACT-EVIDENCE-001 = INTEGRATED_ON_HT12C_BASE`. Production-route
  attendance regressions cover both a missing timezone/Moscow fallback and a valid non-Moscow
  timezone with one resolver call, matching response/staff-chat schedule and deadline semantics,
  and unchanged one-row outbox/dedupe behavior.

These statuses record inclusion in the exact green main base. They do not claim a V126 deploy,
staging smoke or production readiness.

### Booking conversation automated regression matrix

The matrix retains the previous bounded integrity slice as historical regression evidence and adds
the current UX/unread closure gates; both remain mandatory where selected in CI:

- PostgreSQL V124 / H2 V125 migration wrappers: minimum `47 / 42` tests, zero skipped/failures/
  errors. Each wrapper executes the production migration and proves: clean/no-duplicate preservation;
  duplicate merge with no reads; merge with complete timestamp-identical reads; fail-before-domain-
  mutation for partial read coverage, conflicting read timestamps, ownership mismatch, null booking,
  missing booking, conflicting status, unexpected physical/normalized/JSON reference families and
  malformed, missing, non-integer, oversized, mismatched, aliased, nested-only, payload-only or
  unknown booking-audit shapes. Unicode-escaped known keys in audit and the 15 non-audit durable
  payload pairs are matched after valid-JSON normalization; mixed plain/escaped top-level
  `ticketId` duplicates and nested/escaped `conversationThreadId`, nested `thread_id`, array
  `ticketIds` and numeric-string references must fail unchanged. Unrelated `conversationStatus`
  must not false-stop. The five PostgreSQL-only inventory cases additionally reject a composite
  expected-looking FK, a non-`id` target FK, an external same-name source, an additional external
  source and a privilege-hidden cross-owner source while comparing domain/catalog/index/Flyway
  history snapshots. `BookingAuditReferencePolicyTest` minimum `6` independently holds the H2
  duplicate-aware semantic cardinality/extraction/remap policy, PostgreSQL normalized-key predicate
  and read-only deployment-preflight text to the same semantic matrix. Production-
  shaped audit payloads prove canonical `entity_id` + `ticketId` remap, unrelated numeric collision
  preservation and multi-row cardinality/order/timestamp/other-field preservation. Message facts,
  exact read timestamps and survivor metadata are compared, not only row counts.
- `BookingThreadIntegrityMigrationConcurrencyPostgresTest`: minimum `2`, zero skipped/failures/
  errors. Writer-first proves an independent read-marker PID blocks the real Flyway V124 PID and
  that the migration re-evaluates the committed unsafe state before mutation. Migration-first proves
  the inverse wait edge, a safe merge, one authoritative survivor marker and a stale duplicate
  writer resolving to `NOT_FOUND` without an orphan.
- `SupportThreadReadRepositoryTest` minimum `21` and
  `SupportThreadReadConcurrencyPostgresTest` minimum `6` form the mandatory
  `BOOKING-READ-LOCK-ORDER-001` gate: booking marks must follow
  `bookings -> support_threads -> support_thread_reads`, non-booking marks
  `support_threads -> support_thread_reads`, and no child-to-parent lock inversion may appear.
  The same suites prove that `last_read_message_id`, not timestamp comparison, is unread authority:
  the accepted exact read locks the canonical parent rows, snapshots `MAX(support_messages.id)`,
  advances the cursor monotonically and reads the returned detail in the same transaction. Real
  PostgreSQL cases cover writer-started-earlier blocking evidence, equal `created_at` ordering,
  concurrent monotonic reads, another-thread isolation and own-message exclusion. The repository
  floor includes the exact NULL-author projection/open case and NULL-author support/unrelated/
  unauthorized exclusion case; the PostgreSQL floor includes the production NULL-author
  `VENUE_CHAT` exact-open case with another actor's raw marker unchanged.
- Additive cursor migration wrappers `SupportThreadReadCursorMigrationH2Test` and
  `SupportThreadReadCursorMigrationPostgresTest`: minimum `4` each, zero skipped/failures/errors.
  They execute actual H2 V127/PostgreSQL V126 heads and assert nullable `BIGINT`, no default or
  backfill, preserved `last_read_at` plus primary-key facts, and the exact `(thread_id, id)` index.
- Additive Mini App message-schema wrappers
  `BookingMessageIdempotencyMigrationH2Test` and
  `BookingMessageIdempotencyMigrationPostgresTest`: minimum `5` each, proving exact nullable
  `VARCHAR(64)` / no-default metadata, legacy/Telegram NULL compatibility, source/author checks,
  exact scoped unique-column order and PG partial-predicate/H2 equivalent-index parity at the actual
  migration heads, with no unexpected semantic schema objects.
- `BookingConversationConcurrencyPostgresTest`: minimum `1`, zero skipped/failures/errors, with two
  independent production repository calls visibly blocked on the canonical booking row and one
  resulting thread. Post-state must prove both callers returned the same authoritative id, exact
  booking/venue/guest/type/status, and zero messages and relevant audits.
- `BookingConversationRepositoryTest`: minimum `14`, covering repeat convergence, distinct booking
  identity, Telegram retry idempotency, both message sources, authoritative actor/metadata checks,
  locked rejection of concurrently closed threads, positive generic-writer type allowlisting,
  ordinary chat/ticket regression, rollback and one-time Guest Bot transactional notification
  callback execution across replay.
- `BookingConversationRoutesTest`: minimum `10`, covering two guests/two venues/multiple bookings,
  Guest and Venue generic booking replies through the authoritative writer, direct privacy denials,
  safe idempotency replay/mismatch `409`, required/strict Mini App key validation, cross-surface
  booking-label parity, actor/thread-scoped unread aggregation/read clearing and the exact ordinary
  Guest wrong-surface/raw-marker/no-facts contract, plus per-request maintenance rechecking of
  pre-existing Guest and Manager JWTs before conversation or unread-state work.
- `BookingDisplayLabelTest`: minimum `2`, loading the shared JSON case fixture and exercising the
  production Kotlin formatter for positive-number formatting, stable booking-id fallback, venue
  timezone conversion and deterministic product-default timezone fallback. The dedicated
  `booking-label-parity.spec.ts` minimum is `2`; it must load that same fixture through the
  production TypeScript formatter and pass every case in distinct browser timezones.
- `GuestBookingRoutesTest`: minimum `10`, retaining Guest booking list/create/update lifecycle and
  authoritative `displayLabel` coverage. CI also requires the exact missing-timezone and valid
  Honolulu attendance testcase names, so the two one-resolution route contracts cannot disappear
  behind the class floor.
- The same exact route/repository selectors must cover the read-only bounded reconciliation batch:
  more than 100 existing booking threads with the target beyond the former list cutoff, explicit
  `WITH_THREAD` and authoritative `NO_THREAD`, Guest and Venue scope, Staff and foreign denial,
  malformed/duplicate/oversized input rejection, complete one-result-per-request validation,
  repeated lookup, `Cache-Control: no-store` on exact/list/detail readers and zero
  thread/message/read/audit/outbox writes.
- `BookingMessageIdempotencyPostgresTest`: minimum `19`, covering Guest/Venue same-key replay,
  mismatch, different keys, atomic outbox rollback/recovery and lost-response replay. The contention
  case uses independent connections/PIDs and an observer that proves the waiting caller has an
  ungranted `pg_locks` row and exact caller A in `pg_blocking_pids` before release. Exact and
  canonical-equivalent booking envelopes replay; conflicting chat/method/payload envelopes fail
  closed and roll back. Assertions include one physical message/outbox/logical thread mutation and
  zero duplicate read markers/audits. New Guest Mini App/Bot coverage additionally requires one
  canonical-venue fact-only staff alert, no replay duplicate, safe missing/disabled configuration,
  policy-skipped staff groups, wrong-venue exclusion and full message/outbox rollback on strict
  enqueue failure. The legacy
  suspend enqueue remains key-only and is covered by `TelegramOutboxWorkerTest` minimum `18`.
- `BookingMessageStaffChatNotifierTest`: minimum `8`, executable without Docker and asserting exact
  canonical label/link payload, privacy-safe text, logical dedupe, caller-transaction rollback,
  disabled/unlinked/missing-URL/policy skip, stable product-timezone fallback and the combined
  maintenance-plus-PRODUCT venue staff-chat gate with zero outbox state on denial.
- `StaffChatNotifierTest`: exact XML minimum `40`, with zero skipped/failures/errors; the lifecycle
  notifier must consume its caller-owned `ZoneId` without reading venue settings.
- `SupportTicketRoutesTest` remains an exact support regression selector with minimum `15` and zero
  skipped/failures/errors; its exact confirmed Platform Guest wrong-surface/raw-marker/no-facts
  testcase is mandatory.
- Existing booking/RBAC regression remains exact: `GuestBookingRoutesTest` minimum `10`,
  `BookingReminderWorkerTest` minimum `3`, `VenueBookingRoutesTest` minimum `11` and
  `VenueRbacRoutesTest` minimum `36`. The valid Honolulu venue testcase name is mandatory evidence
  for persisted schedule/deadline, pending reminder and guest-notification precedence.
- `TelegramBotRouterTableTokenTest` remains an exact production-router regression gate (current
  minimum `560`) and verifies persisted inbound Telegram message ids plus stable outbox dedupe keys.
  Its exact single-operation Zone A then Zone B testcase name is mandatory.
- Production Mini App build and the full deterministic browser smoke are required. The current
  structured floor is `216`. CI must require exact passing results for
  `shared booking label fixture stays aligned with the production TypeScript helper`,
  `authoritative booking labels do not change with the browser timezone`,
  `guest booking message keeps its client message id for unchanged manual retry after a lost response`,
  `guest booking message skips the staff alert when staff chat is not configured`,
  `guest conversation deep link rejects support ticket without clearing unread marker`,
  `guest support deep links reject booking and venue chats without clearing unread markers`,
  `guest exact surface deep links clear only the opened thread unread marker` and
  `guest ignores a late detail response from the previous surface`. The matrix
  also includes exact thread reuse/isolation,
  wrong-thread-type deep-link read guards,
  double-click convergence,
  commit-then-lost-response reload/reconciliation on both Venue dedicated and Guest generic
  surfaces, edit rotation, context invalidation, opening a resolved target instead of another
  active conversation, and a target existing beyond a mocked inventory of more than 100 threads.
  The >100-thread case must show the target messages, hide the first-thread action and issue no
  blind POST. A partial batch failure stays `ERROR/UNKNOWN`; refresh performs reads only and does not
  rotate/replay `clientMessageId`. CI writes the Playwright JSON report and cross-checks its suite outcomes
  against `stats`; at least `216` tests must execute with zero
  unexpected, flaky, skipped, runner-error, missing-result, non-passing-expectation or failed-attempt
  entries. A missing, malformed or structurally inconsistent report fails the job.

`BOOKING-CI-PLAYWRIGHT-FLAKE-001` remains `OPEN`: an earlier structured run executed `197/198`
after one unrelated favorite-test failure. This pass first executed `205/206` after one unrelated
catalog-debounce timing failure; its focused rerun and the second full structured `206/206` run
passed. The discoverability slice first executed `207/208` after the same unrelated catalog
virtual-clock debounce flake; its isolated repeat and the second full structured `208/208` run
passed. The subsequent wrong-thread-type read-guard run then passed a structured `209/209` with zero
unexpected, flaky or skipped results. The cursor/label/notifier slice then passed the raised
structured floor at `212/212`, again with zero unexpected, flaky or skipped results. Green reruns do
not erase these flake signals. The current Guest surface/deep-link/stale-response closure then
passed the raised full structured floor at `216/216` with zero unexpected, flaky or skipped results.
Revisit the finding in the next Mini App CI-hardening pass or after a repeated same failure in
GitHub Actions.

PR #198 bounded diagnosis (2026-09-16): CI runs `35056988168` / job `104669132051` and
`34938754893` / job `104282354047` failed the same catalog debounce assertion: after advancing
`299ms`, expected one catalog request but received two. This is `FLAKY_OR_TIMING_RACE`:
`page.clock.install()` keeps time running, so elapsed real time can cross the `300ms` deadline.
Tests asserting an exact debounce boundary must pause the virtual clock before the app schedules
timers, then advance it explicitly. The catalog test now pauses before navigation and retains the
`299ms` negative assertion, `+1ms` request assertion and all query/filter/reset/navigation coverage.
No timeout/retry increase, sleep, skipped assertion, product or workflow change is involved.
Under CI Node `20.20.2` / npm `10.8.2`, Playwright `1.60.0` / Chromium `148.0.7778.96`, UTC and
port `5174`, the unchanged test reproduced `1` identical failure in `20` local attempts. The fix
passed focused `1/1`, repeated `20/20`, full structured `216/216` and the unchanged CI JSON
assertion (zero failures/flaky/skips/runner errors/failed attempts), plus the production build.
The separate favorite-test signal remains open. At this dated diagnosis, macOS local verification
did not prove a fresh Ubuntu CI result or close the PR/release-SHA and authorized staging gates.
Subsequently CI #504, CI #505 and post-merge CI #506 passed and PR #198 merged at
`465ce33c4a9e244ad5f9771beadf35cfa7b8d9d4`; the staging gate remains open. Evidence is recorded
in the PR #198 checkpoint in `PROJECT_STATUS.md`.

CI must assert the exact JUnit XML files and zero skipped/failures/errors. A selector that discovers
fewer tests must fail the job. PostgreSQL/Testcontainers checks may not be treated as optional or
green through skips.

### Booking conversation labels, inbox and unread quality gate

The bounded discoverability slice adds these regression requirements without reopening the
V124/V125 migration, thread-uniqueness or broad outbox design verdicts:

- two bookings for the same Guest, venue and service day at different times keep different booking
  ids, authoritative display numbers and threads; Guest booking, Venue booking and conversation
  list/detail DTOs return the same stable venue-local label before and after reload, sorting and
  filtering;
- missing display number falls back to stable `booking_id`, never DOM/list position or a generic
  `Бронь 1`;
- Venue conversation lists contain only the requested `BOOKING_THREAD` plus `VENUE_CHAT`, order
  unread first then `last_message_at DESC` then `thread_id DESC`, and expose bounded preview/time,
  type and actor-scoped unread count;
- `GET /api/venue/{venueId}/support/unread-count` is Owner/Manager own-venue scoped and counts only
  unread `BOOKING_THREAD` plus `VENUE_CHAT` messages. `SUPPORT_TICKET`, foreign venues and Staff are
  excluded before message facts;
- exact detail read clears only the exact actor/thread marker, another thread and another actor are
  unchanged, and repeat reads remain idempotent. A wrong-queue exact deep link is type-clamped and
  rejected before read-marker mutation;
- `support_thread_reads.last_read_message_id` is the sole unread authority. `last_read_at` is
  wall-clock metadata only and may not appear in an unread predicate. Existing marker rows remain
  nullable with no backfill; therefore a NULL cursor leaves every foreign-authored message unread.
  User-visible rows with `author_user_id = NULL` are system messages and foreign to every actor;
  they count on the exact thread/card and in the aggregate Venue conversation badge for
  `BOOKING_THREAD` / `VENUE_CHAT`, then clear through the same authoritative open. Internal-only rows
  must be excluded by visibility, never by weakening the unread predicate.
  Accepted open snapshots `MAX(message.id)` under the canonical parent locks, advances only
  monotonically and returns marker plus detail/messages from the same transaction. Unread is exactly
  `author_user_id IS DISTINCT FROM actor_user_id` plus `message.id > cursor` (or a NULL cursor);
  own messages never count;
- Guest route regressions must prove the fixed server-owned surface contract:
  `CONVERSATIONS = {BOOKING_THREAD, VENUE_CHAT}` and `SUPPORT = {SUPPORT_TICKET}`. For both ordinary
  authenticated Guest and confirmed Platform Owner Guest-context calls, each wrong-surface case
  returns the current privacy-safe rejection, discloses zero message body/detail facts and leaves
  raw `support_thread_reads(thread_id, user_id, last_read_message_id, last_read_at)` unchanged.
  Correct-surface cases update only the exact marker. The repository transaction must validate the
  locked type before `MAX(message.id)`, marker/audit/outbox mutation or detail read; a client cannot
  supply an arbitrary type set.
- one newly committed Guest booking message creates at most one canonical-venue staff-chat alert
  outbox row when Telegram, staff-chat binding and exact Mini App URL are available. Replay creates
  no second logical alert; missing/disabled configuration creates none; wrong-venue context cannot
  choose a recipient; transaction failure rolls back message plus outbox rows. Alert payload and
  logs contain no raw booking-chat text;
- notification validation is explicitly tiered: backend integration owns outbox cardinality,
  transaction rollback, retry/replay and unlink serialization; Playwright owns visible badges,
  exact deep-link/callback navigation and safe mock alert counters; only a bounded staging smoke can
  prove real Telegram delivery to a linked staff chat;
- deterministic Mini App smoke identifies cards/threads by stable data attributes, never
  `.first()` / `.nth()`, and covers two distinct booking labels and exact threads, nav/card unread,
  exact-read clearing, booking-only Support emptiness, venue/account switch isolation, reload and
  exact callback/deep-link navigation;
- focused backend selectors, exact JUnit XML, Mini App production build, full structured Playwright
  smoke, Kotlin compile/lint, workflow YAML parse, `git diff --check` and `git status --short` are
  mandatory before recording local validation. Runtime/staff-chat behavior still requires green
  Actions, staging redeploy and a fresh real Telegram/Mini App smoke; local success is not staging
  evidence.

#### PostgreSQL V126 QA and live-smoke boundary

This section defines QA assertions, not a second rollout procedure. The former controlled
mixed-version order in this document is historical and superseded; do not execute it. The single
current state machine, backup/rehearsal contract, release-identity process, drain/maintenance
transitions and recovery boundaries are in `docs/V126_STAGING_CUTOVER_CONTRACT.md`; the only command
authority is `scripts/v126-cutover.sh`, with fixture authority in `scripts/test-v126-cutover.sh`.
This implementation task does not mark any execution-time gate passed.

PostgreSQL V126 is additive. It adds nullable `BIGINT support_thread_reads.last_read_message_id`
with no default, no backfill and no destructive rewrite;
`last_read_at` and primary key `(thread_id, user_id)` remain intact. The old binary is
schema-compatible but updates only `last_read_at`. The new binary treats a NULL cursor as every
foreign-authored message unread, including a user-visible system message with
`author_user_id = NULL`. No message or marker data is lost, but badges can repeat or be inaccurate
during mixed-version operation. H2 V127 is the additive dialect-parity/test migration: it adds the
same nullable `BIGINT last_read_message_id` with no default, no backfill and no destructive rewrite,
preserves `last_read_at` and primary key `(thread_id, user_id)`, and applies only in H2/local/test
environments. Staging PostgreSQL applies PostgreSQL V126, never H2 V127.

The exact HT-12P required main SHA `ecb09601975678a41d89e5c824cc7812c7876481`, tree
`8c97996e317f0182b4871d2a2537a732d4830f64`, ordered parents
`9f51ebbd2dae0702b4b2f6333c1b42fc94cd1fc1` then
`d9c656b1c5feb757b79558209f130c08cba81cf5`, and successful main Actions run `33536142005`
(`11/11`) are the implementation baseline. They are not the final V126 release identity. Explicit
HT-12P main-integration authorization, the resulting exact main SHA/tree/ordered parents and a new
successful main Actions run must precede final release selection; the exact identity proof is
defined in the canonical contract and no build is permitted inside the cutover.

V126 is an explicit exception to generic canary or rolling mixed-version deployment. No V125 and
V126 backends may run together. The generic public `503` drain, stopped V125 backend, zero-session
and zero-writer gates, verified backup/rehearsal and final preflight must precede the single V126
startup under underlying `PRODUCT` plus temporary `V126_SMOKE`. Once V126 is committed, no V125
backend may start over that database. Keep public traffic drained and use a reviewed forward fix;
only a separately authorized full consistent V125 restore may select the exact V125 runtime again,
and that outcome is recovered disaster recovery rather than a successful V126 deployment.

Partial restore, `flyway repair`, migration-history edits, manual cursor changes and ad-hoc SQL
domain-data repair remain prohibited. The sequencer owns the exact backup/rehearsal,
session-classification, maintenance deactivation and Caddy commands; the contract owns their policy
and stop semantics. This QA document owns only the assertions below.

With the reviewed Caddy candidate active, its drain marker removed by the authorized smoke-window
state, `V126_SMOKE` active, exactly one new backend and old-image running count zero, the bounded
staging smoke must prove before the second drain and controlled OFF transition:

- a user-visible NULL-author system message in a real `VENUE_CHAT` produces an unread badge;
- exact open clears the badge, and a new system message after open becomes unread again;
- wrong-surface deep links leave raw read markers unchanged;
- the correct surface clears only the exact marker;
- Guest, Venue and account/venue isolation hold;
- a real staff-chat Telegram notification reaches the canonical linked chat;
- Support and Conversations remain separate and do not mix.

HT-11's pre-V126 V125 dry run is closed as
`HT11_CLOSED_PASS_WITH_EXPLICIT_LIVE_LIMITATION`. Its completed live direction proved one exact
Owner reply, the corresponding Guest unread creation and exact Guest-open clearing, without
duplicate markers or cross-scope mutation. Collision A/B remain retained as
`HISTORICAL_V125_COLLISION_EVIDENCE`. The reverse live direction remains exactly:

`LIVE_V125_GUEST_REPLY_TO_OWNER_UNREAD_CLEAR = NOT_EXECUTED_OPERATIONALLY_BLOCKED`

Recorded `VenueBookingRoutesTest` and Mini App `guest-smoke.spec.ts` coverage is
`AUTOMATED_REGRESSION = PASS`, but automated evidence does not turn the unexecuted real-client V125
assertion into a live PASS or waiver.

The post-V126 smoke therefore includes the mandatory non-substitutable gate
`HT14_MANDATORY_LIVE_GATE_GUEST_REPLY_OWNER_UNREAD_CLEAR`. It must prove:

- one exact Guest reply creates exactly one persisted Guest message;
- exactly one expected Telegram/outbox delivery occurs;
- Owner unread is created only for the exact booking thread;
- one exact Owner open clears only that unread;
- no duplicate marker row or unread resurrection occurs;
- no other-thread, CLIENT or non-MIX state changes.

HT-14 may not conclude PASS while this gate is pending, waived or supported only by automated
evidence. Automated evidence does not replace this live assertion.

The exact label-collision acceptance scenario is mandatory:

1. Create or select two test bookings for the same venue with the same display number (the
   authoritative `display_number`), but different service dates (`display_date`).
2. Confirm that the two records really have the same number, for example №1 and №1.
3. Confirm that their user-visible labels differ because of venue-local date/time:
   `Бронь №1 · <дата A>, <время A>` and `Бронь №1 · <дата B>, <время B>`.
4. Verify both labels in Guest booking list/detail, Venue booking list/detail, conversation
   list/detail, and the staff-chat notification if one is created in this smoke.
5. Confirm that no surface shortens both records to identical `Бронь 1` or `Бронь №1` labels.
6. Confirm that each label and its associated open action resolves to the exact corresponding
   booking/thread.

Two bookings with different display numbers do not reproduce the original collision and cannot
substitute for this scenario. If staging fixtures cannot naturally produce the same display number
on different service dates, record that capability as a smoke setup prerequisite; do not weaken the
smoke to different numbers.

The associated findings `BOOKING-UNREAD-NULL-AUTHOR-001`,
`BOOKING-UNREAD-GUEST-TYPE-GUARD-001` and `BOOKING-UNREAD-MIXED-VERSION-ROLLOUT-001` are incorporated
through the HT-12C ancestor into the exact HT-12P baseline and retained as regression requirements.
Their remaining proof is the execution-time V126 schema/runtime and live-smoke gates; this
implementation task does not claim those gates or staging release complete.

Before the previous integrity V124/V125 migration, run the exact read-only PostgreSQL preflight from
`docs/DEPLOYMENT_RUNBOOK.md`. Stop under `STOP_FOR_BOOKING_THREAD_DEDUPLICATION_DECISION` if any
unsafe section returns a row: null or missing booking, canonical venue/guest mismatch, conflicting
duplicate status, partial read coverage, conflicting read timestamps, malformed/mismatched/unknown
audit shapes, missing lock privilege, or an unknown physical/normalized/JSON reference family.
Duplicate-group, survivor-order and expected message/read/audit remap rows are
informational evidence and must be reviewed against the release inventory. Do not merge/delete
production rows under an inferred status or read-state policy.

Current practice:
- CI is split into smaller backend jobs, Mini App build/e2e, compose and Docker image checks.
- Local broad Gradle wildcards can hit heap/runtime limits; prefer focused selectors first.
- Manual real Telegram/staff-chat smoke remains required for bot/staff-chat behavior changes.
- Shared initial menu bootstrap has green focused backend, deterministic PostgreSQL, production
  Mini App build and full Playwright evidence. User-confirmed green Actions, staging deploy and
  consolidated Mini App-first/Telegram-first smoke close the bounded release.
- Guest Favorites Phase 1 is `DONE / MVP / STAGING-SMOKE-PASSED`: focused backend favorites tests, `compileKotlin`, `ktlintCheck`, Mini App build and full e2e smoke `62/62` passed locally; GitHub Actions were green and manual staging smoke covered Mini App, Telegram parity, isolation and availability restoration.
- Repeat as Template Phase 1 is `MVP IMPLEMENTED / LOCAL VALIDATION PASSED / DEFERRED MANUAL SMOKE`. Its environment-dependent production-readiness scenarios remain `BLOCKED_BY_ENVIRONMENT` in [`REPEAT-MANUAL-001`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#repeat-manual-001); this does not mark them passed or block independent bounded development.
- Simple Venue Promotions Phase 1 is `DONE / MVP / STAGING-SMOKE-PASSED`: GitHub Actions
  were green and manual staging smoke covered Owner/Manager/Staff RBAC, current-period Guest
  visibility, unavailable-venue filtering, informational-only totals and Telegram/Mini App state.
- Executable Promotions Phase 2 is
  `EXECUTABLE PROMOTIONS PHASE 2 / HAPPY HOURS PERCENT SLICE / DONE / STAGING-SMOKE-PASSED`.
- Gift parity is
  `GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT`.
  GitHub Actions and staging cross-surface smoke remain required.
- Promotion creation audit is
  **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**.
  Focused H2 repository/routes, Telegram router and real PostgreSQL transaction coverage remain
  regression gates; the bounded cross-surface audit/privacy/rollback staging smoke is recorded passed.
- Promotion effective state clarity is
  **PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP / STAGING-SMOKE-PASSED**.
  It changes presentation only: lifecycle status remains authoritative and no automatic lifecycle
  mutation, worker or audit was added.
- Promotion lifecycle status audit is
  **DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**.
  This closes only promotion status/archive lifecycle audit; broader dangerous-action coverage
  remains partial.
- Staff role/removal audit is
  **DANGEROUS ACTION AUDIT SLICE / STAFF ROLE AND REMOVAL AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**.
  Local H2/PostgreSQL, repository, route, Telegram, privacy, rollback and deterministic concurrency
  gates are recorded green, and the bounded staging role/parity/privacy smoke is recorded passed.
- Venue Mini App Guest Preview Phase 2.1 is **VENUE MINI APP GUEST PREVIEW / PUBLISHED + PRIVATE DRAFT READ-ONLY / DONE / MVP / STAGING-SMOKE-PASSED**. Focused preview/Guest/RBAC/promotion backend tests, compile/lint, Mini App build and deterministic browser smoke `95/95` are green; GitHub Actions were green, staging deploy completed and manual staging smoke passed for the unified contract.
- Menu shift check is **MENU SHIFT CHECK PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**.
  OWNER/MANAGER use an own-venue local draft and one atomic availability batch; Staff individual
  stop-list policy is unchanged. GitHub Actions were green, staging deploy completed and the
  functional/UX manual smoke passed.
- Menu item hard-delete audit is **DANGEROUS ACTION AUDIT SLICE / MENU ITEM HARD DELETE AUDIT /
  DONE / MVP / STAGING-SMOKE-PASSED**. Green Actions for release HEAD `822233c`, staging deploy and
  the bounded Mini App/Telegram blocked/allowed smoke are recorded complete; broader Menu and
  Dangerous Action Audit coverage remains partial.
- Catalog search/filter is
  **CATALOG SEARCH AND FILTER PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**. Focused
  `GuestVenueRoutesTest`, backend compile/lint, Mini App build, focused catalog/favorite browser
  checks and full deterministic browser smoke `104/104` passed locally; GitHub Actions were green,
  staging deploy completed and manual staging smoke passed on the current limited venue dataset.
  Extended multi-venue coverage remains **NON-BLOCKING DEFERRED MANUAL SMOKE /
  CATALOG-SEARCH-MANUAL-001** and does not downgrade the completed MVP.
- Staff identity linking is
  **STAFF IDENTITY LINKING UX + DUPLICATE PREVENTION / DONE / MVP / STAGING-SMOKE-PASSED**.
- Staff Schedule is
  **STAFF SCHEDULE PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**.
  Staff Operations Slice A is
  **MANAGER PARITY + SHIFT TIME DEFAULTS / DONE / MVP / STAGING-SMOKE-PASSED**. Canceled Shift
  Restore + Bulk Assignment is **DONE / MVP / STAGING-SMOKE-PASSED**. The Phase 1 schedule schema
  remains **NO_MIGRATION_EXPECTED**; Identity Linking used the existing transaction-bound member
  lock; invite revoke uses PostgreSQL V120/H2 V121. Green Actions, deploy and manual staging smoke
  are complete.
- Staff Operations Slice B is
  `STAFF OPERATIONS SLICE B / OPTIONAL TEAM AND SCHEDULE MODULE / GUEST MANUAL OR SCHEDULE SOURCE / DONE / MVP / STAGING-SMOKE-PASSED`. Green GitHub Actions, staging deploy,
  PostgreSQL V121 application and the bounded manual smoke are complete.

Target QA model:
- Every task ends with changed files, behavior summary, tests run, validation result, manual smoke checklist, `git status --short`, whether `scripts/dev/` was touched and whether staging deploy is needed.
- GitHub Actions must be green before release/merge.
- Staging smoke is required for runtime behavior changes that affect guests, venue operations, Telegram/staff-chat, billing/security, migrations or deployment.

## Venue accounting MVP local gate — HT-VENUE-SHIFT-SALES-MVP-01

Manual sale category/percent gate (`HT-ACCOUNTING-MANUAL-SALE-UX-PERCENT-01`):
`AccountingRepositoryH2Test` / `AccountingRepositoryPostgresTest` must execute the six named
percent/menu-price/legacy-fingerprint/text-fallback cases without skips. They cover whole-line
HALF_UP, 0–100 with two decimals, comma, large quantities, no gift/promotion stacking, reason,
paid/closed guards, atomic audit rollback, legitimate identical purchases and exact old replay.
`AccountingPercentChannelsPostgresTest` runs real webhook Bot cart and text fallback handlers
with an in-memory Telegram transport, real Mini App add-batch HTTP, PostgreSQL, operational
writers, accounting EDIT/PAY/manual CREATE and authenticated accounting/product/finance APIs.
It checks read-only database fingerprints, no duplicate projections, frozen discount totals and
old guest-bill prices. Mixed text/structured sources retain known amounts and PARTIAL open-finance
coverage while blocking settlement; legacy saved projections cannot hide the warning. It never
sends Telegram messages to the provider.
`accounting-percent.spec.ts` exercises click/type/submit for 150 menu items, duplicate names,
category/search, inline errors/focus, exact preview, explicit mode/price changes, 400/409 and
uncertain 408/5xx/lost-response replay, double submission, account switch/revoke and 360/390/1440
light/dark. Its checked-in HTTP capture is asserted against the channel/PG test; optional
`ACCOUNTING_PERCENT_LIVE_DIR` bridges the same running PostgreSQL/Ktor instance to the real
frontend adapters and DOM. All 20 browser cases and backend cases are mandatory CI inventory
entries; parser negatives reject missing/skipped/replaced results. Real Telegram/iPhone and
staging/device acceptance remain separate manual gates.

Auto-opening local gate (`HT-ACCOUNTING-AUTO-SHIFT-OPEN-01`): `AccountingAutoOpenH2Test` and
`AccountingAutoOpenPostgresTest` exercise first manual/digital/CHAT operations, actual initiator
audit, role/tenant denials, invalid-input and post-write rollback, exact retry, multi-day/midnight
period persistence, 40+60 settlement and a new period after closure. PostgreSQL tests use separate
backend PIDs, controlled JDBC barriers and pg_blocking_pids for simultaneous first orders,
manual-vs-digital opening and both closure/order serializations. Skipped PG cases are not PASS.
The real HTTP capture now starts with CREATE without OPEN; its existing money/default fields
must remain identical. Relevant mobile tests cover all three roles, read/draft without opening,
first-sale lost-response retry, old-period warning and sale entry after closure. Preserve existing
extension/snapshot, Guest checkout, Bot confirmation, order, RBAC and financial regressions.
No new migration or changed historical SQL is needed. Local tests do not prove live Telegram UX.

P1/P2 auto-opening fixes (`HT-ACCOUNTING-AUTO-SHIFT-OPEN-FIX-01`):
`AccountingCheckoutConcurrencyPostgresTest` must execute without skips. Real Mini App guest
authorization plus the connection checkout writer and standalone Bot catalog/CHAT writer append
to the same ACTIVE order in both start orders. JDBC barriers and `pg_blocking_pids` must prove
actual waiting on different backend PIDs; both writes, exact retries and single shift/audit
postconditions must pass. Cover failed first writers, revoked guest scope, post-idempotency
rollback and progress at another venue while one venue is held. Retain the seven extension/
completion/financial snapshot races. Accounting Playwright must preserve all first-sale draft
lines through guest opening, reload, same-session app reentry, Telegram Back and venue/account
switches; compare competing draft ages, remove the unbound key safely, preserve it on storage
failure and replay an uncertain submission with the original payload/idempotency key.

Completion gate (`HT-ACCOUNTING-AUTO-OPEN-COMPLETE-01`): also exercise first Mini App/Bot
catalog and CHAT checkouts with no pre-existing order, and manual-sale/Bot opening in both start
orders. Observe distinct PostgreSQL backend PIDs and actual venue-lock waiting, then assert one
OPEN shift, correct order/sale/batch/command/audit rows, financial totals and exact replays.
Accounting browser checks must refuse to send if the pending replay payload cannot be stored,
retain it after HTTP 408 and reload, and preserve every draft line after a definite 409 followed
by a guest-opened shift. Keep the PR #252 persisted CHAT v1 fingerprint unchanged; replay a
pre-auto-open CHAT order through both writer overloads without creating a shift, batch or audit.
These local-base checks do not establish full compatibility with PR #252:
after safe integration retain its durable quick-order dialog/token/context guards and execute
`TelegramQuickOrderConcurrencyPostgresTest`, `SeatingCheckoutConcurrencyPostgresTest` and the
current seating/migration suite against PostgreSQL V132 / H2 V133. No local old-base PASS
substitutes for integrated MOVE/RELEASE/order-close/callback evidence.

Text reconciliation P1 gate (`HT-ACCOUNTING-CHAT-ORDER-RECONCILIATION-P1-01`): reproduce the
closed text CHAT blocker through the real webhook handler and PostgreSQL, then reconcile the same
`order:<id>` with a confirmed amount/source/reason. Require one sale, zero manual rows, unchanged
order/batch/session/outbox fingerprints, no implicit PAY, retained issue history and atomic audit.
Run `AccountingChatReconciliationH2Test`, `AccountingChatReconciliationPostgresTest` and
`AccountingChatReconciliationPostgresHttpTest` in the mandatory PR/main selectors. Cover unknown/
zero/invalid amount, wrong currency, corrupt snapshot, active/foreign order, Staff denial, distinct
writer CAS with actual PostgreSQL blocking, replay across Ktor restart, changed payload refusal,
audit rollback, read-only GETs, hash/ack CLOSE and frozen financial incompleteness. Keep legacy
percentage/amount/replay and Bot regressions. `accounting-chat-reconciliation.spec.ts` must use the
production adapter and real click/type/submit at 360/390/1440 light/dark, local focus/errors,
400/409/500/408/lost response, unchanged pending operation through restart, account/venue/revoke,
explicit stale-version review and successful close with no invented receipt or product units.
The live PostgreSQL→Ktor→adapter→DOM variant aborts a committed response, restarts Ktor and retries
the exact stored command. Native full backend/Chromium results and fail-closed CI inventories are
required after stabilization. Local tests do not establish Telegram/device/staging acceptance.

First-draft cleanup gate (`HT-ACCOUNTING-FIRST-DRAFT-P2-FIX-01`): fill real Chromium sessionStorage
to QuotaExceededError, let a guest-opened shift fail to adopt the first draft, then free space and
save. Require one command/sale, removal of the actual source copy, an empty next editor and a new
request ID only for a genuinely new sale. Check normal adoption, API refusal/pre-commit failure,
408/lost-response replay through reload, double submit and late success with newer/foreign data.
`accounting-first-draft-commands.json` binds the browser's complete commands (only UUIDs normalized)
to `AccountingFirstDraftHttpPostgresTest`: real HTTP/PostgreSQL sale and CREATE audit counts,
rollback, exact replay, the next independent sale and byte-identical closed reports/debt/history.
Run all accounting browser tests, the full Chromium suite, accounting backend/HTTP tests and the
production Mini App build; a mock-only financial count is insufficient evidence.

Main integration gate (`HT-ACCOUNTING-AUTO-OPEN-MAIN-INTEGRATION-01`): run the complete backend
and Chromium suites on the merged tree, with zero skips/retries. Extend the current main Bot and
Seating assertions with exact shift/event/audit counts, not just absence of exceptions. Successful
first checkout creates one AUTO_OPEN using the real guest; rejected, canceled and rolled-back
requests create none. Retain durable request confirm/edit/cancel, terminal rejection, lost commit
response, frozen table/session/tab and replay tests. PostgreSQL barriers must also cross first
manual sale with SEAT/RELEASE and legacy order close in both orders, and checkout with ordinary
session end. Verify single sale/shift, actual blocking PIDs, unpaid totals and byte-identical closed
financial snapshots. All V132 PostgreSQL / V133 H2 migrations remain unchanged from main.
The required route/security CI job selects all eleven concrete Accounting suites explicitly and
requires their JUnit XML, minimum case counts and zero skipped/failed/error cases; the extended
Seating checkout concurrency suite requires all five cases.

P1 regression gate (`HT-VENUE-SHIFT-SALES-P1-FIX-01`): `AccountingHttpContractTest` exercises the
real Ktor module and compares serialized GET/POST responses with
`miniapp/e2e/fixtures/accounting-http.json`. Only generated IDs, times and report hashes are
normalized; money, `0`, `true`/`false`, empty arrays and nullable fields must survive unchanged.
The mobile accounting spec consumes that capture to display 100 RUB and record 40 + 60 RUB.
Accounting responses explicitly encode defaults; unrelated API serialization remains unchanged.
`AccountingExtensionConcurrencyPostgresTest` uses independent PostgreSQL connections, controlled
transaction barriers and `pg_blocking_pids` to prove real lock contention: extension/operational
completion, accounting close, payment snapshot, duplicate approval and rollback. It compares the
canonical bill, current/frozen report, receipts, debt and decision/audit records. Include existing
`ShiftExtensionRoutesTest` in regressions; sequential tests cannot replace this concurrency gate.

New accounting H2 and PostgreSQL contract tests cover separate accounting shifts, unique open
periods, DB tenant binding, existing order adoption/new-order linkage, immutable menu snapshots,
manual/free/gift/discount sales, integer limits, partial/mixed receipts, duplicate commands,
payment correction, cancellation, unpaid/disputed close confirmation, stale preview/version,
midnight/timezone, STAFF/MANAGER/OWNER/foreign denial and audit rollback. A PostgreSQL lock-barrier
case commits membership removal while payment waits and verifies fresh denial with zero receipt.
API tests verify JWT actor authority, current/history role boundaries and generic foreign denial.

Run `*Accounting*`, existing `*GuestOrder*`, `*VenueOrder*`, `*VenueRbac*`, Stats and bill/promotion
regressions, plus current migration tests and Kotlin compile/ktlint. New SQL is PostgreSQL V131 /
H2 V132; existing migration source/checksum/history assertions remain mandatory and accept only the
explicit new tail. Docker 29 local Testcontainers uses process-local `JAVA_TOOL_OPTIONS=-Dapi.version=1.44`;
a skipped PostgreSQL test is not a pass.

`venue-accounting.spec.ts` covers a 390×844 viewport, manual/menu/gift validation, integer amounts,
Telegram Back, reload, venue-scoped drafts, exact lost-response retry, mixed receipts, preview-hash
closure, digital-order prerequisites, stale editors and access denial. Run TypeScript/Vite build
and the current full Playwright suite, retaining Orders/Stats/Bill and role navigation regressions.

Staging smoke remains required after a separately authorized release: two venue identities and
STAFF/MANAGER, active digital order admission, manual sale without guest/outbox effects, partial/
mixed receipt, correction/gift/reason, overnight final report, late access revocation and closed
immutability in real Telegram WebView. Local synthetic fixtures are not live payment evidence.

Local evidence (2026-11-07, uncommitted candidate on `1453a665679643f3ddc3ceb9bc0656d354f420ca`):
342 backend tests passed with zero skips, including real PostgreSQL and H2; four additional Bot
Stats tests passed. Compile/ktlint and TypeScript/Vite build passed. The full 653-case Playwright
run passed 650 cases; three owner-home expectations needed the new accounting action. Their
focused rerun passed all three with viewport/overflow assertions retained; runtime UI bytes were
unchanged after the full run. All six new accounting mobile cases passed in that full run.
The exact current migration tail is pinned in existing runtime/release fixtures: 23 runtime
self-tests, 72 release-contract tests, migration-lineage refusal cases and Java fixture compile
passed. Historical guards remain unchanged; hosted Docker/JVM integration was not executed.
Commands, logs, XML counts, source hashes and screenshot:
`/private/tmp/HT-VENUE-SHIFT-SALES-MVP-01/REPORT.txt`. This is local review evidence, not release approval.

### Accounting payment UX finalization local gate

`AccountingSplitPaymentH2Test` / `AccountingSplitPaymentPostgresTest` cover atomic components,
positive/unique/allowed methods, partial acknowledgment, actor/payload replay, stable receipt IDs,
component-only VOID_PAYMENT, rollback and denominator/GET purity. PostgreSQL additionally observes
actual independent backend PIDs and `pg_blocking_pids` for PAY_SPLIT versus PAY/EDIT/CLOSE/replay in
both lock orders, plus failure after the full snapshot write. Loyalty lifecycle tests cover no
intermediate earning, one full-result accrual and exact replay. These suites and the HTTP suite
belong to mandatory PR/main selectors with nonzero XML/minimum counts and zero skips/failures/errors.

`python3 scripts/test-accounting-payment-live.py [fresh-ignored-output-directory]` starts loopback
Ktor with a disposable PostgreSQL Testcontainer and the real browser adapter. Configure only the
fixture's exact Vite Origin. Reject an unlisted Origin (OPTIONS and POST, empty 403/no sale), require
allowed preflight headers, and retain browser Network status plus native server evidence. Browser
CREATEs 1905 and 990 RUB, records CASH400+CARD590 in one POST, loses the committed response, restarts
Ktor, repeats the unchanged request, and verifies accounting DOM/list, current KPI1447.50 and closed
KPI1447.50. The receipt/audit/sales counts and GET business-state invariance are asserted in PostgreSQL.
No mock response substitutes for this live gate; the normal standalone UI fixture is a separate test.

`accounting-payments-finalize.spec.ts` retains native select identity/no programmatic SELECT focus
across selection/switch/discount/gift/second row, ordinary/partial/combined states, double submit,
unknown/refused outcomes and honest free/canceled/unknown filters. Retain percentage/reason/draft,
RECONCILE_TEXT, revoke/account/venue and legacy-pending regressions. Verify Chromium and available
WebKit, 360/390 dark plus desktop1440/light, keyboard/focus/errors/results and safe-area behavior.
Screenshots are browser output, not generated mockups. Local WebKit/iPhone emulation does not prove
native picker or real Telegram iOS behavior; physical-device smoke stays explicitly open. The final
local full backend/Chromium, compile/ktlint, TypeScript/build and applicable CI/portable/migration
result gates remain required. Staging is separate authorized release work.

### Accounting targeted review fixes — HT-ACCOUNTING-PAYMENTS-STATS-REVIEW-FIX-01

`AccountingCreateResultH2Test` / `AccountingCreateResultPostgresTest` require stable CREATE identity
with identical concurrent sales, actor/payload/venue/revoke denial, legacy NULL fallback, unchanged
fingerprints/frozen reports and audit/ledger rollback. PostgreSQL additionally runs parallel creates.
`AccountingMigrationTest` upgrades PostgreSQL139→140 and H2140→141 without backfill, preserving legacy
receipt rows and historical Flyway checksums. Historical SQL is immutable.
`AccountingCreateReplayPostgresHttpTest` terminates one loopback server JVM and starts a different
PID on the same disposable PostgreSQL and port. Replay identifies A, while equal-valued B remains
unpaid; actual HTTP PAY and KPI GET purity are checked. Its normal test is mandatory, not skipped.

Run `python3 scripts/test-accounting-create-replay-live.py <fresh-ignored-dir> chromium` and the same
command with a different directory and `webkit`. Actual UI CREATE loses a committed response,
reload GET includes A, manager creates identical B, a separate JVM serves exact replay, and the
real payment click POST targets A. While invalid closed dates remain in the draft, a real CREATE
changes current KPI and Refresh must render the new API values. No fulfilled mock replaces HTTP.
Both native runs and the three finding browser regressions remain fresh review gates.

The accounting/stats browser inventories require F1 stable-ID navigation and explicit legacy/missing
selection, F2 empty/invalid/reversed/oversized draft correction, late-mode/500 behavior and F3 field
focus/ARIA clearing, keyboard, draft and preservation of amount/server errors. Existing timeout,
identity/venue/revoke, picker, split, financial and legacy suites remain mandatory. Missing/skipped
new cases fail the PR/main result gates and parser-negative tests. A server receipt change requires
one fresh full backend run; preserve native XML/JSON provenance separately from historical reuse.


Payment-total validation follow-up (`HT-ACCOUNTING-PAYMENT-TOTAL-VALIDATION-FIX-01`): the four
`payment total validation ... 390|1440` cases in accounting-payments-finalize.spec.ts are mandatory
in the full browser inventory. Run both Chromium/WebKit for cross-component total correction,
remaining overpayment, new partial acknowledgment, invalid intermediate amounts, TRANSFER/mode/draft,
server refusal/pending exact replay and one click/Enter logical submit. Assert DOM/ARIA/focus and
shared total-message links. Recompute previously shown local errors, preserving independent server
state; no auto-submit or form replacement. A frontend-only validation fix reuses verified unchanged
backend inputs; it does not require a new full backend solely for this change.

### Shift accounting presentation clarity

`accounting-shift-clarity.spec.ts` is mandatory in the full browser result inventory (12 cases).
Run Chromium and WebKit at 360/390 px: createdAt/ID ordering across 13/14/15 dates, distinct same-table
sales, authoritative whole-shift versus today count, old-open warning, compact states, sale-scoped
and whole-shift receipt history, confirmed PAY_SPLIT identity, component-only correction, retained
legacy/voided entries, management close preview and STAFF denial. Check keyboard/focus, full-page
scroll/overflow and actual screenshots. Empty closed-period finance must explain the open shift
and navigate to its existing current mode. Preserve the invalid-draft/current-refresh regressions.

Use a phone timezone different from the venue and a DST fallback: ordering follows instants, date
headings/counts follow the venue. Unknown/naive dates and missing timezones never fall back to the
phone. Presentation helpers must not mutate reports or merge separate sales/ambiguous receipts;
include sub-millisecond timestamps. Existing payment, CREATE/replay, percentage, text reconciliation,
account/venue/revoke and pending-command cases remain mandatory. A presentation-only change reuses
verified unchanged backend inputs; it does not establish a fresh live PostgreSQL or Telegram iOS pass.

Midnight follow-up: `accounting-midnight.spec.ts` adds ten mandatory full-mountVenueApp cases.
Run Chromium/WebKit with controlled browser clocks across Moscow midnight, hidden/resumed
visibilitychange, persisted pageshow and Telegram activation; assert actual counters/date headings,
unchanged totals/salesCount and zero automatic GET/POST. Preserve sale/payment DOM identity, focus,
caret, scroll, drafts and exact unknown-result requestId/payload. Cover venue/device timezone
mismatch, Berlin23h/25h days, filters/corrected/disputed receipts, explicit new-data Refresh,
late old-venue responses and disposed listeners/DOM. Missing/skipped cases fail parser negatives.
A focused follow-up may reuse the verified prior full browser result for unaffected scopes;
report that result as historical, not a fresh complete run of the enlarged inventory.

Three-section follow-up: `accounting-sections.spec.ts` is mandatory in the PR/main browser
inventory (17 named cases; missing/skipped rejected by the actual CI parser negatives).
Use real `mountVenueApp` in Chromium/WebKit: section order, native keyboard disclosures without
GET/POST, 0/1/20/21/100/500 sales, full-report search/filter before 20-record DOM portions,
older dates and visible review/debt counts, 500 distinct split operations/1000 components,
corrected entries, exact sale links and Back, history pages/frozen IDs, STAFF denial, scoped
search after venue switch/revoke, stale-refresh warning and search caret/keyboard/scroll.
Keep the existing midnight/DST/background, financial validation, pending/replay and CLOSE tests;
adapt row selectors through actual date disclosures without removing their assertions. Capture
full mobile and desktop/light screens. The API still supplies a full report; this gate proves
bounded initial card rendering, not server pagination or a live financial-writer change.

Legacy navigation follow-up: six named `legacy CREATE explicit` / `legacy sales choice` /
`legacy choice` / `ordinary CREATE authoritative` cases in `venue-accounting.spec.ts` are mandatory
in PR/main, including missing/skipped parser negatives. Run full mountVenueApp in Chromium/WebKit:
payments → actual UI CREATE without createdSaleId → explicit Sales choice, stale search/paid
filter reset, same-URL choice, Back/Forward/Telegram Back/reload/background, old cached view,
account/venue isolation, exact uncertain CREATE replay and zero automatic PAY. Also retain direct
authoritative sale-ID navigation and ordinary tab/filter restoration. A focused follow-up reuses
verified full-browser evidence for unchanged surfaces; it must not claim a new full 1001-case run.

## QA Levels

| Level | Purpose | Current / target |
| --- | --- | --- |
| A. Static / local sanity | Catch whitespace, accidental files, staged mistakes. | Always run `git status --short` and `git diff --check`; before commit also run cached checks. |
| B. Backend targeted tests | Validate changed backend contracts with small selectors. | Required for backend/RBAC/security/Telegram/billing/order/booking/support/menu changes. |
| C. Backend compile/lint | Prove Kotlin compiles and formatting passes. | `:backend:app:compileKotlin` and `:backend:app:ktlintCheck` for runtime backend changes. |
| D. Mini App checks | Prove production bundle and browser smoke. | `npm --prefix miniapp run build` and e2e smoke for frontend/user-flow changes. |
| E. Manual staging smoke | Prove real environment, Telegram WebView, staff-chat and deploy behavior. | Required after runtime/frontend/backend/Telegram/deploy changes; not required for docs-only. |
| F. GitHub Actions | Release gate and source of CI truth. | Must be green before considering a task merged/released. If red, report failing test/assertion first, not Gradle tail. |

## HT-QR-01 — Guest scanner and order-channel entry

Local regression uses only synthetic fixtures and mocked Telegram transport; no bot poller,
real guest account, production data or operational DR/V126 gate is involved.

- `VenueTableRoutesTest` exports the actual QR ZIP, decodes its PNG with ZXing and compares
  the decoded text with `miniapp/e2e/fixtures/table-qr.json`. Browser scanner tests consume
  that same fixture through Telegram `showScanQrPopup` callback. This reproduces the project
  generator/parser mismatch; it does not attest the unprovided physical QR or real iPhone WebView.
- Scanner coverage includes bot `start`, existing raw/Mini App token forms, single URL decoding,
  empty/invalid/conflicting/foreign links, backend rejection, duplicate events, cancellation,
  unavailable scanner fallback, scanner-close focus, preservation of working session/tab/cart context,
  and rejection of a late scan response after explicit visit exit.
- Router coverage requires keyboard removal before the two-action choice, current token/session
  in the Mini App URL, bot menu only after selection, repeat entry with intact draft and selected
  tab, and denial of revoked tokens and stale session-bound choices without session creation.
  Existing Guest/Platform/Venue/Staff, session and tab authorization suites remain required.
- QR entry removal, inline choice and explicit bot-choice responses use a scoped outbox delivery
  sequence. A delayed/retrying earlier message blocks later messages in that sequence for the
  same chat; unrelated traffic keeps the existing scheduling. Regression executes the real
  repository and worker with synthetic transport, checks temporary removal failure, retry,
  normal delivery and repeated entry. Existing permanent-failure/retry limits remain unchanged.
- A scan that cancels slow restore must finish in a stable state after 404/403/500, allow a new
  scan and ignore the late restore. Direct state-module and scanner-callback browser regressions
  also retain ready context and protect explicit visit exit. Real Telegram/iPhone smoke remains open.

Local commands (worktree root; JDK 21, `TZ=UTC` for backend):

```bash
npm --prefix miniapp run build
MINIAPP_E2E_PORT=5187 npm --prefix miniapp run e2e:smoke -- --grep 'QR scanner|table QR parser' --workers=1 --retries=0
MINIAPP_E2E_PORT=5187 npm --prefix miniapp run e2e:smoke -- --workers=1 --retries=0
```

Backend uses `./gradlew --no-daemon --max-workers=1 :backend:app:test --console=plain`
with selectors `*TelegramBotRouter*`, `*TelegramKeyboardsTest*`, `*VenueTableRoutesTest*`,
`*GuestTableResolveRoutesTest*`, `*GuestTableContextActivationRepositoryTest*`,
`*GuestTableContextTeardownRepositoryTest*`, `*PlatformGuestTableMutationCoordinatorTest*`,
`*PlatformGuestQrPendingConfirmationStoreTest*`, `*GuestOrderRoutesTest*`,
`*GuestTabsRoutesTest*`, `*GuestVisitRoutesTest*` and `*VenueRbacRoutesTest*`, followed by
`:backend:app:compileKotlin` and `:backend:app:ktlintCheck`. If the combined run exhausts
heap, retain only fully completed suite results, split unfinished selectors by concrete class
and use process-local `_JAVA_OPTIONS=-Xmx4g`; an executor failure/skipped test is not a pass.
Initial reproduction and combined regression commands:

```bash
JAVA_HOME=/Users/maksimmartynov/Library/Java/JavaVirtualMachines/corretto-21.0.2/Contents/Home ./gradlew --no-daemon --max-workers=1 :backend:app:compileTestKotlin --console=plain
JAVA_HOME=/Users/maksimmartynov/Library/Java/JavaVirtualMachines/corretto-21.0.2/Contents/Home ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueTableRoutesTest.qr package export returns zip with entries' --tests '*TelegramBotRouterTableTokenTest.guest qr entry removes previous keyboard before offering only order channels' --console=plain
JAVA_HOME=/Users/maksimmartynov/Library/Java/JavaVirtualMachines/corretto-21.0.2/Contents/Home ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueTableRoutesTest' --tests '*TelegramBotRouterTableTokenTest.guest qr*' --tests '*TelegramBotRouterTableTokenTest.continue in bot*' --console=plain
TZ=UTC JAVA_HOME=/Users/maksimmartynov/Library/Java/JavaVirtualMachines/corretto-21.0.2/Contents/Home ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouter*' --tests '*TelegramKeyboardsTest*' --tests '*VenueTableRoutesTest*' --tests '*GuestTableResolveRoutesTest*' --tests '*GuestTableContextActivationRepositoryTest*' --tests '*GuestTableContextTeardownRepositoryTest*' --tests '*PlatformGuestTableMutationCoordinatorTest*' --tests '*PlatformGuestQrPendingConfirmationStoreTest*' --tests '*GuestOrderRoutesTest*' --tests '*GuestTabsRoutesTest*' --tests '*GuestVisitRoutesTest*' --tests '*VenueRbacRoutesTest*' :backend:app:compileKotlin :backend:app:ktlintCheck --console=plain
```

Original candidate sequence (before QR-R1/QR-R2 correction): initial compile PASS; exporter PASS
with expected old bot-choice FAIL (1/2);
first fixed targeted run 8/8 PASS. Browser old scanner rejected the real exporter fixture;
late scan-after-exit also failed before its fix. New-test locator emoji and actual
`resolveMode=create` assertions were corrected. Intermediate builds exposed unsupported
`URLSearchParams.keys` in the configured DOM libs and a missing `TableSessionStatus` import;
both fixed without dependency/config changes. The combined backend run then hit heap OOM
with one incomplete/skipped RBAC case; the completed seven suites/159 tests remained valid.
Final split backend evidence totals 986 tests/15 suites with zero failed/skipped tests;
QR browser checks 14/14, full smoke 230/230, build/compile/ktlint/diff and added doc links PASS.
Vite retains its existing large-chunk warning. No retries were used for browser tests.

Executed OOM recovery (local JDK path; environment is scoped to each process):

```bash
TZ=UTC JAVA_HOME=/Users/maksimmartynov/Library/Java/JavaVirtualMachines/corretto-21.0.2/Contents/Home _JAVA_OPTIONS=-Xmx4g ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouterTableTokenTest' :backend:app:compileKotlin :backend:app:ktlintCheck --console=plain
for qr_test_class in VenueRbacRoutesTest TelegramBotRouterLinkCommandTest TelegramBotRouterIdempotencyTest TelegramBotRouterVenueConnectionRequestFlowTest TelegramKeyboardsTest VenueTableRoutesTest PlatformGuestQrPendingConfirmationStoreTest; do
  TZ=UTC JAVA_HOME=/Users/maksimmartynov/Library/Java/JavaVirtualMachines/corretto-21.0.2/Contents/Home _JAVA_OPTIONS=-Xmx4g ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests "*$qr_test_class" --console=plain
done
```

The local HT-QR-01 run required this existing OOM recovery procedure; final counts are in
[the checkpoint](../PROJECT_STATUS.md#ht-qr-01--guest-qr-and-order-channel-entry).

Correction pass QR-R1 / QR-R2 (2026-09-22):

- Before fix: real PostgreSQL repository/worker with synthetic Telegram transport had **2/3**
  failing R1 cases (exit 1); actual-source state unit + scanner-callback browser had **2/2**
  failing R2 cases (exit 1). Both failures and source hashes were recorded before production edits.
- Final bounded backend: **107/107 across 8 suites**, failures/errors/skips=0, exit 0; includes
  four delivery-order cases, 19 existing worker cases, two recipient-authority cases, selected
  router/keyboard/Platform entry guards, exporter, table resolve and pending confirmation tests.
  Kotlin compile and ktlint are included. PostgreSQL runs use isolated local Testcontainers;
  `JAVA_TOOL_OPTIONS=-Dapi.version=1.44` is process-local Docker client compatibility, not config.
- Frontend: **43/43** targeted and **252/252** full smoke, zero failures/skips and retries=0;
  build exit 0 with the existing Vite chunk warning. Targeted tests overlap full smoke totals.
- All final checks captured exact argv/env, numerical exit codes and matching source hashes
  before/after. The corrected archive includes original new-run logs/XML/metadata. Earlier
  986-test evidence remains in the original archive and does not assert this corrected candidate.
- Two intermediate Kotlin compile errors and one test-formatting lint failure were corrected;
  copied old XML after compile-only failures is explicitly stale and excluded. Review also fixed
  five negative keyboard assertions to match any dedupe key; no actionable findings remain.

Executed correction commands (worktree root; full argv/env also retained in archive metadata):

```bash
TZ=UTC JAVA_HOME=/Users/maksimmartynov/Library/Java/JavaVirtualMachines/corretto-21.0.2/Contents/Home _JAVA_OPTIONS=-Xmx4g JAVA_TOOL_OPTIONS=-Dapi.version=1.44 ./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*TelegramGuestEntryOutboxOrderingTest' \
  --tests '*TelegramOutboxWorkerTest' \
  --tests '*TelegramOutboxVenueAuthorityTest' \
  --tests '*TelegramBotRouterTableTokenTest.guest qr*' \
  --tests '*TelegramBotRouterTableTokenTest.continue in bot*' \
  --tests '*TelegramBotRouterTableTokenTest.bound bot choice*' \
  --tests '*TelegramBotRouterTableTokenTest.ordinary guest and venue roles*' \
  --tests '*TelegramBotRouterTableTokenTest.platform owner valid table token*' \
  --tests '*TelegramBotRouterTableTokenTest.platform owner confirm*' \
  --tests '*TelegramBotRouterTableTokenTest.platform confirmed guest opens*' \
  --tests '*TelegramBotRouterTableTokenTest.platform guest confirmation direct*' \
  --tests '*TelegramBotRouterTableTokenTest.existing guest exit*' \
  --tests '*TelegramBotRouterTableTokenTest.web app fallback quick order command*' \
  --tests '*TelegramBotRouterTableTokenTest.start with same table token*' \
  --tests '*TelegramBotRouterTableTokenTest.start with different table token*' \
  --tests '*TelegramBotRouterTableTokenTest.tokenless platform start*' \
  --tests '*TelegramKeyboardsTest.table entry choice*' \
  --tests '*TelegramKeyboardsTest.table context bot flow*' \
  --tests '*VenueTableRoutesTest' \
  --tests '*GuestTableResolveRoutesTest' \
  --tests '*PlatformGuestQrPendingConfirmationStoreTest' :backend:app:compileKotlin :backend:app:ktlintCheck --console=plain
MINIAPP_E2E_PORT=5187 PLAYWRIGHT_JUNIT_OUTPUT_FILE=/tmp/ht-qr-01-corrected-r2/green-targeted.xml npm --prefix miniapp run e2e:smoke -- --grep 'table context|QR scanner|table QR parser' --workers=1 --retries=0 --reporter=list,junit --output=/tmp/ht-qr-01-corrected-r2/green-artifacts
MINIAPP_E2E_PORT=5187 npm --prefix miniapp run e2e:smoke -- --workers=1 --retries=0 --reporter=list,junit
npm --prefix miniapp run build
```

Manual smoke after separately authorized publication/deployment:
1. Ordinary Guest with an old full bot keyboard scans an already printed table QR using the
   iPhone camera. Verify public venue/table header, disappearance of the old keyboard, and only
   `Заказывать в Mini App` / `Заказывать в боте` on the choice message.
2. Choose Mini App: verify the intended table and active visit; return to chat and confirm the
   full bot keyboard is still absent. In Mini App opened from the bot without table context,
   scan the same QR using its built-in scanner; verify the app stays open on the same table.
3. Repeat QR entry, choose bot, add an item, repeat the choice and inspect cart/current order.
   Verify quantity, existing session/tab and order stay intact; menu/quick order/staff call work.
4. Cancel the scanner, scan unrelated/invalid QR, and retry the valid QR. Verify working context
   survives failures. While initial restore is loading, scan a rejected QR; loading must end
   with a useful message and allow another scan. After closing/expiring the visit, press its old bot-choice button: require
   fresh QR, with no new session/order. Test the normal role/Platform confirmation boundaries.

## Platform Owner Controlled Guest QR Test Escape Quality Gate

Status: **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP / STAGING-SMOKE-PASSED**. Schema verdict: `NO_MIGRATION`. Commit/push, green Actions for the release HEAD, staging deploy and the bounded real Telegram role/privacy/exit smoke are complete. This closes only the controlled single-instance Phase 1 slice and does not declare the whole product production-ready.

Required automated evidence:
- Platform Owner tokenless `/start` opens Platform Mode only without active confirmed Guest context. With active context it keeps Guest routing and shows the table menu or safe `Завершить визит` instruction. A new QR prompt does not mutate current context/session, exit marker, persisted dialog, booking draft, cart/draft or success audit.
- The five-minute process-local pending uses a short opaque callback reference bound to exact actor/chat/token/venue/table, lazily sweeps expired entries and is removed by cancel/confirm/Guest exit/clear. Phase 1 is single-instance long-polling; restart, a callback on another instance, wrong actor/chat, expiry and missing/consumed references fail closed.
- Deterministic confirm-vs-cancel and double-confirm tests prove one conditional-consume winner without sleeps: cancel winner has no audit/activation; confirm winner has one audit and one activation attempt.
- Confirm re-authorizes exact Platform Owner and commits safe `PLATFORM_GUEST_QR_TEST_CONFIRMED` before activation. The event records confirmation only and is not `GUEST_CONTEXT_APPLIED`; audit failure produces no Guest context and retry requires a fresh QR confirmation.
- Real repository transaction tests inject failures after session resolve/touch, exit clear, dialog clear and at context save. Final token/venue/table identity and public Guest/subscription guards, session resolve/create/touch, exit clear, dialog clear and exact context save are one transaction; every late failure leaves session, exit, dialog and context unchanged. In-memory cart/draft cleanup follows commit only, and raw SQL failures are normalized to safe copy.
- The H2 activation rollback matrix executes all 16 reachable `NEW|EXISTING session × INSERT|UPDATE context × four checkpoints` scenarios and compares the full authoritative snapshot, including unrelated rows. The PostgreSQL Testcontainers gate executes the required `NEW+INSERT` and `EXISTING+UPDATE` branches at all four checkpoints: 8 scenarios, `skipped=0`.
- Exact Platform Owner Mini App create/touch and explicit-session resolve require matching active server-owned Telegram chat context and no exit marker. Missing/mismatched token/venue/table context and old token/session/button after exit cause no session touch/create, personal-tab creation or exit-marker clearing. Ordinary Guest resolve remains unchanged.
- Deterministic DB-backed tests use latches, the production coordinator and production connection overloads for order, staff-call, tab, shift-extension and support. They prove exit-first denial with unchanged authoritative counts, mutation-first commit before teardown, post-exit denial and full rollback of a forced SQL failure; no arbitrary sleeps or mock-only authorization proof are used.
- Exact Platform table-bound support create, detail read-receipt, reply and status flows cover confirmed token+session, confirmed token-only, missing confirmation, mismatched context and post-exit denial. Denials share one private error and leave ticket/thread/message/read/audit/session/tab state unchanged; ordinary Guest token-only support remains compatible.
- Availability-independent teardown uses stored actor/chat context only as cleanup identity, clears context/dialog/cart/draft/pending and preserves exit semantics after token rotation/revoke, table disable/delete, venue pause/unpublish or subscription block, then returns Platform menu. New QR + confirm may re-enter.
- Confirmed routing uses ordinary Guest menu/order/staff-call/session paths and Guest Mini App URL `mode=guest`; ordinary Guest, Venue Owner, Manager and Staff precedence remains unchanged.

Recorded release evidence for current release HEAD `d7eb5c5a268d10c1fbcf06137833a3f23b3c128c`:

- the required route/security gate completed successfully with `discovered=911`, `executed=911`,
  `skipped=0`, `failures=0`, `errors=0`;
- required selectors include `TelegramBotRouterTableTokenTest`, `TelegramKeyboardsTest`,
  `GuestTableResolveRoutesTest`, activation/teardown tests, the mutation coordinator, pending
  confirmation store, Guest order/tabs/staff-call/shift-extension/support and venue/platform route
  regressions;
- the PostgreSQL rollback gate completed with `executed=8`, `skipped=0`, `failures=0`, `errors=0`;
  CI fails on missing XML, zero tests, any skipped/failure/error result or fewer than eight rollback
  scenarios;
- two earlier CI failures were test-only timezone-fixture defects caused by
  `ZoneId.systemDefault()`. No production defect was found; the fixture now returns its explicit
  fallback and the `TZ=UTC` regression passed;
- GitHub Actions completed successfully, the release was deployed to staging and exactly one
  backend instance served the bounded smoke.

Recorded manual Telegram staging smoke (`PASSED`):

1. Platform `/start` without token returned the ordinary Platform menu.
2. A valid table QR showed the confirmation prompt.
3. Cancel created no Guest context.
4. Confirm entered the ordinary Guest flow.
5. Guest Mini App opened with `mode=guest`.
6. Table-bound menu/order/tabs/staff call/Support worked.
7. Shift extension was covered by the permitted automated evidence because staging state did not
   allow the manual scenario.
8. `Завершить визит` returned to Platform Mode.
9. The old Mini App link after exit failed closed.
10. A new QR required a new confirmation.
11. Replayed old confirm/cancel callbacks were denied.
12. Ordinary Guest regression passed.
13. Venue Owner/Manager/Staff regression passed.
14. One backend instance was confirmed.
15. Test Guest context and actions were cleaned up.

The release added no migration: `NO_MIGRATION`. It reuses the existing table-token, table-session,
chat-context, dialog, user-exit and audit tables.

Required local commands:
```bash
git status --short
git diff --check
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouterTableTokenTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramKeyboardsTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestTableResolveRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestTable*Activation*' --tests '*GuestTable*Teardown*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*PlatformGuestTableMutationCoordinatorTest*' --tests '*GuestOrderRoutesTest*' --tests '*GuestTabsRoutesTest*' --tests '*GuestStaffCallRoutesTest*' --tests '*ShiftExtensionRoutesTest*' --tests '*SupportTicketRoutesTest*' --console=plain
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 _JAVA_OPTIONS=-Xmx4g ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestTableContextActivationPostgresTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

## HT-WEB-001 · Проверка назначения и доступа в Mini App и Web

- Владелец видит одинаковый режим на главной и в «Команда и доступ». Проверить отмену,
  применение, повторный вход и смену режима при открытом подтверждении отключения модуля.
  У управляющего нет изменения режима или назначения себе. Проверить показ карточки гостям отдельно.
- Для 07:10–07:25 проверить CREATE до начала, на границе, внутри и с момента окончания.
  В SHIFT допустим живой интервал, включая ночь, в FREE и RESTORE нужно будущее начало.
  При 0/0 окно совпадает с планом, при 30/60 действует с 06:40 до 08:25 без прав на границе окончания.
  В обоих случаях в табеле 15 предварительных минут. Остановка исключает обещание доступа и при продлении.
- Проверить привязку к другому тестовому аккаунту, публикацию и скрытие после записи, изменение
  профиля во время проверки, возврат в правильную неделю и видимость одиночной смены в свёрнутом дне.
  Потеря ответа не вызывает повторный POST. Устаревший GET при возвращении сотрудника,
  переключение заведения и отзыв прав не должны показывать чужие сведения или затирать свежую запись.
- Сверить «Мои смены» и табель после повторного входа с другого устройства. Отдельно проверить
  клавиатуру, навигацию назад и фото в Telegram и Safari на физическом iPhone. Успех на локальном
  стенде не заменяет проверку опубликованной версии.

## Staff Schedule Phase 1 Release Quality Gate

Status:
**STAFF SCHEDULE PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**.
Slice A status:
**STAFF OPERATIONS SLICE A / MANAGER PARITY + SHIFT TIME DEFAULTS / DONE / MVP /
STAGING-SMOKE-PASSED**.
Schedule and identity-linking schema verdict: **NO_MIGRATION_EXPECTED**. Restore + Bulk Assignment
is **DONE / MVP / STAGING-SMOKE-PASSED**; identity linking is also **DONE / MVP /
STAGING-SMOKE-PASSED** and changes no Schedule calculation/lifecycle, Today Staff or Guest source.
The complete acceptance matrix remains canonical in `docs/STAFF_PROFILES_SHIFTS_TIPS.md`.
PostgreSQL V120/H2 V121 belongs to Slice A invite revoke, not Restore + Bulk Assignment; its rollout
is included in the completed release evidence.

### Staff Operations Slice B Release Quality Gate

Status:
`STAFF OPERATIONS SLICE B / OPTIONAL TEAM AND SCHEDULE MODULE / GUEST MANUAL OR SCHEDULE SOURCE / DONE / MVP / STAGING-SMOKE-PASSED`.

The additive settings migrations, runtime repository/API/CAS/audit, narrow RBAC, fail-closed module
guards, shared MANUAL/SCHEDULE Guest resolver and bounded Mini App UX are implemented. Local
targeted evidence covers PostgreSQL/H2 defaults and source check, monotonic full-object CAS,
Owner/Manager settings routes, Staff/foreign/Guest/Platform denial, tenant-before-state behavior,
transaction-bound audit and rollback, retained-data disable/re-enable, unchanged core access,
MANUAL exact-date publication, SCHEDULE ACTIVE `[start,end)` timezone/overnight/DST behavior with
no fallback, Guest/Preview privacy/parity and venue-switch isolation.

Recorded local validation:

- targeted `*VenueStaffModuleSettings*`, `*VenueStaffRoutesTest*`, `*VenueRbacRoutesTest*`,
  `*GuestVenueRoutesTest*` and `*VenueGuestPreviewRoutesTest*` selectors passed;
- `:backend:app:compileKotlin` and `:backend:app:ktlintCheck` passed;
- `npm --prefix miniapp run build` passed;
- the real PostgreSQL migration smoke executed V120→V121 with `skipped=0` and `failures=0`;
- focused Slice B browser checks and the exact full Mini App e2e smoke passed (`131/131`).

That historical Slice B evidence does not attest the current onboarding/ownership worktree; its
independent review remains a separate release gate below.

Release/staging evidence:

- GitHub Actions completed green and staging deploy succeeded;
- staging PostgreSQL applied V121 after the Testcontainers V120 -> V121 run reported
  `skipped=0`, `failures=0`; H2 V122 remains the test-family counterpart;
- exactly one new backend instance served settings mutation and no old backend instance remained;
- the 13-scenario manual smoke passed: defaults, Owner persistence, Manager narrow authority, Staff
  denial/navigation, stale CAS, MANUAL persistence, Guest visibility-off, master-off retained
  data/core access, re-enable, SCHEDULE active-only/no-fallback, privacy, venue/account isolation and
  cleanup;
- cleanup restored module enabled, Guest visibility enabled, source `MANUAL`, the original manual
  Today state and core Staff access.

The exact scenario-by-scenario record remains in `docs/STAFF_PROFILES_SHIFTS_TIPS.md`. Old-binary
rollback after real `source=SCHEDULE` use is semantically unsafe; release handling remains
forward-fix.

Locally validated backend coverage:

- Manager creates Staff but not Manager/Owner/Admin invites, sees/revokes pending Staff only; Owner
  retains Staff/Manager create/list/revoke, and Staff/foreign/Guest/Platform-only is denied;
- invite pending predicates, revoked preview/accept/decline failure, used/expired/repeated revoke,
  controlled accept-vs-revoke race, secret-safe transaction-bound create/revoke audit and rollback;
- Manager display-only/Staff-linked profile create/edit/publish/hide, protected Owner/other-Manager
  denial, safe own edit, invalid/foreign linkage denial, Owner/Staff regression and safe
  transaction-bound audit with no denial/no-op/rollback success row;
- accepted Staff member projection from the existing `users` identity row, including trimmed
  display name, present `username`, safe missing-username fallback and no second identity cache;
- pending invite projection with role/status/created/expires only in the visible UI and no invented
  recipient identity; accept removes pending state and exposes the fresh active member/link state;
- Manager receives active Staff identities/link targets only, while Owner retains the current
  permitted active-member projection; Staff/Guest/foreign/Platform-only directory reads are denied;
- member/profile-link DTOs exclude phone, invite secrets, raw `initData`, private notes/audit
  metadata and any Telegram/member fields from Guest DTOs;
- private profile raw bodies use server-computed `linkageClass/canManage/isSelf`; Manager
  Owner/Manager/orphan/duplicate projections redact raw linkage, Staff self uses `isSelf`, Owner
  retains the broader current private contract and protected errors reveal no target metadata;
- create-from-member accepts only `userId`, required `subtype` and compatible `roleLabel`, re-reads
  target membership/current `users` identity, creates one active Guest-hidden draft and never treats
  a client display name or visibility flag as authority; generic create rejects linked writes;
- one-active-link enforcement for create/relink/reactivation under target `venue_members FOR UPDATE`,
  typed existing-profile conflict and no success audit on denial;
- PostgreSQL Testcontainers drives two real HTTP transactions through concurrent create-from-member
  and relink scenarios, proves both wait on the target membership lock via PostgreSQL lock state,
  uses no arbitrary sleep and requires exactly one winner/one typed conflict/winner-only audit;
- pre-existing multiple active links report `DUPLICATE_LINK_DETECTED` and remain distinct; Manager
  sees the duplicate state read-only, while Owner repairs it by opening the concrete wrong card in
  the common card list and using safe unlink; no automatic merge/delete/relink and no
  Schedule/self-view dedupe;
- weekly/exception/overnight/closed/not-configured effective-hours response, venue timezone,
  batched range semantics and explicit error propagation; shifts outside hours remain allowed;

- Owner and Manager bounded create/update/cancel in their own venue;
- Staff mutation, Guest, foreign venue and Platform-only denial;
- Staff own-shift read plus safe non-canceled overlapping colleagues, with unrelated shifts and all
  of the requester's own linked profiles excluded from colleague projections;
- colleague DTOs may include the safe profile identifier `staffProfileId` plus display/schedule
  fields, but exclude shift-row ids, linked user/account ids, Telegram fields, `updatedAt`,
  guest-visibility flags and admin/mutation metadata; display-only profiles have no self-view;
- venue-local interpretation with explicit `Europe/Moscow` fail-safe, browser/system timezone
  independence, DST handling and no trusted client offset/status;
- overnight and inclusive 24-hour maximum; non-positive and over-24-hour rejection;
- future-only create/update, 90-day create horizon, required bounded `from/to`, 31-day maximum query
  and 30-day recent/90-day future read envelope;
- one profile/start-date conflict, including concurrent create and date-changing update mapping;
- computed scheduled/active/completed, stored canceled, no lifecycle worker, completed immutability,
  explicit future canceled restore and active cancel-only policy;
- cancel confirmation carries a non-authoritative expected confirmation state; crossing
  `SCHEDULED -> ACTIVE` after preview is rejected and requires the stronger active confirmation;
- expected-`updatedAt` stale rejection and no-op behavior; every real Schedule/related Today write
  advances the round-tripped token, and two mutations with one token commit exactly one;
- exactly one transaction-bound safe `STAFF_SHIFT_CREATED`, `STAFF_SHIFT_UPDATED`,
  `STAFF_SHIFT_CANCELED` or `STAFF_SHIFT_RESTORED` audit for a successful real mutation and none for
  no-op/denial/error/rollback;
- planned times survive a Today request that omits them, schedule rows stay guest-hidden, an engaged
  Today overlay blocks Schedule date/time moves, and current Staff Profile/Today Shift/Guest
  `Сегодня работают` behavior remains unchanged.
- any complete row invalid under the current venue timezone/DST/duration rules fails closed for
  Staff overlap/self reads and returns a neutral safe Owner/Manager warning/repair contract instead
  of guessing its origin, crashing or silently reinterpreting it; future-date rows follow
  repair/cancel, venue-today rows cancel-only and past rows read-only.
- future canceled restore with saved and new times keeps the same `shiftId`, one database row,
  schedule visibility defaults and an advanced CAS token;
- restore rejects stale, scheduled, active, completed, past canceled, Today-overlay, Staff, foreign,
  Guest and Platform-only requests without false audit or safe-row disclosure;
- `STAFF_SHIFT_RESTORED` has the safe old/new interval/lifecycle payload and audit-column actor;
  forced audit failure rolls the restore back;
- ordinary authorized create classifies canceled/scheduled/active/completed conflicts safely, while
  foreign actors receive no existing-row details;
- 1..50 assignment batch supports common/per-profile intervals and mixed `CREATE`/`RESTORE`; one
  database transaction rejects duplicate slots, missing/foreign profiles, invalid interval, stale
  restore or one lifecycle conflict and rolls back every write and audit;
- deterministic lock order is profile id, then profile/date row, then writes, per-row audits and
  commit; concurrent create/restore has one deterministic winner without process-local locks or
  arbitrary sleeps;
- the existing single-profile create, individual edit/cancel/CAS, planned/manual Today and Staff
  self-view regressions remain green.

Locally validated Mini App/e2e coverage:

- Owner `График смен` week list/editor and Manager parity;
- Staff read-only `Мои смены` with overlap-only colleagues and no admin controls;
- accepted employee display name, `@username`/`Без username`, role badge and link status in
  `Доступ сотрудников`, with full raw id never used as the primary label;
- `Создать карточку` preselects the correct active member and safe display name; one linked profile
  changes the row action to `Открыть карточку` and removes/disables that member in other selectors;
- duplicate-link warning uses the canonical copy and keeps every distinct profile/shift visible;
- Manager sees Staff actions but no editable Owner/Manager targets; Owner controls are preserved;
- venue switch and account switch abort/clear member identity, linkage, profile form and late
  response state; Staff/Guest receive no internal directory;
- week navigation, timezone copy and overnight rendering;
- loading, optional empty, retryable error, update preview, cancel confirmation and active warning;
- stale conflict offers refresh and never overwrites current state;
- venue switch aborts/clears old data and ignores late responses; selected-venue persistence is
  restored only after fresh access-list validation;
- direct Staff mutation denial plus existing Staff Profiles/Today Shift and Guest regression.
- multi-select Staff/display-only profiles, common effective hours, apply-to-all, per-employee
  override and employee removal;
- explicit canceled-row restore choice, scheduled/active/completed blocking reasons and exact
  create/restore confirmation counts;
- one normalized batch request, atomic-error unchanged state, success week refresh and retained
  canceled historical row with restore action;
- Staff has no restore/batch controls, existing individual edit/cancel remains, and venue switch
  clears selection/draft/confirmation/stale response.

No Telegram behavior is added. Do not add reminders, outbox events, buttons, staff-chat messages or
Telegram mutation UI to satisfy this gate.

Recorded local gate:

```bash
git status --short
git diff --check
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueStaffRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueRbacRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestVenueRoutesTest*' --console=plain
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*StaffProfile*Concurrency*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

The commands above are the required current-worktree gate for Staff Identity Linking UX Polish and
the unchanged Restore + Bulk Assignment regression. Record the exact results in the implementation
handoff; do not reuse an earlier Slice A browser count as proof for this slice.

The PostgreSQL selector is proof only when Gradle reports executed tests greater than zero,
`skipped = 0` and `failures = 0`; a Docker/Testcontainers assumption skip is not a pass.

Release result: green GitHub Actions, staging deploy and manual smoke passed for Owner/Manager/Staff
identity and schedule boundaries, username/missing-username labels, duplicate Owner-only repair,
venue/account isolation, saved/new-time restore, common/per-person and mixed atomic batch, typed
conflicts, timezone/overnight, Staff privacy, unchanged Today/Guest behavior and cleanup. A separate
free-Staff-account create-from-member UI path was not evidenced and is tracked as the non-blocking
[`STAFF-IDENTITY-MANUAL-001`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#staff-identity-manual-001); it does
not downgrade Identity Linking MVP.

## Catalog Search And Filter Phase 1 Quality Gate

Status:
**CATALOG SEARCH AND FILTER PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**.

Backend coverage must prove:

- optional `q` and `city` are trimmed, blank is equivalent to absent and values over 100
  characters fail validation without silent truncation;
- `q` matches name, city, address and formatted address case-insensitively; `city` uses a
  case-insensitive exact match; combined filters use `AND`;
- prepared parameters plus explicit escaping treat `%`, `_`, `!` and `\` literally, SQL-like input
  cannot alter query semantics, and behavior stays PostgreSQL/H2 compatible;
- the same query retains `PUBLISHED` lifecycle and guest subscription/availability guards, stable
  deterministic ordering, safe DTOs, authenticated access, current-user `isFavorite` and today
  schedule/open state;
- favorites and schedule remain batch-enriched without per-venue N+1 reads, two users receive
  isolated favorite state, unavailable venues disclose no card data and empty results are stable.

Mini App/browser coverage must prove:

- search sends encoded `q`, city selection sends encoded `city`, and both are sent together;
- a fixed 300 ms debounce avoids an immediate request per keystroke;
- query/filter replacement and screen disposal abort pending work, and only the latest response can
  update the catalog even when an older response completes later;
- city options use the initial complete unfiltered guarded response. The endpoint has no limit or
  pagination; blank cities are removed, case-insensitive duplicates preserve normal display
  spelling and the final list is sorted predictably;
- initial loading, retryable error, base-catalog empty and
  `По вашему запросу ничего не найдено` are distinct, and reset clears both `q` and `city`;
- optimistic favorite add/remove works inside filtered results, a filtered reload cannot restore a
  stale backend favorite value, out-of-result mutations stay safe and account switching clears the
  previous user's query/filter/favorite state;
- existing venue-card open, booking, ask-question, schedule and pre-QR menu-separation actions stay
  green. Tests wait for observable requests/state and do not use arbitrary sleeps.

Required local commands:

```bash
git status --short
git diff --check

./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*GuestVenueRoutesTest*' --console=plain

./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain

npm --prefix miniapp run build

CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 \
npm --prefix miniapp run e2e:smoke
```

Recorded local evidence: focused `GuestVenueRoutesTest`, backend compile, ktlint, Mini App
production build, focused catalog/favorite browser checks and the prescribed deterministic browser
smoke `104/104` passed. GitHub Actions were green, staging deploy completed and the current
limited-dataset manual staging smoke passed for initial catalog, name/city/address search, city
filter, combined `q + city`, no-match/reset, literal special characters, filtered favorites,
schedule enrichment, unavailable-venue non-disclosure and venue-card regressions.

The completed Phase 1 status does not claim an extended dataset smoke. Multi-result ordering,
case-insensitive city deduplication, larger-set latest-response-wins, two-account favorite state
and hide/publish restoration remain **NON-BLOCKING DEFERRED MANUAL SMOKE /
CATALOG-SEARCH-MANUAL-001** in
[`docs/DEFERRED_MANUAL_SMOKE_BACKLOG.md`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#catalog-search-manual-001).
That entry is required before catalog pagination, ranking, map/geo or a large pilot rollout.

## Venue Mini App Guest Preview Phase 2.1 Quality Gate

The Venue Mini App has one `Предпросмотр для гостя` entry and one read-only Venue endpoint. The
server, never cached client membership state, selects `PUBLISHED_PUBLIC` or `PRIVATE_DRAFT`.
`PUBLISHED_PUBLIC` must reuse the exact Guest venue/info DTO assembly and unchanged
availability/subscription guards. `PRIVATE_DRAFT` must be an OWNER/MANAGER own-venue,
server-allowlisted projection of saved guest-facing state. A query bypass on a Guest route, a
private settings DTO, client-side public/private merge or client-selected visibility mode is a
release blocker.

Required local coverage:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueGuestPreviewRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestVenueRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueRbacRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenuePromotionRepositoryTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

Local result on 2026-07-30: all four focused backend test selectors passed, Kotlin compile and lint
passed, the Mini App production build passed, and deterministic Playwright smoke passed `95/95`.

Staging result on 2026-07-30: green GitHub Actions and the staging deploy were followed by manual
smoke for published/private server-selected modes, saved-state/dirty-form behavior, OWNER/MANAGER
allow plus STAFF/foreign denial, privacy/child visibility, read-only action absence, origin-aware
navigation, two-venue stale-response isolation and unchanged real Guest/Venue Mode behavior.

Acceptance:

- OWNER and MANAGER receive only their own venue preview; STAFF has no entry/direct access, foreign
  venue users are forbidden, and Platform Owner receives no automatic Venue-route authority;
- `PUBLISHED_PUBLIC` venue/info payloads equal Guest payloads, including weekly hours, future date
  exceptions, visible info/media, Today Staff and current active promotions;
- `PRIVATE_DRAFT` includes saved guest-facing card/location/contact/description, schedule and public
  exceptions, visible info sections, guest-visible Today Staff and only current `ACTIVE`
  promotions. Hidden sections/media, unpublished staff, inactive/non-current promotions, private
  markers and raw Telegram/storage refs are absent;
- private preview media uses an authenticated, venue/section/media-scoped Venue proxy. Public Guest
  media routes and their availability guards remain unchanged;
- every preview response is read-only and `Cache-Control: no-store`; missing/archived/deleted venues
  fail safely and Guest routes still expose no unpublished/private projection;
- `PUBLISHED_PUBLIC` shows `Опубликовано` and `Так карточку сейчас видит гость.`;
  `PRIVATE_DRAFT` shows `Черновик`,
  `Гости пока не видят эту карточку. Это закрытый предпросмотр сохранённой версии.` and only the
  safe reason `Заведение ещё не опубликовано.`, `Заведение временно скрыто.` or
  `Заведение приостановлено.`, never technical subscription state;
- the Settings origin shows `Вернуться к настройкам`; venue navigation shows
  `Вернуться в кабинет`;
- public-card, weekly-schedule and date-exception dirty state blocks preview with
  `Есть несохранённые изменения. Сначала сохраните их, затем откройте предпросмотр.`;
  no auto-save/request occurs, and an explicit save makes the new saved state visible;
- venue switching clears old state immediately, aborts the previous request and ignores late
  responses across both modes, including same-mode switches;
- booking, favorites, venue chat, support, staff call, extension, cart, order and table context are
  absent and generate no mutation traffic.

The Preview smoke does **not** validate Venue Mini App media upload or management. No file picker,
upload endpoint, replace/hide/delete flow or new storage path is part of Guest Preview Phase 2.1.

## Venue Menu Shift Check Phase 1 Quality Gate

Status:
**MENU SHIFT CHECK PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**.

The shift-check block is part of the existing Venue Menu screen. Existing immediate individual
item/option stop-list routes remain unchanged; draft toggles and mass actions must not send
availability mutations before one explicit confirmation.

Required coverage:

- OWNER and MANAGER own-venue allow; STAFF/Guest/Platform-only/foreign venue direct denial;
- two collapsed-by-default task-oriented accordions are mutually exclusive; the category form and
  category details stay compact until explicitly opened;
- normal mode exposes only availability switches with nested options and dirty badges; selection
  checkboxes/actions appear only in the separate mass-selection mode with distinct accessible
  roles/labels;
- category item/option counts, search, unavailable/dirty filters, selected rows, category item
  changes, item option changes and select-all-filtered behavior;
- collapse/reopen preserves the draft; cancel restores backend state; venue switch clears the
  expanded state, draft, selection and pending confirmation context;
- cancel sends no mutation/audit; confirm sends exactly one batch; no-op confirm writes one audit
  with zero changed counts;
- combined maximum 500 changes, duplicate rejection, missing/foreign item/option rejection and
  option/item ownership validation;
- one DB transaction for item updates, option updates and exactly one
  `MENU_SHIFT_CHECK_COMPLETED` audit; every invalid/stale/rollback path leaves zero partial writes
  and zero completion audits;
- expected availability conflict rejects the whole batch with
  `Меню изменилось. Обновите проверку и повторите подтверждение.`;
- audit contains safe actor/venue ids, changed/reviewed counts and bounded changed-id lists, with no
  names, prices, raw Telegram/initData/private/customer data or full request body;
- venue switch/dispose aborts old requests, clears draft/selection and ignores late responses;
- confirmed item/option availability is reflected by Guest menu and revalidated by stale cart
  preview/add-batch;
- existing individual availability routes and Telegram Bot stop-list regression remain green.

Required local commands:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueMenuRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueMenuRepositoryTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestVenueMenuRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestOrderRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*AuditLogRepositoryTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouterTableTokenTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

Recorded local evidence: `VenueMenuRoutesTest`, `VenueMenuRepositoryTest`,
`GuestVenueMenuRoutesTest`, `GuestOrderRoutesTest`, `AuditLogRepositoryTest`,
`TelegramBotRouterTableTokenTest`, isolated `compileKotlin`, `ktlintCheck`, Mini App production
build and the full deterministic browser smoke `100/100` passed. GitHub Actions were green,
staging deploy completed and manual smoke passed for Owner, Manager, Staff/foreign denial, the two
accordion UX, mass mode, draft/cancel/venue isolation, atomic/no-op/stale behavior, safe audit,
Guest availability/stale-cart rejection and Telegram stop-list parity.

### Menu Item Hard Delete Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM HARD DELETE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Regression must preserve this bounded contract:

- existing authenticated Venue Mini App and Telegram item-delete management callers pass the
  authenticated actor plus server-owned `VENUE_MINI_APP` / `TELEGRAM_BOT`; request/query/path/
  callback data never supplies actor or source;
- Owner/Manager own venue are allowed under current `MENU_MANAGE`; Staff, foreign, unaffiliated and
  Platform-only without venue authority are denied without item/promotion disclosure or audit;
- one committed hard delete writes exactly one `MENU_ITEM_DELETED` for `menu_item` / item id in the
  same JDBC transaction as authoritative promotion-reference recheck, current rule version bumps,
  reference cascades and item delete; not-found/repeat/reference/SQL/audit/rollback writes none;
- after the locked reference recheck and before any write, a fixed reward returns HTTP `409` /
  `MENU_ITEM_DELETE_BLOCKED_BY_FIXED_REWARD` with the exact safe next step. Item/reward/rule
  version/status/timestamps and audit stay unchanged on first and repeated attempts;
- purchase-target and choice-allowlist deletion stays allowed. Choice primary pointers are
  deterministically re-homed, empty reward configuration is removed, affected rule versioning and
  exactly-one audit remain atomic;
- Mini App confirmation explains both automatic cleanup and the fixed-reward restriction. Typed
  conflict performs an authoritative refresh, keeps the item, shows no success and never retries
  deletion; cancel sends no request and Staff still has no structural delete control;
- Telegram renders the same actionable typed-conflict copy, never generic database/success copy,
  and preserves current authenticated Owner/Manager success plus Staff denial;
- payload keys are exactly `venueId`, `itemId`, `categoryId`, `source`,
  `affectedPromotionRules`. The nested keys are `totalCount`, `sampleRuleIds`, `omittedCount`,
  `sha256`; ids are deduplicated/sorted, sample is the first 50, and lowercase SHA-256 uses UTF-8
  `v1:` plus the complete sorted set joined by comma. The payload is below 4096 UTF-8 bytes;
- privacy tests exclude names, prices, media, promotion title/config/schedule/reward, raw request,
  callback/initData, Telegram fields, secrets and unrelated PII;
- audit/SQL/reference failure rolls item, promotion state/version and audit back together; existing
  success/error envelopes remain unchanged;
- the existing real-PostgreSQL promotion configuration class deterministically covers delete-first
  parent/rule/item lock order and configuration-first item `NOWAIT` conflict without arbitrary
  sleep. A committed delete has one audit; a failed delete has none; neither has partial state;
- existing promotion calculation, Guest order/bill/History snapshots, shift check, category/option
  mutations and availability policy stay regression-only and unchanged.

Required local commands:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueMenuRepositoryTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueMenuRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenuePromotionRepositoryTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouterTableTokenTest*' --console=plain
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*PromotionConfigurationConcurrencyPostgresTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

`PromotionConfigurationConcurrencyPostgresTest` remains inside the existing mandatory PostgreSQL
CI step; no new class or decorative workflow is needed. Its XML must exist with tests `> 0`,
`skipped=0`, `failures=0`, `errors=0`. Schema verdict is `NO_MIGRATION_EXPECTED`.

Release closure evidence records fully green Actions after rerun of one failed backend job (without
asserting an unverified root cause), staging deploy and passed smoke for exactly these scenarios:
Owner/Manager allowed; Staff denied; Mini App fixed-reward block with actionable copy; Telegram
fixed-reward block without generic DB error; blocked item/reward preserved with zero
`MENU_ITEM_DELETED`; allowed CHOICE item removed while the remaining CHOICE item stayed; exactly one
audit for the allowed delete; confirmation explained side effects/restriction; cancel sent no delete
request; Guest menu and working data remained intact; cleanup completed normally.

### Menu Category Hard Delete Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU CATEGORY HARD DELETE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Regression must preserve this bounded contract:

- the sole repository writer and both existing Mini App/Telegram callers require authenticated
  actor plus server-owned `VENUE_MINI_APP` / `TELEGRAM_BOT`; client payload/query/callback cannot
  control actor/source and no unaudited production overload remains;
- current Owner/Manager own-venue allow and Staff/foreign/unaffiliated denial are unchanged;
- only empty categories delete; non-empty category/items and promotion state remain unchanged;
- authoritative scope/empty check, category-reference snapshot/recheck, promotion parent/rule then
  category locks, bounded summary, current target cleanup/version bump, category delete and exactly
  one `MENU_CATEGORY_DELETED` commit in one transaction. Missing/repeated, denial, reference/
  concurrency, SQL, audit and rollback paths write zero success audit;
- audit failure after production writes restores category, category targets and rule version/
  `updated_at`, leaves audit absent and preserves lifecycle status;
- payload keys are exactly `venueId`, `categoryId`, `source`, `affectedPromotionRules`; summary ids
  are unique/ascending, sample first 50, omitted exact, and lowercase SHA-256 covers UTF-8 `v1:`
  plus the complete sorted set joined by comma. Payload stays below 4096 UTF-8 bytes, stores no full
  unbounded list and has no silent truncation;
- privacy tests exclude names, prices, promotion title/config/schedule/reward, media, raw request/
  callback/initData, Telegram identity, secrets and unrelated PII;
- the existing real-PostgreSQL class deterministically covers delete-first parent/rule/category
  lock order and configuration-first category `NOWAIT` conflict through latches plus `pg_locks`,
  without arbitrary sleep. Committed delete has one audit; failed delete has none; neither has
  partial state;
- item/option delete, price/name/type/update, availability/Shift Check, promotion lifecycle/
  calculation/compatibility, Telegram UX, audit viewer and media remain unchanged.

Release closure evidence for HEAD `0e30a9b` records user-confirmed green Actions, staging deploy and
only these confirmed staging scenarios:

1. Owner deletes an empty category through Venue Mini App.
2. Manager deletes an empty category.
3. Staff is denied.
4. A non-empty category is not deleted and its items remain.
5. A referenced empty category is deleted.
6. Its promotion category target is removed.
7. The affected rule version increases.
8. Rule and promotion lifecycle status do not change.
9. Telegram category delete works for an allowed actor.
10. A repeated attempt creates no second audit.
11. One successful delete creates exactly one audit.
12. Audit actor, source, entity and payload are correct.
13. The payload contains no private data.
14. Guest menu and working data remain intact.
15. Cleanup completes normally.

The existing menu repository/routes, promotion repository, Telegram router, PostgreSQL
configuration concurrency minimum `tests=14 skipped=0 failures=0 errors=0`, compile, lint, Mini App
build and Playwright regression gates remain required. No migration or new workflow was added.

### Menu Option Hard Delete Audit And Atomic Normalization quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION HARD DELETE AUDIT / ATOMIC BASE-PROFILE
NORMALIZATION INCLUDED / DONE / MVP / STAGING-SMOKE-PASSED**.

Regression must preserve this bounded contract:

- Mini App and Telegram direct delete pass only the authenticated actor and server-owned source to
  the one audit-aware repository delete; Owner/Manager own venue succeed while Staff, foreign and
  unaffiliated actors are denied without a mutation, fact oracle or success audit;
- authoritative item/option scope, stable item-then-option locks, final reread, direct delete and
  same-connection `MENU_OPTION_DELETED` insert share one JDBC transaction and commit;
- one Telegram normalization callback invokes one repository transaction, not N methods with
  separate connections. Existing custom/current canonical options are preserved, obsolete standard
  profiles are deleted, missing canonical profiles retain current product fields/order, and each
  physical delete has exactly one audit;
- direct audit failure after the delete restores the option. Failure after several normalization
  deletes/creates or on one of N audit inserts restores the exact initial option set and leaves no
  partial audits or item state;
- not-found/repeated direct delete, normalization no-op, denied/foreign/stale/conflicting, SQL/
  create/audit failure and rollback have zero success audit;
- audit action/entity are exactly `MENU_OPTION_DELETED`, `menu_item_option`, option id. Payload keys
  are exactly `venueId`, `itemId`, `optionId`, `source`; names, prices, media, order/cart contents,
  raw request/callback/initData, Telegram identity, secrets and unrelated PII are forbidden;
- historical option FK becomes null through the current `ON DELETE SET NULL`, while immutable name/
  price snapshots remain readable in active/closed order history. New submit with a deleted option
  receives the current safe validation error and creates no new order rows;
- `VenueMenuOptionNormalizationConcurrencyPostgresTest` uses production repositories/migrations,
  independent connections, deterministic latches and an observed `pg_blocking_pids` plus
  `pg_locks` edge. It covers normalization/normalization, normalization/direct delete,
  canonical-create/normalization, canonical-update/normalization, rename/rename,
  rename/canonical-create and rename/direct-delete with no duplicate canonical profiles, partial
  state or loser audit;
- hookah-section canonical create and actual rename use the compatible item-then-option lock plus a
  final collision check. Non-hookah duplicates and unchanged-name price/availability updates,
  including legacy duplicates, remain allowed. No process lock, idempotency token, unique
  constraint, migration or new workflow is added.

Required focused local commands are the menu repository/routes, Telegram router, `*GuestOrder*`,
`*VenueOrder*`, `*GuestVisitRoutesTest*`, compile, ktlint, Mini App build and full Playwright smoke
selectors listed in the task handoff. The mandatory real-PostgreSQL selector also includes:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test \
  --tests '*GuestTableContextActivationPostgresTest*' \
  --tests '*PromotionConfigurationConcurrencyPostgresTest*' \
  --tests '*VenueStaffMutationConcurrencyPostgresTest*' \
  --tests 'com.hookah.platform.backend.miniapp.venue.menu.VenueMenuOptionNormalizationConcurrencyPostgresTest' \
  --console=plain
```

CI must require exact XML
`TEST-com.hookah.platform.backend.miniapp.venue.menu.VenueMenuOptionNormalizationConcurrencyPostgresTest.xml`
with at least 26 tests and exactly zero skipped/failures/errors. The original hard-delete release
evidence predates later extensions; missing/zero/silently skipped XML fails the current mandatory
PostgreSQL gate and Docker is mandatory. The changed critical route gate
also requires `GuestVisitRoutesTest` so the closed-history nullable-reference regression cannot be
silently omitted.

Recorded local evidence: focused repository, Mini App route, Telegram, Guest order/history, Venue
order, compile and ktlint selectors passed; the combined mandatory PostgreSQL selector produced
`8/0/0/0`, `14/0/0/0`, `2/0/0/0`, `7/0/0/0` for its four exact XML classes; Mini App production
build and Playwright smoke `139/139` passed. Schema verdict: **NO_MIGRATION_EXPECTED**.

For release HEAD `03ae0af`, which matches `origin/main` at this handoff, the user-confirmed evidence
records fully green GitHub Actions, staging deploy and these bounded staging scenarios passed:

1. Mini App Owner/Manager direct option delete.
2. Telegram Owner/Manager direct option delete.
3. Staff denied.
4. Foreign/unaffiliated actors denied under the current contract.
5. Direct delete creates one audit row.
6. Repeated delete creates no second audit row.
7. Audit actor/source/entity/payload are correct.
8. Atomic base-profile normalization completes as one operation.
9. Obsolete profiles are removed.
10. Custom options are preserved.
11. Existing canonical profiles are preserved.
12. Missing canonical profiles are created.
13. Repeated normalization creates neither duplicate profiles nor new delete audits.
14. Historical order retains option name and price snapshots.
15. A stale cart with the deleted option is rejected safely without a new order row.
16. Guest menu and ordinary work data remain intact.
17. Cleanup completed normally.

### Menu Option Create Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION CREATE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Required regression coverage:

- inventory the sole private production `INSERT INTO menu_item_options` writer and all six
  authenticated callers: Mini App direct/bulk; Telegram canonical direct, custom dialog, bulk and
  normalization. No internal/system/legacy writer or unaudited compatibility overload may exist;
- Owner/Manager own-venue success and Staff/foreign/unaffiliated denial on both surfaces. Actor is
  only the Mini App session subject or current authenticated Telegram callback/message user;
  source is server-fixed `VENUE_MINI_APP` / `TELEGRAM_BOT` and cannot come from client/dialog data;
- direct create uses one connection with `autoCommit=false`, authoritative item/category scope,
  item `FOR UPDATE`, option rows `ORDER BY id FOR UPDATE`, DB-current collision recheck, insert,
  generated id, same-connection audit, reread and one commit. Audit failure removes the inserted row
  and produces a safe 503/no false success;
- one add-missing-base-profiles action locks/plans/inserts/audits in one repository transaction and
  canonical order. N committed inserts produce N audits; N=0 produces neither. Any later insert or
  audit failure restores the exact initial option and audit snapshots, preserving custom/current
  canonical rows plus existing price/availability/sort behavior;
- Telegram normalization preserves obsolete deletes, custom/current canonical rows and existing
  delete audits while adding one create audit per physically inserted missing profile. Delete,
  create and both audit families share one transaction; injected failure after multiple writes
  restores the complete pre-operation option/audit snapshots;
- action/entity are exactly `MENU_OPTION_CREATED`, `menu_item_option`, option id. Payload keys are
  exactly `venueId`, `itemId`, `optionId`, `source`. Names/profile values, price/availability,
  item/category names, promotion/cart/order data, raw request/initData/callback/update, Telegram
  identity, media, secrets and PII are forbidden in audit and logs;
- denial, foreign/not-found, canonical collision, duplicate/no-op, insert/audit failure, rollback
  and concurrent loser write zero create audit; no idempotency token is introduced;
- Testcontainers PostgreSQL uses production migrations/repositories, independent connections/PIDs,
  deterministic barriers and observed `pg_blocking_pids` / `pg_locks` edges without arbitrary
  sleep. Coverage includes same-canonical and different-custom direct/direct, direct/bulk,
  bulk/bulk, direct/normalization, bulk/normalization, rename/create collision and delete/create;
  audit count equals committed physical insert count with no duplicate canonical or partial state.

Mandatory CI selectors are `VenueMenuRepositoryTest`, `VenueMenuRoutesTest`,
`TelegramBotRouterTableTokenTest`,
`VenueMenuOptionNormalizationConcurrencyPostgresTest` and full Mini App smoke. Exact XML must exist,
have tests `> 0`, and have zero skipped/failures/errors; the shared current PostgreSQL XML minimum is 44. No new
workflow may replace or silently skip these gates.

Automated/local/CI contract evidence (`tests/skipped/failures/errors` where recorded): repository
`41/0/0/0`, routes `37/0/0/0`, Telegram `538/0/0/0`, route/security `1137`, PostgreSQL
`26/0/0/0` and Mini App E2E `169/169`; `compileKotlin`, `ktlintCheck` and the Mini App production
build passed. Direct, bulk and normalization full rollback, no duplicate canonical rows and
deterministic locking are automated coverage, not manual staging smoke. `git diff --check` remains a
handoff gate. Schema verdict: **NO_MIGRATION_EXPECTED**.

For current release HEAD `0e592ff`, the user confirmed fully green GitHub Actions, staging deploy
and this bounded smoke. Local GitHub CLI did not independently verify Actions because its active
token is invalid. Confirmed staging smoke only:

1. Owner created one option through the Mini App.
2. Exactly one `MENU_OPTION_CREATED` was created.
3. The Mini App audit source was `VENUE_MINI_APP`.
4. Manager created one option through Telegram.
5. Exactly one `MENU_OPTION_CREATED` was created.
6. The Telegram audit source was `TELEGRAM_BOT`.
7. Staff did not receive permission to create options.
8. Bulk add-missing-base-profiles added only missing profiles.
9. Its create-audit count equalled the number of physically created profiles.
10. Custom options remained preserved.
11. Existing canonical profiles and their price and availability were not reset.
12. A repeated bulk wrote zero options and zero create audits.
13. Normalization restored a missing profile.
14. The restored profile wrote exactly one create audit.
15. A repeated normalization wrote zero options and zero create audits.
16. Audit payload contained no names, prices, availability or PII.
17. The working Guest menu was not damaged.
18. Cleanup completed normally.

No rollback/failure injection or concurrency case is claimed as staging smoke. The broader
Menu/Dangerous Action Audit remains `PARTIAL`.

### Menu Item Create Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM CREATE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Required regression coverage:

- writer inventory proves one production `INSERT INTO menu_items` behind required
  `VenueMenuRepository.createItem`, exactly two authenticated callers (Mini App POST and Telegram
  add-item dialog), no automatic option insert and no internal/system/legacy runtime writer. Staging
  seed SQL is operational only;
- Owner/Manager own-venue create succeeds on both surfaces; Staff, foreign, unaffiliated and
  Platform-only actors are denied. Legacy `ADMIN` remains Manager-compatible. Permission is checked
  before category facts. Mini App actor is the session subject; Telegram actor is the present current
  user matching persisted dialog owner. Client/dialog actor/source fields are ignored;
- one repository-owned connection uses `autoCommit=false`, authoritative category scope, category
  `FOR UPDATE`, scope recheck, existing `MAX(sort_order)+1`, item insert, generated id,
  same-connection audit, item reread and one commit. Reorder shares the category lock. Audit failure
  after observable item and audit inserts restores item/category/audit snapshots and surfaces safe
  `503 DATABASE_UNAVAILABLE`/Telegram retry state without false success;
- one committed item row writes exactly one `MENU_ITEM_CREATED`, entity `menu_item`, item id. Payload
  keys are exactly `venueId`, `itemId`, `source`; actor is only the standard actor field. Item name,
  price, currency, availability, type, category id/name, description, sort, media, options,
  promotions, cart/order, raw request/initData/Telegram content, secrets and PII are absent;
- each independent create, including equal names, remains a separate item plus audit. Denial,
  invalid input/scope, not-found, SQL/audit failure and rollback produce zero. No idempotency token,
  unique constraint, migration or business-default/DTO/form/dialog change is introduced;
- Testcontainers PostgreSQL uses production migrations/repositories, independent connections/PIDs,
  deterministic latches and real `pg_blocking_pids` / `pg_locks` evidence without sleep. It covers
  Mini/Mini, Mini/Telegram, create/category-delete `NOWAIT`, create/reorder shared lock and one
  concurrent post-insert audit failure. Committed item count equals create-audit count and no
  unaudited item survives rollback.

Mandatory CI selectors are exact `VenueMenuRepositoryTest`, `VenueMenuRoutesTest`,
`TelegramBotRouterTableTokenTest`, `VenueMenuOptionNormalizationConcurrencyPostgresTest` and full
Mini App smoke. That item-create release recorded minima `44`, `40`, `542`, `31`; current shared
Menu Management minima are repository `51`, routes `43`, Telegram `549`; the current shared PostgreSQL minimum is `44`. Exact JUnit XML must exist
with zero skipped/failures/errors. The PostgreSQL job retains `JAVA_TOOL_OPTIONS=-Dapi.version=1.44`.
No new workflow replaces these gates.

Recorded local evidence: repository `44/0/0/0`, routes `40/0/0/0`, Telegram `542/0/0/0`,
PostgreSQL `31/0/0/0`, `compileKotlin`, `ktlintCheck`, Mini App production build and Playwright
`169/169`. `git diff --check` and clean-scope status remain final handoff gates. Schema verdict:
**NO_MIGRATION_EXPECTED**.

User-confirmed green Actions, staging deploy and bounded smoke passed: Owner Mini App create,
Manager Telegram create, Staff denial, exactly-one safe audits, duplicate-name separate physical rows,
intact item order and working Guest menu, privacy and cleanup. The contract intentionally claims no
extra staging scenario; failure injection and concurrency remain automated evidence.

That item-create release alone did not close item update audits. They are now implemented by the
separate local Menu Management closure below; description/media, Guest order/cart expansion,
promotions and the broader Menu/Dangerous Action Audit remain outside it.

### Venue Menu Management existing-contract closure quality gate

Status: **VENUE MENU MANAGEMENT / EXISTING-CONTRACT AUDIT AND TRANSACTION CLOSURE / DONE / MVP /
STAGING-SMOKE-PASSED**.

Required regression coverage:

- inventory proves `VenueMenuRepository` is the sole production SQL owner and that only the existing
  category create/rename/type/reorder and item rename/price-currency/type/category-move/reorder
  families are in scope; previously closed menu families remain green;
- repository tests assert all nine exact actions/payloads, one per real family delta, no-op timestamp
  stability, duplicate-name semantics, price-only/currency-only/combined cardinality, atomic default
  seeding, exact-set/hash reorders, compound five-family audit cardinality, privacy and rollback;
- Mini App tests prove Owner/Manager success, Staff/foreign/unaffiliated/Platform-only denial before
  entity facts, ignored actor/source spoofing, unchanged DTO/status, safe `503` and no route-side
  duplicate audit. Mini App source is always `VENUE_MINI_APP`;
- Telegram tests prove Owner and Manager category create/rename/type parity, authenticated atomic
  default seeding, item rename/price/type, Staff/foreign denial, current-user/dialog-owner equality,
  `TELEGRAM_BOT`, retry preservation and no false success/dialog clear on database/audit failure;
- Guest/order regression proves current menu and new order batches use current authoritative
  name/price while existing order/bill/history snapshots remain immutable; pricing, promotions,
  stale-cart and idempotency behavior do not change;
- the 40-case Testcontainers PostgreSQL class uses production migrations/repositories, independent
  connections/PIDs, deterministic latches and real `pg_blocking_pids`/`pg_locks` evidence. It covers
  create-vs-seed, category update-vs-reorder, category reorder-vs-item create, compound item
  update-vs-Telegram type, move-vs-source/destination reorder, item reorder-vs-create/delete and
  compound/reorder audit-failure rollback. No arbitrary sleep is evidence.

For that Menu Management release, mandatory focused counts were repository `51`, routes `43`,
Telegram `549`, Guest routes `61` and menu PostgreSQL `40`, each with exact JUnit XML and
`skipped=0`, `failures=0`, `errors=0`. The
existing CI route/security and five-suite PostgreSQL parsers must fail missing, zero/below-minimum,
skipped, failed or errored XML; Docker and full Mini App smoke remain mandatory. That release's
recorded PostgreSQL minimum vector was `8 / 14 / 2 / 40 / 9`; the current shared minimum is recorded
in the bootstrap gate below. No workflow or migration is added.

Mandatory local commands include the focused repository/routes/Telegram/Guest selectors, the exact
current route/security selector, the exact five-class PostgreSQL selector with
`JAVA_TOOL_OPTIONS=-Dapi.version=1.44`, `compileKotlin`, `ktlintCheck`, Mini App production build,
full Playwright smoke, `git diff --check` and `git status --short`. The user confirmed green Actions,
staging deploy and the consolidated manual Menu Management smoke for this release. Future runtime
changes still require their own green Actions, staging deploy and bounded manual smoke; this local
evidence does not make the overall product production-ready.

Recorded local validation: repository `51/0/0/0`, routes `43/0/0/0`, Telegram `549/0/0/0`, Guest
routes `61/0/0/0`, exact route/security `1164/0/0/0`, menu PostgreSQL `40/0/0/0`, and exact
five-suite PostgreSQL `73/0/0/0` with vector `8 / 14 / 2 / 40 / 9`. Standalone `compileKotlin`,
`ktlintCheck`, Mini App production build and full Playwright `169/169` passed. No skipped, failures
or errors were accepted.

### Shared Initial Menu Bootstrap release quality gate

Status: **VENUE MENU ONBOARDING / SHARED INITIAL MENU BOOTSTRAP / DONE / MVP /
STAGING-SMOKE-PASSED**.

Required regression coverage:

- repository empty/partial/normalized/complete cases prove exact `Кальянное меню`, `Напитки`,
  `Кухня` order with explicit `OTHER`, preservation of existing/custom rows and items/options,
  one audit per physical insert, repeat row/timestamp/audit no-op, privacy and full rollback;
- Mini App routes prove Owner/Manager own-venue success, Staff/foreign/unaffiliated/Platform-only
  denial, ignored actor/source spoofing, bounded `{venueId}`, safe `503`, no duplicate route audit
  and an unchanged read-only GET;
- Telegram proves the shared seed source, current actor, `TELEGRAM_BOT`, repeat no-op, denial and
  failure without false success; onboarding/connection tests prove approval/linking alone seed zero;
- deterministic Testcontainers PostgreSQL proves Mini App vs Telegram, Mini App vs Mini App,
  bootstrap vs ordinary category create, bootstrap vs reorder and partial audit failure. It uses
  production migrations/repository, independent connections/PIDs, latches and observed
  `pg_blocking_pids`/`pg_locks`, with no arbitrary sleep as evidence;
- deterministic Playwright proves empty-first mutation-before-GET with no empty flash, repeat,
  partial/custom preservation, actionable bootstrap and GET retry, stale venue/account response
  isolation and Staff no-mutation/no-new-authority behavior.

Recorded local evidence is repository `54/0/0/0`, routes `46/0/0/0`, Telegram `551/0/0/0`,
onboarding/connection `18/0/0/0` and menu PostgreSQL `44/0/0/0`. The exact route/security selector
passed `1190/0/0/0`; the exact five-suite PostgreSQL selector passed `77/0/0/0` with vector
`8 / 14 / 2 / 44 / 9`. Standalone `compileKotlin`, `ktlintCheck`, Mini App production build and full
Playwright `176/176` passed. All accepted XML has zero skipped, failures and errors.

The existing route/security gate also requires onboarding/connection XML with a minimum of `18`;
repository `54`, routes `46`, Telegram `551` and menu PostgreSQL `44` minima are retained. Missing,
below-minimum, skipped, failed or errored XML still fails the existing gates. No workflow or migration
was added. The user confirmed green GitHub Actions for the release HEAD, staging deploy, Mini
App-first and Telegram-first parity, repeat with zero duplicate rows/audits, partial/custom menu
preservation, Staff denial, approval remaining non-seeding and successful cleanup. Failure injection
and deterministic contention remain automated evidence rather than staging operations. This closes
only the shared bootstrap and does not mark broader onboarding or the product production-ready.

### Current P2/P3 finding process and registry

Every unresolved P2/P3 must have one stable ID and one canonical entry with: area, observed evidence,
user/runtime risk, smallest sufficient fix, the trigger or release boundary that makes it required,
and status. `PROJECT_STATUS.md` carries only the short current index. Status meanings are: `OPEN`
(accepted, not yet inside an active release boundary), `IN_NEXT_EPIC` (mandatory for that bounded
epic), `BLOCKED` (external decision/evidence named in the entry) and `DONE` (fix plus required evidence
recorded). Do not close a finding from intent, a code comment or an unrelated green suite.

#### MENU-CONC-001

- Area: structured-menu item move/update concurrency.
- The source category hint is non-locking. After acquiring the sorted category locks, the repository
  rereads the item by venue and ID under a row lock. A changed source rolls the request back with
  the existing retryable `503 DATABASE_UNAVAILABLE`. A missing or foreign item keeps not-found.
- `VenueMenuOptionNormalizationConcurrencyPostgresTest` observes the real PostgreSQL lock edge
  while an edit waits for a move. It covers a retained and a removed source category, exactly one
  committed move audit, zero loser writes/audits, and a later successful retry that keeps the new
  category. It also checks missing and foreign item/category inputs.
- Status: `LOCAL VERIFIED / CI AND STAGING PENDING`.

#### MENU-TEST-002

- Area: category create/seed/compound/reorder rollback tests.
- Category reorder is covered by `VenueMenuRepositoryTest`. Before throwing after the audit insert,
  the test reads the new order, changed timestamps and exact audit delta on the writer connection.
  After rollback an independent connection sees the complete original row and audit snapshots.
- The category create, seed and compound-update cases retain their existing rollback checks.
  Adding the equivalent same-connection pre-failure assertions to those cases remains open.
- Status: `PARTIAL / CATEGORY REORDER COVERED`.

#### BOOTSTRAP-QA-001

- Area: shared menu PostgreSQL CI/docs gate.
- Evidence: `.github/workflows/ci.yml` and the release XML contract require `44`, while several QA
  sentences still called `40` the current shared minimum after the bootstrap cases were added.
- Risk: a handoff could select too few cases or treat a below-current XML result as acceptable.
- Minimal fix: current/shared/mandatory references use `44` and vector `8 / 14 / 2 / 44 / 9`;
  explicitly historical Menu Management results may retain their recorded `40`.
- Required trigger/release boundary: this docs-only release handoff.
- Status: `DONE`.

#### BOOTSTRAP-TEST-002

- Area: Telegram onboarding-entry regression.
- Evidence: `TelegramBotRouterVenueConnectionRequestFlowTest` now creates/links through the shared
  contract, directly dispatches `owner_venue_onboarding_entry` for the linked Owner, verifies the
  venue card and asserts zero `createMissingCategories`/`createCategory` calls.
- Risk: callback routing could later seed categories or bypass the explicit first-management-entry
  contract without failing the approval/linking tests.
- Minimal fix: implemented by the direct callback regression above.
- Required trigger/release boundary: mandatory in `PLATFORM & VENUE ONBOARDING / OWNERSHIP COCKPIT`
  before runtime release.
- Status: `DONE`; keep it in the mandatory Telegram release selector.

#### ONBOARDING-H2-001

- Area: legacy H2 request-status constraint fidelity.
- Evidence: H2 V36 created an unnamed inline `status IN ('NEW')` check, while V38 drops only the
  PostgreSQL-style canonical constraint name. A fresh empty H2 migration can finish but retains the
  legacy check, so a canonical `PENDING` insert is rejected; migrating a database that contains a
  `NEW` row can fail during the V38 backfill. The onboarding H2 suites therefore use an explicit
  test fixture that migrates to V37, discovers/drops the actual legacy check through metadata and
  then continues normal Flyway. PostgreSQL V36/V38 and the mandatory Testcontainers suite do not
  have this defect.
- Risk: packaged H2 dev runtime cannot reliably write/migrate canonical onboarding rows, and a
  generic empty-schema module test can miss the retained check.
- Minimal fix: in a separately approved migration-maintenance boundary, add a forward-only H2
  repair plus a packaged-runtime regression; never edit the checksum of applied V36.
- Required trigger/release boundary: before relying on packaged H2 for onboarding or the next H2
  migration-maintenance release. It is not a PostgreSQL duplicate/create-link prerequisite.
- Status: `OPEN`.

#### ONBOARDING-TG-CONFIRM-001

- Area: Telegram confirmation UX for consequential onboarding actions.
- Evidence: the legacy applicant cancel and Platform reject/close/create callbacks execute their
  current mutation on the first callback. This epic preserves that Telegram UX as required, while
  the new Mini App surfaces use explicit confirmation copy.
- Risk: an accidental Telegram tap can cancel/reject/close a request or start create/link without a
  second confirmation screen; backend RBAC, state CAS and atomic rollback still prevent authority or
  partial-write escalation.
- Minimal fix: in a separately approved Telegram onboarding UX boundary, keep compatibility
  callbacks but make the first tap show consequences and a distinct final confirmation callback;
  prove the first tap writes nothing and preserve the four-state model.
- Required trigger/release boundary: with the next Telegram onboarding destructive-action UX change;
  it is not a shared-writer, duplicate-submit or create/link prerequisite.
- Status: `OPEN`.

#### ONBOARDING-DECISION-RETRY-001

- Area: response-loss recovery for request decision/cancel/close mutations.
- Evidence: mutations are serialized, transactional and truthfully audited, but after a committed
  response is lost, repeating the same approve/reject/cancel/close action can return current-state
  conflict and leave the client on its retry error until an authoritative reload. Submit and
  create/link already have the stronger idempotent replay contract required by this epic.
- Risk: an operator/applicant can briefly see stale failure copy after the requested state was
  committed; this does not create duplicate or partial database state.
- Minimal fix: either make same-target replay return the authoritative current record with zero
  duplicate audit, or make clients refresh and explain the committed current state after conflict.
- Required trigger/release boundary: with the next request decision/cancel retry-contract or client
  mutation UX change; it is not a create/link recovery prerequisite.
- Status: `OPEN`.

#### ONBOARDING-FIRST-VENUE-001

- Area: Telegram acquisition and first-applicant Platform create/link.
- Evidence: a server-authenticated Telegram user with zero OWNER memberships sees the application
  entry, submits through the shared writer, and produces zero venue/member/link/selection/menu writes
  before Platform action. Platform create/link initializes the existing commercial-account default,
  one DRAFT and exactly one OWNER membership atomically; retry returns that link.
- Status: `DONE`; keep the first-user repository, Telegram and PostgreSQL regressions mandatory.

#### ONBOARDING-APPLICATION-EQUIVALENCE-001

- Area: logical application equivalence across Telegram, Venue Mini App and PostgreSQL.
- Evidence: production normalization and tests use one exact tuple: normalized venue name, city,
  contact and optional comment. Exact `PENDING`/`APPROVED`-unlinked retry returns the authoritative
  row with zero insert/audit; any distinct tuple field creates another request; rejected/cancelled
  rows do not block. Deterministic independent-connection PostgreSQL tests cover simultaneous same
  and distinct cross-surface submissions.
- Status: `DONE`; no applicant-only uniqueness, process mutex, migration or unique constraint exists.

#### ONBOARDING-ROUTE-COVERAGE-001

- Area: Platform production-path route/RBAC/privacy/projection gate.
- Evidence: `PlatformOnboardingRoutesTest` runs through `Application.module()` and covers request
  list/detail/decisions/close/terms/create-link/retry/failures, every non-Platform role, spoofed
  authority fields, exact safe DTOs, venue city/all active operational owners and owner portfolio
  list/detail graphs.
- Status: `DONE`; exact CI XML minimum is `15` with zero skipped/failure/error.

#### ONBOARDING-UX-A11Y-001

- Area: onboarding/ownership form and async-state accessibility.
- Evidence: every new form/filter control has an associated label; stable polite status and assertive
  error live regions expose loading/mutations; status is textual; focused browser tests assert focus
  after submit/error/cancel/back and account-isolated late responses.
- Status: `DONE`; retain the focused ownership onboarding browser scenarios in full smoke.

#### ONBOARDING-TG-LEGACY-STATE-001

- Area: persisted Telegram direct-create dialog compatibility.
- Evidence: actual incoming messages are dispatched from each persisted
  `OWNER_VENUE_CREATE_WAIT_NAME`, `OWNER_VENUE_CREATE_WAIT_CITY` and
  `OWNER_VENUE_CREATE_WAIT_ADDRESS` state; each state is cleared, the shared application dialog stays
  usable, and draft/member/link/selection/menu writers remain at zero calls.
- Status: `DONE`; retain the regression in `TelegramBotRouterTableTokenTest`.

#### ONBOARDING-CANON-UNICODE-001

- Area: Unicode-aware canonical application tuple.
- Evidence: the production tuple keeps NFKC, Unicode White_Space collapse, trim,
  `Locale.ROOT` lowercase and blank optional comment normalization. Repository-path tests cover NEL
  U+0085, the complete Unicode White_Space code-point set, NFKC-compatible forms, blank comment and a
  genuinely distinct non-whitespace character with exact physical request and audit cardinality;
  PostgreSQL cross-surface retry also includes NEL.
- Status: `DONE`; retain the repository and PostgreSQL regressions in their mandatory selectors.

#### ONBOARDING-VENUE-ROUTE-COVERAGE-001

- Area: Venue Mini App production-route onboarding coverage.
- Evidence: `VenueOnboardingRoutesTest` runs through `Application.module()` and production
  route/service/repository boundaries for canonical retry, a distinct second application,
  client-field spoof resistance, safe database/audit failure, approved-unlinked replay and the full
  Manager/Staff/foreign/Platform-only denial matrix.
- Status: `DONE`; exact CI XML minimum is `8` with zero skipped/failure/error.

#### ONBOARDING-PG-FIRST-APPLICANT-001

- Area: real first-ever applicant PostgreSQL create/link evidence.
- Evidence: the dedicated fixture starts with only applicant and Platform Owner users and zero
  account/venue/membership/subscription/link/selection/menu state. Deterministic independent waiter
  PIDs prove applicant-lock contention; concurrent create/link commits one default-limit-`1`
  commercial account, one DRAFT, one OWNER membership, one settings/subscription/link/audit set,
  leaves selected venue state unchanged and seeds no menu categories. The retry returns the same
  authoritative venue.
- Status: `DONE`; exact PostgreSQL XML minimum is `7` with zero skipped/failure/error.

#### ONBOARDING-A11Y-CREATE-LINK-FOCUS-001

- Area: Platform create/link focus restoration.
- Evidence: after both first create/link and linked idempotent replay, the rendered venue-detail
  heading has a stable target and receives programmatic focus; deterministic browser assertions
  verify its exact accessible name and prevent focus from remaining on the removed action.
- Status: `DONE`; retain both focused create/link scenarios in full Mini App smoke.

#### ONBOARDING-OWNER-PLURAL-001

- Area: Russian venue-count pluralization.
- Evidence: the shared venue-count formatter is used by owner list cards and owner detail summary;
  focused browser assertions cover `1`, `2`, `5`, `11`, `21`, `22` and `25`.
- Status: `DONE`; retain the focused pluralization scenario in full Mini App smoke.

### Platform & Venue Onboarding / Ownership Cockpit quality gate

Status: **PLATFORM & VENUE ONBOARDING / OWNERSHIP COCKPIT / DONE / MVP /
STAGING-SMOKE-PASSED** for release HEAD `e35def99ea8429462e5fdaaeee914f57da72e775`.
The automated gate below remains regression evidence. The user confirmed fully green GitHub Actions,
staging deploy, completion of the consolidated smoke and cleanup; local GitHub CLI authentication is
invalid, so Actions are recorded as user-confirmed rather than independently queried here.

- Shared repository tests cover the production canonical tuple, exact-versus-distinct cross-surface
  submit, exact no-op audit behavior, rejected/cancelled reuse, first-user submit/edit/cancel with
  zero operational writes, quota rejection/audit rollback, create/link retry, one DRAFT/OWNER
  membership/settings/link/audit set and zero menu categories.
- `VenueOnboardingRoutesTest` covers active Owner own scope, applicant isolation and Manager/Staff/
  unaffiliated/Platform-only denial for the Venue Mini App additional-venue entry.
- `PlatformOnboardingRoutesTest` covers the production module request list/detail/approve/reject/
  close/terms/create-link routes, invalid/not-found/database/audit failures, exact safe DTOs, the
  complete non-Platform denial matrix, venue city/all active operational owners and one-to-many/
  many-to-one owner projections.
- `VenueOnboardingConcurrencyPostgresTest` is mandatory with minimum `7`: observed-lock Telegram/
  Mini App exact submit produces one request/audit, distinct submissions both commit on independent
  connections, approve/reject has one truthful winner, concurrent Platform create/link produces one
  venue/membership/settings/link/audit set, and first applicants submit/link without a prior OWNER
  membership. The mandatory PostgreSQL vector is `8 / 14 / 2 / 44 / 9 / 7` (total minimum `84`). Missing/
  below-minimum/skipped/failed/errored XML remains a hard CI failure.
- Telegram regression exposes first-venue application to a zero-membership authenticated user, keeps
  `owner_quota_create_start` as an alias, dispatches all three persisted legacy states, proves zero
  direct draft/membership/link/selection/menu writers and keeps account/limit-request behavior.
- The exact route/security aggregate passed `1247 / 1247 / 0 / 0 / 0`
  (discovered / executed / skipped / failures / errors). Measured focused counts are repository
  `13`, Venue routes `8`, Platform onboarding routes
  `15`, Telegram connection flow `18`, Telegram table/legacy state `552`, Telegram keyboards `169`
  and PostgreSQL onboarding concurrency `7`. Exact CI minima remain repository `11`, Venue routes
  `8`, Platform onboarding routes `15`, Telegram `18 / 552 / 169` and PostgreSQL onboarding `7`;
  skipped/failure/error or missing XML fails the gate.
- Full Mini App smoke retains deterministic Venue ownership cards/explicit selection, exact
  double-submit, distinct second venue, approved-unlinked exact retry, account/late-response
  isolation, edit/cancel/reject/close/Platform denial and focused labels/live-region/focus assertions.
  The deterministic local run passed `191 / 191`, including ownership onboarding `15 / 15`.

**Guest Mini App first-application coverage (local, HT-GUEST-FIRST-VENUE-ONBOARDING-01)**

- Run `VenueOnboardingRoutesTest` for an authenticated first applicant, private reads, canonical
  retry and a single submit audit, bounded input, rate limits, and Platform approval through DRAFT
  creation and OWNER assignment. Retain the repository, Telegram, Platform and PostgreSQL suites above.
- Run the Playwright cases matching `guest venue application` in Chromium and WebKit. They cover
  both entrances, disclosure, Browser/Telegram Back across reload, failed submission and retry,
  fresh opening, all four statuses and a linked cabinet with changing membership or visit state.
  Check the actual selected venue and dashboard request with STAFF and OWNER memberships, an
  ended QR launch across reload, the B2B URL and History during a change of table, and a new
  submission following OWNER revocation. Keep the full Chromium guest/QR/cart/order and
  Venue/Platform smoke as the regression gate.
- Run `guest context continuity` in Chromium and WebKit for the shared tab, loss or expiry of
  the last scanned table, browse/visit separation, active-session mode guard and bot chat fallback.
  `GuestTableResolveAvailabilityPostgresTest` checks exact versus ranked discovery, tab membership,
  closed orders and read-only restoration using authenticated Ktor requests.
- Device acceptance still requires checking the catalog, keyboard and native Back in Telegram on
  iOS/Android against an explicitly authorized test environment.

Consolidated staging smoke:

1. An authenticated Telegram user with zero OWNER memberships sees and submits a first-venue
   application. Existing Owner with one/multiple venues uses Telegram or Venue Mini App; Manager/
   Staff/foreign/Platform-only direct Venue ownership routes are denied before facts.
2. Telegram-first and Mini-App-first exact submit, including exhausted quota, create one logical
   request and zero venue/member/link/menu rows. A distinct canonical payload creates a second row;
   rejected/cancelled history does not block it.
3. Pending edit/cancel and applicant isolation work; only the four canonical statuses appear.
4. Legacy quota callback and each of the three persisted legacy direct-create states enter the
   usable shared application flow with zero direct writes and no selected-venue change.
5. Platform tabs list safe request detail, city/all co-owners and operational-owner portfolios; no
   primary-owner label or private/raw Telegram/provider fields appear.
6. Approve/reject/close and commercial terms are explicit. Approval alone creates no venue,
   membership, selector entry or menu category.
7. Insufficient quota at create/link leaves the approved request unlinked with no partial state;
   after Platform adjusts the existing limit, retry succeeds once.
8. Successful first-applicant create/link uses the existing commercial account default limit of one
   and yields one DRAFT, active OWNER membership, commercial settings and request link; repeat returns
   the same venue and emits no duplicate success notification/audit.
9. Owner sees the new venue only after authoritative membership refresh and selects/opens it
   explicitly; link does not auto-select. The direct onboarding callback still seeds no menu.
10. Existing quota-pilot venues/memberships and current account/limit-request management remain
    unchanged. Existing direct Platform ownerless DRAFT creation remains available.

Recorded outcome: all ten scenarios passed. In particular, first-user Telegram and additional-venue
Mini App applications worked; exact retry created no duplicate and a different application remained
separate; Platform Owner saw requests, venues and owners; create/link produced exactly one venue and
OWNER membership; selected venue did not change automatically; the legacy quota-direct path used the
shared application flow; multi-owner/portfolio projections worked; the first-ever applicant received
baseline limit `1`; applicant/actor/source stayed server-derived; cleanup passed.

### Menu Option Rename Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION RENAME AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Regression must preserve this bounded contract:

- Venue Mini App Owner and current allowed Manager behavior produce one audit for a real rename;
  Staff, foreign and unaffiliated denial produce zero. Telegram success records the current
  authenticated message user with server-owned `TELEGRAM_BOT`; absent/mismatched identity fails
  closed. Neither client surface supplies actor/source.
- The repository's item lock, ascending option locks, DB-current reread/canonical collision check,
  compound row update and same-connection audit use one JDBC transaction. Audit failure restores
  name, price and availability and leaves zero audit.
- Action/entity are exactly `MENU_OPTION_RENAMED`, `menu_item_option`, option id. Payload keys are
  exactly `venueId`, `itemId`, `optionId`, `oldName`, `newName`, `source`. Raw request/callback/
  initData, Telegram identity, prices, availability, canonical values, media and unrelated PII are
  forbidden.
- Exact-name no-op/retry, price-only, availability-only, not-found, collision, denial, SQL/audit
  failure and rollback write zero rename audit. Compound name+price/availability preserves its
  existing response and atomic field behavior but writes only one rename audit.
- Existing hookah canonical normalization, self-exclusion, non-hookah duplicate behavior,
  historical order snapshots and future-submit current-value resolution stay unchanged.
- The option-rename release recorded 26 PostgreSQL tests; the shared current 44-test class retains deterministic rename versus rename, distinct and
  same-target price updates, atomic base-profile normalization, canonical create and direct delete
  in addition to the released normalization regressions. It uses observed blocking/locks and no
  arbitrary sleep.

Focused repository, route, Telegram and Guest/order/history selectors, `compileKotlin`,
`ktlintCheck`, Mini App build and Playwright `139/139` passed locally. The mandatory PostgreSQL XML
result recorded for that released rename slice is `8/0/0/0`, `14/0/0/0`, `2/0/0/0`, `7/0/0/0`;
the current option-class CI minimum is 44 after the shared bootstrap closure. Green Actions, staging
deploy and bounded cross-surface
RBAC/audit/privacy/concurrency/history smoke are recorded functionally passed; schema verdict is
**NO_MIGRATION_EXPECTED**. That rename slice does not itself close option create or availability;
option create has its separate release-closed contract, while item mutations, broader audit and
media remain open.

### Menu Option Price Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION PRICE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Regression must preserve this bounded contract:

- Owner and current allowed Manager update an own-venue option through the authenticated Mini App;
  Staff, foreign and unaffiliated actors are denied. Actor is the session subject and source is the
  server-owned `VENUE_MINI_APP`; actor/source-like body, query, path or client metadata are ignored
  and cannot influence audit authority. Telegram has no option-price writer.
- The repository uses the non-locking option-to-item hint, item `FOR UPDATE`, all item options in
  ascending id `FOR UPDATE`, DB-current target reread, conditional rename collision check, compound
  name/price/availability update, same-connection rename, price and availability audits and one
  commit. Any SQL/audit failure restores the full row including `updated_at` and all audit families.
- One real committed delta change writes exactly one `MENU_OPTION_PRICE_CHANGED` for entity
  `menu_item_option` / option id. Exact-price no-op/retry, name-only, availability-only, denied,
  foreign, missing, collision, failed and rolled-back paths write zero price audit.
- Price-only writes only price audit; name-only keeps exactly one rename audit; availability-only
  writes only availability audit. Name+price writes one independent audit of each family, and a real
  availability delta adds its own audit while all fields remain atomic. Existing response DTO is unchanged.
- Price payload keys are exactly `venueId`, `itemId`, `optionId`, `oldPriceDeltaMinor`,
  `newPriceDeltaMinor`, `source`. Names, availability, canonical values, promotion/cart/order
  contents, raw request/initData, Telegram fields, media, secrets and unrelated PII are forbidden.
  Rename payload continues to contain only its existing allowlist.
- Existing integer/minor-unit validation, zero-delta allowance, request/response/UI parsing,
  currency and rounding remain unchanged. Stale client/cart price is not authority: submit resolves
  the current available DB option, persists the current delta snapshot and never rewrites older
  `price_delta_minor_snapshot` rows.
- The production Testcontainers PostgreSQL class uses independent connections, deterministic
  latches and a confirmed blocking edge without arbitrary sleep. Its current 44 tests prove truthful
  price-versus-price ordering, same-target loser no-op, price versus rename, direct delete and atomic
  normalization, plus no partial compound updates or extra loser audits.

Mandatory CI keeps the existing exact selectors/XML for `VenueMenuRepositoryTest`,
`VenueMenuRoutesTest`, `GuestOrderRoutesTest`, `GuestVisitRoutesTest` and
`VenueMenuOptionNormalizationConcurrencyPostgresTest`. The current option PostgreSQL XML minimum is 44;
all critical XML must have tests `> 0` and exactly zero skipped/failures/errors.

Recorded automated evidence: all four focused repository/route/order/history selectors, the nine-test
PostgreSQL selector (`9/0/0/0`), `compileKotlin`, `ktlintCheck`, Mini App production build and full
Playwright smoke `152/152` passed. `git diff --check` passes. No migration or workflow was added.
For current release HEAD `0489a2f`, the user confirmed fully green GitHub Actions, staging deploy and
only this bounded staging smoke:

1. Price-only change succeeds.
2. Price-only change creates one `MENU_OPTION_PRICE_CHANGED`.
3. Price-only change creates no `MENU_OPTION_RENAMED`.
4. Repeating the same price creates no new price audit.
5. Name plus price saves atomically.
6. Name plus price creates one rename audit and one price audit.
7. A stale client price is not authority at checkout.
8. The server applies the current price or safely requires reconfirmation.
9. The working menu and data remain intact.
10. Cleanup completes normally.

Existing and new order snapshot preservation is confirmed automated coverage only; it is not asserted
as a separate staging smoke scenario. The broader Menu/Dangerous Action Audit remains `PARTIAL`.

### Menu Option Availability Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION AVAILABILITY AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Required regression coverage:

- direct Mini App Owner/Manager/Staff allow under `MENU_AVAILABILITY_MANAGE`; foreign/unaffiliated
  denial; compound PATCH remains `MENU_MANAGE` for Owner/Manager and Staff denial;
- Mini App actor is the authenticated session subject, Telegram actor is current callback user and
  sources are server-owned `VENUE_MINI_APP` / `TELEGRAM_BOT`; client actor/source/callback metadata
  cannot override them or enter payload;
- one real direct true→false or false→true writes exactly one
  `MENU_OPTION_AVAILABILITY_CHANGED`; exact/repeated no-op, name-only, price-only, denial,
  foreign/not-found, collision, SQL/audit failure and rollback write zero;
- action/entity are exact and payload keys are only `venueId`, `itemId`, `optionId`,
  `oldIsAvailable`, `newIsAvailable`, `source`, excluding names, prices, canonical/promotion/order/
  cart data, raw request/initData, Telegram identity/update, media, secrets and unrelated PII;
- compound availability-only, name+availability, price+availability and all-fields cases write one
  audit for each actually changed family; availability-audit failure restores row fields,
  `updated_at` and every audit row;
- Shift Check common/individual/mixed/no-op/retry/stale paths add zero per-option availability audit
  and preserve only the current single `MENU_SHIFT_CHECK_COMPLETED` success contract;
- Telegram Owner/Manager/Staff current allow, denial, exact current actor/source, no-op and database/
  audit failure without false success; callback payload is excluded;
- disabled option rejection for new order, stale preview/submit safety, successful re-enable under
  current server validation and immutable historical option snapshots;
- Testcontainers PostgreSQL production migrations/repository, independent connections, deterministic
  latches and observed blocking without arbitrary sleep for direct/direct, direct/compound, both
  direct/Shift Check orders, direct/delete and direct/normalization. XML is exactly required,
  tests `>= 40` in the shared extended class, skipped/failures/errors zero.

Required local commands are the focused `VenueMenuRepositoryTest`, `VenueMenuRoutesTest`,
`TelegramBotRouterTableTokenTest`, `GuestOrderRoutesTest`, `*MenuShiftCheck*`,
`VenueMenuOptionNormalizationConcurrencyPostgresTest`, compile, ktlint, Mini App build and full e2e
smoke selectors documented in the current implementation handoff. No workflow or migration is added;
the existing mandatory PostgreSQL CI gate minimum is now 44 after the shared bootstrap closure.

### Menu Item Availability Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM AVAILABILITY AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Release closure evidence is bounded: the user confirmed green Actions for current release HEAD
`db08916`, a staging deploy and this smoke only—Owner toggles a test item off/on with truthful audit;
Staff changes availability but cannot compound-edit name/price/type; Telegram toggle works with
`TELEGRAM_BOT`; Shift Check changes availability, writes one aggregate audit and no per-item audit;
Guest cannot order an unavailable item, can order after re-enable, and working menu/cart plus normal
cleanup remain intact. GitHub CLI could not independently query Actions because its active token is
invalid. This is not staging evidence for failure injection, raw SQL or other unobserved scenarios.

Required regression coverage:

- inventory every `menu_items.is_available` writer/caller: Mini App direct and compound, all
  Telegram detail/root stop-list callbacks, Shift Check common/individual/mixed, create, delete and
  any system/legacy/direct SQL path; create has no old value and Shift Check stays aggregate-only;
- direct Owner/Manager/Staff allow under `MENU_AVAILABILITY_MANAGE`; compound item PATCH remains
  Owner/Manager `MENU_MANAGE`; Staff compound and Shift Check are denied under current runtime RBAC;
- Mini App session subject and current Telegram callback user are the only actors; source is fixed
  server-side to `VENUE_MINI_APP` / `TELEGRAM_BOT`, never accepted from client input;
- true→false and false→true each persist exactly one `MENU_ITEM_AVAILABILITY_CHANGED` with entity
  `menu_item` / item id and exact payload keys `venueId`, `itemId`, `oldIsAvailable`,
  `newIsAvailable`, `source`; privacy denylist covers item/category metadata, prices/currency,
  options/promotions/cart/order, request/initData, Telegram identity/update, media, secrets and PII;
- same-state/repeated, metadata-only, denial, foreign/not-found, stale/collision, SQL/audit failure
  and rollback write zero item audit; direct no-op leaves `updated_at` unchanged;
- availability-only and metadata+availability compound PATCH write one availability audit only;
  all co-submitted fields and audit rows commit or roll back together, without item metadata audits;
- audit failure after the SQL update restores availability, `updated_at`, compound fields and all
  audit rows; route and Telegram surfaces return no false success;
- common, individual, mixed and no-op Shift Check success writes exactly one existing
  `MENU_SHIFT_CHECK_COMPLETED` and zero item availability audits; stale/failure writes no success;
- Guest disabled item returns `ITEM / UNAVAILABLE`, stale preview remains read-only, stale submit
  creates no authoritative order writes, re-enable recovers, neighboring lines and immutable
  historical name/price snapshots remain intact, and payload-bound idempotency is unchanged;
- Testcontainers PostgreSQL uses production migrations/repositories, independent connections,
  deterministic latches and an observed real blocking edge without arbitrary sleep for item
  direct/direct, direct/compound, both direct/Shift Check orders and delete/direct. Guest
  availability-vs-submit remains a separate required PostgreSQL edge.

Mandatory CI selectors remain `VenueMenuRepositoryTest`, `VenueMenuRoutesTest`,
`TelegramBotRouterTableTokenTest`, `GuestOrderRoutesTest`, the Shift Check cases embedded in the
first two classes, `VenueMenuOptionNormalizationConcurrencyPostgresTest`,
`GuestOrderIdempotencyConcurrencyPostgresTest` and full Mini App smoke. Exact local XML is
repository `36/0/0/0`, routes `31/0/0/0`, Telegram `535/0/0/0`, Guest routes `61/0/0/0`, menu
PostgreSQL `20/0/0/0` and Guest PostgreSQL `9/0/0/0` for that release slice; the current shared
menu minimum is 44. Existing CI parsing must fail missing/zero,
skipped, failures or errors. No new workflow or migration is allowed.

Non-blocking future hardening, not a release defect: assert raw `updated_at` before/after an injected
availability-audit failure; and hold the item lock while a real PostgreSQL Guest submit reaches an
observed `pg_blocking_pids` / `pg_locks` wait, then assert an allowed serial outcome.

### Guest Cart Stale Menu Selection Recovery quality gate

Status: **GUEST CART STALE MENU SELECTION RECOVERY / REMOVED OR UNAVAILABLE ITEMS AND OPTIONS /
PAYLOAD-BOUND IDEMPOTENCY + ATOMIC REJECTION / DONE / MVP / STAGING-SMOKE-PASSED**;
**ITEM-LEVEL ACTION AND COPY POLISH / DONE / MVP / STAGING-SMOKE-PASSED**. Schema contract remains
the additive PostgreSQL `V123` / H2 `V124` nullable `request_fingerprint VARCHAR(80)` with no
backfill or global unique constraint.

Required regression coverage:

- preview and final add-batch share the same authoritative item existence, venue/category scope,
  item availability, option existence, option ownership and option availability validation;
- exact HTTP `409` / `CART_MENU_SELECTION_UNAVAILABLE` returns all deterministic own-cart issues as
  `cartLineRef`, requested ids, `ITEM|OPTION` and `REMOVED|UNAVAILABLE`; foreign selections remain
  generic and malformed/unknown/database failures never receive stale-menu copy;
- preview is read-only for ordinary Guest and exact Platform Owner;
- removed/unavailable item and option preview/submit paths leave unchanged snapshots of table
  session timestamps, exits, tabs/memberships, chat context/dialog state, orders, batches, lines,
  selected options, idempotency, analytics and outbox; a corrected cart uses current authoritative
  prices and snapshots;
- final submit uses one connection/transaction for authoritative context locks, session-scoped
  idempotency, deterministic item/option locks, final validation, session touch, personal-tab ensure,
  order state, fingerprint and analytics. Injected failures after session touch, tab/member ensure,
  batch write and idempotency insert roll back the same expanded snapshot;
- canonical fingerprint `v1` covers actor/venue/table session/tab, normalized comment and sorted
  normalized merged `itemId / BASE-or-optionId / note / quantity` lines. It excludes key,
  `cartLineRef`, client order/prices/fingerprints, availability, names and display fields;
- an exact in-screen network retry keeps its key; item/option/note/quantity/comment or
  account/venue/table-session/tab mutation rotates it. Server price/availability/pricing-fingerprint
  change alone does not. A payload mismatch or unverifiable legacy replay preserves the reservation
  and offers active-order review. A confirmed success or durably closed refusal releases the
  reservation. A delayed success for payload A preserves subsequent cart edits for the next
  explicit submission;
- exact retry and equivalent line order return one committed batch before current menu/gift
  validation; quantity/item/option/note/comment/tab/actor mismatches in one table session conflict;
  the same key in another table session is independent;
- reconstructable legacy `NULL` rows exact-replay or mismatch safely and may lazy-upgrade; lost
  option identity or multiple ambiguous physical rows in one logical session/key namespace are
  `ORDER_IDEMPOTENCY_REPLAY_UNVERIFIABLE` with no new operation;
- deterministic PostgreSQL races cover exact retries, exact versus mismatch, concurrent new key,
  different tab/session scope, menu writer versus submit, stale rejection versus context creation and
  legacy lazy-upgrade without arbitrary sleeps or partial state;
- `ITEM / UNAVAILABLE` renders the exact mandatory-removal copy and `ITEM / REMOVED` renders its
  distinct exact copy; the old `Вернуться в меню` action is absent;
- item `Удалить и выбрать другую` deletes only the affected line, rotates the existing business
  payload/key lifecycle, authoritatively recalculates the remaining cart, opens the existing Guest
  menu without automatic selection and focuses its heading. Item `Удалить из корзины` stays in cart,
  recalculates and focuses the next line or cart heading. Both actions have line-specific accessible
  names and remove the old warning/actions from the accessibility tree;
- option recovery remains unchanged: it reuses the current picker, excludes the stale option and
  preserves quantity/note until successful preview;
- multiple issues are rendered on their exact lines; fixing one preserves every valid/remaining
  line and keeps submit blocked; retry preserves deterministic state and can recover after re-enable;
- line warnings are textual live regions, actions have line-specific accessible names, option-picker
  focus and post-delete/post-replacement focus are deterministic.

Mandatory local commands:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests 'GuestOrderRoutesTest' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests 'GuestOrderIdempotencyFingerprintTest' --console=plain
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests 'GuestOrderIdempotencyConcurrencyPostgresTest' --console=plain
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests 'GuestBatchIdempotencyFingerprintMigrationH2Test' --tests 'GuestBatchIdempotencyFingerprintMigrationPostgresTest' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
git diff --check
```

The existing workflow must select `GuestOrderRoutesTest` (minimum 61),
`GuestOrderIdempotencyFingerprintTest` (minimum 7),
`GuestOrderIdempotencyConcurrencyPostgresTest` and both fingerprint migration suites. Their exact
JUnit XML files must exist, meet the declared minima (`9` for concurrency and `2` per migration),
and report zero
skipped/failures/errors; a missing/zero/skipped/failing XML fails the gate. No workflow is added.

### Venue Menu Management UX Stabilization quality gate

Status: **VENUE MENU MANAGEMENT UX STABILIZATION / MOBILE RESPONSIVENESS + PRICE INPUT ERGONOMICS +
CONTEXT PRESERVATION / DONE / MVP / STAGING-SMOKE-PASSED**.

Required deterministic browser coverage:

- at 320x700, 360x800, 390x844 and 430x932, `documentElement.scrollWidth <= clientWidth`; the menu
  editor, cards, labels, inputs and item/option action controls fit their viewport rects without
  relying on horizontal-overflow masking. The check covers read-only cards plus active add/edit
  item and option forms, base-flavor actions, availability, submit/cancel and delete controls;
- long Russian labels wrap; item cards become a clear one-column sequence of identity/price,
  availability and primary action, options, add action/existing options, then secondary/destructive
  action; desktop/tablet retains compact multi-column use;
- all menu price fields have labels and suitable mobile numeric input. New required item price is
  empty with example placeholder; keyboard `150` renders as `150` and sends the expected minor-unit
  value. Existing item and option `0` survives focus/blur but keyboard entry and real paste replace
  it; after the first edit, repeated focus does not reselect the non-zero value. Invalid or empty
  required input remains safe and actionable;
- after successful item/option create/update/availability/delete and base-profile mutation, an
  authoritative menu GET retains the relevant expanded category, stable item/option ID, visible
  anchor and logical focus when the user has not interacted again. A controlled delayed GET must
  not steal later manual scroll or focus, while the authoritative data still renders; if the user
  starts another menu form, its draft, caret/focus and visible context remain current after render.
  In the delayed-reload browser fixture, finish the native wheel gesture at `scrollend` before
  focusing/typing in the next form. A stationary `scrollY` sample does not prove that queued wheel
  movement has ended. Keep the final scroll delta at most 8px, with unchanged draft/focus checks;
  do not replace this event boundary with sleeps or retries.
  Failure keeps the form values and a nearby live error;
- mutation success uses a live region owned by the current Menu screen. Venue/account switch
  disposes that announcement and scoped context, aborts or ignores old reads/mutations and cannot
  restore old cards, forms, scroll anchors, focus or success text into the new venue;
- OWNER/MANAGER manage the existing contract; STAFF remains read-only except current individual
  availability controls, and keyboard/focus accessibility stays available.

Backend production files are intentionally unchanged when create/update responses contain stable IDs;
no entity may be rediscovered by name/price matching. This gate requires no migration and does not
alter money, RBAC, audits, option normalization, Guest order snapshots or media.

Recorded bounded staging smoke evidence (user-confirmed for release HEAD `a62faa5`):

1. Mobile menu cards and actions fit the Telegram Mini App viewport.
2. Expanded item/options/forms create no horizontal overflow.
3. A new price field accepts `150`, not `0150`.
4. An existing zero is replaced correctly by the first input.
5. Repeated focus preserves an entered non-zero value.
6. An item mutation preserves category/item/scroll/focus context.
7. An option mutation preserves item/option context.
8. Category create returns focus to the new category summary.
9. Category rename returns focus to the same summary.
10. Category reorder returns focus to the moved category.
11. Cancelling inline forms returns logical focus.
12. Manual scroll/focus during reload is not overwritten.
13. Old-venue success does not appear in a new venue.
14. Old-account success/state does not appear after an account switch.
15. Guest menu and working data remain intact.
16. Cleanup completes normally.

## Venue Mini App Media Foundation Future Quality Gate

The canonical contract is `docs/MEDIA_STORAGE_UPLOAD.md`. Private staging R2 is selected and
venue information upload/PDF Inline UX is deployed; its bounded owner-confirmed iPhone result
is recorded below. This broader gate still applies to remaining media/storage operations and
future surfaces, including production admission, backup/deletion policy and operations ownership.

Required future coverage:

- PostgreSQL/H2 legacy-row migration and one source-neutral asset ledger;
- OWNER/MANAGER own-venue allow plus STAFF/Guest/Platform-only/foreign denial;
- server MIME sniffing, malformed/spoofed file, size, dimensions, cap and rate limits;
- no raw Telegram/object/filesystem ref in DTO, URL, DOM, error, log or audit;
- upload/replace/hide/show/delete lifecycle, safe audit, orphan/failed cleanup and
  reference-protected physical deletion;
- legacy Telegram plus selected-target delivery in Guest and Bot;
- exact `PUBLISHED_PUBLIC` Guest parity and authenticated/ref-free `PRIVATE_DRAFT` delivery;
- Mini App build/e2e plus real Telegram and selected-storage staging smoke;
- container recreate and backup/restore evidence for PostgreSQL metadata and selected byte storage.

Do not claim the media foundation release-ready from upload UI/API tests alone.

## Open-ended informational promotions

Run `VenuePromotionRoutesTest`, `VenuePromotionRepositoryTest`, the promotion Bot tests,
the Mini App build and the focused promotion browser tests. Build the Mini App first
and run `VenuePromotionOpenEndPostgresTest` with `RUN_VENUE_PROMOTION_BROWSER=1` and
Chromium installed. The test uses Testcontainers PostgreSQL 17 or a disposable loopback
cluster provided through `VENUE_PROMOTION_POSTGRES_PORT`. For the latter, provision a
fresh `hookah_promotion_acceptance` database with the synthetic `hookah_promotion` role.
The fixture creates a unique schema and starts Ktor on an ephemeral port.

The acceptance test goes through the production Mini App build, actual Ktor endpoints and
synthetic Telegram webhooks and Bot API responses. It covers creation, activation, scheduled
visibility, dated-to-open and open-to-dated edits, cross-client guest reads, pause, finite
period preservation, Staff and foreign owner denials, and venue isolation. API tests also
reject an omitted or blank end for informational writes and a null end for rule-backed writes.

On a separately authorized staging release, repeat the period edit and guest visibility
checks in the real Telegram chat and WebView with a test venue.

## Executable Promotions Phase 2 Quality Gate

The first runtime slice must prove one shared Bot/Mini App calculation path; parallel client-side
discount engines are a release blocker.

Required backend coverage:

- venue timezone, date range, every weekday boundary, multiple per-day windows and invalid/overnight
  schedule policy;
- item/category eligibility, unavailable item/option, current item price and selected-option delta;
- identical preview and submit result when state is unchanged, and safe recalculation when time,
  price, availability or cart composition changes;
- no stacking, explicit manual-discount conflict policy, zero lower bound and excluded,
  canceled/rejected line handling;
- immutable application/rule/version and affected-line snapshots in active order, bill and History;
- idempotent add-batch replay creates no duplicate application, adjustment or reward;
- personal/shared tab membership and cross-venue isolation remain unchanged.

Required parity coverage:

- the same request fixture produces the same rule id/version, eligible lines, adjustment and final
  total through Bot and Mini App adapters;
- both clients display ordinary price, named promotion adjustment and final amount before normal
  confirmation;
- neither preview creates an order or batch, and neither client submits trusted prices/discounts;
- stale schedule/availability/price is rejected or recalculated by the shared server path;
- staff-chat receives the persisted order facts only and never evaluates promotions.

Gift, BOGO and free-option tests were not part of the Happy Hours percentage closure. Happy Hours
remains a percentage preset and must not absorb these reward mechanisms.

Final result for the Happy Hours percentage slice:

- required `*PromotionRuleEngine*`, `*VenuePromotionRepository*`, `*GuestOrderRoutes*`,
  `*VenueOrdersRepository*` and `*TelegramBotRouter*` selectors passed;
- additional promotion routes, settings, order repository, History and diagnostics regression
  selectors passed;
- `:backend:app:ktlintCheck`, `:backend:app:compileKotlin` and Mini App production build passed;
- deterministic Mini App Playwright smoke passed `71/71`;
- staging smoke passed creation and activation validation, weekday/time windows, item/category
  targets, current price, selected-option delta, cart preview, submit recalculation, persisted
  bill/History, no stacking, manual-discount rejection, Owner/Manager/Staff RBAC, Bot/Mini App
  parity and `TEXT_ONLY` regression.

### GIFT_WITH_ITEM Bot/Mini App parity local validation gate

Status:
`GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT`.

Required backend coverage:

- fixed gift and selectable allowlist gift use the same schedule/date/weekday/time and item/category
  target resolver as preview and submit;
- preview emits explicit fixed/selectable/unavailable offer state without writes and issues a
  server-signed decision scope;
- the opaque HMAC-SHA-256 token uses the existing server-secret pattern with
  `gift_decision/v1` domain separation, purpose `gift_decision`, audience
  `hookah-order-submit` and a 10-minute TTL. It binds authenticated user, venue, table session, tab,
  canonical cart fingerprint, promotion/rule/version and offer type, and contains no trusted
  original, discount or final amount;
- the deterministic server-side fingerprint covers venue/session/tab, menu item IDs, quantities,
  sorted selected option IDs, normalized note/comment and promotion context without depending on
  DB row order, client timezone/prices or unsorted JSON;
- submit requires explicit accept/select or scope-bound skip, verifies signature/purpose/audience,
  expiry and complete identity/cart/rule scope, then revalidates current venue time, lifecycle,
  schedule, trigger, required trigger options, allowlist membership, availability/current price,
  session/tab membership, one-gift winner and idempotency;
- legacy unsigned selected-choice/skip inputs fail closed. A stale/tampered/wrong-user,
  venue/session/tab/cart/rule scope creates no partial state and returns
  `Корзина изменилась. Проверьте подарок ещё раз.`;
- trigger removed, rejected, canceled or excluded before authoritative persistence cannot create a
  gift adjustment;
- post-submit cancel-as-unavailable on a trigger atomically cancels its active linked reward;
  trigger exclusion atomically excludes it. Repeat operations and already inactive rewards are
  idempotent, reward-only mutation does not change the trigger, and application/link/config/pricing
  snapshots remain in the audit trail;
- coupled mutations lock deterministically in order/batch → trigger → linked reward →
  link/application order and recalculate the bill inside the same transaction. Injected failure
  rolls back both item states, bill and History; Guest bill, Venue bill, History and staff-chat
  expose the same committed persisted facts;
- unavailable fixed reward, stale selected reward, all-unavailable allowlist and unsupported
  required reward option fail closed without silent substitution;
- changed reward price recalculates through one current snapshot and preserves winner/conflict
  policy;
- at most one gift redemption is persisted for the current batch/tab; multiple trigger quantities
  and multiple eligible gift rules do not multiply rewards;
- reward line snapshots original amount, 100% adjustment and final zero; trigger/reward linkage,
  selected reward item, rule/version and label remain immutable in active order, bill and History;
- reward line receives neither percentage nor manual discount. Its linked trigger also rejects
  manual discount while the reward remains active, using the exact safe copy
  `На эту позицию уже действует акция. Ручную скидку применить нельзя.`; roles do not bypass the
  check, and normal trigger discount policy resumes only after the linked reward is inactive;
- repeated idempotent submit changes no order, batch, application, adjustment or reward-link count;
- gift offer identity, rule version and accept/select/skip decision participate in pricing
  fingerprint/recalculation coverage;
- real PostgreSQL concurrency uses two independent connections and a deterministic barrier, without
  arbitrary sleeps. Two simultaneous submits with one idempotency key persist exactly one batch,
  reward line, application, adjustment, trigger/reward link and idempotency result.

Required Bot/Mini App parity coverage:

- one repository-backed common fixture uses a real rule, real cart, one server offer/resolver and
  one submit path; Bot and Mini App adapters expose the same scope, trigger, allowlist, selection,
  original/adjustment/final facts and persisted application/reward link;
- fixed reward requires visible confirmation; selectable reward requires one explicit choice;
- both clients support `Пропустить подарок`;
- cart changes invalidate stale decisions and cause a new server preview;
- Mini App LocalStorage is UX-only and scoped by authenticated user, venue, table session, tab,
  canonical cart fingerprint and token expiry. Initial restore with no previous tab, account or
  venue switch, session replacement including the same physical QR, tab change and cart
  item/quantity/option/note change clear stale state;
- Telegram callback payloads use amount-free per-offer tags. The process map remains UX-only;
  missing, old-session/tab or mismatched bindings fail safely;
- restart/process-memory loss cannot create a gift from an unconfirmed decision. Fresh
  resolver/router regression serializes fixed accept, selectable choice and skip, clears process
  draft state and submits through the production repository/service path for server revalidation;
- both clients render gift original amount, named 100% adjustment and final zero, then show the same
  persisted bill/History facts;
- all-unavailable reward state uses explicit human copy instead of silently hiding or substituting
  the gift.

Required focused selectors for local regression:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*PromotionRuleEngine*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenuePromotionRepository*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenuePromotionRoutes*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GiftDecisionScopeTokenService*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestOrderRoutes*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueOrderRoutes*' --tests '*VenueOrdersRepository*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestVisitRoutes*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VisitRepository*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouter*' --console=plain
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*Promotion*Concurrency*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

Final local result:

| Validation | Executed / skipped |
| --- | --- |
| `PromotionRuleEngine` | 37 / 0 |
| `VenuePromotionRepository` | 27 / 0 |
| `VenuePromotionRoutes` | 9 / 0 |
| `GiftDecisionScopeTokenService` | 6 / 0 |
| `GuestOrderRoutes` | 51 / 0 |
| `VenueOrderRoutes` + `VenueOrdersRepository` | 54 / 0 |
| `GuestVisitRoutes` | 6 / 0 |
| `VisitRepository` final rerun | 16 / 0 |
| `TelegramBotRouter` | 503 / 0 |
| real PostgreSQL `*Promotion*Concurrency*` with `api.version=1.44` | 6 / 0 |
| deterministic Playwright smoke | 83/83 passed |

The first `VisitRepository` run detected a presentation regression; it was fixed and the final
selector passed 16/0. `git diff --check`, `ktlintCheck`, `compileKotlin` and the Mini App production
build also passed. Preview-no-mutation, transaction rollback, duplicate/concurrent submit,
persisted linkage/history, coupled lifecycle, manual-discount guards including Telegram direct/stale
STAFF denial and repository defense-in-depth, cross-surface parity and fresh-instance
fixed/selectable/skip behavior are covered. This is local evidence only; independent
review, GitHub Actions and staging remain open.

### Venue Promotions Current/Archived Tabs UX local quality gate

Status: **VENUE PROMOTIONS LIST / CURRENT AND ARCHIVED TABS UX / DONE / MVP / STAGING-SMOKE-PASSED**.

Required deterministic browser regression proves:

- `Текущие` is selected by default and contains only loaded `DRAFT`, `ACTIVE` and `PAUSED`
  promotions; `Архив` contains only loaded `ARCHIVED` promotions, with no numeric tab counts and
  only one visible panel/list at a time;
- pause/activation remain in `Текущие`; confirmed archive sends the existing separate `DELETE`,
  removes the refreshed card from `Текущие` and exposes it in `Архив`;
- ordinary same-venue authoritative refresh and `STALE` refresh preserve the selected tab, while
  venue switch clears old cards, resets to `Текущие` and ignores a disposed late response;
- current empty copy is `Текущих акций пока нет.` plus
  `Создайте акцию, чтобы подготовить или опубликовать предложение для гостей.`; archive empty copy
  is `Архивных акций пока нет.`;
- `tablist` / `tab` / `tabpanel`, `aria-selected`, linked controls/panels, roving keyboard focus and
  visible active/focus states remain accessible;
- archived cards remain read-only without readiness validation; Owner/Manager/Staff RBAC and
  Happy Hours/Gift management regression remain unchanged.

This is a frontend-only loaded-response UX. The existing backend/API/DTO/repository and per-list
limit `100` are unchanged. Database-wide totals, pagination, `hasMore`, cursor and server-side
filtering or a separate/lazy archive endpoint remain future follow-up and are not represented by
tab counts. Backend selectors are not required when no backend production file changed.

Required local validation:

```bash
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

Current local evidence: Mini App production build passed and the full deterministic browser smoke
passed `136/136`. No backend production file changed, so backend selectors were not rerun.

### Promotion effective state clarity local quality gate

Status: **PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP / STAGING-SMOKE-PASSED**.

Deterministic browser coverage fixes `Date.now` and proves that the one shared management helper
labels and groups an in-period `ACTIVE` promotion as `Действует сейчас`, future `ACTIVE` as
`Запланирована`, and past-end `ACTIVE` as `Период завершён`. The expired card remains in
`Текущие`, is absent from `Архив`, has guest-hidden explanatory copy and does not expose
`Приостановить`; it exposes `Продлить период`, the existing edit form and archive. `PAUSED`,
`DRAFT` and `ARCHIVED` retain lifecycle precedence even when their period is past. Extending an
expired period uses only the existing update request and authoritative reload, with no status,
archive or automatic lifecycle request as fake time advances. Existing pause/archive/`STALE`,
Happy Hours and Gift smoke remain in the full suite. No backend production file or migration is
required because Guest and rule application already guard `ACTIVE` plus the current date range.

Required local validation:

```bash
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

Staging evidence passed for default `Текущие`, current/archive partition with one list visible,
mouse and keyboard tabs, pause staying current, cancel archive preserving status, confirmed archive
moving the refreshed card to `Архив`, archived read-only/no-readiness behavior, Owner/Manager
access, Staff denial, venue-switch isolation and cleanup. Empty-state behavior is additionally
covered by deterministic automated tests. This does not claim search, counts, pagination or a
complete dataset beyond the existing at-most-`100` current and at-most-`100` archived response.

Current effective-state correction: the bounded staging smoke passed with database lifecycle status
unchanged. `DRAFT`, `PAUSED` and `ARCHIVED` retain priority over time; `ACTIVE` is `Запланирована`
before start, `Действует сейчас` inside the inclusive period and `Период завершён` after end.
Expired remains in `Текущие`, is absent from Guest and ineligible for pricing. `Продлить период`
uses the existing update plus authoritative reload. No automatic pause/archive, worker, system actor
or lifecycle audit exists. Live time-boundary refresh, invalid-timestamp fail-safe UI, exact-boundary
fixtures and the duplicate extension/edit action decision remain future.

### Promotion Lifecycle Status Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**.

Current correction: the repeated staging smoke passed. Preserve the historical first failed smoke:
pause had applied correctly, a separate archive request followed, and Guest catalog was unavailable
because the venue subscription was `SUSPENDED_BY_PLATFORM`. Guest availability was restored before
the repeated Guest smoke; this subscription incident is not a promotion defect.

Required regression proves:

- Venue Mini App status/archive and Telegram activate/pause/archive use one authoritative
  repository mutation with authenticated server-derived actor and source `VENUE_MINI_APP` or
  `TELEGRAM_BOT`;
- one committed transition writes exactly one `VENUE_PROMOTION_STATUS_CHANGED` or
  `VENUE_PROMOTION_ARCHIVED` row; no-op, stale/repeated, invalid/not-found, RBAC denial, foreign
  venue, audit failure and rollback write no success row;
- parent status, all currently synchronized rule statuses and the audit insert use one JDBC
  connection, transaction and commit. Injected audit failure restores parent/rules plus affected
  timestamps/versions and keeps Guest visibility unchanged;
- the safe payload contains only venue/promotion identity, template type, old/new status,
  server-derived source and rule rows ordered by `ruleId` with id/version/old/new status. It contains
  no promotion text/configuration, prices, reward/menu names, media, raw requests/callbacks,
  Telegram identity fields, `initData`, secrets or client actor;
- real PostgreSQL status/status, status/archive and lifecycle/configuration races preserve the
  existing parent-then-rules lock order and produce only committed winner audit evidence;
- Mini App status/archive returns the existing HTTP success plus authoritative promotion DTO for
  `APPLIED` and `NO_OP`, while `STALE` returns `409` with code
  `PROMOTION_LIFECYCLE_STALE`, safe message
  `Статус акции уже изменился. Обновите список и повторите действие.` and no internal details;
- Mini App never shows lifecycle success copy for `STALE`, performs one authoritative list refresh
  without automatically repeating the mutation and preserves the selected venue;
- archived promotion cards are read-only, expose no unavailable lifecycle actions or publication
  readiness validation, and do not present an unloaded archived rule as missing configuration;
- deterministic browser coverage proves one pause click sends one `PAUSED` status request and no
  `DELETE`, while archive sends one `DELETE` only after the existing explicit confirmation;
- current Owner/Manager behavior, Staff/foreign denial, API response envelopes, Telegram safe
  errors, Guest active/paused/archived visibility, Happy Hours, Gift, bill and History behavior do
  not regress.

Before repeating the Guest promotion staging smoke:

1. Verify the venue status is `PUBLISHED`.
2. Verify the subscription is Guest-available.
3. Open Guest catalog and venue detail successfully before any promotion lifecycle mutation.
4. If the subscription is `SUSPENDED_BY_PLATFORM`, record Guest visibility as
   `BLOCKED_BY_ENVIRONMENT`, not as a promotion regression. Do not change subscription or billing
   state as part of promotion smoke.

Keep the incident promotion archived. Use a replacement promotion created through the normal UI
for the next lifecycle smoke; no raw SQL recovery or archive restore is part of this gate.

Required focused local selectors:

```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenuePromotionRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenuePromotionRepositoryTest*' --console=plain
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*PromotionConfigurationConcurrencyPostgresTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouterTableTokenTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*AuditLogRepositoryTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
CI=1 TZ=UTC MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

Current local P2 correction evidence: `VenuePromotionRoutesTest` `11/11`,
`VenuePromotionRepositoryTest` `35/35`, Kotlin compile and ktlint, Mini App production build and
the full deterministic browser smoke `134/134` passed.

Staging evidence passed for Owner Mini App status/archive, Manager status transition, Staff and
foreign-venue denial, Telegram activate/pause/archive, Mini App ↔ Telegram parity, Happy Hours and
Gift lifecycle regression, exactly-one audit, no-op without duplicate audit,
actor/source/action/payload privacy, Guest `ACTIVE`/`PAUSED`/`ARCHIVED` visibility, Guest catalog
and detail availability throughout the repeated lifecycle check, and cleanup.

`PromotionConfigurationConcurrencyPostgresTest` is a mandatory real-PostgreSQL gate. Its current
bounded matrix has 13 tests and must report `skipped=0`, `failures=0`, `errors=0`; a missing XML,
zero-test run or Testcontainers skip is a failed security gate. The ordinary release-critical
selector must also execute `VenuePromotionRoutesTest`, `VenuePromotionRepositoryTest` and
`AuditLogRepositoryTest` with nonzero, non-skipped results.

### Promotion Creation Audit quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

Regression must preserve the confirmed contract:

- action `VENUE_PROMOTION_CREATED`, entity `venue_promotion`, server-derived actor and source
  `VENUE_MINI_APP` or `TELEGRAM_BOT`;
- parent, caller-connection initial rule and audit use one transaction; one committed parent writes
  exactly one creation audit;
- informational creation has `rules=[]`; Mini App Happy Hours/Gift records the actually created
  initial rule; Telegram Happy Hours/Gift parent-draft creation has `rules=[]`;
- Banner media persists separately and is not part of the creation payload;
- denial, validation, `afterInsert`, SQL and audit failure write no success audit; audit failure
  rolls back parent and initial rules;
- payload is limited to venue/promotion/template identity, `DRAFT`, source and ordered rule
  id/version/status rows and contains no promotion text/config/prices/media, Telegram PII or
  unrelated PII.

Focused repository, route, Telegram and real-PostgreSQL transaction gates must execute with no
skips, failures or errors. The bounded staging smoke is recorded passed for Mini App and Telegram
creation parity, informational/Mini App/Telegram rule projections, exactly-one audit, failure
rollback and payload privacy. This closes only parent creation audit. Configuration edit,
schedule/target/reward, media/banner, Banner retry duplicate-draft UX and broader dangerous-action
audit remain future.

### STAFF ROLE / REMOVAL AUDIT quality gate

Status: **DANGEROUS ACTION AUDIT SLICE / STAFF ROLE AND REMOVAL AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**.

The approved privacy decision is: `target_user_id is permitted only as a dedicated internal audit column. It remains prohibited in JSON, logs, errors and client projections.` Actor remains only in
`audit_log.actor_user_id`; target remains only in nullable `audit_log.target_user_id`. PostgreSQL
V122 and H2 V123 must expose the exact BIGINT/nullability, named FK to
`users.telegram_user_id ON DELETE SET NULL` and ordered `(target_user_id, created_at)` index.

Required automated evidence:

- migration tests start from the previous dialect head, preserve an existing row with NULL target,
  verify exact column/FK/delete rule/index, preserve legacy writer compatibility, store a targeted
  value and keep the audit row with NULL target after deleting a distinct target-only user;
- repository tests prove exact applied role/removal audit, same-role/repeated/not-found zero audit,
  last-owner and stale actor denial, safe payload/logging, and rollback of both mutation and audit;
- route tests preserve Owner/Manager/Staff/foreign/invalid/status/body behavior, derive actor/source
  on the server, return safe audit-failure errors and expose no audit target projection;
- Telegram tests prove Owner role/removal, Manager/Staff denial, success followed by stale callback,
  audit-failure safety, transactional-Forbidden handling, hardcoded `TELEGRAM_BOT`, no direct router
  audit call and no target ID in messages or captured mutation logs;
- real PostgreSQL concurrency tests must deterministically observe both production transactions in
  the `pg_blocking_pids` chain for the ordered membership `FOR UPDATE`, preserve one Owner and match
  the sole audit actor/target exactly to the applied winner.

Recorded local evidence: `AuditLogTargetMigrationH2Test` `2/0/0/0`,
`AuditLogTargetMigrationPostgresTest` `2/0/0/0`, `AuditLogRepositoryTest` `2/0/0/0`,
`VenueStaffRepositoryTest` `7/0/0/0`, `VenueStaffRoutesTest` `31/0/0/0`,
`TelegramBotRouterTableTokenTest` `514/0/0/0`, and
`VenueStaffMutationConcurrencyPostgresTest` `2/0/0/0` (`tests/skipped/failures/errors`). Kotlin
compile and ktlint, Mini App production build and deterministic browser smoke `136/136` passed.

Both PostgreSQL classes remain mandatory CI selectors. Their XML must exist with tests `> 0`,
`skipped=0`, `failures=0`, `errors=0`; the release-critical selector also requires nonzero XML for
the repository and route classes. A missing/zero/skipped XML fails the gate.

Recorded bounded staging smoke: Owner changed STAFF to MANAGER and back with reload persistence and
Manager-only authority; Manager could neither change roles nor remove members; Owner removed the
test Staff and that user lost venue access; last-owner protection held; Mini App and Telegram gave
the same result; no-op/repeat created no extra semantic mutation/audit; role-change audit contained
actor, target, old/new role and source; removal audit contained actor, target, old role and source;
payload exposed no private identity fields; cleanup used the ordinary Staff invite flow.

### Promotion Compatibility Policy audit and future quality gate

Status: **AUDIT / FUTURE IMPLEMENTATION**.

Gift With Item smoke observed Happy Hours Percentage and Gift With Item applied together. Record
this as missing cross-promotion product policy, not as a confirmed runtime bug or a status change
for Happy Hours or Gift With Item. Existing `no stacking` evidence remains bounded to the current
per-line percentage/manual-discount and gift reward guards.

The future implementation must prove one server-owned, reward-type-aware compatibility resolver
for Happy Hours, Gift With Item, personal discounts, loyalty, promo codes and future cashback.
Separate stacking/conflict switches inside individual promotion types are not acceptable.

Required future coverage:

- `STACKABLE` applies every compatible offer and produces one stable final combination;
- `EXCLUSIVE` selects exactly one best offer by explicit promotion priority and a deterministic
  tie-breaker;
- `OVERRIDE` suppresses every other reward/discount in its defined scope;
- discount vs discount defaults to `EXCLUSIVE`; discount vs gift defaults to `STACKABLE`; gift vs
  gift defaults to `EXCLUSIVE` with at most one gift;
- cashback remains a separate future policy within the same resolver and is not enabled before
  its financial/accounting model is defined;
- identical candidates resolve identically regardless of database iteration order, client,
  request ordering, retry or concurrent submit;
- preview and submit use the same current policy/version, revalidate changed state and persist the
  applied combination plus enough safe decision evidence to explain winner/suppression;
- Guest Bot/Mini App show only the final applied combination and totals; Venue Owner/Manager see a
  clear explanation of the effective mode, priority and winner/suppression reason;
- no path accidentally adds discounts, and zero-bound, rounding, idempotency, bill, History and
  staff-chat persisted-fact parity remain intact;
- manual discounts enter the same compatibility decision while preserving actor/RBAC policy,
  including current STAFF denial and direct/stale action rejection;
- future loyalty, cashback and promo codes reuse this gate rather than introduce another resolver.

The observed Happy Hours plus gift combination matches the recommended discount-vs-gift default
only after that policy is explicitly implemented, configured and verified. This audit alone is no
runtime or release evidence.

## GitHub Actions Expectations

Current CI jobs:
- `backend-ktlint`;
- `backend-compile`;
- `backend-archive-reproducibility`;
- `backend-release-critical-routes`;
- `backend-venue-booking-rbac`;
- `backend-telegram-lightweight`;
- `backend-migration-sanity`;
- `backend` aggregate;
- `compose` aggregate;
- `compose-cutover`;
- `compose-prerequisite`;
- `compose-runtime`;
- `miniapp`;
- `miniapp-e2e-smoke`;
- `docker`.

### HT-CI-DURATION-OPTIMIZATION-01 fixture startup cost

Read-only inspection of three completed main runs on 2026-11-06 found the same critical
path through `compose-prerequisite`, the `compose` aggregate and `publish-ghcr`:

| Main run | Total | Prerequisite fixtures | Cutover job | Browser smoke job | GHCR job |
| --- | --- | --- | --- | --- | --- |
| [41855127655](https://github.com/koteev-m/hookah_bot/actions/runs/41855127655), `35ecbb9040f1` | 29:13 | 24:21 | 17:21 | 9:40 | 3:33 |
| [42037086442](https://github.com/koteev-m/hookah_bot/actions/runs/42037086442), `b3496fe1033c` | 28:33 | 23:56 | 20:01 | 11:24 | 3:35 |
| [42223421617](https://github.com/koteev-m/hookah_bot/actions/runs/42223421617), `6d8cc877876a` | 35:05 | 25:52 | 23:21 | 14:57 | 2:46 |

The local patch starts at `012d664ad62d6e96c28199c947fd4a1222da4396` on
`codex/ht-unified-theme-inline-media-ci-01`. The GitHub compare API reports no changed
tracked files between that commit and the latest run's SHA; no Git fetch or branch
change was used. Existing `PROJECT_STATUS.md` edits remain outside this patch.

The last run's prerequisite job took 32:06. Its Caddy package download alone took
5:10 for 10.8 MB; the cutover job's download took 5:00. This is variable package
transport cost, not a failed product test. Initial jobs started within seconds of
the run; GHCR started three seconds after the Compose aggregate completed.

All three prerequisite logs report the same harness source SHA-256
`de0b86f0bef1d91967c6319d764590867041434390cc85437b0c0dc578def371`.
Its 97 controller cases replay source, ownership, checkpoint and predecessor checks;
the 40 injected post-sync failures already run in batches of four. In the last run
those batches occupied 13:23, and the complete success case took 89 seconds. Reusing
previously passed evidence or skipping predecessors would change the safety coverage.
The full cutover fixture step took 11:22–12:13, including real PostgreSQL backup and
rehearsal consumers (4:48 in the last run). Browser logs show 545, 579 and 647 passing
tests respectively, using two workers; test growth and runner performance must be
distinguished from dependency setup, which took only seconds.
Even eliminating prerequisite duration would leave cutover plus GHCR at 20:54,
23:36 and 26:07 for these runs, before aggregation/queue overhead. Reaching 15–20
minutes also requires measured improvement outside the prerequisite harness.

The bounded change is in the prerequisite harness only: Linux `stat` and `sha256sum`
wrappers use `/bin/sh` to `exec` the same `/usr/bin` programs without starting `env`
and Bash on every call. Wrappers remain regular private files; macOS adapters,
actual file reads, error statuses, source hashes, durable writes, signal handling,
timeouts and all case assertions are preserved. There is no metadata/result cache.
Regressions compare stdout, stderr and status with the system executables for changed
inputs, changed modes, missing files and invalid options, as well as existing symlink
and stdin cases. The existing microbenchmark also records the prior Bash-wrapper cost.

Local validation used sequential full before/after runs with identical 97-case/status
inventories and 18/18 fixture groups, each through the endpoint guard, in a disposable
network-disabled Ubuntu 24.04 arm64 container (Python 3.12.3, 4 CPU, 4 GiB). The image
was `sha256:0e98102e4242fa62dd8eba87e2a1f8ebfcb6dd2655fbeedbdb9ca3f9a4421494`.
The baseline took 513 seconds and the patch 486 seconds: 27 seconds / 5.3% less wall time
in this one paired sample. Both passed. This is a local measurement, not a hosted CI
speedup guarantee. The Linux fixture-program suite passed 16/16 tests; macOS passed
14 tests with its two Linux-only tests skipped. The exact generated native wrappers
also passed 12 stdout/stderr/status comparisons on Ubuntu 26.04 amd64 with uutils 0.10.0.

`python3 -B scripts/test-v126-release-ci.py` passed 18 tests;
`python3 -B -m unittest discover -s scripts -p test_ghcr_publish.py -v` passed 11 tests
with the existing cached PyYAML 6.0.3 supplied on `PYTHONPATH`. Shell/Python syntax and
`git diff --check` passed. The initial isolated snapshot lacked the cutover source needed
by the header-parity test; adding the unchanged file to both snapshots resolved that
diagnostic setup error before the paired measurement. No test retry was added to CI.

PR/main triggers, every mandatory job, all test floors, Docker/Compose/PostgreSQL
consumers and exact-SHA main-only GHCR admission are unchanged. Full hosted Linux
validation and wall-clock measurement for the eventual reviewed SHA remain required;
local fixture timings cannot establish a 15–20-minute CI result. This harness-only
change requires no staging deploy.

### HT-CI-01 parallel Compose contract

`miniapp-e2e-smoke` also explicitly runs on `ubuntu-26.04`, with Node 20 and exact
`@playwright/test` 1.61.1 ([Ubuntu 26.04 support starts in Playwright 1.61](https://playwright.dev/docs/release-notes#version-161)).
It records the installed Playwright version, installs real Chromium with system dependencies,
and runs the complete existing smoke with JSON reporting. The 216-test floor, mandatory spec
inventory and zero failures/flaky/skipped/runner-errors/failed-attempts requirements are unchanged.
Browser platform overrides and fallback to an unsupported browser are not part of this contract.

This topology supersedes earlier references to the current twelve-job layout; historical CI
observations and receipts remain unchanged. The exact release contract now has 15 jobs. The original
11 non-Compose jobs, including all eight `backend` dependencies, are unchanged. `push` and
`pull_request` triggers and `contents: read` remain unchanged.

Three independent GitHub-hosted runners execute `compose-cutover`, `compose-prerequisite`
and `compose-runtime` concurrently. Runtime is pinned to `ubuntu-26.04` for explicit CI #656
compatibility coverage; the other two use `ubuntu-latest`. Each retains the 60-minute job timeout,
full checkout history, Java 21, PostgreSQL17/18 and libpq18, SSH/Caddy preparation, endpoint guard
self-test and tool-version recording. Setup is repeated deliberately: no artifact transfer, shared
server, shared filesystem or cross-job state is introduced. Fixtures allocate their own temporary
roots and owned resources; endpoint confinement, signals, timeouts and cleanup code are unchanged.
Process-sensitive checks remain serial within each worker. Runtime and closure evidence summaries
stay with their producing steps, in the original order. Compose `.env` creation stays directly
before config validation in `compose-cutover`.

The ordinary lifecycle retains a closed first-failure record in its existing `result.json`:
stage, consumer, reason category, exit/timeout, supervisor exit and children (`REAPED` or
`UNKNOWN`). Only the existing identity/hash-verified supervisor result can attest child
completion. Missing or malformed evidence stays UNKNOWN; later upload/cleanup errors cannot
replace the first worker failure. No raw child output, exception text or traceback is published.
`cleanup_quiescent` remains subject to the existing independent cleanup proof and a nonzero
worker never becomes PASS. Portable ordinary regressions cover this pipeline; the hosted
lifecycle also verifies it using its existing deliberate metadata refusal, without a retry.

Runtime fixture image builds explicitly use `--provenance=false`, matching the canonical
release-image export contract. With a containerd image store, default BuildKit provenance
can make the image identity an OCI index containing the platform manifest and an attestation.
The existing ordinary archive verifier requires a single platform manifest and deliberately
rejects that nested index. Preserve this rejection, exact image/tag/labels/layer checks and
all operational admission rules; fix the fixture producer instead. Portable regressions cover
the producer option, canonical archive success, nested-index refusal and wrong-image refusal.

`compose` retains its original check name and directly needs all three workers. Both the job and its
single local aggregation step use `always()`. Exact dependency names, `result=success`, and the
string output `verified=true` from a final default-success-only worker step are mandatory. Missing,
unexpected, failure, skipped, cancelled, partial or unconfirmed results cause a nonzero exit; there
is no `continue-on-error`. A forced workflow cancellation or runner loss may prevent the aggregate
from finishing; that is never a successful aggregate and is not release evidence.

Complete original Compose step inventory (commands, environments and conditions retained verbatim):

| Original mandatory step | New location |
| --- | --- |
| Checkout | All three workers |
| Set up Java for isolated backend runtime | All three workers |
| Validate staging admission guard syntax | All three workers |
| Exercise staging admission guard fixtures | All three workers |
| Install real psql17 and libpq18 consumer (isolated CI runner) | All three workers |
| Validate test endpoint confinement | All three workers |
| Record isolated Linux tool versions | All three workers |
| Exercise V126 executable cutover contract fixtures | `compose-cutover` |
| Exercise Policy B authority, INIT and exact proposal callers | `compose-cutover` |
| Exercise Policy B authenticated owned SSH in network-denied Linux | `compose-cutover` |
| Exercise V126 canonical IDs with real Docker and Compose (isolated runner) | `compose-cutover` |
| Compare original and repaired supervisor deadline and cancellation consumers | `compose-cutover` |
| Exercise V126 real process guard regression | `compose-cutover` |
| Exercise real Caddy disk and active configuration consumers | `compose-runtime` |
| Exercise actual root ownership and fixed operational Compose guard | `compose-runtime` |
| Exercise connected PostgreSQL17 Docker and JVM runtime | `compose-runtime` |
| Record safe runtime evidence summary | `compose-runtime` |
| Exercise owned real systemd Caddy interruption and active configuration | `compose-runtime` |
| Exercise reconciled terminal and ordinary deploy shared target lifecycle | `compose-runtime` |
| Exercise isolated Docker daemon interruption and blocked replay | `compose-runtime` |
| Record safe closure evidence summaries | `compose-runtime` |
| Exercise prerequisite fixture deadlines and cleanup | `compose-prerequisite` |
| Exercise V126 pre-Gate-A prerequisite sync fixtures | `compose-prerequisite` |
| Create CI compose env | `compose-cutover` |
| Validate Docker Compose config | `compose-cutover` |
| Validate staging maintenance deploy guard | `compose-cutover` |

Local validation: `python3 scripts/test-v126-release-ci.py`, `bash -n scripts/v126-cutover.sh`,
`actionlint -shellcheck= -pyflakes= .github/workflows/ci.yml`, and `git diff --check`. The release-CI
suite executes the actual aggregate script over all 216 combinations of success/failure/skipped/
cancelled/empty/null worker results, plus missing/unexpected jobs and missing/invalid completion
outputs. It also checks exact inventory, mandatory hosted consumers, historical contract separation
and downstream receipt binding after synthetic evidence tampering and rehashing.

No static/local result proves hosted Linux integration success or a faster CI run. Based on the
previous approximately 16.3-minute prerequisite, 10.6-minute cutover and 5.5-minute connected-runtime
steps, 20–25 minutes is a conditional target: package installation, fixture cost, runner queueing,
three available concurrent runner slots, Docker pulls/builds and other CI jobs determine the actual
critical path. Total runner minutes can increase because setup is repeated. A subsequent authorized
CI run must establish correctness and elapsed time for its exact SHA; no staging deploy is needed
for this CI-only change.

### HT-CI-PERFORMANCE-OPTIMIZATION-01

The workflow keeps the same 15 mandatory check names. The three route/security
groups are billing and analytics in `backend-release-critical-routes`, venue
and platform in `backend-venue-booking-rbac`, and guest and Telegram in
`backend-telegram-lightweight`. Each runner forces fresh execution and verifies
its own JUnit results against the shared 111-suite inventory and a marker for
its run ID, attempt and SHA. One execution of `TelegramKeyboardsTest` supplies
both applicable JUnit assertions. The menu mutation and integrity gates execute
separately on the venue and Telegram runners respectively.

`miniapp` builds once with the portable release environment, verifies the
Chromium and WebKit portable suite, and runs smoke shard 1. `miniapp-e2e-smoke`
runs smoke shard 2 on a separate runner. Both use the pinned Playwright image.
Each compares its fresh results against exact test identities from discovery
and verifies that both shard selections partition the full inventory. The
execution floor and required title counts apply to the full inventory. Every
selected test must have exactly one passing attempt. The live accounting
browser and PostgreSQL proofs use Ubuntu 24.04 with a strict APT index refresh.
The npm cache stores package downloads keyed by the lockfile. Gradle uses
the pinned action's native cache and requires fresh route/security tests.

`compose-prerequisite` runs the core fixture group and post-sync failure cases
1–24. The `docker` runner runs cases 25–40 under the same endpoint guard and
performs the disposable media recovery rehearsal after image reproducibility.
The shared staging-admission syntax and fixture checks run once on
`compose-runtime`. Both `compose` and the main-only GHCR publication gate
require the Docker fixture completion output as well as the three Compose
group outputs. The unpartitioned local prerequisite command still runs all
cases. Workflows and artifacts retain their source and publication checks.

Hosted observations from runs 46203831484, 46209685958 attempt 2 and 46172977061
put the old route/security step at 14:09–24:14 for 2053 tests. The browser smoke
used two workers, with the longest spec file constraining scheduling. The slow
Compose prerequisite group spent about six minutes on cases 25–40. The
rebalanced path is estimated at 17–20 minutes to mandatory checks, with roughly
another 2–3 minutes for main-only GHCR publication. These are projections from
prior step timings. Hosted runner scheduling, browser balance and cold caches
need measurement on the exact new SHA.

### Required check expectations

Expectations:
- All required jobs must be green before merge/release.
- The three release-critical route/security groups explicitly execute both menu
  repository/route suites plus Telegram, resolve, H2
  activation/teardown, mutation-coordinator, order, tab, staff-call, shift-extension, support and
  promotion route/repository/audit classes; its per-class XML assertion fails on a
  missing/zero/skipped/failing suite. The venue and Telegram jobs run the separate mandatory
  PostgreSQL gates with `JAVA_TOOL_OPTIONS=-Dapi.version=1.44`. The venue job runs and immediately
  parses `VenueMenuOptionNormalizationConcurrencyPostgresTest` at minimum `44`. The Telegram job runs
  `GuestTableContextActivationPostgresTest`, `SupportThreadReadConcurrencyPostgresTest`,
  `PromotionConfigurationConcurrencyPostgresTest`, `VenueStaffMutationConcurrencyPostgresTest`,
  `GuestOrderIdempotencyConcurrencyPostgresTest`, `VenueOnboardingConcurrencyPostgresTest`,
  `BookingConversationConcurrencyPostgresTest` and `BookingMessageIdempotencyPostgresTest`, then
  independently parses all eight XML reports at minimums `8 / 6 / 14 / 2 / 9 / 7 / 1 / 19`.
  Both parsers require `skipped=0`, `failures=0`, `errors=0`; a missing or below-minimum report is
  fatal. Docker availability alone is not evidence, and route failure must not silently skip the
  PostgreSQL gates.
- The route/security selector runs with `TZ=UTC` and also executes and asserts
  `SupportTicketRoutesTest=15`, `SupportThreadReadRepositoryTest=21`,
  `BookingMessageStaffChatNotifierTest=8`, `StaffChatNotifierTest=40`,
  `TelegramOutboxWorkerTest=18`, `GuestOrderRoutesTest=61` and
  `TelegramBotRouterTableTokenTest=560`, preserving cursor/RBAC behavior, fixed confirmed-Platform
  Guest surface denial, caller-owned booking-notifier timezone, privacy-safe staff alerts and
  legacy key-only enqueue/retry alongside the strict booking-only transaction API. The two
  NULL-author repository testcase names, the confirmed Platform Guest wrong-surface testcase name
  and `bot booking create uses zone A once when resolver would next return zone B` are mandatory,
  so unrelated tests cannot satisfy the class floors.
- `backend-venue-booking-rbac` asserts exact XML minima `BookingDisplayLabelTest=2`,
  `GuestBookingRoutesTest=10`, `BookingReminderWorkerTest=3`, `VenueBookingRoutesTest=11`,
  `VenueRbacRoutesTest=36`, `BookingConversationRoutesTest=10` and
  `BookingConversationRepositoryTest=14`. It runs with `TZ=UTC` and requires the exact testcase
  names `guest attendance missing timezone uses Moscow once for response staff and deadline under
  UTC`, `guest attendance Honolulu timezone wins once for response staff and deadline under UTC`,
  `valid Honolulu timezone wins over UTC host for persisted
  deadline reminder and notification`, plus the ordinary Guest wrong-surface contract.
- `backend-migration-sanity` requires Docker and exact production-migration selectors/XML. All
  fourteen selected reports are asserted: Telegram dialog-state `1`, PostgreSQL table-session V28
  `1`, audit-target H2/PostgreSQL `2 / 2`, guest idempotency-fingerprint H2/PostgreSQL `2 / 2`,
  booking-thread H2/PostgreSQL `42 / 47`, audit-key semantic/predicate parity `6`, Mini App message-schema
  H2/PostgreSQL `5 / 5`, cursor H2/PostgreSQL `4 / 4`, and real PostgreSQL migration-lock
  concurrency `2`. Missing, below-minimum, skipped, failed or errored reports fail the existing
  mandatory job.
- The mandatory `compose` groups syntax-check the V126 sequencer and prerequisite-sync shell scripts, compiles the
  prerequisite Python helper, and executes both complete mocked harnesses in addition to the
  existing admission, maintenance, image-identity and Compose guards. Both fixture suites are
  mandatory; a skipped or missing sequencer/prerequisite test is not equivalent evidence.
  The cutover harness includes the explicitly scoped HT-12X disposable loopback PostgreSQL17
  container and real libpq consumer described above. HT-12Z adds argument-sensitive canonical
  container-ID fixtures to that harness and a mandatory real Docker/Compose check in
  `compose-cutover` (`python3 scripts/test-v126-container-ids.py --real-cli`). The latter requires an
  empty default daemon on a GitHub-hosted Linux runner and uses only test-owned, network-disabled
  inert containers; it records actual CLI/server versions and verifies cleanup. Local fixture
  results without daemon isolation do not satisfy this CI gate. All other external operations are mocked;
  neither harness may call real SSH, host PostgreSQL, Caddy, systemd, Telegram or staging.
- `miniapp` and `miniapp-e2e-smoke` verify their assigned Playwright results against the full
  inventory of at least `1025` tests. Every assigned case must execute exactly once and pass.
  The mandatory inventory includes both exact `booking-label-parity.spec.ts` cases,
  the exact replay-one/missing-configuration-zero staff-alert counter cases and all three exact
  Guest surface/deep-link guard cases plus the exact late-previous-surface response guard pass.
- If CI is red, first identify the failing job, failing test class, failing test name, assertion/error and first useful stack frame.
- Do not paste only `Execution failed for task ':backend:app:test'`; inspect XML/test output or CI logs for the actual assertion.
- External/transient failures should be separated from product regressions. A network/dependency timeout is not the same as a Kotlin compile/test failure.

## Change-Type Decision Matrix

| Change type | Required local checks | Required GitHub Actions | Staging deploy | Manual smoke | Rollback risk |
| --- | --- | --- | --- | --- | --- |
| Docs-only | `git status --short`, `git diff --check`, trailing whitespace check for new docs. | Standard CI after push. | No. | No. | Low. |
| Backend-only route/service | Targeted backend tests, `compileKotlin`, `ktlintCheck`. | Backend split jobs. | Usually yes if user-facing/runtime behavior changed. | Area-specific backend/API smoke. | Medium. |
| Mini App frontend-only | `npm --prefix miniapp run build`, targeted/full e2e smoke. | `miniapp`, `miniapp-e2e-smoke`. | Yes if user-facing workflow changed. | Relevant Guest/Venue/Platform smoke. | Medium. |
| Telegram bot/router | `*TelegramBotRouter*`, Telegram lightweight tests, compile/lint. | `backend-telegram-lightweight` plus backend aggregate. | Yes. | Real Telegram bot smoke. | Medium/high. |
| DB migration | Migration tests, app startup/compile, affected route tests. | `backend-migration-sanity`, backend split jobs. | Recommended/usually required. | Startup, health, affected product flow. | High. |
| RBAC/security | Route/RBAC tests, direct forbidden-path tests, compile/lint. | Backend split jobs. | Usually yes. | Role-based smoke. | High. |
| Billing/platform | Platform/billing tests, audit check, compile/lint. | Backend split jobs and Docker. | Yes. | Platform Owner + Venue Owner billing smoke. | High. |
| Order/session/tab | `*GuestOrder*`, `*VenueOrder*`, table/session/tab tests, Mini App e2e. | Backend routes + Mini App e2e. | Yes. | QR/table/order/bill smoke. | High. |
| Staff-chat/notifications | Telegram/staff-chat tests, notifier tests, compile/lint. | Telegram lightweight + backend. | Yes. | Real Telegram group smoke. | High. |
| Support/tickets | `*Support*`, RBAC tests, Mini App build/e2e if UI changed. | Backend split + Mini App if affected. | Yes for runtime. | Guest/Venue/Platform support smoke. | Medium/high. |
| Booking | `*VenueBookingRoutesTest*`, Guest booking/reminder tests if affected, Telegram tests if bot changed. | `backend-venue-booking-rbac`, Telegram lightweight where affected. | Yes for runtime. | Booking lifecycle smoke. | Medium/high. |
| Menu/stop-list | Menu/availability route tests, order stale-availability tests, Mini App build/e2e if UI changed. | Backend + Mini App if affected. | Usually yes. | Menu/stop-list smoke. | Medium/high. |
| Staff Operations / Schedule | `*VenueStaffRoutesTest*`, `*StaffInviteRepositoryTest*`, `*VenueRbacRoutesTest*`, `*GuestVenueRoutesTest*`, compile/lint, Mini App build/e2e. | Backend split + Mini App. | Yes for runtime; migration only when the selected slice has one. | Safe member identity/link projection, Owner/Manager/Staff boundaries, one-active-link and duplicate/race/unlink/audit, restore/create typed conflict, atomic batch, effective hours, timezone/overnight, privacy, Today/Guest regression and venue/account switch. | High for atomicity/RBAC/privacy/time semantics. |
| Guest history/growth | `*Visit*`, `*GuestVisitRoutesTest*`, Mini App build/e2e smoke for UI changes. | Backend split + Mini App if affected. | Yes for runtime. | Guest History or Growth checklist from `docs/GROWTH_RETENTION.md`. | Medium/high for privacy. |

## Standard Pre-Commit Workflow

Use the publication checklist in `docs/DEPLOYMENT_RUNBOOK.md` only when publication is explicitly
authorized. Validation stays proportional to the change and risk; reuse sufficient evidence for an
unchanged candidate and repeat or broaden only for a new change, failure, unresolved risk or
mandatory gate. After push, Codex verifies the exact remote SHA and STOPs. The user/ChatGPT tracks
CI separately; release/deploy is a later authorized task after green checks for the exact SHA.

## `scripts/dev/` Policy

Current status:
- `scripts/dev/` is an untracked local helper area.
- It must not be staged accidentally.

Rules:
- Do not include `scripts/dev/` in routine feature/doc commits.
- If `scripts/dev/` becomes intentional project tooling later, create a separate task/commit and document ownership, purpose and validation.
- Until then, stage explicit files only and verify `git status --short` before final response/commit.

## Mini App functional block verification

After each completed Mini App functional block, start the app and use the existing Playwright
suite to check every required state of the changed user paths in both Chromium and WebKit.
Cover mobile layout, navigation, controls, scrolling, failures, state restoration and nearby
regressions where relevant. Capture intermediate screenshots in a temporary directory dedicated
to the current task. Personally open and inspect the screenshots for each required state in
both browsers, fix visual defects and rerun the affected checks.

For changes to orders, financial operations or authorization, use the applicable tests with
the real backend and PostgreSQL. Record the environment and which responses were mocked.
Keep the required evidence linking scenarios and results to the checked build, including
links to retained screenshots. Exclude secrets and personal data. Reuse sufficient results per
[AGENTS.md](../AGENTS.md#validation), run focused checks after a small change and preserve
the required gates.

For the owner, retain only 4–8 representative final screenshots and 1–2 readable overview
collages. Avoid unnecessary duplicates. Create a ZIP of the full set only on explicit request.
These limits apply only to the owner handoff and do not reduce test coverage or required evidence.
Where the Codex client supports it, show the final images inline in the chat so the owner
can view, save or copy them on an iPhone. Always describe the results in the report. If
mobile rendering is unavailable, give enough detail to assess the screens without opening
local paths and continue the work. Do not set up cloud storage or a file server.

After the checks pass and the required evidence and owner handoff are saved, remove only
temporary files you created for this task. Preserve pre-existing files, user data, required
evidence and backups. Use existing tools without adding cleanup systems, background services
or new utilities.

## Deferred Environment-Dependent Manual Smoke

[`docs/DEFERRED_MANUAL_SMOKE_BACKLOG.md`](DEFERRED_MANUAL_SMOKE_BACKLOG.md) is the
canonical backlog for mandatory manual checks that cannot currently run because required
environments, data, external integrations or physical prerequisites are missing.

Rules:

- keep exact prerequisites, steps, expected behavior, cleanup and result placeholders in that
  backlog instead of duplicating them across strategy/audit/roadmap docs;
- never translate automated evidence into `PASSED` for an environment-dependent manual check;
- when the owner explicitly approves equivalent automated evidence for a release, record the
  candidate, covered behavior, authorization, real dependencies and result next to the existing
  backlog item. Verify the same safety property, including denied and no-write paths when
  applicable. Record the release decision separately and leave the unperformed manual result open;
- a deferred check keeps its feature-specific production-readiness gate open but does not block
  unrelated bounded implementation work;
- move a check to `READY_TO_RUN` only after all prerequisites are confirmed;
- use `PASSED` only after the recorded closure criteria and cleanup are complete.

## Standard Validation Command Catalog

General:
```bash
git status --short
git diff --check
git diff --cached --name-only
git diff --cached --check
```

Backend targeted:
```bash
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*Support*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*TelegramBotRouter*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueRbacRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueBookingRoutesTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*GuestOrder*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenueOrder*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:ktlintCheck --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin --console=plain
```

Mini App:
```bash
npm --prefix miniapp run build
MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

XML failure scan:
```bash
grep -R "<failure\|<error" backend/app/build/test-results/test || true
```

Docs:
```bash
git diff --check
: "${NEW_DOC_FILE:?set the documentation file to inspect}"
grep -n '[[:blank:]]$' "${NEW_DOC_FILE}"
```

If Gradle OOM occurs:
- split by concrete test class;
- use `--max-workers=1`;
- if needed, rerun with `_JAVA_OPTIONS=-Xmx4g`;
- report whether XML has real `<failure>` / `<error>` markers.

## Area-Specific Smoke Checklist Index

| Area | Canonical doc |
| --- | --- |
| Guest communication | `docs/COMMUNICATION_MODEL.md` |
| Order/session/tab | `docs/ORDER_SESSION_TAB_CORE.md` |
| Venue operations | `docs/VENUE_OPERATIONS.md` |
| Staff profiles / Today Shift / Staff Schedule | `docs/STAFF_PROFILES_SHIFTS_TIPS.md` |
| Menu/stop-list | `docs/MENU_OPTIONS_STOPLIST.md` |
| Venue media storage/upload | `docs/MEDIA_STORAGE_UPLOAD.md` |
| Booking lifecycle | `docs/BOOKING_LIFECYCLE.md` |
| Telegram fallback/staff-chat | `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md` |
| Platform cockpit | `docs/PLATFORM_COCKPIT.md` |
| Security/RBAC | `docs/SECURITY_RBAC_MATRIX.md` |
| Analytics/events | `docs/ANALYTICS_EVENTS.md` |
| Growth/retention | `docs/GROWTH_RETENTION.md` |
| Consolidated Mini App launch smoke | `docs/audit/MINI_APP_LAUNCH_SMOKE_CHECKLIST.md` |

## Release / Staging Smoke Policy

Docs-only:
- no staging deploy;
- run local docs sanity;
- standard CI remains required after an authorized push/PR; the user/ChatGPT tracks it.

Runtime change touching backend/Mini App/Telegram:
- run relevant local checks first;
- after an authorized push, Codex verifies the exact remote SHA and STOPs;
- the user/ChatGPT tracks Actions; a later authorized release requires green checks for the exact
  release SHA;
- deploy staging only after CI is green unless explicitly doing a debug deploy;
- run product smoke relevant to the changed area.

The following ordinary staging deploy command is canonical in `docs/DEPLOYMENT_RUNBOOK.md` for
non-V126 releases only:
```bash
STAGING_PATH=/opt/hookah-bot \
STAGING_DOMAIN=staging.hookahtootah.club \
DOCKER_PLATFORM=linux/amd64 \
BACKEND_IMAGE=hookah_bot_ant-backend:<candidate-sha> \
EXPECTED_BACKEND_IMAGE_ID=sha256:<reviewed-image-id> \
./scripts/deploy-staging-controlmaster.sh hookah-staging
```

V126 must never use that build/upload/start wrapper. It is executed only one receipt-gated state at
a time through `scripts/v126-cutover.sh`, after a separately sealed image exists.

Post-deploy minimum:
- `/health`;
- `/db/health`;
- `/miniapp/`;
- changed product flow smoke;
- Telegram/staff-chat smoke if Telegram/staff-chat changed.

Do not claim production readiness from local-only checks.

## Failure Reporting Format

When Actions fail, report:
- failing job name;
- failing test class;
- failing test name;
- assertion/error message;
- first relevant stack frame;
- changed files in the commit;
- last local validation that passed.

Avoid:
- full Gradle tail without the assertion;
- unrelated warnings;
- huge logs unless requested.

Template:

```text
Actions failed in <job>.
Test: <class>.<test>.
Assertion: <message>.
First relevant frame: <file>:<line>.
Relevant changed files: <files>.
Last local validation that passed: <commands>.
```

## Manual Smoke Suites

Guest catalog search/filter:
- open the authenticated pre-QR catalog and confirm its initial request is unfiltered and returns
  only guest-available venues with favorites and today schedule intact;
- search by mixed-case name, city and address, then select a city and confirm backend `q + city`
  `AND` behavior;
- verify `%`, `_`, `!` and `\` are literal search text and oversized `q`/`city` fail safely;
- type quickly and switch filters while delaying an older response; confirm debounce reduces
  requests and the older response cannot overwrite the latest state;
- confirm city options exclude blanks, deduplicate case-insensitively, preserve display spelling
  and stay complete/sorted after search or filtering;
- verify retryable error, unfiltered empty catalog, filtered no-match copy and reset of both controls;
- add/remove a favorite in filtered results, reload the filter and switch accounts; confirm the
  optimistic state does not roll back and no query/favorite state crosses users;
- hide, suspend or subscription-block a matching venue and confirm search reveals neither its name
  nor address; restore it and confirm normal guarded visibility returns.

Guest communication:
- catalog `Задать вопрос` creates/reuses `VENUE_CHAT`;
- booking `Открыть переписку` opens `BOOKING_CHAT`;
- Help creates `SUPPORT_TICKET`;
- staff-call remains separate;
- support/venue chat does not post to staff-chat.

Order/session/tab:
- scan QR;
- personal tab created;
- first batch;
- second batch uses same session/order and new batch;
- second guest personal tab privacy;
- shared tab join by invite;
- close/expire prevents old order reuse.

Venue operations:
- queue sees order;
- detail sees batches/tabs;
- status update works;
- guest creates staff-call;
- staff-call active queue shows only `NEW` / `ACK`;
- staff accepts and completes staff-call;
- guest sees terminal `DONE`;
- auto-cancelled/`CANCELLED` staff-call appears to the same guest in the current table session as `Вызов отменён`;
- venue active queue does not show `CANCELLED`;
- guest does not see another guest/tableSession `CANCELLED` call;
- booking queue works if implemented;
- staff-chat receives order/call only.

Staff Identity Linking UX / Staff Operations Slice A / Staff Schedule staging smoke
(passed, excluding the deferred free-member create-from-member manual scenario below):
- accepted Staff member shows Telegram display name, `@username` when present or `Без username`
  with safe hint, role badge and link status; full raw id is not the main label;
- pending invitation shows role/status/created/expires and authorized revoke only, with no recipient
  identity; after accept it disappears and the active member appears with fresh identity/link state;
- Automated/contract coverage confirms that `Создать карточку` from a member row preselects that
  member/name, creates one Guest-hidden draft, changes the linked member to `Открыть карточку` and
  excludes it from repeat selection. A separate qualifying free-member manual run is not claimed;
- Manager sees active Staff identities/actions only and cannot receive Owner/Manager as editable
  targets; Owner retains current controls and protected/last-owner constraints;
- a second ordinary link is rejected; two concurrent create/link requests have one winner; existing
  duplicate data shows `К этому сотруднику привязано несколько карточек. Выберите основную и
  отвяжите остальные.` with no automatic cleanup or success audit;
- Manager duplicate state is read-only, exposes no arbitrary profile reference and offers no
  open/edit/link/unlink action; Owner opens the concrete wrong card in the common card list and uses
  the existing safe unlink flow; the other card stays linked, every distinct profile/shift/history
  remains visible, and no automatic merge/delete occurs;
- venue switch and account switch clear member identities, selected member, profile/link state and
  late responses; Staff/Guest never receive the internal directory and Guest DTOs remain unchanged;
- Manager sees `Добавить сотрудника`, can create only Staff, sees/revokes only pending Staff and
  cannot use the revoked invite; Owner still creates/sees/revokes Staff and Manager invites;
- Manager creates display-only and Staff-linked cards, edits/publishes/hides them, while Owner and
  other Manager cards are read-only; Owner and Staff self-edit regressions remain unchanged;
- Owner and Manager open `График смен`, navigate weeks, create/edit a future ordinary shift and
  create an overnight shift with `следующий день` copy;
- an `OPEN` date prefills effective venue hours, a date exception wins over weekly, `CLOSED` and
  `NOT_CONFIGURED` stay blank with manual copy, and load error is not shown as not configured;
- manual time survives date change, explicit `Заполнить по часам заведения` reapplies hours, and
  editing an existing shift preserves persisted times until explicit action;
- active shift has no edit action and requires stronger cancel confirmation; completed/canceled is
  immutable except that a future schedule-default canceled row has explicit restore;
- Owner/Manager selects several Staff/display-only profiles, applies common hours, overrides one
  interval, removes one employee and sees exact `Будет создано` / `Будет восстановлено` counts;
- a future canceled historical row remains visible with `Отменена`, old interval and explicit
  `Восстановить`; ordinary create reports the typed canceled conflict and never restores silently;
- scheduled/active/completed conflict blocks confirmation with a safe employee-specific reason;
- one mixed `CREATE`/`RESTORE` request commits all shifts and one audit per row; one stale/invalid/
  conflicting assignment leaves every row and audit unchanged;
- Staff opens `Мои смены`, sees only own rows and colleagues overlapping each row, including one
  display-only colleague; safe `staffProfileId` is allowed, while shift-row ids, private
  account/Telegram linkage and admin actions are absent;
- a second Staff account with no overlap sees no colleague/full-venue schedule;
- stale update is rejected and refresh loads the other actor's state;
- switching venue during a delayed request clears the old week and ignores its late response;
- switching venue also clears selected employees, per-profile interval overrides, confirmation and
  stale conflict state;
- a scheduled/restored row never appears in Guest `Сегодня работают`; manual Today Shift still controls
  Guest presence and does not erase planned times;
- no Telegram reminder/button, staff-chat message or outbox event is created.

Recorded result: **PASSED** after green Actions and staging deploy. At that pre-Slice-B smoke the
source remained `MANUAL`: only explicit manual Today Shift publication made a published
guest-visible card appear in `Сегодня работают`; planned/future schedule rows and the full staff
schedule remained private. The current correction is the Slice B release gate above: a venue may
now save `MANUAL` or active-only `SCHEDULE` with no fallback. The create-from-member step above was
not separately run with a qualifying free Staff member and is deferred only in
`STAFF-IDENTITY-MANUAL-001`.

Menu/stop-list:
- Owner toggles item unavailable;
- guest cannot submit stale unavailable cart;
- unavailable option is blocked;
- Staff/Manager permissions match policy.
- Owner/Manager shift-check draft changes make no request until confirmation;
- cancel and failed validation create no mutation/audit;
- one mixed item/option confirm is atomic and produces one safe completion audit;
- no-op confirm produces one audit with zero changed counts;
- stale expected availability rejects the whole batch and offers refresh;
- Staff entry/direct request and foreign venue request are denied without changing individual
  Staff availability policy;
- venue switch clears draft/selection and confirmed availability reaches Guest menu plus stale cart
  preview/add-batch validation.

Booking:
- Guest creates booking;
- Venue confirms;
- Venue proposes time;
- Guest accepts where implemented;
- Guest/Venue cancels where allowed;
- seated/no-show works only for confirmed bookings;
- pending and changed booking cards have no arrival buttons;
- stale staff-chat booking arrival callback does not change booking state;
- booking chat stays `BOOKING_CHAT`.
- the same booking opened from Guest, Venue Mini App and both Telegram directions resolves one
  thread; distinct bookings at the same venue remain distinct;
- two accounts across two venues cannot list, open or reply to each other's booking conversation;
  Staff and Platform cannot access ordinary booking chat through direct API;
- two simultaneous first opens/messages converge without split threads or message loss;
- an exact Telegram retry persists and enqueues guest notification/acknowledgement once;
- an injected message/update failure rolls the whole booking-message transaction back;
- opening a resolved booking thread displays that exact conversation even when another active chat
  exists or the target is outside the current list window.

Guest History:
- new guest sees empty History state;
- closed order appears in History;
- old closed order with no discounts/options opens detail;
- detail shows positions and total;
- missing `promotionDiscounts`, options or note does not crash;
- booking-only `SEATED` visit can show safe copy if no order lines exist;
- canceled/no-show/expired/pending/changed bookings do not appear as visits;
- `← Назад к истории` returns to the History list;
- Telegram BackButton inside detail returns to the History list;
- real 404 shows `Не удалось загрузить детали истории.`;
- foreign detail returns 404;
- guest does not see another guest's personal tab/order detail;
- shared-tab-only member does not see чужие personal/order details;
- booking `SEATED` + order closed does not double-count the same real visit where merge/dedup applies.

Post-Visit Feedback:
- Owner opens Venue Settings `Ссылка для отзывов` and sees the Yandex Maps/Yandex Business helper plus ethical hint;
- Owner saves a safe public review URL; Bot and Mini App read the same setting;
- Guest submits manual `5/5` from an eligible History detail and sees `Оставить отзыв на Яндекс.Картах` only when the URL exists;
- clearing the URL removes the CTA; no broken CTA or automatic Yandex redirect appears;
- Guest submits `1/5`; the feedback appears in the own-venue Feedback list with low-rating helper;
- Owner/Manager clicks `Связаться с гостем`; the exact `VENUE_CHAT` detail opens with `Отзыв после визита` context;
- an existing active chat is reused with fresh feedback context; a closed/resolved old chat leads to a new active chat;
- Owner/Manager sends a manual reply and Guest receives it in `Чаты`, not Support;
- Staff cannot see the Feedback section or follow-up action, including through direct API;
- feedback submit/follow-up creates no staff-chat notification and no support ticket;
- `VisitFeedbackWorker`, scheduled Telegram feedback prompts, marketing push and automatic Yandex redirect remain disabled;
- booking-only `SEATED` feedback keeps `Можно оценить бронь, встречу и обслуживание.` and non-seated booking outcomes remain ineligible.

Guest Favorites Phase 1:
- add/remove favorite from catalog;
- add/remove favorite from venue detail;
- Account shows the venue-only `Избранные заведения` list and open/book/ask/remove actions;
- empty state shows `Пока нет избранных заведений. Добавляйте их из каталога или карточки заведения.`;
- two authenticated users have isolated favorite state;
- hidden/suspended or subscription-blocked venue is filtered without disclosing its card data, while the favorite row survives temporary unavailability;
- restored/republished venue reappears from the preserved row;
- Bot-created favorite is visible in Mini App and Mini App-created favorite is visible in Bot;
- Telegram Profile and Catalog entrypoints open the shared current-user list;
- Back from Profile-opened favorites returns to Profile, and Back from Catalog-opened favorites returns to Catalog.

Platform/support:
- Platform sees support tickets;
- Platform does not see ordinary `VENUE_CHAT`;
- billing/manual status smoke if changed;
- lifecycle actions require reason/audit where implemented;
- Platform Owner tokenless `/start` opens Platform Mode without active Guest context and keeps Guest table routing while confirmed context is active;
- valid table QR shows safe venue/table labels and exact confirm/cancel, with no pre-confirm context/session/exit/dialog/draft/audit mutation;
- confirm/cancel and double-confirm have one conditional-consume winner;
- `PLATFORM_GUEST_QR_TEST_CONFIRMED` contains only standard actor plus safe venue/table/source fields and means confirmation, not `GUEST_CONTEXT_APPLIED`;
- activation late failures roll back session, exit, dialog and context together;
- exact Platform Owner Mini App re-entry requires matching active server-owned chat context and no exit marker; old token/session entry after exit fails closed;
- `Завершить визит` clears Guest context/dialog/draft/pending and preserves exit semantics despite current token/table/venue/subscription unavailability, then restores Platform menu.

Telegram/staff-chat:
- `/start` without table;
- `/start <table_token>`;
- exact Platform Owner confirm/cancel, opaque pending TTL/lazy cleanup, single-instance topology, stale/rotated/disabled token and audit/repository-failure denial;
- Guest/Staff/Manager/Venue Owner/wrong-chat/expired/replayed direct callback denial;
- concurrent confirm/cancel and double-confirm single-winner behavior;
- confirmed Platform Owner table menu, Guest action routing, guarded Mini App `mode=guest`, availability-independent exit and new-confirmation re-entry;
- fallback order;
- staff call;
- staff-call ACK/DONE;
- guest-visible staff-call `CANCELLED` copy `Вызов отменён`;
- staff-chat notification;
- callback role denial;
- pending booking staff-chat notification has no `Гость пришёл` / `Не пришёл`;
- confirmed booking staff-chat notification has arrival buttons;
- changed booking staff-chat notification has no arrival buttons;
- booking chat message does not appear in staff-chat;
- no support/venue-chat spam.

## Coverage Gaps / Known Risks

- Analytics implementation remains `PARTIAL` unless event emission/payload tests prove coverage.
- Permission parity remains `PARTIAL` unless route tests prove each direct API denial/allow path.
- Staff-call guest-visible `CANCELLED` is closed for the current guest/tableSession; manual cancel UI, quick replies and row-level actor/timestamp gaps remain future unless implemented.
- Real Telegram fallback order smoke remains required for release confidence.
- Platform Owner controlled Guest QR test is `DONE / MVP / STAGING-SMOKE-PASSED`; keep its CI selectors, single-instance topology and bounded Telegram role/privacy/exit scenarios in regression.
- Booking reminders and future no-show automation remain rollout-gated/partial.
- Booking conversation integrity is locally implemented and automated, but release confidence still
  requires green Actions, the production-data preflight/migration and bounded two-account real
  Telegram/Mini App staging smoke. Local tests are not evidence that production legacy rows are safe.
- Advanced support and billing/provider features remain future unless implemented and smoked. Growth remains partial, but Post-Visit Feedback MVP and venue-only Guest Favorites Phase 1 are staging-smoke-passed and stay in regression. Repeat Phase 1 is locally validated with deferred manual smoke in `REPEAT-MANUAL-001`; persistent templates, favorite menu items/options, recommendations/frequent items, notification opt-in, favorites-based promotions and loyalty remain future until their own bounded implementation evidence exists.
- Menu shift check is **MENU SHIFT CHECK PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED** and stays
  in regression. Per-venue `staff_stoplist_enabled` remains future.
- Staff Schedule Phase 1, Canceled Shift Restore + Bulk Assignment, Staff Operations Slice A and
  Identity Linking are `DONE / MVP / STAGING-SMOKE-PASSED`. Identity/linking,
  duplicate/race/Owner-only repair, restore/batch atomicity, typed-conflict,
  privacy/RBAC/effective-hours/Today compatibility remain regression gates.
- Staff-chat delivery history/personal notifications/topic routing remain future.
- CI coverage is strong for release-critical slices but not proof of every product scenario; area smoke checklists remain necessary.

## Roadmap Status

- Testing/QA smoke strategy: `UPDATED`.
- Guest order/session/tab isolation: **PR #198 MERGED AT
  `465ce33c4a9e244ad5f9771beadf35cfa7b8d9d4` / CI #504, #505 AND POST-MERGE #506 PASS /
  `ORDER-CONTEXT-MANUAL-001` BLOCKED_BY_ENVIRONMENT**. The remote PR branch is deleted; staging
  privacy/order release evidence is still open.
- V126 staging release: **NOT READY / NO APPLIED HANDOFF / GATE A NOT STARTED**. Staging remains on
  runtime `f577934691a1a7a79ba327c54e2055425142b7be`, Flyway V125, with V126 absent. The exact
  current-main candidate image, image ID and deployment descriptor are absent; the canonical
  target-operation registry is absent. Protected inputs have the expected shape/metadata, but
  approval, provenance and semantic binding are unproven. Policy-B R0 operational readiness remains
  unresolved and is on the V126 critical path. Historical HT-12R/HT-12P implementation and CI
  evidence remain in their dated sections; they do not establish current staging readiness.
- Booking conversation UX / distinct labels, inbox and unread discoverability:
  **INCLUDED THROUGH HT-12C ANCESTRY / AUTOMATED REGRESSION RETAINED / V126 EXECUTION REQUIRED**.
  The exact HT-12P baseline includes NULL-author system unread and fixed Guest queue/type guards; the
  sole current
  V126 contract forbids a mixed-version rollout and still requires final release identity, a drained
  single-new-image migration and the bounded live smoke. The preceding V124/V125 integrity /
  real-isolation slice remains historical regression evidence and is not reopened here.
- Catalog search/filter: **CATALOG SEARCH AND FILTER PHASE 1 / DONE / MVP /
  STAGING-SMOKE-PASSED** after green Actions, staging deploy and limited-dataset manual smoke.
  Extended dataset coverage remains non-blocking deferred manual smoke in
  `CATALOG-SEARCH-MANUAL-001`.
- Guest Preview Phase 2.1: **VENUE MINI APP GUEST PREVIEW / PUBLISHED + PRIVATE DRAFT READ-ONLY / DONE / MVP / STAGING-SMOKE-PASSED**.
- Menu shift check: **MENU SHIFT CHECK PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**; regression
  gates remain active.
- Menu item hard-delete audit: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM HARD DELETE AUDIT / DONE /
  MVP / STAGING-SMOKE-PASSED**. The existing mandatory PostgreSQL configuration class keeps the
  config/delete race and non-skipped XML gate. Option delete, price/update/availability and
  the broader audit program remain open.
- Menu category hard-delete audit: **DANGEROUS ACTION AUDIT SLICE / MENU CATEGORY HARD DELETE AUDIT /
  DONE / MVP / STAGING-SMOKE-PASSED**. H2/route/Telegram/privacy/rollback and PostgreSQL
  config/delete race gates remain in regression; CI minimum is 14. No migration was added.
- Menu option hard-delete audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION HARD DELETE AUDIT /
  ATOMIC BASE-PROFILE NORMALIZATION INCLUDED / DONE / MVP / STAGING-SMOKE-PASSED**. Focused local,
  mandatory PostgreSQL, green Actions, staging deploy and the bounded 17-scenario smoke are
  recorded complete; keep the contract in regression.
- Menu option create audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION CREATE AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. Repository `41/0/0/0`, routes `37/0/0/0`, Telegram `538/0/0/0`,
  route/security `1137`, PostgreSQL `26/0/0/0`, compile/ktlint, Mini App build and Playwright
  `169/169` are automated evidence; user-confirmed Actions, staging deploy and bounded smoke close
  only this contract. No migration.
- Menu item create audit: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM CREATE AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. Repository `44/0/0/0`, routes `40/0/0/0`, Telegram `542/0/0/0`, shared
  PostgreSQL `31/0/0/0`, compile/ktlint, Mini App build and Playwright `169/169` are automated
  evidence; user-confirmed Actions, staging deploy and bounded smoke are complete; no migration.
- Venue Menu Management existing-contract closure: **DONE / MVP / STAGING-SMOKE-PASSED**. Mandatory
  minima are repository `51`, routes `43`, Telegram `549`, Guest routes `61` and shared PostgreSQL
  `40`; user-confirmed green Actions, staging deploy and consolidated smoke are complete. No
  migration.
- Menu option rename audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION RENAME AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. The current 44-test shared menu concurrency XML gate, focused cross-surface tests,
  privacy/rollback checks, green Actions, staging deploy and bounded smoke are recorded complete.
  No migration was added.
- Menu option price audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION PRICE AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. Focused repository/route/order/history, current 20-test shared PostgreSQL, build/lint
  and `152/152` browser checks remain regression evidence; user-confirmed green Actions, staging
  deploy and bounded smoke close only this contract. No migration was added.
- Menu option availability audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION AVAILABILITY AUDIT /
  DONE / MVP / STAGING-SMOKE-PASSED**. Keep actor/source, exact-one/no-op, rollback and Shift Check
  aggregate-only behavior in regression.
- Menu item availability audit: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM AVAILABILITY AUDIT /
  DONE / MVP / STAGING-SMOKE-PASSED**. Focused repository/routes/Telegram/Guest and deterministic
  PostgreSQL gates remain regression evidence; user-confirmed Actions, staging deploy and bounded
  smoke close only this contract. GitHub CLI did not independently query Actions because its active
  token is invalid. No migration was added.
- Guest cart stale menu recovery: **GUEST CART STALE MENU SELECTION RECOVERY / REMOVED OR UNAVAILABLE
  ITEMS AND OPTIONS / PAYLOAD-BOUND IDEMPOTENCY + ATOMIC REJECTION / DONE / MVP /
  STAGING-SMOKE-PASSED**; **ITEM-LEVEL ACTION AND COPY POLISH / DONE / MVP /
  STAGING-SMOKE-PASSED**. Exact route/repository/migration/PostgreSQL concurrency and `169/169`
  browser checks remain regression evidence. The user confirmed green Actions, staging deploy and
  only the bounded smoke recorded in the launch checklist; this does not independently verify
  rollout topology.
- Venue Promotions Current/Archived Tabs UX: **VENUE PROMOTIONS LIST / CURRENT AND ARCHIVED TABS UX / DONE / MVP / STAGING-SMOKE-PASSED**.
- Promotion lifecycle status audit: **DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**; broader dangerous-action coverage remains partial.
- Promotion creation audit: **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**; mandatory repository/route/Telegram and PostgreSQL gates remain regression requirements. Configuration edit, schedule/target/reward, media/banner and broader dangerous-action coverage remain open.
- Promotion effective state clarity: **PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP / STAGING-SMOKE-PASSED**; time-derived presentation does not rewrite lifecycle state.
- Staff Operations Slice A:
  `MANAGER PARITY + SHIFT TIME DEFAULTS / DONE / MVP / STAGING-SMOKE-PASSED`.
- Staff Schedule Phase 1:
  `STAFF SCHEDULE PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED`; Canceled Shift Restore + Bulk
  Assignment and Identity Linking are also `DONE / MVP / STAGING-SMOKE-PASSED`; the Phase 1
  schedule/identity schema verdict remains `NO_MIGRATION_EXPECTED`.
- Staff Operations Slice B:
  `STAFF OPERATIONS SLICE B / OPTIONAL TEAM AND SCHEDULE MODULE / GUEST MANUAL OR SCHEDULE SOURCE / DONE / MVP / STAGING-SMOKE-PASSED`; local validation, independent review, green Actions,
  staging deploy, PostgreSQL V121 rollout and manual smoke are complete.
- Manual smoke checklist: `CONSOLIDATED`.
- CI coverage: `PARTIAL / release-critical split jobs current`.
- Frontend e2e: `PARTIAL`, with smoke coverage documented.
- Real Telegram smoke: `REQUIRED` for bot/staff-chat changes.
- Platform Owner controlled Guest QR test: **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP / STAGING-SMOKE-PASSED**; `NO_MIGRATION`, bounded CI/deploy/staging smoke complete.
- Staging deploy smoke policy: `DOCUMENTED`.
- Venue media foundation quality gate: `DOCUMENTED / STAGING R2 SELECTED / BROADER OPERATIONS OPEN`;
  PDF Inline UX is `USER_CONFIRMED_PASS / STAGING-SMOKE-PASSED` within the recorded scope below.

## Codex Workflow Guidance

Use the proportional final-report contract in `AGENTS.md`. Include the changed-area manual smoke
checklist for runtime behavior changes and retain required evidence and pending gates. A docs-only
task does not require an unrelated smoke checklist.

For ChatGPT handoff after a Codex summary, paste:
- Codex final summary;
- `git status --short`;
- any CI failure details if present.

ChatGPT returns the actual bounded next action for the current task state and authorization. Exact
`git add` file lists, commit messages and push instructions are provided only when publication is
already explicitly authorized in the current scope or is explicitly selected as the next
decision/gate; selection may prepare the authorization/publication instructions but does not make
publication already authorized. Deploy/staging-smoke instructions are provided only when deploy is
the authorized or explicitly selected next release step, applicable release prerequisites are
satisfied, and the change type requires deployment/smoke; deploy remains separately authorized.
Read-only review, diagnosis, analysis, BLOCKED, FAIL, NOT_PROVABLE and local-fix-review outcomes
return their actual next step and do not manufacture publication or deploy commands.


### Historical V126 runtime and current forward migration

The connected runtime fixture builds the complete unmodified V126-compatible source
`919abbb813cbbb724d628bdabeef8e905e6a1c42` from a local Git archive. Its full migration tree must
remain `765956602de896b4498a956753272a6bc2d2971e`; it must be an ancestor of the candidate. This
is a pinned **test input**, not replacement release authority or a deployable approved image.
Both connected runtime and ordinary-deploy integration use that actual historical JVM for
V125 -> V126. Image migration resources must match the archived source exactly. Production
V126 identities, checksum, schema guard, and all existing positive/negative consumers remain intact.

After historical scenarios, the connected fixture separately builds the current unmodified
backend and starts it against the same owned V126 PostgreSQL database. It requires exactly
V1–V130, all 126 historical Flyway rows structurally unchanged, and the explicit reviewed
V127 photo / V128 media / V129 public addresses / V130 backfill tail. Tail script names,
SQL type, success, installed rank, SHA-256 bytes and Flyway checksums are pinned. Current Java
`validate130` requires head V130, exactly 130 applied and zero pending migrations; both photo
tables remain required. The unchanged historical schema guard must still reject V130 with exit3.
A later migration requires explicit review and updated forward expectations; accepting arbitrary
higher heads is prohibited. No previous-image
rollback safety or staging compatibility admission is inferred from this test.

Portable runtime self-tests validate pinned source selection and historical/tail drift refusal.
Native macOS JVM plus disposable PostgreSQL can supplement this with actual migration evidence;
it does not replace the mandatory GitHub-hosted Docker/Caddy/systemd/ordinary-deploy gates.
Guest resolve snapshot tests disable the unrelated subscription billing startup job in their
fixture (as well as session cleanup); all no-related-writes assertions and both database variants
remain required. Billing behavior is validated separately.

The HT-RELEASE-REPAIR-01 feature candidate uses the same12 GitHub-hosted Ubuntu jobs.
The compose job runs the full Linux-required harness plus real owned Caddy and connected
PG17/Docker/JVM tests; no self-hosted/VPS endpoint is permitted. Endpoint wrappers reject
unexpected authenticated gh, nonloopback SSH/HTTP and proxy/redirect indirection. Synthetic
provider fixtures use an internal network and CA, and do not redefine denied-update
storage/replay. PostgreSQL Testcontainers17 cases must execute without skips; floors and
required test names include maintenance progress/denial cases. Version and sanitized
runtime result summaries are retained in CI logs. Independent checks continue after a
failure while the job remains failed. The compose job also requires the actual owned
Caddy/systemd interruption cases, reconciled terminal/ordinary deployment lifecycle,
and `test-v126-docker-daemon-linux.py --require-hosted-daemon`. The latter uses a second
ephemeral daemon with private socket/data/exec roots and managed containerd, no bridge
or firewall/sysctl changes, and only synthetic image/container metadata. It must never
stop or reconfigure the default daemon. Missing applicable native capabilities fail;
its portable self-tests are also part of the full harness. Exact native execution and
cleanup results remain required, not inferred from this wiring.
No green feature job substitutes for17 real smoke assertions, host reboot/power-loss
durability, accepted RPO or whole operational DR.

Exact repair implementation2866db99ae897817c7e9a745d19f3b487c5563b6/CI34484968850
executes these applicable gates: full Linux-required harness, all28 required PG cases,
real Caddy/systemd13+4, connected JVM/PG/Docker, ordinary handoff/two deployments and
five private-daemon metadata cases with strict identity/outcome/cleanup proof. The only
supervisor skip is the non-Linux platform-refusal case. Synthetic prerequisites/provider
and earlier handoff approval remain explicit; no full native cutover or running-JVM daemon
survival is claimed. Final report delivery must pass its own exact12-job CI and match the
reviewed report blobs; implementation-run success is not inherited by a later commit.


### HT-QR-01 legacy genesis validation

The existing Policy B CI entrypoints additionally run `test-v126-legacy-genesis.py`
(independent authority, complete inventory and both disposition routes),
`test-v126-genesis-transport.py` (closed frames, exact proposal and expiry), and the
network-denied owned Linux harness runs `test-v126-genesis-history.py`, its disposable
negative controls, and `test-v126-genesis-linux.py --require-linux-ssh`.
The latter uses the actual outer CLI, server-selected launcher, real sshd authentication,
physical flock and attended verifier with isolated synthetic observations. It checks
proposal → independent approval → genesis completion → INIT → baseline, partial states,
no repeated genesis, and separately authorized completion copying. A report-only claim
must refuse before registry creation; late refusal retains partial/UNKNOWN without a leaf.

Related complete bindings, INIT, supervisor, reconciliation, ordinary-deploy and daemon
contention suites remain required. Native hosted-amd64 Docker/systemd/PG gates cannot be
substituted by local arm64 capture-only checks. No synthetic PASS establishes operational
writer exclusion, accepted post-fence state, R0/G/Q, enrollment or permission for genesis.

## V125 offline initial-install assessment

The [local V125 slice](V125_LIFECYCLE_VALIDATOR.md#ht-new-staging-07--offline-initial-install-slice)
has no operational executor. Run `python3 -B -m unittest discover -s scripts -p 'test_v125*.py' -v`
and Python syntax compilation for its validator and both test files. The suite covers
EMPTY/prepared/closed-V125/UNKNOWN classification, actual migration/config/archive bytes,
image/platform mismatch, V126, imported/existing DBs, old target/epoch/credentials,
missing authority, replay, predecessor mismatch and premature Telegram opening.
All results remain non-authoritative. No Docker, SQL, network, browser or staging smoke
is involved; deployment/Policy B qualification remains separately gated.

## Prospective authority epoch qualification

For the [prospective isolated domain contract](V126_PROSPECTIVE_AUTHORITY_EPOCH.md), run
`test-v126-authority-epoch.py` (including `--negative-controls`),
`test-v126-prospective-authority.py`, `test-v126-prospective-transport.py`,
`test-v126-prospective-history.py --portable` and `--negative-controls`, and
`test-v126-prospective-native.py`. The existing isolated Policy B harness also requires
`test-v126-prospective-history.py --linux` and
`test-v126-prospective-linux.py --require-linux-ssh`, without skipped PASS.
Retain the applicable existing legacy/genesis/Policy B/DR/reconciliation suites and negative
controls, exact source/embedded parity, preservation and independent security review.
Synthetic consumer PASS is not operational producer evidence or deployment permission.


## UX08 E staff-photo validation

2026-10-30, `HT-VENUE-CARD-MEDIA-RESTORE-01`: **PARTIAL IPHONE ACCEPTANCE**, recorded from
the owner's confirmation: successful photo upload, working OWNER/MANAGER, STAFF mutation denial,
no consent/publish step. Guest display was not tested because the venue is unpublished; physical
R2 deletion after cleanup remains unverified. No full UX08 closure, backup/restore or production
admission follows from this evidence. Remaining checks below still apply.

Public-card media discovery is a separate frontend slice: OWNER/MANAGER see the Bot-first guide
under Settings/card, STAFF has neither an entry nor a usable direct route. Test expansion without
URL/popup/file picker/upload or automatic save, retained dirty description and Back guard, explicit
save and return, honest close/reload warning, explicit Bot venue selection and return instructions.
Exercise image/PDF MIME delivery and passive inline pages in Guest, Published Preview and authenticated Draft,
plus private foreign-media rejection and preview return. Browser fixtures establish rendering and
transport contracts only, not actual Telegram WebView behavior. Run build/TypeScript, focused
`venue card media` plus existing preview cases, then full Playwright. A read-only audit of the
legacy path may use GuestVenueRoutesTest, VenueGuestPreviewRoutesTest (including private saved
state) and the Bot description/media selectors; no backend runtime is changed by the guide.

Current contract: `HT-UX08-STAFF-PHOTO-DIRECT-MANAGEMENT-01` supersedes the earlier consent/
separate-publication UX08 model. The old `HT-UX08-STAFF-UI-CONSENT-FIX-01` report is historical
consent-flow evidence, not the current acceptance contract.

`StaffPhotoLifecycleH2Test` and `StaffPhotoLifecyclePostgresTest` share direct lifecycle/RBAC/
failure tests. PostgreSQL must execute with zero skips. Verify OWNER and MANAGER upload, replace
and delete display-only, STAFF-, MANAGER- and OWNER-linked cards within their venue, without
widening protected profile/account/linkage rights. STAFF own preview remains; every photo action
and legacy self-edit of photoRef is denied. Foreign actors are denied before bytes are read.

Success must return current APPROVED photo, no candidate and no fabricated consent fields.
Legacy current APPROVED survives; old PENDING/HIDDEN candidates and hidden current photos never
activate on read/retry/upgrade. Retired consent/publish/revoke returns 410 to authorized managers
and 403 to STAFF/outsiders, with unchanged revision/audit/data. New upload must not publish a hidden
card or change Guest settings, MANUAL/SCHEDULE selection or Today visibility.

Cover failed/ambiguous PUT, DB-finalization rollback, actor demotion during PUT, same-key replay,
changed body/revision, competing replacement, delete during upload and stale post-delete replay.
Old photo remains available until successful atomic replacement; delete immediately denies both
private and Guest delivery. `StaffPhotoConcurrencyPostgresTest` observes a real lock waiter at
finalization commit: cleanup rechecks its predicate and preserves the new current photo. Failed
cleanup retries, expired leases, late PUT tombstones and profile/venue deletion keep durable
ownership. Image tests use synthetic pixels/EXIF; SDK tests use loopback S3 and synthetic credentials.

`StaffPhotoRoutesPostgresTest` exercises authenticated direct management across Owner/Manager
sessions, protected photo rights, legacy-client denials, byte headers, exact MANUAL/SCHEDULE and
card/Guest visibility, and module-disabled management deletion despite upload quota exhaustion.
Run photo plus Staff/Invite/Platform membership/Guest/Preview/RBAC regression suites, compileKotlin
and ktlintCheck; require zero skipped PostgreSQL tests. Migration files must remain unchanged.

Mini App: TypeScript, production build, focused `R2 photos` and UX08, then full Playwright smoke.
Exercise one automatic upload after selection with no consent/publish requests, Manager protected
card photo CRUD without card-edit controls, STAFF read-only own/legacy preview, hidden-card upload,
lost-response exact-key/file/revision recovery, stale GET suppression, pending Back/Forward,
changed linkage, multi-card and cross-venue retained selection, preserved non-photo drafts,
invalid/cancelled picker and truthful errors. Open panels refresh on app return; collapsed cards
perform no private reads. Inspect Owner/Manager/Staff/Guest states at 390×844, 390×568 and desktop.

Local results alone do not establish Cloudflare connectivity, staging acceptance or iPhone Telegram
picker conversion. The owner-confirmed subset above is separate manual evidence. New runtime
changes still require publication, exact-release CI and separately authorized staging/manual smoke;
remaining acceptance is open. No live R2 PUT/DELETE, deploy or staging migration is authorized by
these local checks; see `MEDIA_STORAGE_UPLOAD.md` for the later checklist.

### UX08 migration head and historical V126 regression boundary

Cursor migration tests retain PostgreSQL V126/H2 V127 as exact historical targets, including
schema/index/history and dialect-specific DDL failure/rollback assertions. They separately assert
the reviewed pending tail (PostgreSQL V127/H2 V128 staff photos), execute it, validate the full current
head and retain existing cursor data/metadata. A future append requires an explicit expected-tail
update and forward-migration validation; it must not silently turn a historical target into latest.

`test_simple_staging.py` checks the real immutable V1–V126 bootstrap manifest independently from the
current contiguous V1–V127 manifest. It exercises exact prefix preservation, refusal of fresh V127
installation, digest-bound forward compatibility review, backup before forward update and schema
rollback refusal. Its synthetic review is test input, never staging compatibility approval.

`test-v126-cutover.sh` checks its original immutable release snapshot with the original complete,
PostgreSQL and H2 tree identities, cursor SQL blob/SHA-256/Flyway checksum. Current SQL must preserve
all historical names, non-executable regular-file modes and bytes; only the explicitly reviewed
photo migrations may follow. Negative controls cover early SQL edits, executable modes, removal,
unreviewed tail and reviewed-tail drift. The unchanged production migration guard accepts the
historical snapshot and rejects the current forward-release tree. This does not authorize using
the V126 cutover executor for V127, or automatically approve rollback after a schema change.

Run the full backend migration-sanity selectors plus photo persistence, `test_simple_staging.py`,
the full `test-v126-cutover.sh` and the applicable Compose Linux gates. Actual hosted Linux,
Caddy/systemd, PostgreSQL17 and the CI libpq18 prerequisites remain mandatory where required.
Missing tools, platform refusal, skipped tests and portable fixture success do not establish a
Linux gate PASS. No workflow gate is disabled and no historical production fingerprint is replaced.


### HT70 optional R2 configuration regression boundary

Run `python3 -B -m unittest discover -s scripts -p test_simple_staging.py -v` and
`python3 -B -m unittest discover -s scripts -p test_ghcr_publish.py -v` (CI-pinned PyYAML).
Cover unchanged legacy runtime/default-off, both verified jurisdiction shapes, complete
backend-only propagation, unknown/missing/invalid fields and input limits, redacted CLI failures,
old-runtime addition/rotation/disable/removal, explicit `--apply-config`, trusted old hashes,
actual-container drift (including unexpected photo keys), DB binding and untouched neighbor.
Combined config + forward migration must still require review and backup, persist UNKNOWN on
failure, block blind retry and refuse schema rollback. Synthetic credentials are not provider evidence.

Where local Docker and the fixture images are available, run
`HT_SIMPLE_STAGING_DOCKER=1 python3 -B -m unittest discover -s scripts -p test_simple_staging_docker.py -v`.
Its isolated historical backend verifies real Compose environment delivery of a complete disabled
synthetic R2 block, config reload/backend recreation/removal, PostgreSQL forward migration/backup,
unchanged DB binding and neighbor/cleanup. CI transport is mocked at `verify_ci`; the portable
suite verifies the real public-API contract. This fixture does not exercise real R2 connectivity
or actual photo operations. Linux Caddy/systemd/owned-SSH/libpq gates remain separate; macOS or
skipped fixtures are not their PASS. Frontend suites need no repeat for deployment-only edits.

## HT-VENUE-CARD-R2-DIRECT-UPLOAD-01 — direct information media

Validate OWNER/MANAGER own-venue list/upload/replace/delete/attachment and section visibility;
STAFF/foreign/direct-route denial, legacy Telegram identity/order, and Guest/Published/Private
Preview byte delivery with opaque IDs, visibility changes during GET and no raw refs. Exercise
JPEG/PNG/PDF success, malformed/signature/MIME/dimension/size/active-PDF denial, 10-file cap,
failed replacement, stale revisions, lost-response idempotency, concurrent reservation/expiry,
membership revocation during PUT, cleanup failure/HEAD verification/late PUT and parent cascades.

Run VenueInfoMedia*Test on actual PostgreSQL with zero skipped tests plus H2 fixtures, existing
GuestVenueRoutesTest/VenueGuestPreviewRoutesTest, Bot media selectors and StaffPhotoStorageTest.
On Docker 29 local Testcontainers needs `_JAVA_OPTIONS='-Xmx4g -Dapi.version=1.44'` (existing
local environment workaround, not application configuration). Run Kotlin compile/ktlint,
TypeScript/build, focused `direct venue info media|venue card media` then full Playwright.
Run scripts/test_simple_staging.py for new flag validation, exact observed runtime, append-only
V128 manifest and existing release/rollback gates. No live R2 is involved in these tests.

The ordinary iPhone upload/view, Preview/Guest and return/reopen scope has the owner-confirmed
PDF result below. Unreported picker/cancel/orientation variants, new-R2 Bot delivery, restart
durability, full private-bucket admission and actual DELETE/HEAD absence remain separate gates.
UX08 staff-photo partial acceptance remains separate; production and backup/restore are not
established by these local checks or by the bounded PDF acceptance.


## HT-VENUE-CARD-R2-DIRECT-UPLOAD-FIX-01 — review regressions

FIX-01's disposable host probe now tests only the bounded lexical preflight and fail-closed
missing-worker behavior. It never calls OpenPDF. Full parser attack execution is exclusively in
Linux Docker under the OS boundary documented below; JVM heap/timeouts alone are not containment.

P2 delivery: exercise the actual PostgreSQL outbox with delayed consumption and a first-send 429;
record successful HTTP transport order text → legacy photo → R2 document. Recheck visibility at
dispatch and after R2 GET. P2 UX: lose a response, traverse History Back/Forward without the
Navigation API, and verify identical file bytes/idempotency key; exercise FAILED → refresh →
explicit new operation → success while the old attachment survives the failure. No browser file
persistence or real iPhone acceptance follows from those mocked Chromium tests.

The ordinary required `backend-release-critical-routes` job explicitly selects all eight
VenueInfoMedia classes plus VenueInfoPdfClientTest (three methods, including independent PNG slots) and checks their XML minimum
counts with zero failures/errors/skips. The existing Router class selection includes the delayed
outbox regression. Existing required classes and gates are retained.


## HT-VENUE-PDF-ISOLATED-WORKER-01 — mandatory OS proof

Run `python3 -B -m unittest discover -s scripts -p test_pdf_worker_contract.py -v` plus all 65
`test_simple_staging.py` contracts. Verify exact historical document hash, explicit topology
admission/capability, PG/neighbor preservation, foreign/duplicate service and mount refusal,
resource/network/identity/config drift refusal, and parser call-site confinement.

`python3 -B scripts/test_pdf_worker_docker.py --image <exact-local-image-ID> --evidence-dir <new-dir>`
is mandatory in the full-image reproducibility guard before artifact admission/publication. It
requires Linux Docker/cgroup v2 and Java compiler for trusted IPC/resource fixtures; it cannot skip
when enforcement is absent. Keep CI's `umask 077`: each probe is compiled in its own disposable
directory, then only its generated `.class` is made `0644` and that directory `0755` for the
read-only mount used by UID/GID 10001. Sources and other files retain their permissions; class
loading failures must fail the proof before artifact admission. The contract suite compiles both
probes under `umask 077` and checks this permission boundary.
It uses only uniquely labelled disposable local containers/volume,
with the same immutable image for worker and bounded byte clients. PDF bytes stay in memory.
The primary/client JVM has no parser invocation. Never run hostile OpenPDF inputs in a Mac or
ordinary Gradle JVM. Persistence/route tests inject an explicit transport fixture; they are not
structural-parser evidence, and all actual PDF admission cases remain in mandatory Docker proof.

Exercise alternative-whitespace xref bombs, actual/escaped Prev self-cycles, hybrid/encrypted,
cyclic indirect Kids, graph amplification, deep/large structures, truncation, normal 1/200-page
and large-stream PDFs, active/escaped JavaScript denial; strict malformed/partial/stalled IPC;
one active parser under concurrency; forced child freeze → deadline → kill/reap → queued retry;
worker supervisor crash → automatic Docker restart and unbounded-entrypoint refusal. Verify no zombies/parser processes,
network connection or rootfs writes, no credentials/DB/R2/Docker mounts, exact cgroups/zero swap.
Separate trusted resource probes intentionally hit their own container memory/PIDs/CPU limits;
record OOMKilled/EAGAIN/throttling, never host OOM. Keep memory.peak/events, cpu.stat, pids.peak,
per-case time and safe fixed-message logs; parser errors and document content are not logged.

Optional local real-controller transition proof:
`python3 -B scripts/test_pdf_worker_transition_docker.py --image <local-ID> --postgres <local-PG17> --evidence-dir <new-dir>`.
It seeds only a synthetic managed historical current-schema state, retains a sentinel and exact
PG binding through real Compose recreation, rejects implicit admission and worker CPU drift.
CI/registry acquisition and host operator admission are fixtures; no claim of V126 bootstrap or VPS.

For **HT-PDF-WORKER-DURABLE-SWAP-FIX-01**, run the HT70 portable suite and
`test_pdf_worker_contract.py`. They cover worker-only annotation, exact historical
document/hash compatibility, unchanged runtime/schema/PG/neighbor, stale healthy
with nonzero swap refusal, missing systemd limit, annotation drift and bounded fixed
read commands. These mocks do not prove systemd enforcement.

Use the existing local worker-capable image, without rebuilding Kotlin or Mini App:

```bash
python3 -B scripts/test_pdf_worker_swap_docker.py \
  --docker-context desktop-linux --image <exact-local-Hookah-image-ID> \
  --evidence-dir <new-private-directory>
```

This uses only a unique disposable Compose project and labelled tmpfs volume. It
checks actual HostConfig annotations, native health, the native HT70 observer and kernel limits before/after
worker recreation, retains a canary with a nonzero swap allowance unchanged, then
removes only its own resources. A cgroupfs/Desktop result is
`DOCKER_PIPELINE_PARTIAL`: OCI spec and systemd reload are **not observed**.

The full gate requires a separately provisioned **empty dedicated Linux VM**, hostname
`ht-pdf-swap-proof-<unique-suffix>`, root, local Unix Docker endpoint, systemd PID1,
cgroup v2/systemd driver, Docker 29.9.2, Compose 2.40.3 and runc 1.5.2. No existing
containers or `/opt/hookah-bot` may be present. With the same command use its local
context and explicitly add `--systemd-reload`. The script refuses a Mac, a shared
host, a remote endpoint, existing containers or mismatching runtime versions before
any test mutation. It rechecks the owned-container set before either reload.

`SYSTEMD_SWAP_PROOF_PASS` requires observed Compose → Docker → actual OCI annotations,
systemd `MemorySwapMax=0` and kernel `memory.swap.max=0` at creation, after reload,
after recreation and after another reload. The canary must retain its own limit and
ID. Snapshots include exact runtime versions, image ID and OCI spec hashes, never
environment/credentials. No availability of such a VM means `VERIFICATION_REQUIRED`,
not a skipped-test PASS. Never invoke this reload gate on the shared VPS, even if
the worker is currently unhealthy. Recovery/publication need separate authorization;
see the PDF zero-swap subsection of `STAGING_ORDINARY_RELEASE.md`.

Executed **HT-PDF-WORKER-SYSTEMD-PROOF-01**, 2026-11-04: `SYSTEMD_SWAP_PROOF_PASS`
on a disposable Lima VZ Ubuntu VM, Docker29.9.2 / Compose2.40.3 / runc1.5.2,
containerd2.4.2, systemd255.4-1ubuntu8.17, cgroup-v2/systemd, ARM64 kernel6.8.0-142.
All four snapshots showed kernel swap0, systemd swap0, memory402653184, PIDs64,
CPU100000/100000, native health and native HT70 observation PASS. Actual OCI carried
the typed annotation; the canary's ID/spec/32MiB swap limit remained identical.
Evidence and source hashes are in
`/private/tmp/HT-PDF-WORKER-SYSTEMD-PROOF-01/systemd-proof/`.
This closes the isolated mechanism gate, not amd64 VPS release/recovery acceptance;
the shared VPS was not used. The test image is a local fixture, not the live release.

Run backend media PostgreSQL (including nonempty V127→V128), cleanup/RBAC/Guest/Preview, Bot
ordering/outbox, StaffPhotoStorage, all three PdfClient methods, Kotlin compile/ktlint, TypeScript
build, focused and full Playwright. XML must show actual expected methods with zero skips/errors/
failures (a non-void JUnit method can disappear without a skip). CI retains class selectors/XML
minima and all existing gates. The release/ordinary iPhone PDF result is recorded below;
unreported live R2/resource/error cases, production and future rollout acceptance remain separate
and open. Structural success is not antivirus proof.


## HT-VENUE-INFO-PDF-INLINE-UX-01 — passive pages and visible upload results

Frontend-only validation: standalone TypeScript, production build, focused Playwright
`PDF inline|direct venue info media|venue card media`, existing Guest/Preview regressions and full
Mini App smoke. No backend, migration, R2 or isolated parser-worker change. Existing backend PDF
admission/security gates are preserved; browser tests are not substitutes for them.

Use real deterministic classic-xref PDFs with painted pages and text, not a MIME-only fake header.
Assert actual canvas pixels change on page navigation; three documents keep independent counters;
1/200-page documents render only a selected page. Cover 320/390 px and landscape, one/multiple
uploads with delayed server responses, immediate saved-byte cards without Guest Preview, stable
open section/scroll/card identity, progress/success/FAILED/UNKNOWN and unchanged same-key retry.
Exercise 403/404/503, malformed PDF, 10 MiB/200-page limits, worker failure/recovery, foreign/private
path and provider-URL refusal, no normal blob link/popup, and no execution of legacy PDF actions.
Download fallback rechecks access and refuses a now-hidden document. Check worker termination,
zero retained canvas pixels/object URLs after exit/pagehide, in-flight cancellation and repeated
open/close. JPEG/PNG-only pages must not load the PDF renderer. Scroll lazy media into view before
asserting decoded pixels. Full-screen browser screenshots are layout evidence, not iPhone proof.

P2 regressions (`HT-VENUE-INFO-PDF-INLINE-UX-P2-FIX-01`, selector `PDF inline P2`) run against
the production bundle in Chromium and WebKit. Inject three cancellations **after FontFace
registration**, worker error, a silent dead worker and a rendering failure after SVG-filter
creation. Count document-owned fonts/filters, not only workers/canvases/URLs; also cover normal
completion, page change and in-flight route exit. Keep a second real PDF and an app FontFace
registered to prove ownership isolation. Check `document.activeElement` after section/attachment
hide/show, refresh and replacement; user focus movement (including subsequent blur) must win.
Removed/disabled actions and a closed editor cannot receive restored focus; measure scroll caused
by focus separately from normal layout/scroll anchoring when status copy changes.

The three-file editor regression checks the document scroll offset at every response and the
already-saved card's viewport position at the final response. Keep both checks because the upload
controls can shrink above the card while the browser's scroll offset stays constant.

Optional production/WebKit local gate (same synthetic API routes, no staging calls):

```bash
miniapp/node_modules/.bin/tsc -p miniapp/tsconfig.json --noEmit
npm --prefix miniapp run build
MINIAPP_E2E_PORT=5174 MINIAPP_E2E_PRODUCTION=true MINIAPP_E2E_WEBKIT=true npm --prefix miniapp run e2e:smoke -- --grep 'PDF inline|direct venue info media|venue card media' --workers=1
MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

The WebKit project is opt-in; default full smoke remains Chromium. Use its matching Playwright
browser revision. Pin renderer and worker together, check emitted local assets in production as
well as Vite dev, and record browser/version. Safari ≥16.4 is the pinned legacy build target, not
a blanket Telegram WebView support guarantee. Older/unsupported clients must show an honest error
and explicit fallback. Device memory pressure, app suspension, native file providers and iOS
download dialogs require the manual gate below.

### Recorded PDF staging acceptance — 2026-11-01

**PDF INLINE UX / USER_CONFIRMED_PASS / STAGING-SMOKE-PASSED**.
Release `099a5b7a9ab3d8e9a03b352daf548b5858d056ec`,
[PR #237](https://github.com/koteev-m/hookah_bot/pull/237) and
[PR #238](https://github.com/koteev-m/hookah_bot/pull/238) merged;
[main CI](https://github.com/koteev-m/hookah_bot/actions/runs/41264605603) has 15/15 mandatory
jobs, `publish-ghcr`, build and browser smoke PASS. The owner-supplied Codex HT70 report records
**STAGING_DEPLOYED / SUCCESS** at [staging](https://staging.hookahtootah.club).
Exact image, previous/new SHA, runtime checks and unchanged configuration/resource boundaries
are recorded in [PROJECT_STATUS.md](../PROJECT_STATUS.md#ht-pdf-release-acceptance-docs-01--pdf-release-and-iphone-acceptance-2026-11-02).

On 2026-11-01 the project owner reported the agreed checks passed on a real iPhone in Telegram
Mini App. Confirmed scope:

- PDF upload and display;
- sequential upload results;
- page navigation and counters;
- Preview and Guest card;
- available OWNER and MANAGER actions;
- JPEG/PNG images;
- return to the app and reopening.

This is owner confirmation, not independent device-automated testing. iPhone model, exact
iOS/Telegram versions, screenshots, individual action times and per-step negative-test evidence
were NOT_SUPPLIED. It does not assign PASS to every numbered step/variant below. Conditional
errors, download after failed rendering, real provider failure, forced OOM, data recovery/deletion
and physical R2 cleanup are not separately confirmed. Unreported native-picker, rotation and
memory-pressure variants retain their regression/acceptance requirement. The result closes only
this PDF staging slice, not the entire media subsystem, production or market launch.
No device test, live storage operation or deploy was repeated in this docs task.

### Manual iPhone scenario (separate staging authorization)

Retain this scenario as the regression checklist for future releases.

1. Record exact deployed SHA, iPhone model, iOS/Telegram versions and venue publication mode.
   OWNER and MANAGER each open Settings → Public Card → Photos/PDF; keep a text draft unsaved.
2. Pick one ordinary two-page PDF from Files. Observe `Файл 1 из 1` and server-wait progress, then
   `PDF загружен`, a saved PDF card and first-page content in the same open section. Text draft
   and scroll stay intact. No Guest Preview or separate publish is required for confirmation.
3. Select JPEG + PNG + PDF together, then put three PDFs in one section. Observe numbered
   sequential progress, separate success/error rows and each saved card. Cancel the native picker;
   retry a lost response through the existing same-key flow, without duplicate attachments.
4. Open Private Draft Preview and then an already Published venue's Preview and normal Guest card.
   Scroll to each PDF, inspect page 1, switch 1 → 2 → 1 independently, check text/image quality and
   counters. JPEG/PNG still display. No blob navigation, new window or iOS dialog during viewing.
5. Rotate portrait/landscape, scroll away/back, background Telegram, return, close/reopen the Mini
   App three times. Check responsive controls, restored viewing, no blank/stale pages, freeze or
   reload from memory pressure. A fresh screen may start at page 1; selected page survives suspension.
6. Hide a document/section from a second authorized session and request its next page/reopen it:
   expect access denial, no stale cached download. Turn connectivity off and retry; a visible error
   must replace the pending state. Exercise a known malformed legacy fixture only in the authorized
   test venue: Retry/download guidance, no blank screen or script/action execution.
7. Only for an available document whose inline rendering fails, explicitly tap Download; verify
   fresh access, useful file name and understandable iOS download behavior. Normal viewing must
   never require this fallback. Verify legacy Telegram media still displays through platform routes.

For future releases, retain this checklist and record PASS/FAIL/NOT_PROVABLE per step. The
owner-confirmed result above is bounded to its stated scope; remaining device/live-storage
variants need their own evidence. Local WebKit is not Telegram on iPhone. No deployment is
authorized by this scenario or by local READY_FOR_REVIEW.


## Personal venue links — HT-VENUE-PERSONAL-LINKS-01 local quality gate

Required regression: deterministic Cyrillic/mixed-alphabet slug normalization, empty/long/invalid
values, same-name separate venues, city/address collision handling, competing PostgreSQL creates,
forward backfill, permanent aliases/deletion reservations and audit rollback. Check independent
catalog visibility, same-venue Owner/Manager/Platform rights and unauthorized writes. Direct public
entry, alias, authenticated venue payload and venue ID must share lifecycle/subscription denials.
Compare domain row counts (including subscription/address registry) around repeated public GETs;
legacy subscription lazy initialization must not be called from the public/link preview paths.

`VenuePublicLinksTest`, `VenuePublicLinksPostgresTest` and `VenuePublicLinksRoutesTest` cover these
contracts. PostgreSQL tests must execute with zero skips, not only H2. Existing
`VenueOnboardingConcurrencyPostgresTest`, GuestVenue/RBAC, TelegramBotRouter and ApplicationMenu
regressions remain relevant. PostgreSQL migration head is V130; H2 is V131. Preserve previous SQL
migration bytes and the existing SQL release manifest contract.

`StagingSeedPostgresTest` additionally runs the exact SQL body of `scripts/seed-staging.sh`
through its transactional Kotlin adapter on disposable PostgreSQL 17.11. Require a registered,
resolvable unique slug, published lifecycle, repeat stability before/after a manual slug change,
preserved foreign addresses/aliases and complete rollback on allocation failure. Never run the
seed against live staging/production as a local test. No migration change is needed for this fix.

```bash
JAVA_TOOL_OPTIONS=-Dapi.version=1.44 _JAVA_OPTIONS=-Xmx4g ./gradlew --no-daemon --max-workers=1 :backend:app:test --tests '*VenuePublicLinks*' --tests '*StagingSeedPostgresTest*' --tests '*GuestVenueRoutesTest*' --tests '*VenueRbacRoutesTest*' --tests '*VenueOnboarding*' --tests '*VenueOwnerAccount*' --tests '*TelegramBotRouter*' --tests '*TelegramApplicationMenuTest*' --tests '*PostgresMigrationSmokeTest*' --console=plain
./gradlew --no-daemon --max-workers=1 :backend:app:compileKotlin :backend:app:ktlintCheck --console=plain
npm --prefix miniapp run build
MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke -- --grep 'personal links'
MINIAPP_E2E_PORT=5174 npm --prefix miniapp run e2e:smoke
```

The personal-link Playwright cases use mobile 390×844: working-role Guest entry through startapp
and fallback WebApp query, exact venue address, card/menu/Telegram Back, reopening through App,
explicit catalog exit through both `Каталог` and `Все заведения Hookah Tootah`, invalid payload, A visit/cart while browsing B with B ordering disabled,
selected-venue link copying, unavailable/draft copy, cancel/confirm and read-only Manager controls.
Keep existing printed QR/invite/home/booking/order/support regression, including 43-character table
tokens with a `venue_` text prefix; only short venue payloads belong to the new namespace. Browser mocks do not prove
Telegram external configuration or physical iPhone behavior.

The P2 regressions also cover successful table QR superseding a personal browsing choice while
failed/denied/unavailable/invalid/cancelled scans preserve it and authorization. Explicit card/menu
selection must work with and without an active visit, including mobile Telegram Back, without
changing the visit, selected tab, cart or creating an order. Ordinary table entry still defaults
to its ordering menu; an explicit personal card entry remains a card until the guest chooses Menu.

Local evidence lives in `/private/tmp/HT-VENUE-PERSONAL-LINKS-01/`; consult its validation report
for actual results and candidate hashes. Separate authorized staging migration/deploy and published
venue Telegram/iPhone smoke are required before acceptance. Verify Main Mini App independently of
MenuButtonWebApp and verify the configured public origin routes `/v/*` to backend.

## Guest experience local quality gate

- Run the guest-experience Playwright scenarios with catalog, a direct venue entry, menu without a
  table, a different venue during an active visit, QR outcomes, Back, chat retry, profile fields,
  retention screens and protected media. Use 320, 360, 390 and 430 CSS pixels and inspect real
  browser screenshots with large text and a dark Telegram theme.
- Run `GuestExperienceRoutesTest` on both H2 and PostgreSQL 17. It checks ownership, write-once
  birthday, concurrent reply replay, promotion visibility, booking and visit cursors, guest order
  ownership, favorites and venue-scoped loyalty.
- The separate iPhone Telegram smoke covers startapp entry, camera cancellation/denial/success,
  table A while browsing venue B, Telegram Back, the keyboard in chat and profile, and inline
  material paging. Browser fixtures provide local coverage. Physical-device acceptance is a release check.
- Guest UI and role-entry changes also run ordinary no-mode launches for Guest, Owner, Manager,
  Staff and Platform Owner, multiple-role choice, revoked/incomplete access and a stale guest
  browsing preference. Retain explicit QR/venue entry, active-visit isolation and unsaved work
  guards. Inspect light/dark screenshots at 320/360/390/430 CSS pixels with large text, Telegram
  custom colors and live theme changes. Measure normal text at 4.5:1 and meaningful control
  boundaries at 3:1, including the active table header.
- Media layout coverage includes initially collapsed sections with no media requests, single-page
  and five-page narrow/tall PDFs, width fit, bounded canvas allocation, inline page navigation,
  rapid collapse/reopen, cancellation and revoked access. Assert no guest open/zoom/download
  buttons or technical file-format labels. Include portrait, landscape, square and unusually tall
  photos without cropping, plus owner editor regression checks. The opt-in
  `MINIAPP_E2E_ANDROID=true` project uses Chromium's Pixel 7 profile; it and the WebKit iPhone
  profile provide browser emulation. Verify actual gestures, keyboard and safe areas on devices.

### Unified theme and inline materials: manual acceptance

Run in real Telegram on iOS and Android after a separately authorized release. Use test roles and
published test materials; do not create real orders or modify profiles as an incidental smoke step.
For each row, PASS requires every expected result; any mismatch is FAIL with device/theme/step
and screenshot. An unavailable role or fixture is NOT RUN, not PASS.

| Action | Expected result |
| --- | --- |
| Open Main Mini App as Guest, Owner, Manager, Staff and Platform Owner; switch available modes without changing Telegram settings. Repeat with light, dark and custom colors, then change Telegram theme while open. | Correct authorized mode; same background, surfaces, text and button palette across modes; live update, readable controls; no forced light Venue/Platform. |
| Visit working screens: venue dashboard/orders/bookings/menu/settings/card/hours/staff/shifts as permitted; staff calls/profile; platform venues/create/applications/owners/support. | Existing navigation and permissions remain; forms, errors and selected states are readable, no white panels in dark theme or horizontal scrolling. |
| Open catalog, a direct venue startapp and an old HTTPS venue link at 320–430 CSS px; increase text and open keyboard in chat/profile. | Venue/card/context retained; safe areas and focused fields remain usable; navigation does not cover content; old links still resolve. |
| Scan test QR, open menu and inspect active table; browse B while visiting A, then return. | Menu opens directly; venue/table/status readable; cart and bill remain bound to A; no unintended request or visit transfer. |
| Open a venue card with collapsed “О заведении” and other published sections; expand/collapse repeatedly. | Section names remain visible without format labels; materials load only on expansion; closing removes rendered resources; reopening has no stale result. |
| Expand one-page, five-page and very tall documents; scroll down and use arrows, then Back. | One full-width page at a time, natural height, readable vertical scrolling; N из M and arrows only for multi-page files, accessible without covering bottom navigation; next page starts at its top; no separate viewer/open/zoom/download buttons. Back retains guest context. |
| Expand portrait, landscape, square and very long photos. Temporarily lose access/network and retry. | Full content at section width with original proportions, no crop or empty fixed-height frame; safe inline error/retry, no download suggestion or private URL. |
| Open owner materials editor and file picker; inspect existing entries and upload guidance without saving changes. | Existing upload/replace/hide controls retained; hints explain inline photos and arrow paging; existing formats and limits unchanged. |

Automated theme coverage measures text contrast (4.5:1), control boundaries (3:1), overflow,
themeChanged and cross-mode token equality. Inspect actual Chromium/WebKit screenshots in both
themes; viewport reports alone do not replace visual review. Browser emulation does not establish
physical Telegram camera, keyboard, BackButton or native safe-area behavior.

## Venue draft publication and branded public origin

`HT-VENUE-DIRECT-MINIAPP-LINK-01`: for the additive `telegramUrl` response field,
run `VenuePublicLinksTest`/`VenuePublicLinksRoutesTest`, Telegram auth and venue-payload
fallback tests, compile/lint, HT70 portable tests, Mini App build and the targeted
`personal links`/`venue publication` Playwright cases. Check absent Main Mini App
configuration, exact server-generated payload for two venues, authenticated entry,
lifecycle/subscription denial, path-only ID/slug/payload selection despite conflicting
query parameters, unchanged HTTPS/aliases/fallback and clipboard denial. Registry/DB logic and frontend guest
navigation are unchanged; browser auth mocks do not prove signed Telegram launch
or BotFather configuration.

`HT-VENUE-SINGLE-TELEGRAM-LINK-01`: the owner confirmed direct Микс launch on iPhone
on 2026-11-04 using the former staging bot. For the current bot and launch URL,
use the [environment checklist](VENUE_PUBLIC_LINK_ORIGIN_CHECKLIST.md). The owner
block has exactly one **Скопировать ссылку** action and a Telegram URL.
Assert exact server-returned links for two selected venues, no HTTPS field or copy
fallback, disabled copy for absent/null `telegramUrl`, a chat link, a different venue or closed guest access,
publication refresh and clipboard fallback. Reuse backend/HT70 evidence only after
matching source/test hashes; rerun Mini App build and focused personal-link/publication
smoke for UI changes. Post-release iPhone acceptance still covers the new copy UI,
another venue and preserved existing visit/QR/HTTPS links. Verify the independent
bot-chat flow with the flag disabled and direct launch on the exact bot before activation.

Local acceptance: run `VenuePublicationRoutesTest` (H2 with authenticated HTTP), `VenuePublicationPostgresTest`
(real PostgreSQL and venue-row contention), the `VenuePublicLinks*`, Guest Preview, Venue RBAC,
Platform lifecycle and Telegram router/keyboard suites, Kotlin compile/lint, Mini App build, and
Playwright (including the mobile `venue publication` cases). Keep the standard migration and
release checks. There is no new SQL migration.

H2 checks per-venue authorization, a readiness change after the check, disabled catalog
visibility, and subscription denial after publication. PostgreSQL checks one audit across two
publishers, rollback on audit failure, and a publish waiting behind a committed suspension.
Browser tests cover explicit cancellation/confirmation, no auto-save, read-only Preview and
same-screen status and link refresh. Branded origin tests cover default and explicit origins,
environment restrictions, invalid origins, Host spoofing and preservation of aliases/fallback.

Before accepting an independently authorized release, smoke the selected test venue through
Telegram on mobile as Owner and Manager, and verify the guest result and unchanged printed QR.
HT70 prelaunch root activation has its own [operations checklist](VENUE_PUBLIC_LINK_ORIGIN_CHECKLIST.md).

### HT-WEB-001 · Проверки браузерной авторизации персонала

При изменении [контракта браузерного входа](WEB_STAFF_AUTH.md) сверить DTO, права и ошибки,
TelegramAuthRouteTest, SessionAuthTest, StaffWorkSessionPostgresTest и связанные фикстуры приглашений.
В обязательном PostgreSQL-прогоне использовать BrowserAccessPostgresTest, BrowserPasskeyPostgresTest
и PasskeysTest. Проверить одноразовые подтверждения, UV и привязку к origin, отказ при чужом устройстве,
повторный наём, отзыв уже выпущенных JWT, сохранение личного кабинета и границ Venue/Platform.
Проверить доступ к статистике владельца и собственному графику вне смены. Проверить одновременное
открытие и ограничение смены, выход после серверного отзыва, запрет повторного использования запуска Telegram.

StaffWorkSessionMigrationTest должен провести сохранённые данные через идентификацию и затем PostgreSQL
V159 → V160 и H2 V160 → V161. Сверить исторические контрольные суммы, роли, связи, продажи,
заявки переноса и прежние рабочие сессии. Обновлять только хвост проверенных описями миграций.
Для клиентской интеграции проверить один HTTPS origin, cookie и реальный Ktor/PostgreSQL.
В `web-access.spec.ts` проверить отсутствие заведений после увольнения, принятие нового
приглашения в прежнем профиле, возврат из фона при задержке прав и конкуренцию вкладок.
На реальном сервере подтвердить сохранение других ролей и отказ старому JWT и refresh
после повторного найма. После потери сети проверить автоматический возврат без открытия смены.
При изменении выхода исчерпать квоту входов, проверить отдельные пределы отзыва и роль
проверенного deviceId при смене cookie. В двух вкладках проверить 429 с задержкой тела,
потерю ответа после записи, повтор в той же области, перезагрузку, возврат из фона и смену
аккаунта. Проверить локальную блокировку без ответа на первичный session и при переполненном
хранилище без BroadcastChannel. Проверить отказ записи в оба хранилища, закрытие приватного
уведомления во второй вкладке, недоступность автоматического восстановления и явный повторный вход.
При завершении работы через «Ещё» проверить сохранение личной сессии. При смене аккаунта на общем
устройстве проверить закрытие обеих сессий. В Telegram отдельно проверить отказ WebAuthn, альтернативу
с TOTP, подтверждение ключа на сервере, закрытие без регистрации и переход без секретов.
Синтетический аутентификатор и виртуальный CTAP2 не закрывают приёмку на физических ключах,
телефоне, в WebView, при межустройственном QR и реальном восстановлении после потери устройства.

Для первого ключа из Telegram дополнительно проверить BrowserAccessPostgresTest и
`passkey-handoff.spec.ts` в Chromium и WebKit. Обязательны отказ до явной сверки, привязка cookie,
повторное открытие и потеря ответа, 429 опроса с отменой, чужая сессия без автоматического входа,
параллельные попытки и разные ключи, отзыв роли, TTL, защита существующего профиля и удаление
резервных кодов при уходе в фон, включая поздний ответ. На локальном HTTPS с Ktor и PostgreSQL
сверить исходный ID и роли после повторного входа, одну запись ключа и отсутствие открытой смены.
На восстановленной в изоляции копии с новой JVM отказать даже для ещё не истёкшей попытки.
Отдельно проверить физические переходы Telegram → браузер → Telegram → браузер на одном телефоне.

### HT-STAFF-SESSION-001 — long-running Venue authorization

Check `StaffWorkSessionPostgresTest`, `TelegramAuthRouteTest`, `SessionAuthTest` and the
affected membership mutations against the current schema with real PostgreSQL. Keep the
existing guest/platform and maintenance checks. Confirm the two additive migrations in
release order (guest transfer first, then PostgreSQL V158 / H2 V159 working sessions), including
the complete historical migration inventory. `StaffWorkSessionMigrationTest` migrates from each
predecessor and verifies an existing transfer request and sale are preserved. The specific browser suite `staff-session.spec.ts`
uses the release assets and controlled API/time to exercise multiple rotations across a 16-hour
shift, continuing monitoring after five quiet hours, expiry during sleep/network interruption,
lost refresh/logout responses, monitoring-only, role/account changes, and an exact order action.
Run Chromium and WebKit. Reuse the isolated localhost `StaffWorkSessionLiveTest` handoff for
a release browser against real Netty/Ktor and isolated PostgreSQL using synthetic signed
Telegram launches and the injected test clock; the fixture is opt-in via its environment
variable and must never be started against a deployed database. Financial tests use real
PostgreSQL and the existing application operation identities. Include the affected Venue shell,
booking, split-bill, order action, guest and Platform authentication regressions.

Physical device acceptance remains a separate gate: Telegram Desktop, Telegram Web (including
iframe/storage restrictions), mobile Telegram foreground/background, network loss, two
independent launches, ending a session, monitoring-only and authorized role revocation.

### HT-WEB-001 · Единый профиль и браузерное обслуживание

Проверять `BrowserAccessPostgresTest`, `StaffWorkSessionMigrationTest` на обоих диалектах,
соседние проверки Flyway, TelegramAuthRouteTest, привязку при первом /start, доставку
уведомлений по реальному субъекту и отзыв рабочего доступа. В положительных фикстурах
субъект Telegram занимает не более 52 бит. Проверить случай отличающегося внутреннего ID.
Не пропускать конфликт, отзыв, смену адресата кода между отправкой и вводом, повтор,
запоздалое подтверждение другого посещения, выход с общего устройства и смену пользователя.

На собранной Mini App запускать `unified-account.spec.ts`, `web-entry.spec.ts`,
`web-access.spec.ts`, `staff-session.spec.ts` и `passkey-handoff.spec.ts`. Тесты с прямым
импортом исходных модулей, включая `telegram-context.spec.ts` и `venue-dashboard-alerts.spec.ts`,
требуют Vite. Для приглашений проверять связанные сценарии `guest-smoke.spec.ts`.
Изолированный HTTPS, Ktor, PostgreSQL, виртуальный аутентификатор и имитация провайдера
дают разные виды доказательств. Физические устройства, внешние кабинеты проверять отдельно по [контракту](UNIFIED_ACCOUNT.md).

### HT-WEB-001 · Совместная проверка

Проверить PostgreSQL V160 → V162 и H2 V161 → V163 на заполненных данных.
Для закрытого обновления PostgreSQL проверить прерывание на V161, неизменность проекции
V160 и запрет старого процесса. Проверить физические контракты, восстановление холодной,
закрытой и заполненной целевой точек, включая подтверждённые и ожидающие визиты.
При изменении схемы явно пересмотреть допустимые префиксы, манифесты и описи.
Отдельные проверки чистого Docker, штатной VM и точного образа по регламенту сохраняются.

В `backend-telegram-lightweight` три браузерных сценария обязательны для каждой базы.
`GuestTableResolveAvailabilityTest` использует H2, а `GuestTableResolveAvailabilityPostgresTest`
использует PostgreSQL. В обоих классах запускаются заказы в Chromium и WebKit и проверка
публичного QR с двумя авторизованными гостями. Для локального запуска нужны JDK 21, Node 20,
OpenSSL, Docker для PostgreSQL, `npm ci`, `npm run build` и установленные браузеры Playwright
из каталога `miniapp`. После пересборки запускать оба класса с `--rerun`.
Флаг `HT_GUEST_VISIT_BROWSER_TEST=1` включает дополнительные сценарии PostgreSQL.
Для двух сценариев заказа используется временный HTTPS-прокси на loopback. Гостевой путь проходит через
Ktor и PostgreSQL. Проверить автоматическое и ручное подтверждение, потерю ответа, пересадку,
приватность истории двух участников, создание профиля и повтор после сохранения.
При пересадке или смене QR до первого успешного ответа сохранить исходного участника и корзину.
После смены аккаунта в другой вкладке необходимы повторный просмотр профиля и явное согласие.
Вместе с H2 проверить конкурирующие подтверждения и чтение после освобождения стола.
Наборы с импортами модулей `/miniapp/src/` выполняются в Vite. Для остальных проверок
отдельно зафиксировать, использовалась ли релизная сборка и какие ответы были синтетическими.
