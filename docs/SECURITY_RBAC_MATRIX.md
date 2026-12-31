# Security / RBAC Permission Matrix

<a id="personal-duty"></a>

## Гость сайта · HT-WEB-003

- Отдельные GET `/api/public/venues` с фильтрами `q` и `city`, карточка по slug,
  меню и разрешённые медиа повторно проверяют публикацию и подписку. Скрытие из
  каталога исключает поиск. Прямая ссылка и старые зарезервированные псевдонимы
  сохраняют доступ. Запасной `~id` доступен только для записи без slug в каталоге.
  В публичном ответе нет личного статуса, рабочих интервалов сотрудников, ролей
  пользователя, рабочих настроек или команд заказа.
- Полное личное устройство допускается по списку методов и путей в
  `BrowserStore.personalBookingRequest`. Чтение собственных броней и архива, слоты,
  планы, создание, перенос, подтверждение и отмена используют действующие проверки
  в обработчиках. Переписка ограничена своей бронью и `BOOKING_THREAD`.
  Другой гость, рабочий токен и `guestOnly` этим доступом не обладают.
  Сопоставление владельца выполняется по внутреннему UserId. Действующая
  Telegram-привязка проверяется отдельно. Новых ролей и прав сотрудников нет.

## Рабочий доступ и табель · HT-WEB-001

Сервер проверяет текущую роль, заведение, авторизацию и допуск. Действуют прежние ограничения
кассы, подписки, режима наблюдения и доступности модулей. Гостевой и платформенный вход
не становятся рабочими. Личный вход на доверенном устройстве не заменяет рабочую авторизацию.

| Роль вне разрешённого периода в режиме SHIFT | Доступ |
| --- | --- |
| Сотрудник и управляющий SHIFT | Личные сведения, собственное расписание и табель. Зал и оперативные действия закрыты. |
| Управляющий VIEW | Дополнительно разрешённые чтения обзора, зала, меню, заказов, броней, вызовов, продлений, расписания и статистики. Без изменений и рассмотрения чужих записей. |
| Управляющий ALWAYS и владелец | Работают в пределах своей роли. Вне планового окна обычные персональные сигналы зала не включаются автоматически. |

В FREE график не требуется. В SHIFT доступ даёт объединение окон действующих назначений
того же человека в этом заведении. Левая граница включена, правая исключена. Учитываются
зона заведения, полночь, назначение накануне и ранний доступ на завтра. Нет действительного
графика или привязки — нет допуска по расписанию. Публичная отметка «Сегодня» не заменяет
назначение и не перезаписывает табель. На смену привязки карточки с назначениями действует
защита от передачи смен другому человеку. При снятии роли или членства старые назначения
не возвращают полномочия после повторного найма. Управляющий не меняет свои назначения
даже пакетно. В режиме SHIFT только владелец переключает модуль расписания.

### Данные и команды

- В ответах `GET /api/venue/me` и обзора поле `duty` определяет доступ вместе с `permissions`.
  Важны `canWork`, `canRead`, `alerts`, `active`, `since`, `until`, `nextStart`, `nextEnd`,
  `zone`, `openDisputes`, `unattended`, `noticeVersion` и `latestNotice`. Статус окна
  `start` принимает FREE, OFF или ACTIVE. После сна, смены пользователя, сети или заведения
  доступ сверяется с сервером. Отказ DUTY_REQUIRED не требует выхода из аккаунта.
- `GET /api/venue/{venueId}/duty` возвращает также `records`, `notices`, `day`, `name`,
  `canApprove` и доступную руководителю команду. В обычном режиме чтения сотрудник видит
  только свои записи. Время факта передаётся как местная дата и время заведения.
  Несуществующее или двусмысленное время при переводе часов отклоняется.
- POST на тот же путь принимает `action` и последнюю непрозрачную `version`. Только владелец
  меняет MODE (FREE или SHIFT), BUFFER (`beforeMinutes`, `afterMinutes` от 0 до 180) и
  POLICY (SHIFT, VIEW или ALWAYS с `userId` и версией соответствующего управляющего).
  Только владельцу GET возвращает `modePreview` для противоположного режима.
  Прогноз перечисляет людей, роли, привязки, доступ до и после, сроки и последствия
  для оповещений. POST MODE требует ещё `mode` и `previewVersion` из этого прогноза.
  Сервер повторно проверяет роль и рассчитывает прогноз под блокировкой.
  Несовпадение прогноза даже при равном числе теряющих доступ даёт 409 без смены режима.
  Клиент заново читает состояние и запрашивает подтверждение. Старый клиент без
  версии прогноза должен обновиться. Версия прогноза не заменяет проверку прав.
  В табеле `lateAssignment` показывает назначение с момента начала смены.
  `resolveBlockedReason` поясняет запрет решения спора, который действует и при POST
  RESOLVE. Автор такого назначения не является независимым проверяющим.
  Назначения, изменения и отмены по-прежнему проходят через `staff/shifts`.
- `telegramAvailable` показывает возможность управлять личными уведомлениями, а
  `telegramEnabled` отражает согласие. POST `NOTIFY` получает в поле `version`
  отдельную ревизию `telegramVersion`
  и `enabled` без `userId` и `shiftId`. Адрес берётся из действующей связи Telegram.
  Доступ к рабочим действиям не нужен и не выдаётся. По умолчанию согласия нет.
  Сервер сохраняет адрес и момент изменения согласия в членстве и пишет аудит.
  При отказе адрес очищается. Версия рабочих прав и уже запрошенные ответы не меняются.
  После неопределённого результата перечитать настройки. Старое согласие не позволяет
  доставлять сообщения на другой адрес или после сброса членства.
- Для REPORT, CORRECT, RESOLVE и STOP передать `shiftId`, версию строки и `reason`.
  Для факта нужны `actualStart` и `actualEnd` либо у руководителя `absent` после начала смены.
  OFF_PLAN использует версию инициатора и интервал. Без `userId` он сообщает о своей работе.
  Уполномоченный руководитель может указать другого участника. Это никогда не даёт допуск.
  Версия проверяется в транзакции под блокировкой заведения. При 409 или потере ответа
  перечитать состояние перед следующим действием. Журнал и аудит записываются вместе.
- Нельзя подтвердить собственные часы, разрешить спор о своей корректировке или исправить
  оспоренное время, минуя разбор. Изменивший план после начала также не решает этот спор.
  Пересечение подтверждённых интервалов одного сотрудника в заведении отклоняется.
  STOP останавливает все текущие пересекающиеся окна, без отзыва входа или закрытия кассы.
  Операция доступна в отдельном экране при серверном `canStop`. Из общего табеля без
  подтверждённой привязки доступен срок выбранной смены. Общий срок сверяют в профиле.
  Для перехода в личную запись проверяются ключ смены и день заведения. При повторном
  использовании карточки нельзя связывать с новым человеком часы по совпадению имени.
  Для завершённой смены показываем ссылку в профиле лишь при подтверждённой сервером
  связи назначения с действующим участником (`opensWindow`). История остаётся в общем табеле.
  Управляющий не прекращает доступ другого управляющего. Смена табеля не отменяет STOP.

PostgreSQL V163 и H2 V164 сохраняют исходные SQL. В `venues` пустой `duty_epoch` задаёт FREE.
Политика и версия членства лежат в `venue_members`, адресат и остановка в `staff_shifts`,
история в `staff_time_events`. [Строгий переход](DEPLOYMENT_RUNBOOK.md#duty-cutover)
обязателен. V162 не применяет эти ограничения, откат одного образа недопустим.

## Рабочий обзор и товарные read models — локальное расширение

HT-VENUE-OPERATIONS-STATS-UX-01 / REVIEW PENDING: dashboard protocol 3 не расширяет права.
STAFF получает свои разрешённые заказы/вызовы; booking tasks/messages требуют BOOKING_MANAGE.
OWNER/MANAGER получают products/additions только своего venue через server-side membership check
в той же read transaction. Platform Owner без venue grant и Guest management aggregates не получают.
Все новые JOIN ограничивают venue/session/tab; raw contacts, сообщения и Telegram identifiers не входят
в dashboard/KPI payload. Потеря доступа закрывает панель и очищает данные; late response не возвращает
старый контекст. Sound/mute/view не являются бизнес-authority и не создают ACK/DONE.

Товарные summary/categoryTotals/categoryPage сохраняют те же OWNER/MANAGER grants. categoryKey и
expandedCategoryKey проверяются внутри разрешённого venue; чужой/неизвестный ID не раскрывает имя
или наличие чужой категории. Новый scope не даёт Staff/Guest/Platform Owner без venue grant доступа
к статистике. Все три уровня строятся одной read-only транзакцией; GET не создаёт факты или отметки.
Категории/детали и ответы прежнего аккаунта очищаются при revoke и смене контекста.


Booking attention deep link (LOCAL REVIEW PENDING): только разрешённая BOOKING_MESSAGE получает
threadId из той же связи booking/venue/guest. Messages detail сохраняет SUPPORT_MANAGE и собственную
серверную проверку типа/venue/участников. BOOKING_MANAGE не расширяет эти права. STAFF/Guest/foreign/
revoked и Platform Owner без venue grant не получают management-переписку или read-marker mutation.
Dashboard остаётся read-only; только разрешённое точное открытие меняет cursor actor/thread.
401/403 очищает ранее загруженные detail/list; поздний ответ disposed контекста не возвращает данные.

## Booking reminder preference · HT-BOOKING-REMINDER-ROLLOUT-001

`GET /api/venue/{venueId}/booking-settings/reminders` — Owner и Manager своего
заведения, включая прежнюю роль ADMIN как Manager. Ответ `private, no-store`
содержит настройку, разрешение сервиса и до пяти планов без контактов,
сообщений, содержимого очереди и технических ошибок. Отдельные права очереди
`BOOKING_VIEW` сохраняются. Staff и пользователи без действующей роли управления
не получают доступ к настройке.

`PUT` того же пути — только Owner. Транзакция блокирует строку заведения,
проверяет членство и ревизию, сохраняет изменение и `BOOKING_REMINDERS_CHANGED`
в аудите. Повтор того же значения не создаёт нового события. При конфликте
ревизии или потере ответа клиент перечитывает состояние по действию пользователя.

## Analytics stage 2 API access

| API | Allowed | Explicitly denied |
| --- | --- | --- |
| `/api/venue/{venueId}/stats/v1` | Same-venue OWNER/MANAGER membership in the read snapshot | STAFF, Guest, foreign/revoked member; Platform Owner without venue grant |
| `/api/platform/analytics/v1` | Configured Platform Owner identity | Venue roles/Guest without that identity |

Membership, venue timezone and optional table ownership are read on the same read-only snapshot
as metrics. No analytics grant expands operational accounting authority. Filters are allowlisted;
unknown/repeated keys fail validation. Errors expose no foreign names/contacts; payloads exclude
raw PII, support text, chat IDs and provider payload/secrets. Responses use no-store. GET never
creates subscription rows/events or repairs legacy data. Tests: `KpiRoutesTest` and both
`KpiReadModels*Test` suites; formulas/coverage are canonical in `ANALYTICS_EVENTS.md`.

Stage 3 Venue Stats UI keeps the existing OWNER/MANAGER entry and server grants. Its v1 client
checks definition version, venue/section/table context and period before rendering. Period changes,
venue disposal, account change, backgrounding and 401/403 clear previous analytics. Late responses
cannot restore data from the old context; permission loss refreshes membership in Venue shell.
STAFF/Guest/Platform Owner without venue membership have no management entry/grant. No PII or raw
backend errors are displayed. `VenueStatsUiContractTest` binds the browser fixture to real GET/RBAC;
`venue-stats.spec.ts` and the existing navigation smoke exercise context loss and frontend denial.


Stage 4 Platform Analytics uses the existing configured Platform Owner grant and `GET /api/platform/analytics/v1`.
Venue roles and Guest are denied on the server. The client validates definition version, UTC period,
section, null venue/table scope and aggregate-only shapes before rendering. No operational venue accounting
is requested. Role denial, logout, account change, background/dispose clear visible metrics; ignored-abort
late responses cannot restore them. The shell invalidates its grant after access loss. Account checks run
before paint and before applying any response; new entry obtains fresh server authorization.
Raw errors, PII, message contents, chat IDs and provider payloads are never displayed. Drill-down only
navigates to existing authorized screens, without new actions or implied filter propagation.
`PlatformAnalyticsUiContractTest` covers real loopback Ktor/H2 HTTP, all-role denials and whole-domain
read-only fingerprints; `platform-analytics.spec.ts` covers adapter scope and context/race/privacy boundaries.

## Analytics foundation trust boundary

`HT-ANALYTICS-FOUNDATION-IMPLEMENT-01`: **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS**.
Adds internal facts only; no new API, role grant or UI.
D1–D4 definitions are APPROVED in `ANALYTICS_EVENTS.md`. Existing server RBAC and venue isolation
continue to govern the originating mutation. Channel is a server entry-point enum, never guest
input or a guess from batch source. Producer identifies server code, not user identity. New
analytics metadata excludes comments/reasons, raw PII, Telegram/initData, tokens and payment data.
Domain state/facts remain authoritative; analytics must never grant access or decide money/status.
Staff keeps allowed operational counters only; shared reporting is a subsequent scoped stage.


Nth Hookah (`HT-GROWTH-LOYALTY-PRODUCTIZE-002/003`): OWNER/MANAGER alone manage their
program and correct an exact earning unit or erroneous issue, or cancel an unissued sponsored
promise. These operations require current membership, own venue, required reason, durable request
id and transactional audit. STAFF has only existing ORDER_STATUS_UPDATE delivery authority and
safe reward-status/funding explanations; STAFF never receives paid-unit correction choices,
internal reasons/history or expense DTOs. Direct API/callback and retry cannot bypass these checks.
Guest sees only own progress/conditions/reward state; no internal funding, correction, payment-fact
or expense fields. Session pointers are read hints, not authority. Preview never writes.

Writers lock venue → current membership → order/context → loyalty facts and recheck role after
waiting. Corrected-unit and operation uniqueness are durable. Actor/chat-bound Telegram delivery
confirmation still rechecks role, and cannot author a financial correction. Audit records real
actor/source, exact unit, old/new eligibility/funding and unchanged payable; reasons are management
only, never ordinary Guest/Bot messages. Receipts, immutable snapshots and tenant/guest attribution
remain existing server-side sources of truth.

`HT-GROWTH-LOYALTY-REVIEW-FIX-01`: `loyaltyHistory` in existing order detail is management-only
(OWNER/MANAGER, current own-venue membership). STAFF/Guest receive no financial operation reasons,
actor/time history or cancellation links in DTOs. Reads join the redemption's actual order/venue
and recorded audit/operation facts; they never write financial data. Existing mutation permissions
are unchanged. The general Guest loyalty list includes only that user's own APPLIED facts; no
extra ordering, financial or venue authority is derived from a displayed program.

`GET /api/venue/{venueId}/loyalty` is read-only for current OWNER/MANAGER of that venue.
It returns program terms, aggregate reward facts and noncash expenses by currency. STAFF and
Guest have no access. Individual actors and reasons remain confined to management order detail.

## Menu content scope — HT-MENU-DESCRIPTIONS-FEATURED-01-R1

`MENU-DESCRIPTIONS-001` / `MENU-FEATURED-001`: **LOCAL IMPLEMENTED / REVIEW PENDING**.
Existing own-venue `MENU_MANAGE` allows OWNER/MANAGER description authoring and manual featured
selection/order. STAFF, foreign/unaffiliated, revoked membership and Platform-only users gain no
such write authority. Guest reads descriptions and available featured items under existing venue
access; ordering still requires the active guest context and existing server-side validation.
Featured ids are verified against the same venue inside the locked transaction; stale replacement
is `409 MENU_FEATURED_STALE`. Description audit excludes text; featured audit contains at most six
old/new ids plus version and operation UUID. `HT-MENU-DESCRIPTIONS-FEATURED-FIX-01` requires
version CAS and durable operation replay under the same own-venue MENU_MANAGE guard; revoked
membership cannot replay a completed request through the route. Operation ids are scoped by venue,
request hash binds version + ordered ids, and replay returns current state without a write.
Writes, receipt and audits roll back together. No new pricing, order, billing or staff-chat power.
See [menu contract](MENU_OPTIONS_STOPLIST.md#item-descriptions-and-manual-recommendations--ht-menu-descriptions-featured-01-r1).

## Hall/seating permissions (HT-HALLS-SEATING-TABLE-BOOKING-01)

| Operation | OWNER / MANAGER | STAFF | Guest |
| --- | --- | --- | --- |
| Hall, layout, capacity, activation, rules, image upload | Own venue | Deny | Deny |
| SEATING_OPERATE: seat, extend, move, release | Own venue | Own venue | Deny |
| BOOKING_MANUAL_CREATE: agreed CONFIRMED offline booking | Own venue | Own venue | Deny |
| Assign/change another booking or normal BOOKING_MANAGE | Existing permission | Deny | Own allowed lifecycle only |
| Public availability/current hall image | Allowed | Allowed | Published/available venue only |

New command transactions re-read membership and role under lock. SETTINGS and manual creation are
separate permissions; manual creation does not grant booking management or Platform Billing.
Hall/table/plan/booking IDs are always checked against venue scope. Staff replay after revocation is
denied. Legacy table mutation callers pass the real actor for the same transactional authorization.

Public availability contains only table number/capacity/layout/availability and public hall image
metadata. It never contains another guest's name, phone, booking comment, amount, seating/visit id
or storage object key. Private responses use no-store. The public image endpoint authorizes the
currently selected READY image of an enabled public hall; it does not redirect to administrative
APIs or expose object-store credentials. Source/author and offline phone live only in private venue
booking records. Audit payloads use object IDs, not phone or free-form guest comment.

Дата актуализации: 2026-08-30.

Статус: **current product reference / UPDATED**. Runtime permission parity and the broader
dangerous-action audit remain **PARTIAL** unless a specific route, test or smoke result is cited.
Menu item, empty-category and option hard-delete audits (including atomic Telegram base-profile
normalization), menu option rename/price/availability, menu item availability, promotion
creation/lifecycle and staff role/removal are
**DONE / MVP / STAGING-SMOKE-PASSED** only for their bounded contracts. Menu shift-check is
**DONE / MVP / STAGING-SMOKE-PASSED**. Menu option create is **DANGEROUS ACTION AUDIT SLICE /
MENU OPTION CREATE AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Menu item create is **DANGEROUS
ACTION AUDIT SLICE / MENU ITEM CREATE AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. The existing
category/item management closure is **VENUE MENU MANAGEMENT / EXISTING-CONTRACT AUDIT AND
TRANSACTION CLOSURE / DONE / MVP / STAGING-SMOKE-PASSED**; it grants no new role or cross-venue
authority. Shared initial menu bootstrap is **VENUE MENU ONBOARDING / SHARED INITIAL MENU
BOOTSTRAP / DONE / MVP / STAGING-SMOKE-PASSED** and grants
no new role, Platform or cross-venue authority. Venue Mode, staff, booking,
Telegram fallback, menu, media,
QA and deploy source-of-truth documents remain linked below; no bounded closure grants broad new
authority or closes full permission parity.

Platform/Venue onboarding authority status: **PLATFORM & VENUE ONBOARDING / OWNERSHIP COCKPIT /
DONE / MVP / STAGING-SMOKE-PASSED** for release HEAD
`e35def99ea8429462e5fdaaeee914f57da72e775`; the three explicit onboarding P2/P3 registry items
remain open and do not weaken the released authority contract.

Platform Guest QR status: **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP / STAGING-SMOKE-PASSED**. Schema verdict is `NO_MIGRATION`; commit/push, green Actions for the release HEAD, staging deploy and the bounded real Telegram role/privacy smoke are complete. Broader permission parity and dangerous-action audit coverage remain `PARTIAL`.

## Core Rule

Server-side RBAC is the source of truth. Mini App navigation, Telegram keyboards and hidden buttons are convenience only; every read/write must verify actor, role, scope and entity ownership on the backend.

Tokens and client-provided ids are context pointers, not authority:
- Telegram `initData` must be validated server-side; `initDataUnsafe` is never trusted.
- QR/table token resolves table context but does not grant venue/admin rights.
- `table_session_id` is required for in-venue guest actions that mutate orders, tabs, staff calls or bill requests.
- Tab invite token points to a shared-tab invitation; membership and state are still verified server-side.
- Telegram `callback_data` must use opaque ids/tokens and must not contain secrets, raw provider data, raw initData, raw message text or unrelated PII.
- Platform Guest QR confirm/cancel uses a short opaque reference to a five-minute process-local pending record bound to exact Platform Owner + chat + token + venue + table. The reference is not authority; restart, expiry, cancel or first valid conditional consumption invalidates the flow safely. Phase 1 is single-instance long-polling; a callback routed to another instance has no pending authority and fails closed.
- Exact Platform Owner Guest Mini App create/touch or explicit-session resolve requires the matching active server-owned Telegram chat context and no user-exit marker. Client `mode=guest`, token/session id and Platform role cannot recreate context after exit.
- Exact Platform Owner authoritative table-bound Guest mutations lock that same chat-context row first and run final context/session/exit authorization plus order/bill, staff-call, tab, shift-extension or support ticket/message/status/read-receipt write in one JDBC transaction. `tableToken` on support always invokes the guard, including token-only requests; a client token never supplies authority or a session.
- A booking-chat message writer treats route-side reads as navigation/DTO context only. Inside one
  repository transaction it reloads the thread, derives `booking_id`, locks the canonical booking
  `FOR UPDATE`, re-checks the authenticated Guest id or expected Venue id against that booking plus
  stored venue/guest metadata, and only then writes message facts and thread state. Venue
  membership/permission remains the existing route-side prerequisite rather than a transaction-bound
  membership re-authorization. Foreign or corrupt metadata is denied before message facts; the
  generic support/venue-chat writer rejects `BOOKING_THREAD`.
- Mini App `clientMessageId` is an opaque replay pointer, never actor/source/thread/booking
  authority. The server derives that scope after the same canonical locks. Reuse with different
  normalized text is denied with a privacy-safe conflict response and zero writes; invalid or
  absent identity on a Mini App `BOOKING_THREAD` reply is denied before mutation. Telegram keeps
  its separate persisted inbound-message identity.
- Booking notification recipient and payload are derived from the locked canonical booking/thread,
  not from client input. Message, thread update and outbox rows commit atomically. A Guest reply
  keeps its private acknowledgement and may enqueue exactly one additional fact-only alert to the
  canonical venue's already linked staff-chat. User-visible alert text and API DTOs contain no raw
  message text, author user id or target Telegram chat id; transport addressing remains server-side
  outbox metadata. Its exact-thread button grants no authority and is rechecked by the normal
  Owner/Manager Venue route.
- Mark-read authorization remains server-owned and role outcomes are unchanged. Booking chat locks
  `bookings -> support_threads` before writing `support_thread_reads`; non-booking chat locks or
  owns `support_threads` before the read marker. No read-marker path locks the child row before
  reaching back to the thread or booking. Under those canonical locks an accepted open snapshots
  `MAX(support_messages.id)` and advances only that actor/thread cursor monotonically.
- Exact Venue detail reads may be clamped to an expected thread-type set. A mismatched deep link
  returns not found before `support_thread_reads` mutation, so `Переписки` cannot consume a
  `SUPPORT_TICKET` read marker and `Поддержка` cannot consume a booking/venue-chat marker.
- Guest detail/open routes use a fixed server-owned surface enum, never a client-supplied type set:
  `CONVERSATIONS` maps exactly to `BOOKING_THREAD` + `VENUE_CHAT`, while `SUPPORT` maps exactly to
  `SUPPORT_TICKET`. The repository operation requires a non-empty expected set and, in one
  transaction, performs fact-free preauthorization, the canonical booking lock when applicable,
  `support_threads FOR UPDATE`, locked Guest ownership recheck and locked type validation before
  `MAX(message.id)`, monotonic marker update or detail/messages read. Wrong surface returns the
  current privacy-safe denial with zero marker/audit/outbox mutation and zero message facts.
  Ordinary authenticated Guest and confirmed Platform Owner Guest-context adapters pass the same
  exact surface contract; Platform privilege cannot bypass the queue boundary.
- An accepted exact Venue detail read locks the canonical booking/thread before the marker and
  response snapshot. `support_thread_reads.last_read_message_id` is the sole unread authority;
  `last_read_at` is wall-clock metadata only. Production unread SQL uses
  `author_user_id IS DISTINCT FROM actor_user_id`; a foreign-authored message is unread exactly when its
  id is above the cursor, or when the cursor is NULL. A user-visible message whose
  `author_user_id` is NULL is a system message and therefore foreign to every actor; it uses the
  same per-thread/card and aggregate-count predicate without granting visibility. The cursor
  snapshot, marker update and returned
  detail/messages share one transaction, so a writer committed after that snapshot remains unread;
  detail failure rolls the marker back. PostgreSQL V126/H2 V127 add the nullable cursor without a
  default, backfill, foreign key or destructive rewrite.
- Staff-chat callbacks are shortcuts only; every callback must re-check actor role, venue scope and entity state server-side.
- Client analytics events are low-trust diagnostics and cannot drive money, access, billing, order state or venue lifecycle.

### Temporary browser participant

- `POST /api/public/table/visit` needs an active published table with managed seating. The six-digit
  challenge has a five-minute lifetime. Only staff authorized to operate that venue's seating may
  confirm it at `POST /api/venue/{venueId}/hall/browser-guest` for that exact table and session.
  The code alone cannot read a bill. Neither QR nor NFC grants command authority.
- `/visit/check` requires the independent browser proof. The restricted `visit` bearer expires within
  15 minutes. Current seating, latest move, pointer, session, participation, membership and permissions
  remain authoritative. Only the guest's order, tab, call and exit routes are eligible. Platform, venue,
  profile, bot and session-creation endpoints are excluded. Existing maintenance and traffic gates apply.
  `/visit/locate` and `/visit/reconnect` use the original proof and never admit a new party.
- `POST /api/auth/web/visit/preview` and `/claim` require the current web device, origin and the
  temporary participant proof. Use the exact previewed venue, physical visit, participant and explicit
  consent. Under lock a conflicting owner is rejected. Never log the proof, code, cookies or tokens.
- `TABLE_QR_EXPORT` also governs the NFC link for the selected table. Staff read-only access does
  not include it.

### Table QR export/delivery — UX03 boundary

Authenticated own-venue `TABLE_QR_EXPORT` governs PDF/ZIP and single-table PNG as well as explicit
Telegram delivery. `TABLE_VIEW` alone discloses no tokens; Staff/foreign membership cannot export.
Recipient authority is exclusively the verified Telegram session subject plus an exact private-chat
check. The delivery request cannot nominate another user, group or channel. The existing bot client's
traffic/maintenance gates apply to chat lookup and binary document upload. Current venue permission
is rechecked immediately before sending; bounded actor/global rate limits and a 16 MiB/500-table
cap apply. No public export endpoint, token-bearing download URL, raw QR/token logs or automatic
Telegram retry is introduced. A confirmed Telegram response is required for success. Delivery is
not transactionally atomic with its post-send audit; a later audit/network failure is unconfirmed
and requires checking the chat before manual retry. Real-device evidence remains pending.

Batch numeric table creation keeps `TABLE_MANAGE` and server venue scope. Explicit numbers are
validated and unique within request and venue. Tables, tokens and one successful batch audit share
one JDBC transaction; conflicts and audit failures roll back all batch writes. No migration or changes
to existing table IDs, tokens, sessions or RBAC grants are introduced.


### HT-WEB-001 · Этап 1. Идентичность и адрес Telegram

В PostgreSQL V159 и H2 V160 внутренний `UserId` остаётся первичным ключом
`users.telegram_user_id`. Историческое имя колонки сохранено для совместимости всех FK.
Таблицы ролей, визитов, заказов, счетов, лояльности, платежей и аудита ссылаются на того же
пользователя. Единственный внешний идентификатор Telegram хранится в nullable UNIQUE
`users.telegram_subject`. Миграция однократно заполняет его для прежних пользователей V158.

* `TelegramUserId` берётся из проверенного канала. `UserRepository` разрешает его в
  `TelegramIdentity` с внутренним ключом. Только связанный субъект может войти.
  Профиль без привязки не изменяется даже при точном совпадении номеров. Конфликт
  завершает вход с 403 без выдачи JWT и без смены владельца.
* До PostgreSQL V160 включительно привязанный субъект совпадал с ключом. С V161 и H2 V162
  разные значения разрешены только для веб-профиля с ID в [2^52, 2^53) и подтверждённого
  Telegram-субъекта из [1, 2^52). Действует уникальность субъекта. Владелец Platform
  не назначается через привязку. Первый /start bind_ не создаёт запись пользователя.
* Общий JWT и старые JWT без scope требуют сохранённой связи после проверки политик
  трафика и maintenance. Для Venue рабочая сессия проверяет её вместе с членством при
  открытии, обновлении и доступе. Роли и область заведения по-прежнему определяет сервер.
* При обработке входящего обновления фиксация `update_id` и разрешение отправителя
  происходят в одной транзакции. При технической ошибке транзакция откатывается.
  При повторе той же доставки после сбоя БД long polling не продвигает offset и
  повторно проверяет доступ. Одинаковую доставку лимит учитывает один раз.
  Для отличающегося содержимого либо нового update действует обычный лимит.
* `ChatId` задаёт адрес доставки. Личная доставка QR использует разрешённую связь
  и проверку приватного чата. В PRODUCT личные адресаты очереди проверяются по
  `telegram_subject`, групповые — по привязке чата к заведению. В остальных режимах
  явный адрес тестового чата не разрешает отправку на номер непривязанного профиля.

`user.telegramUserId` задаёт проверенный Telegram-субъект. `user.userId` и `staffSession.userId`
определяют внутреннего пользователя. Старые токены с равными ID требуют действующей связи.
Долговременный вход не продлевает рабочие полномочия. Разные профили не объединяются.

| Подтверждение | Личный доступ | Доступ к заведению |
| --- | --- | --- |
| Телефон, почта, Яндекс ID, Telegram Login | Свои записи, собственный выход, первая настройка у нового гостя | Нет, даже при наличии роли |
| Ключ с UV или пароль и TOTP | Личный кабинет и свои устройства | Статистика или свой график по RBAC. Работа после явного открытия |
| Подписанный запуск Mini App | Только сохранённая связь | Действующая роль и независимая рабочая сессия |
| Указатель на Telegram, номер или QR стола | Нет | Нет |

[Контракт единого аккаунта](UNIFIED_ACCOUNT.md) исключает совместную запись V160 и новых версий.
На PostgreSQL V162 и H2 V163 `table_browser_visits.owner_id` разрешает только чтение
своей истории. Временные полномочия проверяются отдельно. Владение профилем не заменяет
доказательство участия за столом, а доступ к общему счёту не является авторством отправок.
Восстановление резервным кодом отключает внешние гостевые способы, кроме самой связи с Telegram.

### HT-WEB-001 · Этап 2. Браузер персонала

[Контракт HT2, подключение и отзыв](WEB_STAFF_AUTH.md). PostgreSQL V160 и H2 V161 добавляют
браузерные способы и отзывные устройства. Действует ограничение равенства для прежних Telegram-связей.
Веб-регистрация не выдаёт прав. Новому сотруднику для получения роли нужно принять действующее приглашение.
Внутренний ID назначает сервер в диапазоне [2^52, 2^53).
Профиль без telegram_subject не получает прав на доставку или вход через Telegram.
Подключение Passkey или пароля с TOTP к подтверждённому профилю сохраняет его ID.
Для первого ключа разрешена [короткая попытка подключения](WEB_STAFF_AUTH.md) из свежего
Telegram-запуска. Подтверждение принадлежит исходному пользователю. Создать ключ с проверкой
пользователя может только привязанный браузер. До записи повторно сверяются полномочия и
отсутствие других способов входа. Ссылка и код не дают доступа к кабинету или смене.
При уже защищённом профиле действует обычное добавление способа после подтверждённого входа.
Роли, история, Platform Owner и финансовые данные не копируются между профилями.

Личный JWT требует действующей cookie и проверки устройства. В Venue доступны лишь discovery,
разрешённая статистика и свой график по актуальным правам. Смена требует недавнего подтверждения,
имеет отдельные сроки и ограничена Venue. В браузере каждое обращение с рабочим JWT или refresh
дополнительно проверяет исходное устройство. Приём приглашения в браузере требует свежего подтверждения,
включая действующих сотрудников. Выход и переход в наблюдение закрывают окно подтверждения.
Удаление роли отзывает рабочую сессию. Право на повторный вход в собственный профиль сохраняется.
Доступ к данным другого заведения или повышение до Platform по браузерным токенам исключены.

### HT-STAFF-SESSION-001 — Venue working session

A verified fresh Telegram launch may create a server-backed Venue session for an actor with
current venue membership. The initial proof still uses the existing signature and 300-second
freshness check. Every new general JWT retains the ordinary configured expiry, independent of
the Venue session; it may discover venue memberships or accept an authorized invitation.
The dedicated work JWT is restricted to Venue API and never authorizes Guest or Platform API.
Previously issued unscoped JWTs retain their bounded original expiry during client transition.

Work JWT validity is ten minutes, capped by the server's absolute 24-hour working-session expiry.
The release client refreshes before expiry (75 seconds) with a one-time 32-byte cryptographically
random proof stored per browser session and Telegram actor. The server stores only proof hashes.
The bootstrap is bound to a canonical digest of verified launch data; an exact retry needs the
original bootstrap proof. Refresh atomically exchanges the old proof for a client-generated
successor; only the exact old/successor pair can retrieve a committed rotation after response loss.
A different successor or reuse of a consumed launch cannot silently create another work session.
Token/proof responses are private and non-cacheable. Proofs, JWTs and raw initData stay out of logs.

Four hours without an active Venue contact expire the session at the server. A visible, active,
online Venue access/dashboard request with the foreground signal advances this deadline; token
refresh, hidden background polling and Guest/Platform requests do not. Waiting at an open active
hall remains legitimate monitoring. No activity can extend the absolute 24-hour deadline.

All work requests recheck the current server session and membership binding as well as the
existing route-level tenant and role predicates. Role mutations revoke the affected working
sessions; previously issued work JWTs cannot bypass session revocation. A session can be
explicitly ended. The optional monitoring-only action irreversibly limits that session to its
access check and dashboard reads while preserving operational notifications; a new verified
Telegram launch is needed for working actions. Use device locking when a workstation must hide
even the incoming-event display. No additional PIN or automatic interruption of an active shift.

The client keeps the general and work credentials separate, checks the Telegram actor and
captured launch before and after authenticated requests, and avoids clearing a newer token on a
late 401. On recovery it revalidates the actor/venue, reloads the existing projections and prevents
work writes until their recovery is confirmed. It can retry a safe read within the same session;
business writes are never blindly replayed. Pending order/payment commands retain the original
context, request id and payload for reconciliation. Stale financial drafts are accepted only
after verifying the exact current account context.

On a detected Telegram account change, discard private Venue state and the previous Home mode
grants. A working session cannot move to the new actor. Standalone legacy Venue can recheck
`/api/venue/me` in place after clearing the prior context. Require a matching actor and token
before showing the dashboard or the explicit ownership refresh screen. Never resume an old
operational route or apply responses from the replaced context, even on a switch back.


## Public-pilot admission boundary

- `ALLOWLIST` is retained as exact, static, fail-closed implementation/test compatibility. Its
  operational isolated-smoke role is superseded and has no current normal-staging, public-pilot,
  rollback or V126 authorization. `PRODUCT` is the explicit public-pilot admission mode; it never
  uses per-user static IDs and `UNRESTRICTED` is prohibited in staging.
- A `PRODUCT` private update is eligible for routing only when the actor and private chat IDs are
  positive and equal and the update shape is supported. Mini App admission still requires normal
  Telegram initData signature/freshness validation and a positive identity. Authentication upserts
  the user and yields Guest authority only when no active venue/platform role exists.
- A valid active invite can be previewed and accepted by a previously unknown identity. The server
  derives venue and role from the invite and preserves TTL, revoked/used, one-time, transaction-bound
  create/accept audit and
  concurrency checks. Platform Owner may grant OWNER for the exact venue; an active Venue Owner may
  grant STAFF or MANAGER only for an own venue. A second operational OWNER does not replace the
  venue's existing commercial owner account or create a commercial account for the invitee; only an
  unlinked venue takes the first-owner preparation path. No invite grants cross-venue or Platform
  authority.
- Every Venue and Platform request continues to re-check active membership/role and tenant scope.
  UI mode selection, a Telegram session, invite token or traffic-policy admission is never enough.
- Product group admission is structural only. `/link` still requires a valid one-time link code,
  current actor authority for the exact venue and Telegram group/admin checks. Other group commands
  and callbacks require the exact currently linked staff chat, matching venue payload and current
  actor permission before idempotency or mutation; unrelated group traffic is state-free.
- Private outbound recipients must resolve from a validated private inbound/product record or exact
  domain workflow. Group outbound and live-message edits require the exact current venue staff-chat
  link. Unlink/relink invalidates pending authority. Static user/chat IDs are not outbound product
  authority.
- Rate limits cover new/unknown private traffic, invite preview and invalid-token attempts, group
  link/operations and spam commands. Logs/audit exclude raw Telegram IDs, invite token/hash,
  initData, message bodies, private names and secrets.

## Scopes

| Scope | Meaning | Boundary |
| --- | --- | --- |
| `platform` | Marketplace-level venues, lifecycle, owner access, billing, support center and analytics/audit. | Platform Owner only. Does not automatically grant ordinary venue operations. |
| `venue` | One tenant venue and its operational data. | Venue members access only their own venue; cross-venue access is rejected. |
| `table` | Physical venue table resolved by opaque QR/table token. | Context only; not authorization. |
| `table_session` | Current visit/session at a venue table. | Required for active order, tab, batch, bill request and staff call mutations. |
| `tab` | Personal/shared bill account inside a table session. | Guest sees only own personal tab or joined shared tabs. |
| `support_ticket` | Status-tracked support/problem ticket. | Guest own tickets, Venue Owner/Manager own venue tickets, Platform Owner all tickets. Staff none. |
| `booking` | Guest booking, booking queue and booking conversation. | Global `booking_id` is the conversation identity. Guest owns only their booking; Venue Owner/Manager only the canonical booking venue; Staff has operational view/arrival/no-show only where allowed and no chat; Platform has no ordinary booking-chat access. Canonical lifecycle is in `docs/BOOKING_LIFECYCLE.md`. |
| `feedback` | One post-visit rating/tags/comment bound to a visible completed guest visit. | Guest submits only for own visible completed visit; Venue Owner/Manager reads own venue and may open low-rating `VENUE_CHAT`; Staff none; Platform dashboard future. |
| `staff_profile` | Public staff display profile and linked private venue-member relation. | Guest sees only opt-in public fields; linked user ids stay private. Owner/Manager private directory uses the existing `users` identity projection, while one active member can have at most one active linked card. Owner keeps broad controls; Manager manages only display-only/Staff-linked cards. |
| `staff_shift` | Manual Today publication and optional planned schedule intervals for staff profiles. | Guest sees only the shared public Today projection: explicit visible manual rows in `MANUAL`, or current active public presence in `SCHEDULE`; never the full/future schedule. |
| `staff_schedule` | Optional private venue planning over complete staff-shift intervals. | Owner/Manager manage only their venue; Staff sees own shifts plus safe overlapping colleagues; Guest/foreign/Platform-only access is denied. `STAFF SCHEDULE PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED`; Canceled Shift Restore + Bulk Assignment is also `DONE / MVP / STAGING-SMOKE-PASSED`. |
| `staff_tip` | Future staff-specific tip method/intent. | External tip link + intent only in Phase 2; money does not touch platform in MVP; intent is not proof of payment. |
| `billing` | Subscription, invoices, payments and commercial terms. | Platform Owner manages; Venue Owner views/pays where implemented; Manager/Staff none. |
| `analytics/audit` | KPI dashboards, event facts and critical-change evidence. | Role-specific views; raw event/audit payloads are restricted and privacy-filtered. |

## Roles

| Role | Product meaning | Current / target note |
| --- | --- | --- |
| Guest | End user without venue/platform role. | Any valid public-pilot Telegram identity remains Guest until an exact membership is granted. Can browse, book, order in verified table session, use own chats/tickets and own tabs. |
| Tab Host | Guest who creates/hosts a shared tab. | Derived responsibility inside `tab` scope, not a global role. |
| Tab Member | Guest who joined a shared tab by invitation/consent. | Derived responsibility inside `tab` scope, not a global role. |
| Staff | Shift operations role. | Orders, operational calls, allowed booking arrival/no-show and stop-list availability; Schedule Phase 1 provides own-shift plus safe-overlap read only while the optional module is enabled. No schedule mutation, support tickets, venue chats, feedback dashboard/follow-up, billing, settings or platform. |
| Venue Manager | Venue operations management role. | Own venue only. Can manage bookings, orders, menu/availability, tables where allowed, chats, feedback read/follow-up and own-venue support. No platform/billing commercial controls or public review link editing. |
| Venue Owner | Venue owner role through active `venue_members(role=OWNER)`. | Own venue operations, staff, settings, staff chat, feedback read/follow-up, public review link editing and venue billing view/pay where implemented. |
| Platform Owner | Platform-wide operator. | Venues, lifecycle, owner access, billing, support center, analytics/audit. Does not see ordinary `VENUE_CHAT` or `BOOKING_CHAT` by default. |
| Support actor | Derived responsibility when a Guest, Venue Owner/Manager or Platform Owner handles a support ticket. | Not a separate global role in the product model. |

### ADMIN Decision

Current implementation/docs: `ADMIN` is a legacy DB compatibility alias mapped to `MANAGER`; Platform Mini App no longer exposes `ADMIN` as a selectable assignment role.

Target decision: remove `ADMIN` from the product model and keep it only as a compatibility alias until legacy rows/copy are fully normalized. Gap/risk: regression tests and docs must keep the alias explicit so `ADMIN` does not silently become a new Owner-like role.

## Permission Matrix

| Role | Permissions | Scope | Status / notes |
| --- | --- | --- | --- |
| Guest | `catalog.view`, `venue.view` | Published guest-visible venues | Current. |
| Guest | `venue_chat.create_own`, `venue_chat.reply_own` | Own guest+venue chat | Current support/chat split says Staff/Platform do not see ordinary venue chats. |
| Guest | `staff_profile.view_public`, `staff_shift.view_public` | Published venue public staff data | Current Slice B. Empty when the module or Guest visibility is off; otherwise `MANUAL` uses the exact manual Today projection and `SCHEDULE` uses current active public presence. No `linked_user_id`, Telegram id, username as internal identity, membership role, invite/link state, private contacts, future shifts or full schedule. |
| Guest | `staff_schedule.none` | All venue schedule scopes | Direct schedule access remains denied. The shared Guest resolver may derive current active presence in `SCHEDULE`, but exposes no shift id, interval, future/full schedule or private identity. |
| Guest | `staff_tip.intent_create` | Visible/tips-enabled staff profile | Future Phase 2. Creates intent/clickout only; no platform payment and no proof of payment. |
| Guest | `support_ticket.create_own`, `support_ticket.view_own`, `support_ticket.reply_own` | Own support tickets | Current MVP. Venue/order/booking context must be server-verified. |
| Guest | `booking.create_own`, `booking.view_own` | Own bookings | Current. Status/action availability depends on booking lifecycle. |
| Guest | `booking_chat.open_own`, `booking_chat.reply_own` | Exact own booking | Current. Backend resolves guest/venue from the locked canonical booking and returns 404 for foreign or malformed ownership. |
| Guest | `feedback.submit_own_completed_visit`, `feedback.view_own` | Own visible completed History visit | DONE / MVP / staging-smoke-passed. `ORDER_CLOSED`, booking `SEATED` and merged visits only; duplicate submit does not overwrite. |
| Guest | `order_batch.create_own_in_session` | Current table session + own/joined tab | Current target/core. Requires active table context, selected tab and menu/stop-list validation. |
| Guest | `promotion.preview_own_cart`, `promotion.apply_via_submit` | Current table session + own/joined tab | Current for the Happy Hours percentage slice. Server derives eligibility, current prices and adjustments; Guest cannot supply a trusted discount. |
| Guest | `tab.view_own`, `tab.join_shared_by_invite` | Own personal tab or joined shared tab | Current target/core; two-guest privacy remains smoke-critical. |
| Guest | `staff_call.create_in_session` | Current table session | Current. Staff call is operational, not support. |
| Tab Host | `shared_tab.invite`, `shared_tab.revoke_invite`, `shared_tab.view`, `shared_tab.add_batch` | Hosted shared tab | Target/current where shared tab flow is implemented; member management beyond invite/revoke needs verification. |
| Tab Host | `shared_tab.manage_members` | Hosted shared tab | Target/future unless a concrete implementation task verifies it. |
| Tab Member | `shared_tab.view`, `shared_tab.add_batch`, `shared_tab.leave` | Joined shared tab | Target/current where shared tab flow is implemented. |
| Staff | `order_queue.view`, `order_batch.status_update_allowed` | Own venue operations | Current. Must preserve table-session/batch/tab boundaries. |
| Staff | `staff_call.view`, `staff_call.ack_complete` | Own venue calls | Current ACK/DONE smoke passed; CANCELLED UI/lifecycle and row-level actor columns remain future. |
| Staff | `booking.view`, arrival/no-show where allowed | Own venue bookings | Current STAFF booking split. Confirm/cancel/change/message/settings and `BOOKING_CHAT` denied. |
| Staff | `menu.view`, `table.view`, `menu_availability.manage` | Own venue operational availability | Current docs say item/option stop-list parity is aligned. Target menu policy is `staff_stoplist_enabled` or equivalent before Staff can change availability; see `docs/MENU_OPTIONS_STOPLIST.md`. |
| Staff | `MENU_SHIFT_CHECK` denied | All venue scopes | Current Phase 1 rule. Entry is hidden and direct API is denied; existing individual item/option availability permission is unchanged. |
| Staff | `staff_profile.edit_own_draft` | Own linked profile only | Current Phase 1 where policy allows. Staff may edit own bio/tags only, cannot self-publish or enable guest visibility. Local direct-photo management is OWNER/MANAGER only; STAFF cannot mutate photos or legacy photoRef. |
| Staff | `STAFF_SCHEDULE_VIEW_OWN` | Own linked profiles in one venue plus safe overlapping colleagues | Current Schedule Phase 1 runtime while the optional module is enabled. The colleague projection may include safe `staffProfileId` plus display/schedule fields; no full roster/calendar, mutation, linked user/account ids, Telegram data, actor metadata or non-overlapping shifts. |
| Staff | `support_ticket.none`, `venue_chat.none`, `feedback.none`, `venue_preview.none`, `billing.none`, `platform.none`, `settings.none` | All scopes | Current product rule. Direct API must return 403/denial even if UI hides nav. |
| Staff | `promotion.manage.none`, `promotion.calculate.none` | All scopes | Phase 1/2 rule. Staff may see persisted order facts but does not configure or calculate promotions. |
| Venue Manager | `order_queue.view`, `order_batch.status_update`, `order_batch.reject` | Own venue | Current where route permissions allow. |
| Venue Manager | `booking.manage`, `staff_call.manage` | Own venue | Current. |
| Venue Manager | `booking_chat.open`, `booking_chat.reply` | Canonical bookings of own venue | Current. Cannot transfer booking chat to Platform; foreign/mismatched booking metadata is hidden. |
| Venue Manager | `menu.view`, `menu.manage`, `stop_list.manage` | Own venue | Current with policy caveats by route. Conservative target keeps Manager to stop-list/shift check/basic availability unless broad `MENU_MANAGE` is explicitly retained; see `docs/MENU_OPTIONS_STOPLIST.md`. |
| Venue Manager | `MENU_SHIFT_CHECK` | Own venue only | Phase 1 staging-smoke-passed. May prepare a local draft and atomically confirm one bounded availability batch, including no-op completion. |
| Venue Manager | `table.view`, limited `table.manage` | Own venue | Current where backend permission allows; owner-only QR actions must stay denied if configured so. |
| Venue Manager | `support_ticket.manage_own_venue`, `venue_chat.manage_own_venue` | Own venue only | Current support/chat MVP. Venue cannot reply when support ticket is assigned to Platform unless product policy explicitly allows it. |
| Venue Manager | `feedback.view_own_venue`, `feedback.follow_up_low` | Own venue only | Current MVP. Read-only aggregate/list; rating `1..3` follow-up opens exact `VENUE_CHAT`. Public review link edit denied. |
| Venue Manager | `promotion.manage` | Own venue only | Current for informational Phase 1 and the Happy Hours percentage schedule/target/reward/status slice through server-validated routes. |
| Venue Manager | `STAFF_ACCESS_VIEW`, `STAFF_INVITE_CREATE_STAFF`, `STAFF_INVITE_REVOKE_STAFF` | Own venue | Lists current active Staff through the safe identity/link-state projection and pending Staff invites without recipient identity; creates/revokes Staff only, including previously unknown Telegram recipients without manifest edits. Owner/Manager/Admin identities are not returned as link targets. |
| Venue Manager | `STAFF_PROFILE_MANAGE_STAFF`, `STAFF_PROFILE_PUBLISH_STAFF` | Own venue | Creates/opens and manages display-only/active-Staff-linked cards. One active member has at most one active linked card. Duplicate state is read-only and offers no repair/open/edit/link/unlink authority. Owner/Manager/missing/foreign linkage is protected, `linkedUserId` is redacted and `canManage=false`; duplicate repair is Owner-only. Photos have the separate direct-management exception below. |
| Venue Manager | `staff_shift.manage_today` | Own venue | Current source `MANUAL`, enabled module and operative access. Only display-only or active STAFF-linked cards. Changes only the local-day decision. Source `SCHEDULE` rejects direct manual Today mutation with a typed safe conflict. Manager does not approve public profiles or future tip methods by default. |
| Venue Manager | `STAFF_SCHEDULE_VIEW`, `STAFF_SCHEDULE_MANAGE` | Own venue only | Current Schedule Phase 1 runtime. Same bounded future-shift create/update/cancel authority as Owner; distinct from current Today Shift policy. |
| Venue Manager | `STAFF_MODULE_SETTINGS_MANAGE` | Own venue only | Current Slice B runtime. Narrow full-object Team/Schedule settings authority with CAS and safe transaction-bound audit; it does not grant broad `VENUE_SETTINGS`. Tenant/RBAC denial happens before module-state lookup. |
| Venue Manager | `venue_preview.view` | Own venue only | Current. One endpoint selects `PUBLISHED_PUBLIC` through exact Guest guards or `PRIVATE_DRAFT` through the saved public-facing allowlist. |
| Venue Manager | `billing.none`, dangerous lifecycle none | Billing/platform/lifecycle | Current product rule. |
| Venue Owner | `VENUE_SETTINGS` for staff-chat notification preferences | Own venue only | Read and write in Venue Mini App and Owner Bot. Manager, Staff, Guest, Platform-only and foreign Owner are denied before settings lookup or mutation. |
| Venue Owner | All venue operations inside own venue | Own venue | Current via active `venue_members(role=OWNER)`. |
| Venue Owner | `staff.manage`, `STAFF_ACCESS_VIEW`, `STAFF_INVITE_CREATE_STAFF`, `STAFF_INVITE_CREATE_MANAGER`, `STAFF_INVITE_REVOKE_STAFF`, `STAFF_INVITE_REVOKE_MANAGER`, `menu.manage`, `stop_list.manage`, `table_qr.manage/rotate/export`, `settings.manage`, `staff_chat.link/unlink/test` | Own venue | May invite arbitrary new Staff/Manager Telegram identities without manifest edits, but only into an own authorized venue and only with the selected stored role. One-active-link, duplicate and protected/last-owner guards remain; Owner/Admin invite targets stay outside venue flow. Dangerous actions need confirmation/audit. |
| Venue Owner | `MENU_SHIFT_CHECK` | Own venue only | Phase 1 staging-smoke-passed. May prepare a local draft and atomically confirm one bounded availability batch, including no-op completion. |
| Venue Owner | `staff_profile.manage`, `staff_profile.publish`, `staff_shift.manage_today`, `staff_tip_method.approve` | Own venue | Current for Phase 1 profiles + today shift; future for tip method approval. |
| Venue Owner | `STAFF_SCHEDULE_VIEW`, `STAFF_SCHEDULE_MANAGE` | Own venue only | Current Schedule Phase 1 runtime. Bounded list/create/update/cancel with lifecycle, stale-write and audit guards. |
| Venue Owner | `STAFF_MODULE_SETTINGS_MANAGE` | Own venue only | Current Slice B runtime. Manages master, Guest visibility and MANUAL/SCHEDULE source through full-object CAS and transaction-bound audit. |
| Venue Owner | `venue_preview.view` | Own venue only | Current. Server-selected preview is read-only and grants no lifecycle mutation, publication, share-link, auto-save or unsaved-form authority. |
| Venue Owner | `billing.view/pay` | Own venue subscription/payment state | Current manual billing MVP for view/pay surfaces; Platform-only mark-paid/courtesy remain denied. |
| Venue Owner | `support_ticket.manage_own_venue`, `venue_chat.manage_own_venue` | Own venue only | Current. Can transfer support tickets to Platform. |
| Venue Owner | `booking_chat.open`, `booking_chat.reply` | Canonical bookings of own venue | Current. Cannot transfer booking chat to Platform; foreign/mismatched booking metadata is hidden. |
| Venue Owner | `feedback.view_own_venue`, `feedback.follow_up_low`, `public_review_url.manage` | Own venue only | Current MVP. Public review URL setting is Owner-only and shared by Bot/Mini App. |
| Venue Owner | `promotion.manage` | Own venue only | Current for informational Phase 1 and the Happy Hours percentage schedule/target/reward/status slice. |
| Venue Owner | `venue.lifecycle.request_pause/archive/delete` | Own venue | Target only if product implements owner-requested lifecycle; Platform lifecycle remains Platform Owner. |
| Platform Owner | `platform.venues.manage`, `platform.lifecycle.manage`, `platform.owner_access.manage` | Platform | Current for implemented cockpit/lifecycle/owner access, including inviting a previously unknown OWNER into one exact venue without manifest edits. This does not grant the Owner platform scope. |
| Platform Owner | `platform.billing.manage`, `platform.support.manage_all`, `platform.analytics.view`, `platform.audit.view`, `platform.settings.manage` | Platform | Billing/support MVP current; analytics/audit explorer partial/future. |
| Platform Owner | no ordinary `booking_chat.*` | Booking conversations | Current explicit denial. Platform support list/detail/message/assignment/status paths accept `SUPPORT_TICKET` only and deny before exposing booking messages. |
| Platform Owner | Ordinary `VENUE_CHAT` access | Venue chats | Denied by current target unless a future product policy explicitly changes it. |
| Platform Owner | Ordinary venue Guest Preview access | Venue scope | Not granted automatically by platform scope. The Venue preview route requires an allowed OWNER/MANAGER membership in that venue. |
| Platform Owner | Ordinary Staff Schedule access | Venue scope | Not granted automatically in Phase 1. A real own-venue membership and its venue role are required. |
| Platform Owner | Controlled Guest QR test after explicit Telegram confirmation | One currently published, subscription-allowed, active table context | Current bounded runtime. Exact Platform Owner only; no unpublished/subscription/table bypass, no Venue mutation permission and no persistent impersonation. Confirmed context uses ordinary Guest session/tab/API rules until existing visit exit. |

## Surface Parity Matrix

| Feature | Telegram bot | Guest Mini App | Venue Mini App | Platform Mini App | Staff-chat | Rule |
| --- | --- | --- | --- | --- | --- | --- |
| Orders | Guest fallback/order status; venue operational shortcuts where implemented. | Primary guest QR/table order UX. | Primary venue queue/detail source of truth; see `docs/VENUE_OPERATIONS.md`. | No ordinary order workspace by default. | Order notifications/activity cards allowed. | Staff-chat is radar/shortcut, not source of truth. |
| Staff calls | Guest table fallback/actions and staff-chat callbacks where implemented. | Guest create/status. | Venue operations queue. | No. | Allowed for operational staff calls. | Separate from support tickets; Telegram/staff-chat rules in `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md`. |
| Bookings | Guest `/my`, booking actions and venue/admin flows where implemented. | Guest booking/list. | Owner/Manager booking queue/actions; Staff view/arrival/no-show only. | Platform only if future analytics/audit requires. | Booking operational notifications allowed by existing policy. | Booking lifecycle follows `docs/BOOKING_LIFECYCLE.md`; booking chat stays `BOOKING_CHAT`, not support. |
| Support tickets | `/support` fallback where implemented. | Guest `Помощь`. | Owner/Manager `Поддержка` for own venue. | Platform `Обращения` / Support Center. | Never for support tickets. | Staff denied. Platform sees support, not ordinary venue chats. |
| Venue chats | Guest bot/Mini App entry where implemented. | Guest `Чаты`. | Owner/Manager `Переписки`. | No by default. | Never for ordinary venue chats. | Staff denied. |
| Post-visit feedback | No automated prompt; public review setting uses the same backend source as Mini App. | Submit only from own completed History detail; optional explicit Yandex CTA after `5/5`. | Owner/Manager read list and open low-rating exact `VENUE_CHAT`; Owner edits public review URL; Staff denied. | Feedback analytics dashboard future. | Never. | No auto support ticket, Owner message, Telegram prompt or public redirect. |
| Booking chats | Booking action `Открыть переписку`. | Guest `Чаты`. | Owner/Manager `Переписки`; actor-scoped unread. | No by default. | One fact-only new-Guest-message radar alert; never the message stream. | Must not become support queue or grant Staff chat authority. |
| Menu/stop-list | Bot owner/manager/staff paths where implemented; no Phase 1 shift-check UI. | Guest read/order only after QR. | Owner/Manager manage and have `MENU_SHIFT_CHECK`; Staff keeps individual availability only and has no shift-check entry/API. | No ordinary menu management or automatic Venue shift-check authority. | No source-of-truth edits. | Shift-check batch is own-venue, atomic and audited; existing individual stop-list policy is unchanged. |
| Promotions | Existing Telegram templates and shared server-owned Happy Hours preview/submit. | Informational read plus current server-owned Happy Hours cart breakdown/submit. | Owner/Manager manage informational and bounded Happy Hours rules; Staff denied. | No ordinary venue promotion management. | Persisted order facts only. | One backend engine; Bot/Mini App clients never calculate trusted discounts. |
| Venue card preview | Existing owner/manager guest-preview callbacks. | The real published public card. | One `Предпросмотр для гостя` renderer: server-selected `PUBLISHED_PUBLIC` uses the exact Guest read model; `PRIVATE_DRAFT` uses an own-venue saved public allowlist. Staff has no entry. | No automatic access. | No. | No Guest bypass, mutations, public URL, share token or cache. Private media delivery is authenticated and venue/section/media-scoped; raw refs are excluded. |
| Tables/QR | Bot management where implemented; exact Platform Owner has opaque confirm/cancel for a guarded Guest QR test. | QR context only; confirmed test uses ordinary Guest `mode=guest`. | Owner/Manager table/QR where allowed; Staff read-only and receives no test escape. | No ordinary venue table management; tokenless `/start` stays in active confirmed Guest routing until explicit exit, otherwise opens Platform Mode. | No. | QR/pending reference is context only; activation atomically revalidates actor context, token, venue, subscription and table before apply. Old Mini App token/session entry after exit fails closed. |
| Staff invites | Bot invite acceptance. | No. | Owner/Manager invite where allowed. | OWNER invite/revoke. | No. | Last-owner protection server-side. |
| Staff schedule | No Phase 1 flow. | Current public presence only through the shared Guest resolver; no direct schedule access. | `STAFF SCHEDULE PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED`: Owner/Manager `График смен`; Staff read-only `Мои смены`; explicit restore/bulk is smoke-passed. Slice B guards these surfaces when master is off. | No automatic authority. | No Phase 1 flow. | Venue Mini App is source of truth; effective hours are defaults only. `MANUAL` and `SCHEDULE` never fall back to each other or expose future/full/private schedule data. |
| Settings | Bot owner/manager setup where implemented. | No management. | Owner/Manager settings where allowed; Slice B Team/Schedule settings use the narrow own-venue permission; Staff none. | Platform settings for platform scope; no automatic Venue Slice B authority. | No. | UI hiding is not enough; tenant/RBAC checks precede module-state reads. |
| Billing | Bot/platform/owner messaging where implemented. | No. | Venue Owner view/pay state; Manager/Staff none. | Platform billing cockpit. | No. | Money mutations need explicit POST and audit. |
| Analytics | Bot stats where implemented. | No dashboard; future profile summaries only. | Owner/Manager role dashboards where reliable. Staff operational counters only. | Platform analytics future/partial. | Delivery telemetry only. | Analytics events are not operational truth. |
| Platform lifecycle | Platform bot where implemented. | No. | No direct platform lifecycle. | Platform Owner cockpit. | No. | Requires confirmation/reason/audit where implemented. |

## Venue draft publication (local implementation)

- Authenticated `GET /api/venue/{venueId}/publication` reads status/readiness for exact venue
  Owner, Manager and legacy Admin. `POST` requires explicit confirmation and an exact `OWNER`
  membership for the selected venue. Staff, unrelated Owners and a Platform-only identity
  have no Venue publication authority. Platform Mode retains its own lifecycle endpoint.
- Owner Bot confirmation and Mini App POST share one transaction. It locks the venue, rechecks
  membership and saved readiness, and allows only `DRAFT → PUBLISHED`. Repeated requests
  do not write a second transition or audit. `VENUE_STATUS_CHANGE` records actor, venue, source
  and transition atomically; audit failure rolls back the transition. No catalog, slug, invite
  or subscription data is modified. Guest entry still checks current lifecycle and subscription.
- Unsaved form values are never sent to the publication endpoint. Guest Preview remains a
  separate read-only endpoint and has no publication authority.

## Personal venue link boundary (local candidate)

- Authenticated `GET /api/venue/{venueId}/public-link`: exact own Owner/Manager/legacy Admin,
  or exact configured Platform Owner. `PUT` is Owner/Platform Owner only; Staff/Guest/foreign
  Manager cannot read or mutate another venue. No new membership is granted.
- PUT requires `confirmed=true` and matching `expectedSlug`; validation, permanent reservation,
  visibility update and `VENUE_PUBLIC_LINK_UPDATED` audit share one transaction. A failed audit
  rolls back both current slug and newly reserved alias. Audit contains actor/entity and public
  slug/visibility values, no address, token, initData or Telegram payload.
- `/v/{slug}` exposes only published, subscription-allowed name/address with HTML escaping,
  no-store/CSP and config-derived Web and Telegram targets. Host, forwarded host and redirect parameters
  never choose a target. Existing Guest APIs/catalog remain authenticated.
- `venue_<base36-id>` is a browsing pointer, not a table token or authority. Authenticated
  `/api/guest/venue-entry/{payload}` repeats normal guest availability. New/old aliases and direct
  venue IDs cannot bypass lifecycle/subscription. Public entry never creates a visit/tab/booking/order.

## Venue accounting boundary (local candidate)

For `GET /api/venue/{venueId}/accounting`, `GET .../{shiftId}` and `POST .../commands`, server
membership is mandatory. STAFF may read/write only the current shift; OWNER/MANAGER may additionally
read history and close. Platform role alone grants no access. No Platform Billing permission is
added. The authenticated JWT subject is the actor; the request supplies neither trusted role nor
actor/time. Transactions lock venue then membership, recheck the current role after waiting, and
hold these locks through commit, including idempotent replay. This serializes against the current
venue membership removal/role writer. Cross-venue shift/table/menu/sale references fail closed.

`RECONCILE_TEXT` is OWNER/MANAGER-only, including fresh authorization before exact replay.
It applies only to an own-venue CLOSED text-incomplete order in its OPEN accounting shift,
with no unsupported currency/missing immutable snapshots. Positive confirmed RUB net amount,
confirmation source and reason are mandatory. It updates the existing accounting identity only;
no guest order/bill/payment authority is granted. Unknown detail remains disputed and requires
normal close acknowledgment; unknown monetary amounts cannot bypass close.

`PAY_SPLIT` retains the same current-shift financial authority as PAY; STAFF gains no text
reconciliation or historical-statistics authority. One command validates all two/three distinct
positive CASH/CARD/TRANSFER components before persisting them together, applies expectedVersion
once, and binds durable replay to actor and payload. Partial combined settlement requires explicit
acknowledgment. Component receipt identities remain stable; VOID_PAYMENT affects only its receipt.
CREATE command receipts additionally retain nullable created_sale_id in the same transaction.
Only a freshly authorized actor/payload/venue replay exposes this result identity. It conveys no
payment authority: PAY still checks own-venue shift/sale, current state, version and balance.
Legacy NULL receipts are not inferred from event order or report contents.

Payment/correction/close writes, actor/time/old/new/reason history, semantic audit and idempotency
record share one transaction. Audit failure leaves no partial success. Version/hash conflicts,
overpayment, negative values and closed-period writes are rejected. Correction of a payment is
an accounting reversal with an explicit no-real-refund warning. Closed unpaid/disputed balances
require explicit acknowledgment. No ordinary audit update/delete endpoint or cross-venue history
projection exists. A CREATE without shiftId opens the shift atomically under the same membership
checks; the client does not issue a separate OPEN in ordinary UX. Authorized Guest Mini App/Bot
checkout may cause AUTO_OPEN with its real initiator, without granting that user any venue role
or accounting/closure access. The shift, order, event and semantic audit roll back together.
Existing Stats, guest bill, schedule, support and Platform permissions remain.

### Priority HTTP denial coverage before pilot

`HT-QA-RBAC-DIRECT-DENIAL-001` adds direct-route regressions with authenticated requests and
temporary data. Venue order detail, close and discount cover foreign order IDs, missing venue
membership, the configured Platform Owner without a venue grant and reuse of a JWT after
membership removal. Venue accounting covers foreign shift and sale IDs, the STAFF text
reconciliation limit and revocation before a payment. Billing covers subscription and checkout for
Platform-only and revoked Venue Owners. Legacy and v1 reports check venue membership with the
same JWT after revocation. Guest coverage includes a revoked member's cart preview, invite creation
by a shared-tab member and an attempt to inspect or use a valid invite from another venue.

The new regressions reuse the existing personal-bill, guest checkout, shared-bill, Staff accounting
and audit tests. This evidence covers the listed paths and leaves the broader direct-denial
inventory open. Concurrent results remain covered by the respective transaction-specific suites.

## Dangerous Actions

These actions require server-side authorization and should require confirmation, reason and/or audit according to risk and current implementation:

| Action | Required safety |
| --- | --- |
| Venue staff role changed or member removed; last-owner mutation attempted | Owner-only Mini App and Telegram mutations share one deterministic membership-lock transaction. A real applied role change/removal writes exactly one targeted audit before commit; last-owner, denial, no-op, not-found, invalid and rollback paths write none. Platform owner-access mutations remain a separate slice. |
| Venue published/hidden/paused/suspended/archived/deleted | Confirmation and audit with reason/status where implemented. |
| Venue Owner rotates table QR | Single, selected and all-table API rotations commit one `TABLE_TOKEN_ROTATE`, `TABLE_TOKEN_ROTATE_BATCH` or `TABLE_TOKEN_ROTATE_ALL` with the token changes. Telegram reissue uses the single action. Audit records the authenticated actor, venue and affected table ID(s), with a count for bulk operations. Raw tokens and links are excluded. Old codes stop resolving on commit and remain usable after rollback. Manual staging smoke is pending. |
| Table QR export | Export policy and its acceptance remain open under `SECURITY-TABLE-QR-AUDIT-001`. |
| Platform Owner confirms controlled Guest QR test | Exact Platform Owner + exact chat + unexpired opaque pending only; one conditional consume wins, then commit `PLATFORM_GUEST_QR_TEST_CONFIRMED` before atomic Guest context activation. Audit uses standard actor plus safe venue/table/source only and excludes raw token/hash, callback, initData and Telegram PII. It records confirmation only and is not `GUEST_CONTEXT_APPLIED`; final token/venue/table/public-availability/subscription revalidation and all authoritative Guest-state writes share the activation transaction. |
| Staff chat linked/unlinked/tested | Confirmation for unlink; audit/link evidence without raw secrets. |
| Menu price changed; item/category created, renamed, typed, moved or reordered; category/item archived/deleted; option schema changed; media removed; Staff stop-list toggled; stop-list mass update | Existing create/delete/availability/option/Shift Check closures remain unchanged. The local Menu Management closure adds transaction-bound `MENU_CATEGORY_CREATED`, `MENU_CATEGORY_RENAMED`, `MENU_CATEGORY_TYPE_CHANGED`, `MENU_CATEGORIES_REORDERED`, `MENU_ITEM_RENAMED`, `MENU_ITEM_PRICE_CHANGED`, `MENU_ITEM_TYPE_CHANGED`, `MENU_ITEM_CATEGORY_MOVED` and `MENU_ITEMS_REORDERED`, always with authenticated actor and server-owned `VENUE_MINI_APP` / `TELEGRAM_BOT`. Exact no-op, denial and rollback write no success audit. Description/media/archive expansion remains outside this closure. |
| Venue media uploaded/replaced/hidden/shown/deleted | OWNER/MANAGER own venue only; strict content validation; audit safe asset/status metadata; never expose source ref, object/path key, Telegram file id or storage credentials. |
| Promotion lifecycle status changed or promotion archived | Owner/Manager own venue only. Mini App and Telegram use one repository transaction for the locked parent, deterministic rule synchronization and exactly one `VENUE_PROMOTION_STATUS_CHANGED` or `VENUE_PROMOTION_ARCHIVED` audit. Actor and `VENUE_MINI_APP` / `TELEGRAM_BOT` source are server-derived; denial, stale/repeated/no-op, validation failure, audit failure and rollback write no success audit. |
| Promotion created | Owner/Manager own venue only. Mini App and Telegram pass authenticated actor plus server-owned source to the single repository create transaction. Parent, caller-connection initial rules and exactly one `VENUE_PROMOTION_CREATED` commit or roll back together. Payload is limited to venue/promotion/template identity, `DRAFT`, source and ordered rule id/version/status rows. |
| Promotion configuration edited | Owner/Manager for own venue. Effective parent, schedule, eligibility, reward and existing rule compatibility edits in Bot and Mini App write one transaction-bound `VENUE_PROMOTION_CONFIGURATION_CHANGED` with server-derived actor/source, venue, safe old/new fields and rule versions. Text and references use change markers. No-op, denial and rollback write no success audit. The future compatibility policy/matrix is outside this slice. |
| Order force closed; tab reopened | Reason and audit; preserve session/tab boundaries. |
| Invoice manually marked paid; subscription override changed; billing provider config changed | Platform Owner only, explicit action, reason where needed and safe audit. |
| Support ticket transferred/closed/assignee changed | Audit status/scope/actor/source; no message text/raw Telegram payloads. |
| Analytics export | If implemented, audit export actor/scope and exclude raw PII/message text/payment secrets. |
| Staff profile published/hidden, public photo changed, Today Shift marked active/canceled, future tip method updated/approved/disabled | Audit actor/target/old-new safe fields; never expose private Telegram ids or raw external payment/provider data. |
| Staff invite created/accepted/revoked | Transaction-bound `STAFF_INVITE_CREATED`, `STAFF_INVITE_ACCEPTED` and `STAFF_INVITE_REVOKED`; OWNER preserves the established `VENUE_OWNER_INVITE_CREATE` / `VENUE_OWNER_INVITE_ACCEPT` action names. Acceptance writes exactly one targeted audit before commit on the same connection as membership and invite use; failure rolls back all three. Actor/target stay only in their dedicated columns. Payload is limited to venue, opaque handle, stored safe role and acceptance-state booleans; no code/hash/deep link or identity payload. Invalid, expired, revoked, used, replayed, denied and concurrent-loser paths write no acceptance audit. |
| Staff profile created/updated/published/hidden | Transaction-bound `STAFF_PROFILE_*`; target membership and one-active-link check share the transaction. Audit contains safe venue/profile id, linkage/target-role class, changed field names and old/new visibility/linkage only. Denial/duplicate/no-op/rollback has no success audit or Telegram identity. |
| Staff Schedule shift created/updated/canceled/restored | Owner/Manager own venue only; update preview and cancel confirmation; active cancel has stronger warning; optimistic stale rejection; `STAFF_SHIFT_CREATED/UPDATED/CANCELED/RESTORED` audit is atomic with safe old/new interval/lifecycle/timezone fields and no private linkage/raw request. |
| Staff module settings updated | Owner/Manager own venue only through `STAFF_MODULE_SETTINGS_MANAGE`; full-object CAS and `STAFF_MODULE_SETTINGS_UPDATED` audit are atomic. No-op, stale, denial, audit failure or rollback writes no success audit; payload contains only safe old/new setting values and changed field names. |

Staff photos (`HT-UX08-STAFF-PHOTO-DIRECT-MANAGEMENT-01`, local implementation): OWNER and
MANAGER have equal own-venue upload/replace/delete rights, even when the profile is protected and
its general `canManage=false`. This does not grant protected account, role, linkage, finance or
card-publication access. Server photo transactions check membership and lock venue/profile again
at upload finalization. STAFF has only own preview; all photo mutations, including legacy
self-edit of `photoRef`, are forbidden. Other-venue actors are forbidden. Retired consent/publish/
revoke actions return 410 to authorized management and 403 to STAFF/outsiders, without changes.
No new consent is recorded; legacy candidates never activate automatically. Current-photo
visibility still uses the existing Guest/MANUAL/SCHEDULE resolver. See [media contract](MEDIA_STORAGE_UPLOAD.md).

### STAFF ROLE / REMOVAL AUDIT target-identity contract

Status: **DANGEROUS ACTION AUDIT SLICE / STAFF ROLE AND REMOVAL AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**.

The privacy gate is complete. `target_user_id is permitted only as a dedicated internal audit column. It remains prohibited in JSON, logs, errors and client projections.` PostgreSQL V122 and
H2 V123 add nullable `audit_log.target_user_id BIGINT`, the named foreign key
`fk_audit_log_target_user` to `users.telegram_user_id` with `ON DELETE SET NULL`, and
`idx_audit_log_target_user_created_at (target_user_id, created_at)`. Existing rows and legacy audit
inserts keep `target_user_id = NULL`.

- Actor identity remains only in `audit_log.actor_user_id`; target identity remains only in
  `audit_log.target_user_id`. Neither identity is duplicated in `payload_json`. Invite acceptance is
  self-service, so the acceptor is both the authenticated actor and the affected membership target;
  the inviter is not misattributed as the acceptance actor.
- `VENUE_STAFF_ROLE_CHANGED` uses entity `venue` / `venueId` and payload `oldRole`, `newRole`,
  `source`. `VENUE_STAFF_MEMBER_REMOVED` uses the same entity and payload `oldRole`, `source`.
  Source is server-owned `VENUE_MINI_APP` or `TELEGRAM_BOT`; `venueId` is not duplicated in payload.
- Audit payloads and custom logs/errors exclude target IDs, actor duplicates, display name,
  username, phone, profile/link content, invite data, raw requests, callback/initData, secrets and
  unrelated PII. Telegram messages and client projections never expose `target_user_id` or use a
  raw target-ID fallback; the existing permitted human identity display remains unchanged.
- One audit-aware repository transaction locks actor, target and every Owner membership in
  deterministic `user_id` order, rechecks current Owner authority and target membership, enforces
  last-owner policy, applies the mutation and writes the targeted audit on the same JDBC connection.
  Audit failure rolls the membership mutation back.
- Audit exists only for `APPLIED`. Same-role `NO_OP`, repeated/not-found removal, invalid role,
  current non-Owner/foreign actor, last-owner mutation, audit failure and any rollback write zero
  success rows. Existing HTTP/Telegram response policy and Mini App controls are unchanged.
- P2 follow-up: the existing cross-dialect `actor_user_id` nullability/FK inconsistency remains
  unchanged and must be handled separately; this slice does not alter the actor column.

### MENU ITEM HARD DELETE AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM HARD DELETE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

- A committed hard delete writes exactly one `MENU_ITEM_DELETED` for entity `menu_item` / item id.
  Venue Mini App and the existing Telegram menu-management callback pass only the authenticated
  session/callback user plus server-owned `VENUE_MINI_APP` / `TELEGRAM_BOT`; client actor/source is
  never accepted.
- The existing JDBC transaction keeps promotion-parent then promotion-rule then item lock order,
  rechecks the authoritative reference snapshot, derives the affected rule ids, bumps the current
  rule versions, deletes the item and appends audit before one commit. Audit, SQL, reference or
  concurrency failure rolls back item, promotion references/version changes and audit together.
- Payload is exactly `venueId`, `itemId`, `categoryId`, `source` and
  `affectedPromotionRules { totalCount, sampleRuleIds, omittedCount, sha256 }`. IDs are deduplicated
  and sorted; sample is the first 50; hash is lowercase SHA-256 over UTF-8
  `v1:` plus the complete sorted set joined by comma. The full list is never stored and payload is
  below 4096 UTF-8 bytes.
- Payload excludes menu/category/option names, prices, media, promotion titles/config/schedules/
  rewards, raw requests/callbacks/initData, Telegram fields, secrets and unrelated PII. Not-found,
  repeated delete, denial and rollback write zero success audit rows. Existing response and
  OWNER/MANAGER `MENU_MANAGE` policy are unchanged; STAFF/foreign/unaffiliated actors remain denied.
- An authoritative fixed-reward dependency inside the locked transaction returns HTTP `409` /
  `MENU_ITEM_DELETE_BLOCKED_BY_FIXED_REWARD` with the safe replacement/change next step before any
  write. Item, fixed reward, versions, statuses and timestamps remain unchanged and no success audit
  is written. Purchase-target and CHOICE allowlist deletion remains allowed; remaining CHOICE
  options stay configured, the last option removes incomplete reward configuration, lifecycle
  status is unchanged and no fixed reward is replaced automatically.
- Schema verdict: `NO_MIGRATION_EXPECTED`; no migration was added. Option delete, menu
  price/update/availability audit, archive schema, media and audit viewer remain outside this slice.

### MENU CATEGORY HARD DELETE AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU CATEGORY HARD DELETE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

- A committed empty-category delete writes exactly one `MENU_CATEGORY_DELETED` for entity
  `menu_category` / category id. Mini App and Telegram accept no client actor/source; authenticated
  user and server-owned `VENUE_MINI_APP` / `TELEGRAM_BOT` are passed to the sole repository writer.
- Existing current policy is unchanged: Owner/Manager `MENU_MANAGE` in their own venue are allowed;
  Staff, foreign, unaffiliated and Platform-only callers without venue authority are denied. The
  Telegram callback uses its current `hasVenueAdminOrOwner` Owner/Manager/legacy-ADMIN-alias guard.
- One transaction performs authoritative category/venue scope, initial empty check, promotion
  category-reference snapshot, promotion parent then rule locks, category `NOWAIT` lock, repeated
  empty/reference checks, bounded summary, current target cleanup/version bump, category delete and
  connection-aware audit before one commit. Audit failure restores category, targets, rule version/
  `updated_at` and audit together; promotion lifecycle status is unchanged.
- Non-empty, missing/repeated, denied, reference/concurrency, SQL, audit and rollback outcomes write
  zero success audit. There is no unaudited production overload and no idempotency token.
- Payload is exactly `venueId`, `categoryId`, `source`, `affectedPromotionRules`. Unique ids are
  ascending; sample is first 50; omitted count is exact; lowercase SHA-256 covers UTF-8 `v1:` plus
  the complete sorted set joined by comma. Payload is below 4096 bytes, never stores the full
  unbounded list and never truncates silently.
- Payload excludes category/item names, prices, promotion titles/config/schedules/rewards, raw
  request/callback/initData, Telegram identity, media, secrets and unrelated PII. Deterministic real
  PostgreSQL delete-first/configuration-first coverage has 14 tests with zero skipped/failures/errors.
  For release HEAD `0e30a9b`, the user-confirmed evidence records green Actions, staging deploy and
  the bounded 15-scenario role/parity/audit/privacy smoke passed. No migration was added;
  option/price/update/availability/media and broader audit remain open.

### MENU OPTION HARD DELETE AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION HARD DELETE AUDIT / ATOMIC BASE-PROFILE
NORMALIZATION INCLUDED / DONE / MVP / STAGING-SMOKE-PASSED**.

- Owner/Manager with current own-venue `MENU_MANAGE` remain allowed through Venue Mini App and the
  existing Telegram guard. Staff, foreign, unaffiliated, Guest and Platform-only users without
  venue membership remain denied. The legacy Telegram `ADMIN` alias grants no authority beyond its
  existing Manager compatibility behavior.
- Mini App actor is the authenticated session subject; Telegram actor is the authenticated
  callback/message user. Source is server-owned `VENUE_MINI_APP` or `TELEGRAM_BOT`. Actor/source is
  never accepted from body, query, path or callback data.
- Direct delete and Bot normalization acquire venue and actor membership locks before checking
  current `MENU_MANAGE` and locking the item and its options. A revocation committed first denies
  the write. A revocation after authorization waits until deletion and audit commit or roll back.
  Direct delete uses a non-locking item-id hint before the item lock and rechecks tenant scope
  under the existing item and option locks.
- One Telegram base-profile callback executes as one authoritative repository transaction. It locks
  the item, then option rows ascending by id, rereads the profile set, preserves current canonical
  and custom options, deletes obsolete standard options and creates missing canonical options using
  current semantics. Generic create and actual rename use the compatible item-then-option lock;
  only a hookah-section create/rename into an existing canonical profile is rejected after the
  locked reread. Non-hookah and unchanged-name updates keep prior behavior. No new role or
  base-profile selection policy is introduced.
- Each committed physical option deletion writes exactly one `MENU_OPTION_DELETED` for entity
  `menu_item_option` / option id. A normalization deleting N options writes N audits; a no-op writes
  zero. Missing/repeated, denied/foreign, stale/conflicting, SQL/create/audit failure and rollback
  write zero success audit. Under the separate create-audit contract, every physically inserted
  missing profile also writes one `MENU_OPTION_CREATED`; one failure rolls back every delete,
  create and both audit families in the operation.
- Payload is exactly `venueId`, `itemId`, `optionId`, `source`. Actor stays in the standard audit
  actor column. Names, category/item data, prices, media, order/cart contents, raw request/callback/
  initData, Telegram identity, secrets and unrelated PII are excluded.
- Existing `ON DELETE SET NULL` keeps historical option name/price snapshots readable; a deleted
  selection cannot be newly submitted. No promotion option reference, process-local lock,
  idempotency table or migration is introduced. Schema verdict: **NO_MIGRATION_EXPECTED**.
- The existing route-check to membership-revoke race is unchanged and remains P2 transaction-bound
  membership-recheck hardening; the released slice creates no new privilege path. For release HEAD
  `03ae0af`, the user-confirmed evidence records green Actions, staging deploy and the bounded
  17-scenario role/parity/audit/history/stale-cart/normalization smoke passed.

### MENU OPTION CREATE AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION CREATE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

| Surface | Owner | Manager | Staff | Foreign/unaffiliated | Permission/source |
| --- | --- | --- | --- | --- | --- |
| Venue Mini App direct create | Allow, own venue | Allow, own venue | Deny | Deny | `MENU_MANAGE`; `VENUE_MINI_APP` |
| Venue Mini App add missing profiles | Allow, own venue | Allow, own venue | Deny | Deny | `MENU_MANAGE`; `VENUE_MINI_APP` |
| Telegram canonical/custom direct | Allow, own venue | Allow, own venue | Deny | Deny | Existing Owner/Manager guard; `TELEGRAM_BOT` |
| Telegram add missing profiles | Allow, own venue | Allow, own venue | Deny | Deny | Existing Owner/Manager guard; `TELEGRAM_BOT` |
| Telegram normalization | Allow, own venue | Allow, own venue | Deny | Deny | Existing Owner/Manager guard; `TELEGRAM_BOT` |

- Permission is checked before item/option facts are disclosed. This slice retains current runtime
  authority and creates no Staff, foreign, unaffiliated, Guest or Platform-only privilege path.
- `VenueMenuRepository.insertOption` is the single private production SQL writer. Its authenticated
  callers are Mini App direct/bulk and Telegram canonical direct, custom dialog, bulk and
  normalization; there is no internal/system/legacy production writer. `HookahFlavorProfileService`
  only plans canonical profiles and owns no authoritative transaction.
- Mini App actor is the authenticated session subject. Telegram actor is the current authenticated
  callback/message user; the custom dialog must also match its server-persisted owner. Source is
  fixed by the server to `VENUE_MINI_APP` or `TELEGRAM_BOT`. Body, query, path, callback or dialog
  payload cannot set actor/source.
- Direct create uses one connection with `autoCommit=false`: authoritative item/category scope,
  item lock, option rows ascending by id lock, DB-current canonical collision recheck, insert,
  generated id, same-connection audit, result reread and one commit. Audit failure rolls the option
  back, and no success response/message is emitted before commit.
- One add-missing-profiles operation owns one repository transaction and DB-current deterministic
  plan. N missing profiles produce N rows and N audits in canonical order; N=0 produces neither.
  Existing custom/current canonical options and their price/availability/sort behavior are
  preserved. Any insert/audit failure restores the complete option and audit snapshots.
- Telegram normalization keeps obsolete deletes, missing creates, existing delete audits and new
  create audits in one deterministic repository transaction. Failure after earlier deletes,
  creates or either audit family restores the full pre-operation state. Repeating an already-normal
  operation creates no row and no create audit.
- One committed physical insert writes exactly one `MENU_OPTION_CREATED`, entity
  `menu_item_option`, entity id `optionId`. Payload keys are exactly `venueId`, `itemId`, `optionId`,
  `source`; actor stays only in the standard actor column. Denial, foreign/not-found, canonical
  collision, duplicate/no-op, insert/audit failure, rollback and concurrent loser write zero.
- Payloads and failure logs exclude option/profile names or values, price, availability, item/
  category names, promotion/cart/order contents, raw request/initData/callback/update, Telegram
  identity, media, secrets and unrelated PII. Failure logs are limited to server-derived technical
  identifiers, action/entity and sanitized exception metadata. No idempotency token is added.
- Automated/local/CI contract evidence is repository `41/0/0/0`, routes `37/0/0/0`, Telegram
  `538/0/0/0`, route/security `1137`, PostgreSQL concurrency `26/0/0/0`, compile/ktlint, Mini App
  production build and full Playwright `169/169`; full rollback, canonical uniqueness and
  deterministic locking remain automated evidence. For current release HEAD `0e592ff`, the user
  confirmed green Actions, staging deploy and the bounded cross-surface smoke. Local GitHub CLI
  cannot independently verify Actions because its active token is invalid. Schema verdict:
  **NO_MIGRATION_EXPECTED**.

### MENU ITEM CREATE AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM CREATE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

| Surface | Owner | Manager | Staff | Foreign/unaffiliated/Platform-only | Permission/source |
| --- | --- | --- | --- | --- | --- |
| Venue Mini App item create | Allow, own venue | Allow, own venue | Deny | Deny | `MENU_MANAGE`; `VENUE_MINI_APP` |
| Telegram add-item dialog | Allow, own venue | Allow, own venue | Deny | Deny | Existing Owner/Manager guard; `TELEGRAM_BOT` |

- Legacy `ADMIN` retains only its current Manager-compatible semantics. Platform authority does not
  bypass venue membership. Mini App checks permission before body/category facts; Telegram checks
  venue authority before category lookup. The current Telegram user must be present and equal the
  persisted dialog owner at both dialog steps.
- Actor is only the authenticated Mini App session subject or current Telegram message user. Source
  is fixed server-side. Body/query/path/callback/dialog fields cannot set actor/source, and the router
  writes no second audit.
- The only production SQL writer is the private item insert helper behind required
  `VenueMenuRepository.createItem`; the only authenticated callers are the two rows above. Staging
  seed SQL is operational, not a runtime actor path. Item creation creates no options.
- One connection with `autoCommit=false` verifies category scope, takes the blocking category-row
  lock, rechecks scope, preserves current `MAX(sort_order)+1`, inserts, gets `itemId`, appends the
  connection-aware audit, rereads the item and commits once. Reorder uses the same lock; category
  delete keeps its current `NOWAIT` result. Any exception rolls back, and no surface reports success
  before commit.
- One committed physical row has one `MENU_ITEM_CREATED`, entity `menu_item`, entity id `itemId`.
  Exact payload keys are `venueId`, `itemId`, `source`; actor stays only in the standard actor field.
  Denial, invalid/foreign scope, invalid input, SQL/audit failure and rollback produce zero. Duplicate
  names remain independent creates; no idempotency token or new uniqueness rule exists.
- Item/category names, price, currency, availability, type, category id, description, sort, media,
  options, promotion/cart/order content, raw request/initData, Telegram payload/identity, secrets and
  PII are forbidden in this audit and new logs. Existing item defaults, DTO/form/dialog behavior and
  no-option side effect are unchanged.
- Automated evidence is repository `44/0/0/0`, routes `40/0/0/0`, Telegram `542/0/0/0`, PostgreSQL
  `31/0/0/0`, compile/ktlint, Mini App build and Playwright `169/169`. Independent-PID deterministic
  tests cover Mini/Mini, Mini/Telegram, create/category-delete, create/reorder and concurrent audit
  failure with committed item count equal to create-audit count. User-confirmed Actions, staging deploy
  and bounded Owner/Manager/Staff/duplicate-name/privacy/Guest-menu smoke passed; cleanup was normal.
  Schema verdict: **NO_MIGRATION_EXPECTED**.

### MENU OPTION RENAME AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION RENAME AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

- Owner/Manager with current own-venue `MENU_MANAGE` remain allowed through Venue Mini App and
  Telegram. Staff, foreign and unaffiliated actors remain denied. This slice adds no new role or
  transaction-bound membership recheck.
- Mini App actor is the authenticated session user. Telegram actor is the current authenticated
  message user and must match the server-persisted dialog owner; absent or mismatched identity
  fails closed. Source is selected server-side as `VENUE_MINI_APP` or `TELEGRAM_BOT`; body, query,
  path, callback and dialog payload cannot supply actor/source.
- `VenueMenuRepository.updateOption` is the sole option-name SQL writer. It uses one JDBC
  transaction with a non-locking parent hint, item lock, option locks ascending by id, DB-current
  target/collision reread, update and same-connection audit. Route/router append no second audit.
- One committed real name change writes exactly one `MENU_OPTION_RENAMED` for entity
  `menu_item_option` / option id. Payload keys are exactly `venueId`, `itemId`, `optionId`,
  `oldName`, `newName`, `source`; actor stays in the audit actor column. Prices, availability,
  canonical values, media, raw request/callback/initData, Telegram identity and unrelated PII are
  excluded.
- Exact-name no-op, price/availability-only update, denial/foreign, not-found/repeated, canonical
  collision, SQL/audit failure and rollback write zero rename success audit. A compound Mini App
  name+price+availability update keeps current atomic behavior; audit failure restores all fields.
- Existing hookah-only normalized canonical collision policy, self-exclusion, non-hookah behavior,
  history snapshots and new-order current-value resolution are unchanged. Deterministic PostgreSQL
  coverage serializes rename with rename, atomic normalization, canonical create and direct delete.
  Schema verdict: **NO_MIGRATION_EXPECTED**.

### MENU OPTION PRICE AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION PRICE AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

- Only the authenticated Venue Mini App `PATCH /menu/options/{id}` can update an existing option
  price. Actor is the Mini App session subject and source is the server-owned constant
  `VENUE_MINI_APP`; body, query, path and client metadata cannot supply or override either. Telegram
  has no option-price writer and a non-Mini-App effective price change fails closed.
- Owner/Manager keep current own-venue `MENU_MANAGE`; Staff, foreign and unaffiliated users remain
  denied with no update or price audit. This slice adds no role, Telegram price management or
  transaction-bound membership recheck.
- A real DB-current price change appends exactly one `MENU_OPTION_PRICE_CHANGED` for entity
  `menu_item_option` / option id on the same connection and before the compound update's single
  commit. Exact-price no-op/retry and every denied, missing, collision, SQL/audit-failed or rolled
  back path append zero price audit.
- Payload keys are exactly `venueId`, `itemId`, `optionId`, `oldPriceDeltaMinor`,
  `newPriceDeltaMinor`, `source`. Actor remains in the standard audit column. Names, availability,
  canonical values, promotion/cart/order contents, raw request/initData, Telegram fields, media,
  secrets and unrelated PII are forbidden.
- Name+price writes one independent allowlisted rename audit and one price audit. A real availability
  delta now adds its independent audit in the same row transaction. Failure of any audit restores
  name, price, availability, `updated_at` and all audit families.
- Current integer/minor-unit and validation rules remain unchanged. Checkout ignores stale client
  price, reloads the current available option/delta and persists a new immutable snapshot; existing
  order snapshots are not rewritten. The shared mandatory deterministic PostgreSQL class now has 20
  tests with zero skips/failures/errors. Schema verdict: **NO_MIGRATION**.

### MENU OPTION AVAILABILITY AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION AVAILABILITY AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

- Direct Venue Mini App and Telegram availability keep `MENU_AVAILABILITY_MANAGE`, which current
  Owner/Manager/Staff roles have. Compound Mini App PATCH remains `MENU_MANAGE` for Owner/Manager;
  Staff receives no compound name/price/schema authority. Shift Check keeps its separate permission.
- Actor is only the authenticated Mini App session subject or current authenticated Telegram
  callback user. Source is server-owned `VENUE_MINI_APP` or `TELEGRAM_BOT`; body/query/path/callback
  values cannot supply actor/source or enter the audit payload.
- Direct mutation locks the authoritative item and all item options by ascending id, rereads the
  DB-current target, updates only a real delta, appends the audit on the same connection and commits
  once. Compound field update plus rename/price/availability audits share one transaction. Audit
  failure restores fields, `updated_at` and all audit rows.
- One real committed individual delta writes `MENU_OPTION_AVAILABILITY_CHANGED` for entity
  `menu_item_option` / option id. Payload keys are exactly `venueId`, `itemId`, `optionId`,
  `oldIsAvailable`, `newIsAvailable`, `source`; actor stays only in the standard audit column.
- Names, prices, canonical values, promotion/cart/order contents, raw request/initData, Telegram
  identity/update/callback payload, media, secrets and unrelated PII are forbidden. Same-state,
  denial, foreign/not-found, collision, SQL/audit failure and rollback write zero success audit.
- Shift Check is excluded and retains exactly its existing `MENU_SHIFT_CHECK_COMPLETED` success
  cardinality/payload with zero per-option availability audits. No permission, order schema,
  membership-linearization or migration change is included.

### MENU ITEM AVAILABILITY AUDIT contract

Status: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM AVAILABILITY AUDIT / DONE / MVP /
STAGING-SMOKE-PASSED**.

- Direct Mini App and Telegram item availability retain `MENU_AVAILABILITY_MANAGE` for current
  Owner/Manager/Staff. Compound item PATCH remains Owner/Manager `MENU_MANAGE`; Staff cannot use it
  to change availability, price, name or type. Shift Check retains Owner/Manager-only authority.
- Actor is only the authenticated Mini App session subject or current authenticated Telegram user.
  Source is a server-owned enum, `VENUE_MINI_APP` or `TELEGRAM_BOT`; body/query/path/callback data
  cannot override actor/source or enter the audit.
- Direct and compound changes share the item `FOR UPDATE` transaction, DB-current reread,
  real-delta comparison, conditional update, same-connection audit, result reread and one commit.
  Audit failure restores availability, `updated_at`, compound fields and every transaction audit row.
- One real committed individual delta writes `MENU_ITEM_AVAILABILITY_CHANGED` for entity
  `menu_item` / item id. Payload keys are exactly `venueId`, `itemId`, `oldIsAvailable`,
  `newIsAvailable`, `source`; actor stays only in the standard audit actor column.
- Item/category names, prices, currency, description/type, option/promotion/cart/order contents,
  raw request/initData, Telegram identity/update/callback, media, secrets and PII are forbidden.
  Same-state/repeat, metadata-only, denial, foreign/not-found, stale/collision, SQL/audit failure
  and rollback write zero audit. Direct no-op preserves `updated_at`.
- Shift Check does not call the direct audit-aware helper and keeps exactly one existing aggregate
  audit with zero per-item availability audits for common, individual, mixed and no-op success.
  That availability slice included no item metadata/price audit, order/idempotency, permission,
  media or migration change; metadata/price is now covered by the separate local closure below.

### Venue Menu Management existing-contract closure

Status: **VENUE MENU MANAGEMENT / EXISTING-CONTRACT AUDIT AND TRANSACTION CLOSURE / DONE / MVP /
STAGING-SMOKE-PASSED**.

- Existing own-venue authority is preserved: Owner and Manager (including legacy Manager-compatible
  `ADMIN`) have `MENU_MANAGE`; Staff, foreign, unaffiliated and Platform-only actors are denied
  structure/commercial mutations before category/item facts. Staff's separate direct availability
  permission is unchanged.
- Mini App actor is the authenticated session subject. Telegram actor is the current callback or
  message user; every dialog continuation requires that user to match the persisted dialog owner.
  Source is selected only by the server as `VENUE_MINI_APP` or `TELEGRAM_BOT`; body, query, path,
  callback, message and dialog payload cannot supply actor/source.
- The nine actions are `MENU_CATEGORY_CREATED`, `MENU_CATEGORY_RENAMED`,
  `MENU_CATEGORY_TYPE_CHANGED`, `MENU_CATEGORIES_REORDERED`, `MENU_ITEM_RENAMED`,
  `MENU_ITEM_PRICE_CHANGED`, `MENU_ITEM_TYPE_CHANGED`, `MENU_ITEM_CATEGORY_MOVED` and
  `MENU_ITEMS_REORDERED`. Names, raw requests/initData/Telegram data, media, options, promotions,
  carts/orders, secrets, PII and full reorder arrays are excluded. Only ids/source, authoritative
  old/new finite type or price/currency values, and bounded reorder count/hashes are allowed.
- Repository transactions take deterministic category/item locks, reread DB-current state, derive
  real deltas and write all mutation/audit rows on one connection. Exact no-op preserves timestamps;
  denial, invalid scope/set, SQL/audit failure and rollback write zero success audit and no partial
  business state. Route/router code writes no second audit.
- This release closes only the listed existing Menu Management writers. Broader menu constructor,
  description/media/top-list, other dangerous actions and permission parity remain `PARTIAL`.

### Shared initial menu bootstrap

Status: **VENUE MENU ONBOARDING / SHARED INITIAL MENU BOOTSTRAP / DONE / MVP /
STAGING-SMOKE-PASSED**.

- Authenticated Owner and Manager with current own-venue `MENU_MANAGE` may call the explicit Mini
  App bootstrap mutation or enter the existing Telegram menu root. Staff, foreign, unaffiliated and
  Platform-only actors are denied before any bootstrap write; hidden UI grants no authority.
- Mini App derives actor only from its authenticated session subject and fixes source to
  `VENUE_MINI_APP`. Telegram uses the current authenticated user and `TELEGRAM_BOT`. Body, query,
  path, initData, update, callback and message fields cannot override actor or source.
- Platform approval, linking and Owner assignment remain non-seeding, and the ordinary menu GET
  remains read-only. The mutation returns only `{venueId}`; it exposes no membership or category
  detail and appends no route-side audit.
- Every physically missing default uses the existing transaction-bound `MENU_CATEGORY_CREATED` /
  `menu_category` / category-id contract. Payload keys are only `venueId`, `categoryId`, `source`;
  actor stays in the standard actor column. Names, types, raw requests, Telegram data, media,
  secrets and unrelated PII remain excluded. No-op, denial and rollback write zero audit.
- Exact defaults are `Кальянное меню`, `Напитки`, `Кухня`, all explicitly `OTHER`. Existing menu
  rows are preserved and no items/options/flavors are created. Schema verdict is
  `NO_MIGRATION_EXPECTED`.
- User-confirmed green Actions, staging deploy and bounded smoke cover Mini App-first and
  Telegram-first parity, repeat with zero duplicate rows/audits, partial/custom preservation, Staff
  denial, approval remaining non-seeding and cleanup. This evidence grants no broader onboarding or
  venue authority.

### Platform & Venue Onboarding / Ownership Cockpit authority contract

| Actor | Own memberships | Connection requests | Platform requests/owners/venues | Decisions and owner assignment |
| --- | --- | --- | --- | --- |
| Venue Owner | Read every own active membership and safe venue card. | Create/read/edit/cancel only own request through a server-derived user id; see only own contact/comment. | No Platform-wide access. | None. Approval does not seed a menu. |
| Authenticated Telegram applicant without OWNER membership | None until Platform create/link succeeds. | Guest Mini App can submit and list own requests. Telegram also supports own pending edits and cancellation. | None. | None. Submit creates no venue, membership, link, selected venue or menu. |
| Manager | Existing own-venue operational access only. | No Venue Mini App application authority; as an authenticated Telegram user, may use the ordinary acquisition entry for a first or additional venue with a server-derived applicant. | None. | None. |
| Staff | Existing own-venue operational access only. | No Venue Mini App application authority; as an authenticated Telegram user, may use the ordinary acquisition entry for a first or additional venue with a server-derived applicant. | None. | None. |
| Platform Owner | No automatic ordinary Venue-route bypass; the ordinary authenticated Telegram acquisition entry remains separate from Platform authority. | Read all requests including applicant contact/comment needed for review. | Read all venues, active OWNER memberships and safe user identity aggregates. | Explicit approve/reject/commercial/create-new-DRAFT-and-link and OWNER assignment/revoke under Platform RBAC and audit policy. |
| Unauthenticated or foreign Venue Mini App actor | None. | None, including no request-status oracle. | None. | None. |

Required implementation rules:

- Venue Mini App request routes first require an active operational OWNER membership and then resolve
  the applicant from the validated session. Telegram accepts any authenticated current
  message/callback user for a first or additional venue. The route/adapter selects this entry policy;
  request owner id, actor, source and linked venue are not accepted as client authority. Every
  own-request lookup includes the server-derived user predicate. The Venue DTO contract safely
  ignores spoof-like applicant/actor/owner/source/entry-policy/venue/link-target extras; direct route
  tests prove they grant no authority, and a repository audit failure returns safe
  `503 DATABASE_UNAVAILABLE` with no request, audit, facts leak or false success.
- Guest Mini App uses authenticated GET/POST `/api/guest/venue-applications`. The session supplies
  the applicant and the route records `GUEST_MINI_APP`. POST accepts only venue name, city, contact
  and optional comment. The shared limiter scopes reads and submissions separately by applicant.
  GET returns only the session user’s requests. Guest exposes no item lookup, edit or cancellation.
  A link on a request conveys no permissions. Venue access still requires a current membership.
- Platform routes require exact `PlatformOwnerIdResolver` authorization before request, owner or
  venue facts. Manager/Staff membership never implies Platform authority. Approval/rejection,
  commercial changes, create/link and owner membership changes are explicit POST actions; GET/list
  remains read-only.
- The owner list aggregates active `venue_members(role=OWNER)`. Multiple owners per venue and
  multiple venues per user are normal. `venue_owner_accounts.primary_owner_user_id` is a commercial
  account/quota field, not an operational primary-owner membership and must not be exposed as one.
- Applicant contact/comment is restricted to the same applicant and Platform Owner. Owner workspace
  identity uses only current platform-safe display name/username plus necessary opaque/internal id;
  raw Telegram update/initData, phone/private provider fields, callback/message payloads, secrets and
  unrelated PII are forbidden.
- All onboarding surfaces call one backend application/orchestration contract. Under the
  applicant lock, the writer loads all `PENDING` and `APPROVED`-unlinked rows and compares normalized
  venue name, city, contact and optional comment. Canonicalization is Unicode NFKC, full Unicode
  `White_Space` collapse, trim, `Locale.ROOT` lowercase and whitespace-only optional comment to
  `null`. Exact canonical retry returns the matching authoritative row without insert/audit; a
  distinct tuple creates a separate request. Simultaneous submit and create/link retry resolve
  server-side without trusting client idempotency or emitting false success. Current states remain
  `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`; `NEEDS_INFO` requires a separate product/schema
  decision.
- Dangerous Platform decisions preserve or add bounded audit evidence with server-derived actor and
  source, stable target ids and safe old/new state. A failed mutation must not emit a success audit;
  route/Telegram adapters must not write duplicate audits around the shared service.
- Submission locks the authenticated applicant's `users` row before the same-connection retryable-row
  scan, canonical comparison and insert. Platform mutation order is applicant row, request row,
  commercial account; create/link writes the venue, OWNER membership, subscription settings, request
  link and audits on that connection. A first applicant receives the existing connection-flow
  commercial account default limit of one. A users-only PostgreSQL fixture proves zero account,
  venue, membership, subscription, link, selected context and menu beforehand; concurrent create/link
  commits exactly one account with `allowedVenuesCount=1`, one linked `DRAFT`, OWNER membership,
  settings and subscription, while selected context and menu remain absent. This is the approved
  no-migration serialization contract.
- Commercial quota never authorizes or blocks submission. It is checked only while the commercial
  account is locked at create/link. `owner_quota_create_start` and the legacy persisted direct-create
  dialog states are compatibility adapters into application and have zero direct write authority.

The bounded independent-review UI findings also preserve authority boundaries: create/link and linked
retry focus the stable authoritative venue-detail `h2`, and one shared Russian pluralization helper is
verified for `1`, `2`, `5`, `11`, `21`, `22` and `25` venues without changing DTO or product data.
Measured local evidence is repository `13`, Venue routes `8`, Platform routes `15`, Telegram
`18 / 552 / 169`, exact route/security `1247`, and PostgreSQL onboarding `7` within the mandatory
`8 / 14 / 2 / 44 / 9 / 7` vector (`84` total). For release HEAD
`e35def99ea8429462e5fdaaeee914f57da72e775`, user-confirmed evidence records fully green Actions,
staging deploy, consolidated cross-surface role/privacy/retry/create-link smoke and cleanup. The
smoke confirms server-derived applicant/actor/source, one DRAFT plus one active OWNER membership,
no automatic selected-venue change, legacy quota-flow convergence, multi-owner portfolios and the
first-applicant baseline limit `1`. Local GitHub CLI authentication is invalid, so Actions are not
independently attested by this docs-only closure.

These bounded menu, staff and promotion creation/lifecycle slices do not close the overall dangerous-action audit.
QR rotation awaits staging smoke. Promotion configuration edit, QR export policy, force-close/session, tab reopen, analytics export, the
Promotion Compatibility Policy and a broader audit viewer remain open.

## Current Implementation Vs Target

| Area | Current implementation from docs | Target product model | Gap / risk / future note |
| --- | --- | --- | --- |
| Core RBAC | Runtime uses venue memberships and platform owner resolver; many route tests and smokes exist. | Every endpoint verifies actor, scope and entity ownership. | Permission parity remains `PARTIAL` until every new route has direct denial tests. |
| `ADMIN` role | Legacy DB alias maps to `MANAGER`; Platform Mini App no longer exposes it. | Remove from product model; keep only compatibility alias. | Open migration/cleanup hygiene until no docs/copy/data imply separate Admin. |
| Guest order/tab privacy | Current docs say table-session/tab scoping is closed. | Guest reads/writes own personal tab or joined shared tab only. | Keep two-guest and shared-tab privacy smoke in regression. |
| Staff access | Staff support/venue-chat denial and operational scope are documented/smoked for current MVP. Current menu docs allow Staff item/option availability. | Staff sees operations only: orders, staff calls, allowed booking actions, menu/table read and stop-list only when enabled by venue policy. | Direct API denial tests remain critical for every new support/chat/billing/settings/menu route. |
| Menu shift check | OWNER/MANAGER own-venue `MENU_SHIFT_CHECK`, Staff/foreign denial, bounded input, ownership checks, optimistic stale rejection and transactional audit are staging-smoke-passed. | One authenticated actor confirms one all-or-nothing availability review; the client supplies no actor, owner, names, prices or private metadata. | Keep role/tenant/audit denial in regression. Platform Owner receives no automatic Venue-route authority; Telegram shift-check UI is not part of Phase 1. |
| Menu item hard-delete audit | **DONE / MVP / STAGING-SMOKE-PASSED**. Venue Mini App and existing Telegram item-delete management paths require authenticated actor plus server-owned source and one transaction-bound `MENU_ITEM_DELETED`. | One committed item delete, related promotion reference cascades/version bumps and exactly one bounded privacy-safe audit commit atomically. | This closes only item hard delete after green Actions, staging deploy and bounded smoke; other menu mutation audit families remain partial. |
| Menu category hard-delete audit | **DONE / MVP / STAGING-SMOKE-PASSED**. The sole writer and both current callers require server-derived actor/source and one atomic `MENU_CATEGORY_DELETED`. | One committed empty-category delete, promotion target cleanup/version bump and exactly one bounded privacy-safe audit commit atomically. | Release-closed only for this bounded empty-category contract; non-empty cascade and other menu mutation audits remain out of scope. |
| Menu option hard-delete audit | **DONE / MVP / STAGING-SMOKE-PASSED**. Direct Mini App/Telegram delete and atomic Telegram base-profile normalization require server-derived actor/source and one same-transaction `MENU_OPTION_DELETED` per removed row. | One committed physical option delete has one privacy-safe audit; the whole normalization delete/create/audit set commits or rolls back together. | Release-closed only for this bounded contract. Create audit is separately release-closed; broader dangerous-action coverage remains partial. |
| Menu option create audit | **DANGEROUS ACTION AUDIT SLICE / MENU OPTION CREATE AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Six authenticated Mini App/Telegram flows use one private SQL writer and repository-owned direct/bulk/normalization transactions. | One committed physical insert writes exactly one allowlisted `MENU_OPTION_CREATED`; no-op/denial/collision/failure/rollback/concurrent loser writes zero. | Automated repository `41`, routes `37`, Telegram `538`, route/security `1137`, PostgreSQL `26` and Mini App E2E `169` support the contract; user-confirmed Actions/deploy/smoke close only this slice. |
| Menu item create audit | **DANGEROUS ACTION AUDIT SLICE / MENU ITEM CREATE AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Mini App and Telegram use one required repository contract, server-derived actor/source and a shared category ordering lock. | One committed physical item writes exactly one allowlisted `MENU_ITEM_CREATED`; denial/invalid scope/failure/rollback writes zero and duplicate names remain independent creates. | Repository `44`, routes `40`, Telegram `542`, PostgreSQL `31`, compile/ktlint/build and E2E `169` are automated evidence; user-confirmed Actions, staging deploy and bounded smoke are complete; no migration. |
| Menu option rename audit | **DONE / MVP / STAGING-SMOKE-PASSED**. Venue Mini App compound PATCH and Telegram rename use the sole transaction-bound repository writer with server-derived actor/source. | One committed real rename writes exactly one privacy-safe `MENU_OPTION_RENAMED`; no-op/denial/collision/failure writes zero and audit failure restores every co-submitted field. | Create audit is separate; broader dangerous-action audit stays partial. |
| Menu option price audit | **DANGEROUS ACTION AUDIT SLICE / MENU OPTION PRICE AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. The authenticated Mini App price path uses the existing locked compound transaction and server-derived actor/source. | One real committed delta change writes exactly one privacy-safe `MENU_OPTION_PRICE_CHANGED`; no-op/denial/collision/failure/rollback writes zero and audit failure restores every co-submitted field/audit. | Release-closed only for this bounded contract. Create audit is separate; item price/update and broader dangerous-action coverage stay partial. |
| Menu option availability audit | **DONE / MVP / STAGING-SMOKE-PASSED**. Authenticated Mini App direct/compound and Telegram individual paths use one locked repository transaction with server-derived actor/source. | One real committed individual delta writes one allowlisted `MENU_OPTION_AVAILABILITY_CHANGED`; no-op/denial/failure/rollback writes zero. | Shift Check is excluded and retains its one batch audit. |
| Menu item availability audit | **DANGEROUS ACTION AUDIT SLICE / MENU ITEM AVAILABILITY AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Authenticated Mini App direct/compound and Telegram individual paths use one item-locked transaction with server-derived actor/source. | One real committed individual delta writes one allowlisted `MENU_ITEM_AVAILABILITY_CHANGED`; no-op/denial/failure/rollback writes zero. | Shift Check is aggregate-only; item metadata actions are covered by the separate local closure. |
| Venue Menu Management existing-contract closure | **DONE / MVP / STAGING-SMOKE-PASSED**. Owner/Manager own-venue only; Staff/foreign/unaffiliated/Platform-only denied; actor/source are server-derived on Mini App and Telegram with strict dialog-owner binding. | Nine existing category/item families write exact privacy-safe same-transaction audits; exact no-op and rollback write zero, compound item deltas commit atomically, and reorders require the complete authoritative set. | No role/API/UX/schema expansion. User-confirmed green Actions, staging deploy and consolidated smoke close this bounded slice; broader Menu/Dangerous Action Audit stays `PARTIAL`. |
| Shared initial menu bootstrap | **DONE / MVP / STAGING-SMOKE-PASSED**. Explicit Mini App mutation and Telegram root share one missing-only seed; GET and approval/linking remain non-seeding. | Owner/Manager own venue only; session/current-user actor and server-owned surface source; Staff/foreign/unaffiliated/Platform-only denied. | Release-closed only for this bootstrap; no migration or wider onboarding authority. |
| Onboarding / ownership cockpit | **DONE / MVP / STAGING-SMOKE-PASSED**. Telegram and both Mini App adapters use one shared service; Platform has request and operational-owner workspaces; the legacy quota callback has no direct writer. | Venue Mini App: active operational Owner only and own memberships/requests. Telegram: any authenticated applicant and own requests. Platform Owner: all venues/owners/requests. All actors are server-derived. | `NO_MIGRATION`; automated evidence plus user-confirmed green Actions, deploy and consolidated smoke close only this bounded release. `ONBOARDING-H2-001`, `ONBOARDING-TG-CONFIRM-001` and `ONBOARDING-DECISION-RETRY-001` remain open under their explicit triggers. |
| Manager/Owner venue isolation | Own-venue RBAC is the product rule. | No cross-venue detail/reply/manage access. | Keep cross-venue tests for support, chats, orders, bookings and settings. |
| Platform access | Platform Owner can manage platform scope and support tickets; ordinary venue chat is hidden. The bounded confirmed QR test enters the normal public Guest table flow only. Activation is atomic; teardown uses stored context identity and remains possible when token/table/venue/subscription becomes unavailable. | Platform does not bypass ordinary venue RBAC. Explicit Guest context temporarily wins routing only for ordinary Guest actions and is cleared by existing visit exit. Mini App re-entry requires matching chat context and no exit marker. | Controlled QR Phase 1 is staging-smoke-passed and stays in regression; event/audit explorer and analytics exports still need additional privacy gates before broad release. |
| Dangerous action audit | Several audits exist, including the release-closed menu slices and the nine-family Menu Management closure. | All dangerous actions write safe actor/target/old-new/reason evidence. | Audit coverage remains `PARTIAL`; QR rotation is locally implemented with staging smoke pending. Description/media/archive, QR export policy, force close, tab reopen and analytics export remain open. Promotion configuration audit is implemented and awaits hosted CI and staging acceptance. |
| Staff role/removal audit | **DANGEROUS ACTION AUDIT SLICE / STAFF ROLE AND REMOVAL AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Venue Mini App and Telegram use one locked transaction and targeted audit column for applied Owner-authorized mutations. | Exactly one safe audit row for an applied role change/removal; zero for no-op, denial, last-owner, not-found and rollback. | Local H2/PostgreSQL repository/routes/Telegram/concurrency/privacy evidence and the bounded staging role/parity/privacy smoke are recorded passed. Promotion config, menu price/archive, force-close/session, audit viewer and other dangerous actions remain partial. |
| Promotion lifecycle status audit | **DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Mini App status/archive routes and Telegram activate/pause/archive callbacks pass authenticated actor plus server-owned source to one repository mutation. Parent status, synchronized rule statuses and one audit row share one JDBC connection and transaction; an audit failure rolls every lifecycle write back. | A committed real transition writes exactly one action: `VENUE_PROMOTION_STATUS_CHANGED` or `VENUE_PROMOTION_ARCHIVED`. Payload contains only `venueId`, `promotionId`, `templateType`, old/new status, source and deterministic rule id/version/old/new status rows; actor stays in the standard audit actor column. | This row covers lifecycle status/archive. The wider dangerous-action audit remains partial; no-op, stale, repeated archive, denial, invalid/not-found and rollback paths have no success audit. Owner/Manager/Staff/foreign RBAC, Telegram/Mini App parity and payload privacy passed staging smoke. |
| Promotion creation audit | **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Mini App and Telegram pass only authenticated/current actor and server-owned source to one required repository contract. | One committed parent writes exactly one `VENUE_PROMOTION_CREATED` for entity `venue_promotion`; parent, Mini App initial rule and audit share one JDBC connection/transaction. Informational and Telegram Happy Hours/Gift parent-draft creation use `rules=[]`; Mini App Happy Hours/Gift records the actually created initial rule. Payload contains only `venueId`, `promotionId`, `templateType`, `status=DRAFT`, source and ordered rule id/version/status rows. | Staff/foreign/invalid/validation/`afterInsert`/SQL/rollback paths write no success audit; audit failure rolls back parent and initial rules and yields no false Mini App/Telegram success. Promotion text/config/prices/media, Telegram PII and unrelated PII are excluded. Media/banner audit, Banner retry duplicate-draft UX and broader dangerous-action audit remain open. |
| Promotion financial compatibility | Current slices have bounded percentage/manual-discount and gift reward guards, but no documented common cross-promotion conflict policy. Gift smoke observed Happy Hours Percentage and Gift With Item together; this is not a confirmed runtime bug. | One server-owned, reward-type-aware policy uses `STACKABLE`, `EXCLUSIVE` or `OVERRIDE`, explicit priority and deterministic winner/tie-break rules for all executable promotions and manual discounts. | `AUDIT / FUTURE IMPLEMENTATION`. Fail closed against accidental discount addition; later loyalty, promo codes and cashback must reuse the same mechanism. |
| Staff profiles / today shift | `STAFF IDENTITY LINKING UX + DUPLICATE PREVENTION / DONE / MVP / STAGING-SMOKE-PASSED`; canonical model is `docs/STAFF_PROFILES_SHIFTS_TIPS.md`. | Accepted members use current `users` identity. Private profiles carry server-computed `linkageClass/canManage/isSelf`; Manager protected/duplicate cards redact raw linkage and are read-only. Create-from-member derives identity and always creates a Guest-hidden active draft; generic create is display-only. One active link is serialized on `venue_members`; duplicate repair is Owner-only and never automatic. | Keep raw-response privacy, subtype validation, Manager Staff-only policy, PostgreSQL double-create/relink concurrency, winner-only audit, stale-directory fail-closed, account/venue switch and Guest visibility in regression. The deferred free-member manual scenario does not downgrade the completed MVP. |
| Staff Schedule Phase 1 | `STAFF SCHEDULE PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED`; Canceled Shift Restore + Bulk Assignment is `DONE / MVP / STAGING-SMOKE-PASSED`. Explicit runtime permissions/routes/UI reuse `staff_shifts` and `updated_at`; manual display is separate in PostgreSQL V164 / H2 V165. | Owner/Manager manage own-venue planned shifts; effective opening hours are create defaults only; Staff reads own plus safe overlapping colleagues while the optional module is enabled; Guest/foreign/Platform-only direct schedule access is denied. | Keep route denial/privacy, effective-hours, atomic audit, restore/bulk, CAS, module guards and Today/Guest resolver behavior in regression. |
| Staff Operations Slice B | `DONE / MVP / STAGING-SMOKE-PASSED`. | Narrow Owner/Manager settings permission; Staff own schedule only while enabled; Guest/Preview safe public projection only; foreign/Platform-only denied without a module-state oracle. Core memberships/invites/roles and other operational permissions remain independent of the optional module. | Master-off retains rows, guards only profile/Today/schedule routes after tenant/RBAC and returns empty Guest/Preview projection. `SCHEDULE` is ACTIVE `[start,end)` only with no MANUAL fallback or private/future schedule fields. Staging verified role denial, narrow Manager authority, CAS, privacy and re-enable. |
| Venue card preview | **VENUE MINI APP GUEST PREVIEW / PUBLISHED + PRIVATE DRAFT READ-ONLY / DONE / MVP / STAGING-SMOKE-PASSED**. | One OWNER/MANAGER own-venue endpoint selects exact guarded Guest state or a saved, server-allowlisted private projection through the shared public-facing assembly. | Keep direct role/foreign/lifecycle denial, dirty-form no-auto-save, private-marker absence, `no-store`, authenticated media scoping and stale-state isolation in regression. |
| Post-visit feedback | History-only submit, own-venue Owner/Manager read, Owner-only public review URL and low-rating exact `VENUE_CHAT` follow-up are DONE / MVP / staging-smoke-passed. | Preserve own-visit/own-venue isolation, Staff denial and manual-only external/follow-up actions. | Platform feedback dashboard, automated prompts and public review automation remain future/disabled. |
| Staff tips | No runtime implementation yet; canonical future boundaries are `docs/STAFF_PROFILES_SHIFTS_TIPS.md`. | Phase 2 external staff tip link + intent only; money does not touch platform in MVP; intent is not proof of payment. | Provider/direct payout needs legal/product decision; Telegram Stars and crypto are not MVP. |
| Surface parity | Bot and Mini App parity is closed for several slices; some Telegram flows are still richer. | Required product surfaces are aligned or explicitly documented as exceptions. | Keep parity roadmap current before adding new management functions. |

## Security Smoke Checklist

1. Guest cannot access venue or platform APIs.
2. Guest cannot see another guest's personal tab.
3. Guest cannot add a batch to another guest's personal/shared tab without membership.
4. Staff cannot see support tickets.
5. Staff cannot see ordinary venue chats.
6. Staff cannot access billing, settings or platform routes.
7. Manager cannot access billing payment controls.
8. Manager cannot remove or create Owner access.
9. Venue users cannot access another venue's orders, bookings, support tickets, chats, settings or analytics.
10. Platform Owner can see support tickets but not ordinary venue chats.
11. Platform lifecycle actions require confirmation/reason/audit where implemented.
12. Table token does not grant admin rights.
13. Revoked QR token does not resolve.
14. Staff-chat button actions verify role, venue scope and entity state server-side.
15. Analytics export, if implemented, contains no raw PII, message text, raw initData, provider payloads, payment secrets or card data.
16. Guest staff-profile APIs expose only published public-card fields selected by the shared Today
    resolver: exact manual publication in `MANUAL`, current active presence in `SCHEDULE`, or an
    empty team when master/Guest visibility is off. They expose no full/future schedule,
    `linked_user_id`, membership role or private Telegram/contact data.
17. Staff cannot publish their own profile or enable guest visibility without Owner approval.
18. Staff tip intent, when implemented, does not create provider payment, close bill or prove payment.
19. Guest can submit feedback only for their own visible completed History visit; foreign/hidden/non-seated visits are denied safely.
20. Staff cannot read venue feedback, trigger follow-up or edit/view the Owner settings control for public review URL through direct API.
21. Venue Owner/Manager cannot read or follow up feedback from another venue; Manager cannot edit the Owner-only public review URL.
22. Low-rating follow-up opens only the feedback guest's exact `VENUE_CHAT`, creates no support ticket and posts nothing to staff-chat.
23. A public review URL reaches Guest only after manual `5/5`, only when validated/configured, and never causes an automatic redirect.
24. Promotion compatibility, priority and winner resolution are server-owned and deterministic;
    clients cannot submit a trusted mode, priority, winner, discount or reward.
25. Promotion compatibility changes are limited to Owner/Manager in their own venue and write safe
    policy/version, old/new value and actor audit evidence; Staff has no configuration bypass.
26. Manual discount policy and every executable reward use one compatibility decision that fails
    closed against accidental discount addition; future loyalty, promo codes and cashback cannot
    bypass it.
27. One Venue Guest Preview endpoint, `GET /api/venue/{venueId}/guest-preview`, selects mode
    server-side. `PUBLISHED_PUBLIC` continues to require the exact Guest lifecycle/subscription
    availability guards and exposes the same venue/info DTO state as Guest; no query or client
    mode can bypass those guards.
28. `PRIVATE_DRAFT` allows only OWNER/MANAGER of the own venue when public Guest assembly is
    unavailable but a private saved projection is permitted. STAFF, foreign venue users,
    Platform-only access and missing/ARCHIVED/DELETED venues are denied safely; Guest routes cannot
    reach the projection.
29. Preview responses are read-only, `no-store` and allowlisted. They expose no private settings
    DTO, hidden sections/media, unpublished staff, inactive/non-current promotions, raw media refs,
    mutation actions, public links or share tokens. Existing private-preview media is delivered
    only through an authenticated venue/section/media-scoped route. Unsaved public-card,
    weekly-schedule or date-exception state blocks navigation and is never auto-saved.
30. Venue media upload/manage allows OWNER/MANAGER for the own venue only; STAFF, Guest,
    Platform-only and foreign venue direct requests are denied before storage access.
31. MIME spoofing, over-limit files/dimensions, WebP/SVG/archive/executable and PDF on a disallowed
    surface are rejected server-side; filename and browser `Content-Type` are never authority.
32. Guest and both preview-mode DTOs, responses, errors, logs and audit contain no raw Telegram
    `file_id`, object key, filesystem path, storage credential or provider payload.
33. OWNER and MANAGER can call menu shift check only for their own venue; STAFF, Guest,
    Platform-only and foreign venue requests are denied.
34. Shift-check input accepts only changed item/option ids, expected/desired availability and the
    option's owning item id; unknown fields, duplicates, invalid ids and more than 500 combined
    changes are rejected.
35. Missing/foreign items or options and option/item ownership mismatch apply no partial changes
    and create no completion audit.
36. A stale expected item or option availability rejects the whole batch.
37. Successful mixed and no-op confirmations each create exactly one safe
    `MENU_SHIFT_CHECK_COMPLETED` audit in the same transaction; invalid/RBAC/rollback paths create
    none.
38. Existing Staff individual item/option availability routes and Telegram stop-list callbacks
    remain unchanged.
39. Schedule Owner/Manager full reads and mutations require own-venue membership and the enabled
    optional module; Staff, Guest, foreign venue and Platform-only direct requests are denied.
40. Staff schedule read derives the current user server-side, returns only own shifts plus
    non-canceled overlapping colleagues, excludes every profile linked to that same user from the
    colleague side, and may expose the colleague's safe `staffProfileId` but no linked user/account
    id, Telegram/member id, username, invite state, actor metadata, private notes or unrelated venue
    schedule.
41. Schedule create writes guest visibility false. A planned/future shift never reaches Guest;
    `MANUAL` requires the explicit Today publication, while `SCHEDULE` ignores manual flags and
    returns only current active public presence with no fallback.
42. Schedule update/cancel requires the expected `updatedAt`; cancel also compares a
    non-authoritative expected confirmation state with freshly computed lifecycle. Stale data or a
    `SCHEDULED -> ACTIVE` boundary rejects the whole mutation and writes no audit.
43. Schedule create/update/cancel/restore writes exactly one transaction-bound safe audit; no-op update,
    invalid input, denial, conflict and rollback write none.
44. Accepted member projection reads `first_name`, `last_name` and nullable `username` from the
    existing `users` row refreshed by Bot/Mini App authentication; no second identity cache exists.
45. Manager receives active Staff members only; Owner retains the current permitted active-member
    projection. Staff, Guest, Platform-only and foreign actors cannot read the directory.
46. Member DTO and UI expose only safe display name, optional username, role, active/link state and
    safe profile reference. Phone, invite secret, raw `initData`, private notes/audit metadata and
    Telegram identity in Guest DTOs remain absent; full user id is not the primary label.
47. Create/relink/reactivate locks the target `venue_members` row, validates role/scope and checks
    active linked profiles before transaction-bound mutation/audit. Two concurrent requests produce
    one active profile and one typed conflict without a process-local lock.
48. Existing multiple active profiles return `DUPLICATE_LINK_DETECTED`, show the safe warning and
    remain distinct. Manager state is read-only. No automatic merge/delete/relink or frontend
    Schedule dedupe occurs; only Owner opens the concrete wrong card and uses safe unlink.
49. Pending invites contain no recipient identity. Accepted membership replaces pending state with
    the current safe projection; venue/account switches clear cached identity/link state.
50. Platform Owner `/start` without a token shows Platform menu only without active confirmed Guest
    context. While context is active it keeps Guest routing and shows the table menu or safe exit instruction.
51. A valid table token shows safe public venue/table labels but does not mutate Guest context,
    table session, exit marker, persisted dialog, booking draft, cart/draft or success audit before
    explicit confirmation.
52. Confirm requires the exact Platform Owner, chat, opaque reference and live TTL. Exactly one
    conditional consume wins; then the safe confirmation-only audit is written before one transaction
    finally re-resolves token and guards and atomically changes session, exit, dialog and exact context.
    Audit failure creates no Guest context; activation failure rolls back authoritative Guest state.
53. Guest, Staff, Manager, Venue Owner, inactive/non-owner actor, wrong chat/reference, expired,
    canceled, missing and already consumed pending callbacks fail closed without an existence oracle.
54. Confirmed Platform Owner receives only ordinary Guest table/session/tab/API and Mini App
    `mode=guest` behavior. Mini App create/touch and explicit old session require matching active chat
    context and no exit marker; denial creates no session/tab, touches nothing and clears no exit.
55. Every exact-Platform table-bound order/bill, staff-call, tab, shift-extension and support mutation
    shares the exit chat-context lock and commits final authorization with the domain write. Support
    `tableToken` without `tableSessionId` derives identity/session only from the confirmed context;
    missing, exited or mismatched context returns the same safe denial and writes no ticket/message/read row.
56. `Завершить визит` clears context/dialog/cart/draft/pending and preserves exit semantics even after
    token rotation/revoke, table disable/delete, venue pause/unpublish or subscription block, then
    restores Platform precedence. Ordinary Guest and venue-role behavior remains unchanged.
57. Owner/Manager own-venue empty-category delete writes one `MENU_CATEGORY_DELETED`; Staff,
    foreign and unaffiliated requests leave category/promotion/audit state unchanged.
58. Mini App query/body fields and Telegram callback payload cannot control category-delete actor or
    source; only the authenticated current user and server-selected surface are recorded.
59. Non-empty, missing/repeated and audit/SQL/reference/concurrency-failed category delete writes no
    success audit and leaves no partial category/target/version/timestamp state.
60. Category-delete audit payload contains only the exact allowlist and bounded deterministic rule
    summary below 4096 UTF-8 bytes, without content, raw Telegram/request data, secrets or PII.
61. Mini App Owner/Manager own-venue and Telegram Owner/Manager real option rename each write exactly
    one `MENU_OPTION_RENAMED` with authenticated actor and server-owned source; Staff, foreign and
    unaffiliated denial writes none.
62. Exact-name retry, price-only and availability-only update, missing target and canonical
    collision write zero rename audit and preserve the applicable pre-request state.
63. A compound Mini App name+price update writes only the rename old/new allowlist; a forced audit
    failure returns the existing safe error, restores name/price/availability and leaves no audit.
64. Rename audit payload contains exactly venue/item/option ids, old/new names and source; it
    contains no prices, availability, canonical values, media, raw request/callback/initData,
    Telegram identity or unrelated PII.
65. Deterministic PostgreSQL coverage proves ordered outcomes for rename versus rename,
    normalization, canonical create and direct delete without arbitrary sleeps or partial audit.
66. Guest and Venue generic reply routes may read a booking thread for DTO/navigation, but every
    `BOOKING_THREAD` write repeats canonical booking ownership and stored metadata checks under the
    booking lock. Foreign Guest/Venue and mismatched thread metadata create no message/status facts.
67. Direct repository `addMessage` positively allows only ordinary `VENUE_CHAT` and
    `SUPPORT_TICKET`; `BOOKING_THREAD` and unknown/future types fail closed. The booking writer
    rejects a concurrently `CLOSED` thread under lock before message facts, and a failure after an
    allowed booking-message insert rolls back both message and thread status/timestamps.
68. Duplicate booking-thread migration collapses read markers only after proving complete per-user
    coverage and one exact timestamp across the group. Partial/different read evidence, unknown
    inbound references, missing booking, ownership mismatch or conflicting statuses aborts before
    messages, reads, audits or threads are changed.
69. Mark-read keeps the existing Guest/Venue/Platform authorization results while enforcing
    parent-first row locks: booking `bookings -> support_threads -> support_thread_reads`, ordinary
    chat `support_threads -> support_thread_reads`, and no `support_thread_reads -> support_threads`
    inversion. After the parent lock it snapshots `MAX(message.id)` and monotonically updates the
    actor/thread `last_read_message_id`; unread uses foreign author plus `id > cursor`, never
    `created_at > last_read_at`.
70. Exact booking-thread reconciliation starts from the canonical bookings visible to the current
    server-authenticated actor and returns one explicit result for every requested id. Guest is
    limited to own bookings; Venue Owner/Manager to the own venue; Staff remains denied. A missing,
    foreign, duplicate, malformed or incomplete id set fails without partial thread/message facts,
    and this lookup creates no thread, message, read marker, audit or outbox row.
71. Seed a user-visible NULL-author system message and prove it is unread to each authorized actor,
    clears only for the actor whose exact marker advances, remains excluded from unauthorized
    actors, and enters the Venue aggregate only for `BOOKING_THREAD` / `VENUE_CHAT`.
72. For ordinary Guest and confirmed Platform Guest-context, call `SUPPORT_TICKET` through
    `CONVERSATIONS` and `BOOKING_THREAD` / `VENUE_CHAT` through `SUPPORT`. Each must fail before
    message facts and leave exact raw marker, audit and outbox state unchanged; correct-surface opens
    must mutate only the target actor/thread marker.

## Roadmap Status

- Security/RBAC matrix: `UPDATED`.
- Booking conversation UX / NULL-author unread and Guest surface guard:
  **MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT**; the three current
  findings remain `LOCAL_FIX_REVIEW_REQUIRED`, with no green-Actions, deploy or staging claim.
- Permission parity: `PARTIAL`; keep route-level denial tests and role smoke in regression.
- Staff profiles / today shift and Identity Linking UX + Duplicate Prevention are `DONE / MVP /
  STAGING-SMOKE-PASSED`; Manager duplicate state is read-only and repair is Owner-only.
- Staff Operations Slice A / Manager Parity + Shift Time Defaults is `DONE / MVP /
  STAGING-SMOKE-PASSED`.
- Staff Schedule Phase 1 and Canceled Shift Restore + Bulk Assignment are `DONE / MVP /
  STAGING-SMOKE-PASSED`; the Phase 1 schedule and identity-linking changes required no migration.
- Invite revoke uses PostgreSQL V120/H2 V121 and its rollout/manual smoke are complete.
- `STAFF OPERATIONS SLICE B / OPTIONAL TEAM AND SCHEDULE MODULE / GUEST MANUAL OR SCHEDULE SOURCE /
  DONE / MVP / STAGING-SMOKE-PASSED`. Narrow settings RBAC, master-off retention/core access,
  MANUAL/SCHEDULE Guest privacy and safe stale-CAS behavior passed the bounded staging smoke after
  green Actions, deploy and PostgreSQL V121 application.
- Guest Preview Phase 2.1: **VENUE MINI APP GUEST PREVIEW / PUBLISHED + PRIVATE DRAFT READ-ONLY / DONE / MVP / STAGING-SMOKE-PASSED**; focused preview/Guest/RBAC/promotion tests, compile/lint, Mini App build and deterministic smoke `95/95` passed, GitHub Actions were green, staging deploy completed and manual staging smoke passed.
- Staff tips: `SPEC DRAFT / FUTURE`; payment provider/direct payout requires legal/product decision, and external tip intent is not proof of payment.
- `ADMIN` decision: target is removal from product model / compatibility alias only; implementation cleanup remains a migration/copy hygiene follow-up.
- Staff stop-list parity: current docs say operational item/option availability is aligned; per-venue `staff_stoplist_enabled` is target/future in `docs/MENU_OPTIONS_STOPLIST.md`.
- Menu shift check: **MENU SHIFT CHECK PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED**; keep
  role/tenant/audit denial and unchanged Staff individual stop-list policy in regression.
- Menu item hard delete: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM HARD DELETE AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**; existing Mini App and Telegram management writers are actor-bearing and
  transaction-bound. Green Actions, staging deploy and bounded blocked/allowed smoke are recorded
  complete. No migration was added.
- Menu category hard delete: **DANGEROUS ACTION AUDIT SLICE / MENU CATEGORY HARD DELETE AUDIT /
  DONE / MVP / STAGING-SMOKE-PASSED**. Empty-only policy, Owner/Manager allow, Staff/foreign denial,
  actor/source derivation, atomic rollback, bounded privacy payload and deterministic PostgreSQL
  contention remain regression requirements. No migration was added.
- Menu option hard delete: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION HARD DELETE AUDIT / ATOMIC
  BASE-PROFILE NORMALIZATION INCLUDED / DONE / MVP / STAGING-SMOKE-PASSED**. Direct Mini App,
  direct Telegram and atomic Telegram normalization are actor/source-bearing; keep denial,
  exactly-one/zero-success, rollback, privacy, history and stale-cart behavior in regression.
- Menu option create audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION CREATE AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. Direct, bulk and normalization paths are transaction-bound with one safe
  audit per committed insert; automated XML/compile/ktlint/Mini App evidence and the bounded
  user-confirmed Actions/deploy/smoke closure are recorded. No migration was added.
- Menu item create audit: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM CREATE AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. Owner/Manager Mini App and Telegram use the sole atomic writer;
  Staff/foreign/unaffiliated/Platform-only denial, dialog-owner binding, payload privacy, rollback,
  PostgreSQL ordering contention, green Actions and staging smoke are complete; no migration was added.
- Menu option rename audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION RENAME AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. Bounded Mini App/Telegram RBAC/audit/privacy/concurrency/history smoke
  passed; no migration was added.
- Menu option price audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION PRICE AUDIT / DONE / MVP /
  STAGING-SMOKE-PASSED**. The authenticated Mini App actor, server-owned source,
  same-transaction exactly-one/no-op/rollback contract and safe payload are release-closed for this
  bounded slice. User-confirmed evidence for current release HEAD `0489a2f` is green Actions,
  staging deploy and bounded smoke; no migration was added.
- Menu option availability audit: **DANGEROUS ACTION AUDIT SLICE / MENU OPTION AVAILABILITY AUDIT /
  DONE / MVP / STAGING-SMOKE-PASSED**. Current roles, actor/source privacy, atomic rollback, Shift
  Check exclusion and PostgreSQL contention remain regression coverage. No migration was added.
- Menu item availability audit: **DANGEROUS ACTION AUDIT SLICE / MENU ITEM AVAILABILITY AUDIT /
  DONE / MVP / STAGING-SMOKE-PASSED**. Direct Owner/Manager/Staff authority, compound
  Owner/Manager-only authority, server actor/source, transaction rollback and Shift Check
  aggregate-only exclusion are release-closed for this bounded contract. No migration.
- Venue Menu Management existing-contract closure: **DONE / MVP / STAGING-SMOKE-PASSED**. The nine
  existing category/item families preserve own-venue
  Owner/Manager authority, Staff/foreign denial and server-derived actor/source; local XML,
  PostgreSQL locks, compile/lint/build and Playwright gates are green. User-confirmed Actions,
  staging deploy and consolidated smoke are complete; no migration.
- Dangerous action audit: `PARTIAL` until all listed dangerous actions have verified audit evidence.
- Controlled Platform Guest QR test: **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP / STAGING-SMOKE-PASSED**; schema verdict `NO_MIGRATION`, with the bounded role/privacy/exit regression complete.
- Promotion lifecycle status audit: **DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**; configuration/create audit and the broader dangerous-action audit remain future.
- Promotion Compatibility Policy: `AUDIT / FUTURE IMPLEMENTATION`; no common cross-promotion
  financial conflict policy has implementation or verification evidence yet.
- Security smoke checklist: `UPDATED`.
- Post-Visit Feedback RBAC/privacy: `DONE / MVP / STAGING-SMOKE-PASSED`; Platform feedback dashboard remains `FUTURE`.
- Venue Mini App media foundation: security contract is canonical in
  `docs/MEDIA_STORAGE_UPLOAD.md`; direct information-media management is deployed on selected
  private staging R2. The bounded PDF iPhone result is `USER_CONFIRMED_PASS / STAGING-SMOKE-PASSED`
  in the QA strategy; it does not close broader RBAC/privacy, storage or production gates.
