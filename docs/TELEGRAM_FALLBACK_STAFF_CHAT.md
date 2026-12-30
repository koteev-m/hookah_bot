# Telegram Fallback And Staff-Chat Model

<a id="duty-notices"></a>

## Доступ по графику · HT-WEB-001

Общий чат сохраняет общую историю. У каждой старой кнопки или команды проверяются актуальная
роль и доступ в заведении. Перед доставкой личного рабочего ответа проверяются адресат,
версия допуска и разрешённое действие. Устаревший ответ не дожидается следующего назначения.
В режиме SHIFT личные рабочие оповещения ограничены разрешённым периодом. Право просмотра
вне графика само по себе их не включает. Сообщения гостям и общему чату сохраняют свои правила.

Изменения собственного графика и табеля доступны внутри приложения независимо от рабочего
окна. Список объединяет изменения плана одной смены и показывает последние события.
Сводка владельца показывает открытые споры и текущее отсутствие доступных сотрудников.
Состояние общее для всех устройств. Оно доступно без привязки Telegram.

Личная доставка выключена до явного согласия участника в конкретном заведении.
Обычный обработчик Telegram outbox проверяет журнал приблизительно раз в 30 секунд
независимо от открытых страниц. Сотруднику адресованы назначение, изменение интервала
или отмена, корректировка времени и результат разбора. Владельцу адресованы новые
открытые расхождения и предупреждение о новых заказах или вызовах, когда в режиме
по графику нет других сотрудников с доступом. Для предупреждения учитываются
соответствующие переключатели заказов и вызовов. Присутствие людей не отслеживается.

- Для изменений берётся последнее актуальное событие по назначению или учёту времени
  за последние 24 часа и после согласия. Завершившиеся назначения, заменённые изменения
  и решённые возражения не догоняют получателя. Подробности и комментарии остаются в приложении.
- Перед отправкой повторно проверяются заведение, членство, роль, адрес, согласие и состояние.
  Для непрерывной ситуации без персонала используется один идентификатор до исчезновения
  ожидания или появления доступа. Приостановка доставки нового эпизода не создаёт.
- Одна запись outbox на событие и получателя в заведении. После начала передачи без
  достоверного ответа автоматического повтора нет. При явном ответе 429 применяется
  штатная задержка с проверкой номера попытки. При сбое результат смотрят в приложении.
[Границы доступа](SECURITY_RBAC_MATRIX.md#personal-duty).

## Сигнал новой отправки — локальная UX доработка

HT-VENUE-OPERATIONS-STATS-UX-01 / REVIEW PENDING. Mini App — основной рабочий экран; staff-chat
показывает те же серверные задачи. Если новая committed отправка обновляет уже существующую
activity-card, к тому же notification claim атомарно добавляется отдельный короткий sendMessage
с разрешённой кнопкой существующего заказа. Первая отправка нового личного tab не называется дозаказом.
Для принятой при вводе отправки `STAFF` сигнал сообщает «Позиции приняты · К выдаче».
Если действие общей карточки относится к соседней отправке, сигнал сотрудника
не дублирует эту кнопку. Гостевая отправка остаётся доступна для принятия.
При отсутствии прежней карточки обычный sendMessage сам является сигналом; второе сообщение не добавляется.
Replacement-before-accept и status-only refresh не создают radar. Notification dedupe, rollback,
linked venue и outbound traffic policy остаются обязательными. Radar сохраняет существующую outbox-связь
с исходным заказом: worker повторно проверяет именно его venue после unlink/relink. Зарезервированный
dedupe prefix `staff-order-radar:` обозначает назначение сообщения, без дополнительных полей Telegram
payload. Radar без order link отклоняется; успешный sendMessage не заменяет ID activity-card.
Retry claim не создаёт новый outbox signal.

Это локальное доказательство enqueue, не гарантия физической Telegram-доставки или звука iPhone.
При гостевом checkout партия и задание staff-чата записываются одной транзакцией. Задание сохраняет
тип отправки на момент оформления. Даже если до обработки очереди персонал уже принял заказ,
замена обновляет существующую карточку. В текстовом режиме персонал видит «Заказ обновлён».
Реальная доставка Telegram проверяется отдельно.


Дата актуализации: 2026-09-01.

Статус: **current product reference / SPEC UPDATED**. Telegram bot remains an entrypoint,
fallback and notification surface for the same backend/Mini App product. Public-pilot staging now
runs the reviewed V125 `PRODUCT` admission candidate with natural external invite acceptance
reconciled as PASS; HT-12M integrated that contract into main and is complete as
`IDENTITY_GATED_MAINTENANCE_PREREQUISITE_COMPLETE`. Existing smoke-closed paths cover
fallback ordering, Staff Call, staff-chat link/test/unlink and state-aware booking lifecycle
buttons. The bounded fact-only new-Guest-booking-message radar alert remains the only booking-chat
content allowed in staff-chat; full booking-chat streams, venue chats and support tickets remain
denied. Platform guest QR status is **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP /
STAGING-SMOKE-PASSED**. The complete Telegram parity model remains **PARTIAL / needs verification**
for broad parity, platform menu placeholders, per-venue real delivery, callback audit completeness
and notification history.

## Guest menu content parity — HT-MENU-DESCRIPTIONS-FEATURED-01-R1

`MENU-DESCRIPTIONS-001` / `MENU-FEATURED-001`: **LOCAL IMPLEMENTED / REVIEW PENDING**.
Guest Bot root shows manual «Рекомендуем» before ordinary category buttons using the same item
and category ids/callbacks. Category pages show bounded description snippets; item choice shows
full description within the existing option/cart flow. Menu output has no parse mode and is bounded
below Telegram's 4096 UTF-16-unit limit without splitting surrogate pairs. No new authoring dialog:
OWNER/MANAGER use Venue Mini App; legacy Bot item edits preserve descriptions and pins.
Unavailable/hidden-category items are filtered by the shared Guest repository. Order/session/tab,
selected options, idempotency, snapshots and Staff Chat/outbox contracts remain unchanged.
Dashboard/Alerts: PR #256 merged, staging `07a78d7cdb01af795de9ec36b268c4f240158088`, Flyway V133,
HT70 technical smoke PASS per owner report; real Telegram/device sound acceptance remains OPEN.

## Addressed table booking fallback (HT-HALLS-SEATING-TABLE-BOOKING-01)

When guest table choice is off, existing ordinary Bot bookings continue without a table guarantee.
When it is on, legacy create cannot bypass server interval checks: Bot explains the requirement and
opens Mini App for table selection, retaining its draft after a conflict. Manual offline creation
is in Venue Mode's Bookings/Hall forms; no Telegram registration or fake recipient is required.
Existing staff-chat notification policy is reused after committed creation; offline alerts use
«Создана сотрудником» and never transmit the supplied phone/comment or message an employee as guest.
Assigned-booking arrival calls the same physical seating operation; CHANGED is not arrival-ready.
Staff-chat remains a shortcut, with current role/venue validation and no reservation authority.

## Core Rule

Mini App and backend domain tables are the source of truth. Telegram private bot and staff-chat are interaction surfaces. Staff-chat is notification/radar/shortcut only; it must not become the canonical storage layer or management workspace for orders, bills, staff calls, bookings, support tickets, venue chats, menu edits, settings or billing.

Canonical dependencies:
- `docs/ORDER_SESSION_TAB_CORE.md` for table sessions, active orders, batches, tabs and bill/request lifecycle.
- `docs/COMMUNICATION_MODEL.md` for `BOOKING_CHAT`, `VENUE_CHAT`, `SUPPORT_TICKET` and `STAFF_CALL` separation.
- `docs/VENUE_OPERATIONS.md` for operational queues and staff-chat source-of-truth rules.
- `docs/BOOKING_LIFECYCLE.md` for booking queue, booking chat, reminders and booking staff-chat policy.
- `docs/SECURITY_RBAC_MATRIX.md` for roles, scopes, callback trust boundaries and dangerous actions.
- `docs/ANALYTICS_EVENTS.md` for bot/staff-chat analytics and audit/event boundaries.
- `docs/TESTING_QA_SMOKE_STRATEGY.md` for Telegram/staff-chat validation, staging and smoke strategy.
- `docs/DEPLOYMENT_RUNBOOK.md` for Telegram deploy, webhook/outbox, staff-chat diagnostics and incident response.

## «Мой заказ» и рабочий чат · HT-WEB-001

При открытии «Моего заказа» бот читает доступные гостю отправки заново.
Позиции до принятия дают предварительную сумму, статус учитывает частичную
выдачу. Сумма позиций показана до вычета оплат. Если в сводку входят
несколько доступных счетов, бот указывает их число. Право на общий счёт
не открывает личный счёт соседа. Ранее отправленное сообщение гостю
не служит постоянно обновляемым экраном.

Обычные кнопки бота и кнопки рабочего чата меняют состояние через штатные
обработчики. При успехе открытые Web и Mini App могут узнать об изменении
ещё до завершения доставки в Telegram. Обновление интерфейса не инициирует
новую рассылку, не меняет адресатов и не расширяет полномочия чата.

## Canonical Telegram Bot Model

Telegram bot acts as:
- QR entrypoint for `/start <table_token>`;
- navigation shell for Guest, Venue and Platform roles;
- fallback surface when Mini App does not load or the guest chooses chat order;
- notification channel through private chat where Telegram allows messaging;
- staff-chat bridge for operational venue notifications and safe shortcuts.

Rules:
- QR/table token is a context pointer, not authority.
- Bot menus and inline keyboards are convenience only; backend RBAC is authoritative.
- Bot fallback must call the same backend/domain paths as Mini App or produce an explicitly marked fallback batch/task.
- Staff-chat callbacks must resolve the entity server-side, check role/scope/state and handle stale/idempotent actions safely.

### Universal table QR

The table chooser is served by the Mini App HTTPS origin and runs without the Telegram SDK.
With Mini App entry enabled and `TELEGRAM_MAIN_MINI_APP_CONFIGURED=true`, «В Telegram» links to
`https://t.me/<configured-bot>?startapp=<table_token>` without a Bot channel prompt. Confirm the
[Main Mini App URL in BotFather](VENUE_PUBLIC_LINK_ORIGIN_CHECKLIST.md) before enabling that flag.
With direct launch disabled or on explicit fallback, use the legacy Bot `/start` path and its existing
role-specific confirmation. The browser stays available at the same table. Do not forward an anonymous
basket, grant membership or clear an exit merely because a QR payload matches.

### Primary Mini App entry and bot functions

`HT-BOT-MINIAPP-ENTRY-UX-01` adds a local implementation of the global private-chat
**📱 Приложение** menu button. Startup uses `setChatMenuButton` with `type=web_app`
and a validated HTTPS `TELEGRAM_WEBAPP_PUBLIC_URL` with `mode=home`. Navigation/table
parameters and fragments are removed from the configured base; other query parameters
are retained. Missing/invalid URL or disabled Mini App entry uses `type=commands`.
Existing maintenance restrictions on global command configuration, traffic admission,
server RBAC and safe API-failure logging remain in force. A failed Telegram call is not
proof that the client menu changed; existing per-chat BotFather overrides, if any, require
separate acceptance. No live API call or BotFather change belongs to local validation.

A normal private `/start` with usable Mini App configuration and no stored table context
sends short navigation, removes the obsolete ReplyKeyboard with `ReplyKeyboardRemove`,
and exposes **/menu — Функции бота** and `/support`. The command list contains `/start`
(`Начать работу`) and `/support`; `/menu` remains a supported unlisted operational entry.
When Mini App entry is unavailable, the existing role-aware bot menus remain available.
An existing guest table context retains its operational keyboard; Platform guest-test
validation/exit, QR payloads, invites, callbacks and staff-chat handlers retain their contracts.
Role-specific chat menus remain reachable via `/menu`, including their old inline App links.

Launch types are distinct:
- Text ReplyKeyboard buttons send a chat message and may lead to a separate inline button.
- Inline WebApp buttons open the existing contextual Mini App links from a message.
- MenuButtonWebApp opens the authenticated Mini App directly from the persistent private-chat
  menu, without a text command or an extra bot message. It is global, not role-specific.
- KeyboardButton.web_app is not substituted: keyboard launches have different initData/sendData
  semantics and cannot replace the mandatory Telegram auth gate.

See the official [MenuButtonWebApp contract](https://core.telegram.org/bots/api#menubuttonwebapp)
and [menu-button launch documentation](https://core.telegram.org/bots/webapps#launching-mini-apps-from-the-menu-button).

`mode=home` first passes the existing nonempty initData/auth gate, then reads current server
Venue/Platform access and the existing guest table restore endpoint. With no table context,
Guest opens the catalog, STAFF/MANAGER/OWNER open Venue, and Platform Owner opens Platform.
The existing Venue selector handles multiple memberships. Guest and allowed work modes can
be explicitly selected inside this entry; switching retains Venue form/pending-operation guards, warns about unsaved changes and reloads
through current server access checks. The `entry` URL preference grants no role and no role
is stored locally. A revoked selection cannot mount a denied work surface. Read failures
block selection with retry guidance instead of guessing permissions or discarding a visit.

Explicit QR context and a restored active visit take precedence over automatic role selection.
Switching to a work mode is blocked while a visit is active; use the existing guest exit flow,
which may itself be blocked by an unpaid/open order. Restore uses the existing endpoint and
may refresh an existing session; the selector creates no table session. Platform Guest QR
confirmation remains server-owned and cannot be bypassed by mode/query parameters. Old
`mode=guest`, `mode=venue`, `mode=platform`, `table_token`, inline links and Telegram BackButton
continue through their existing surfaces. Reopening the persistent button starts a fresh role
check; explicit guest exit is retained by the server, not undone by the selector.

Real Telegram/iPhone smoke and staging deployment for this change have **not** been performed.

### Staging Traffic Modes

Staging is always fail-closed and requires an explicit mode:

- `ALLOWLIST` is retained as exact, static, fail-closed implementation/test compatibility only. Its
  former isolated-smoke and Manifest B roles are historical and operationally superseded; it has no
  current normal-staging, public-pilot, rollback or V126 authorization. A future separately reviewed
  task would have to reauthorize any operational use.
- `PRODUCT` is the public-pilot product mode. Static user/chat lists must be absent or empty and an
  explicit `VENUE_STAFF_INVITE_SECRET_PEPPER` is required. `UNRESTRICTED` is never a staging
  fallback or pilot shortcut.

In `PRODUCT`, a private message or callback reaches the Router only when the update shape is
supported, actor and private chat IDs are positive, and actor equals chat. A normally signed and
fresh positive Mini App identity may authenticate and is upserted through the normal product flow.
A user without active venue/platform membership remains Guest; authentication and traffic admission
do not grant Venue or Platform Mode. A previously unknown Telegram user may preview and accept a
valid active OWNER/STAFF/MANAGER invite, but acceptance grants only the invite's stored role in its
stored venue and preserves TTL, revoked/used, audit, one-time and concurrency checks.

Product group traffic is intentionally narrow. Structurally supported `/link`, `/unlink` and
`/link_test` messages and staff operational callbacks may enter the Router. Structural shape and
current-link/callback authority are checked before idempotency. `/link` then verifies the one-time
code, exact venue and current actor permission after the harmless idempotency acquisition but before
any link mutation. Unrelated group messages/callbacks are state-free. A copied callback from another
group or venue is denied.

Outbound policy is structural at the Telegram boundary and server-authoritative at persistence and
dispatch. Private recipients must resolve from the validated inbound/product user or exact booking,
support, invite or venue workflow. Negative recipients and live-message edits require the exact
current venue staff-chat link; unlink/relink invalidates queued/live authority. Typed Telegram
payload/envelope checks, idempotency, retry/backoff and safe reason-only logging remain mandatory.

The same staging bot token, username and configured long-polling mode remain in use. Exactly one
backend/poller is an operational release gate. Test-bot swapping is not isolation because queues,
idempotency and stored staff-chat message state are not token-scoped.

Historical `ALLOWLIST` evidence kept real IDs only in the restricted staging `.env` and
`/etc/hookah-bot/staging/telegram-allowlist.manifest` outside Git. That retained evidence is not an
active operator procedure or authorization. Current `PRODUCT` staging keeps both static lists empty
for every Guest, Owner, Manager and Staff identity.

## Bot States

| State | Context | Target behavior | Current / gap |
| --- | --- | --- | --- |
| `S0_NO_TABLE_CONTEXT` | Guest has no active table context. | Show catalog/open Mini App, `Чаты`, `Помощь`, `Мои брони` / `Мои заказы` where implemented, `Для кальянной` for venue roles and Platform Mode for Platform Owner. | Current docs say guest catalog, bookings, chats/help and role menus exist. Exact Platform Owner may explicitly confirm a bounded Guest QR test; tokenless `/start` opens Platform Mode only when no active confirmed Guest context exists. |
| `S1_TABLE_CONTEXT` | Guest has verified venue/table/table_session context. | QR entry first shows venue + table header and Mini App/bot choice with the previous reply keyboard removed. After bot choice, retain menu, active order/bill, reorder, fallback chat order, staff call, switch/rescan table and secondary help/problem entry. | Table context cleanup and user-scoped exit are smoke-closed; keep QR/table restore and exit in regression. |
| `S2_FALLBACK_ORDER_DIALOG` | Guest orders in private bot chat. | Collect text/order, confirm/edit/cancel, create `ORDER_BATCH` with `source=bot_fallback`, attach current table_session and tab. | Current docs say `cmd=start_quick_order` payload is code-test closed; real Telegram fallback remains release smoke. |
| `S3_STAFF_CALL_DIALOG` | Guest creates live staff call from table context. | Choose reason, optional comment, create `STAFF_CALL`, notify operational surfaces. | Staff-call create, ACK/DONE lifecycle and guest-visible terminal `CANCELLED` are smoke-closed; manual cancel UI and quick replies remain future/partial. |
| `S4_CHAT_SUPPORT_HANDOFF` | Guest wants conversation/help. | Booking chat opens `BOOKING_CHAT`; venue question opens `VENUE_CHAT` where supported; support opens `SUPPORT_TICKET`; do not mix thread types. | Guest communication split is smoke-closed; keep staff-chat denial for support/venue chats in regression. |

## Personal venue `/start` and Main Mini App (local candidate)

`/v/<slug>` resolves one permanent registry entry, checks the existing guest browse guards and
renders only venue name/address plus Telegram actions. When platform Main Mini App configuration
has been verified, `TELEGRAM_MAIN_MINI_APP_CONFIGURED=true` enables direct
`https://t.me/<configured-bot>?startapp=venue_<base36-id>`. Default false uses the working
`?start=venue_<base36-id>` chat route. It returns a WebApp button with `mode=home&venue_entry=...`;
Mini App authenticates normally, resolves the pointer through the backend and opens that venue.

Short venue payloads (at most 19 characters) are dispatched before QR/invite/platform test paths.
Generated legacy table tokens remain 43 characters, including tokens with the same text prefix.
Venue entry works without touching the chat's
active table context or clearing an unfinished Guest dialog/cart. The Mini App does not pass it to
table resolve or the QR scanner. Invalid/unavailable entries show a safe state and an explicit
catalog action. A working-role actor enters the Guest card; role grants and Platform Owner QR
confirmation remain unchanged. No-context `/start`, `/menu`, `/support`, old table QR and invites
retain their existing paths. User-scoped browsing persistence is separate from table restoration.

Official contract checked 2026-11-02: [Main Mini App and startapp](https://core.telegram.org/bots/webapps#launching-the-main-mini-app),
[bot deep linking](https://core.telegram.org/bots/features#deep-linking).
MenuButtonWebApp is a separate launch mechanism and does not prove Main Mini App setup. The platform
must verify Main Mini App once; a venue owner never performs BotFather/configuration work.
Real Telegram/iPhone behavior remains a separate post-publication smoke.

## QR `/start` Flow

Target:
- `/start <table_token>` resolves table context.
- Ordinary Guest successful QR entry sends the public venue/table header with `ReplyKeyboardRemove`, then a separate inline choice containing only `Заказывать в Mini App` and `Заказывать в боте`. These are separate outbox messages in a guest-entry delivery sequence, together with the later bot confirmation and full keyboard. Only the earliest unfinished message in this sequence for a chat may be claimed, so a temporary removal failure blocks its choice and subsequent keyboard until retry completes. Other outbox traffic and terminal-failure policy remain unchanged; permanent delivery failure is not proof of keyboard removal. Telegram accepts one reply-markup type per message, and omitting markup does not remove a previous reply keyboard ([Bot API](https://core.telegram.org/bots/api#replykeyboardremove)).
- Mini App choice carries the current token/session with Guest mode and leaves the bot keyboard removed. New bot-choice callbacks bind the originating session and actor, revalidate token/availability and reject ended, expired, exited or switched-table context without creating/touching a session; a valid choice shows the existing complete order keyboard, including its help/staff-call/navigation actions. Repeated QR entry or channel choice does not reset the same-visit cart or create an order. Role precedence and the separate Platform Owner confirmation stay unchanged.
- `table_token` is short, opaque and base64url/deeplink-compatible.
- Token resolution verifies venue/table visibility and table enabled state.
- An allowed first Bot QR entry binds the chat to the exact active `TABLE_SESSION`. An ordinary guest can complete this step before opening a bill. The Platform Owner must confirm the controlled QR entry first. Bill creation follows `docs/ORDER_SESSION_TAB_CORE.md`.
- Every table Mini App button carries the session ID confirmed in the Bot chat. Reopening the menu after a restart uses the persisted binding. Legacy Bot menu links without a session ID require a new scan in a fresh WebView. An ended, exited or missing binding asks the guest to scan the QR again.
- An authorized change to the ordinary Bot cart refreshes the TTL of its current physical session. Reading the Mini App link leaves the TTL unchanged. Delayed Mini App fallback cannot replace an existing chat binding, including one retained for explicit rejoin after exit.
- If token is revoked, unknown or expired, show safe copy and do not disclose internal ids.
- If table is disabled, show safe copy and ask the guest to contact staff.
- If venue is hidden/suspended/unavailable to guests, show safe copy and do not open ordering.
- Only the exact Platform Owner receives the controlled `Продолжить как гость` escape when Platform precedence would otherwise block QR smoke. Venue Owner, Manager, Staff and ordinary Guest role precedence and permissions are unchanged.
- The prompt contains safe public venue/table labels and stores only an opaque callback reference in Telegram. Its five-minute process-local pending record is bound to exact actor + chat + token + venue + table and creates no Guest context/session, exit/dialog/booking/cart/draft mutation or success audit. Phase 1 is single-instance long-polling; restart or a callback reaching another instance loses the pending reference and fails closed.
- Confirm and cancel conditionally consume the same pending reference exactly once; a winning cancel produces no audit/activation, and a winning confirm produces one audit and one activation attempt. Insert/confirm/cancel lazily sweep expired bounded entries; all Guest exit/clear paths remove the exact actor/chat pending record.
- Confirm re-authorizes the exact Platform Owner and writes fail-closed `PLATFORM_GUEST_QR_TEST_CONFIRMED`. That event means the actor confirmed the test only; it is not `GUEST_CONTEXT_APPLIED`. A single JDBC activation transaction then finally re-resolves token and exact venue/table identity, checks current published venue, subscription and active-table/token guards, resolves/creates/touches the session, clears exit marker and persisted Guest dialog, and saves exact chat context. Repository/SQL failure is normalized to safe copy and rolls back every activation write; in-memory cart/draft cleanup follows commit only.
- After confirm, ordinary Guest table context has routing precedence for table menu, order/menu, staff call, Guest Mini App `mode=guest` and exit. Exact Platform Owner Mini App create/touch or explicit-session resolve requires the matching active server-owned Telegram chat context and no exit marker. Old token/session/button entry after exit fails closed without session/tab creation, touch or exit-marker clearing.
- Existing `Завершить визит` uses stored exact actor/chat context only as teardown identity and does not require current token/table/venue/subscription availability. It clears context, persisted Guest dialog, cart/draft and pending confirmation, records or preserves the user-exit marker when the linked session remains resolvable, and restores Platform menu. If deletion makes session lookup impossible, context and local Guest state are still cleared and the old entry remains fail-closed even though no marker can be recorded. Tokenless `/start` keeps Guest routing while context is active and returns to Platform Mode only after exit; no persistent impersonation state exists.

Current vs target:
- QR/table context, restore and exit are documented as staging-smoked.
- Platform Owner guest-QR test escape is **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP / STAGING-SMOKE-PASSED**; the bounded role/privacy/exit smoke is complete.

## Fallback Chat Order

Target behavior:
- Fallback order creates an `ORDER_BATCH` with `source=bot_fallback`.
- It requires active `TABLE_SESSION`.
- It attaches a `tab_id`:
  - personal tab by default;
  - if shared tabs exist, ask where to add if the UX stays simple enough.
- It uses the same server-side checks as Mini App:
  - venue is available;
  - table_session is active;
  - tab membership is valid;
  - item/menu availability is verified if the selection is structured;
  - idempotency is enforced by client/request key or equivalent;
  - rate limits apply;
  - unavailable item/order bypass is rejected.
- If fallback is free text, store it as free-text batch/comment or staff clarification task according to current model; do not pretend it is a structured menu item unless a safe mapping exists.
- A completed free-text CHAT order without trustworthy financial detail remains the same
  `order:<id>` accounting record. OWNER/MANAGER may explicitly reconcile its confirmed net RUB
  total with a verifiable source and reason in the open shift. This changes no guest bill, sends
  no notification and creates no menu quantities or manual sale. Unknown amount remains blocking;
  reconciliation is not payment. Detail/discount/gift incompleteness remains visible in the frozen
  report; see `VENUE_OPERATIONS.md` for eligibility, audit, PAY and close requirements.
- Staff-chat notification is allowed for the created order batch.
- Venue Mode remains source of truth for queue/detail/status/bill.

Current vs target:
- Current docs say the Mini App fallback payload sends `{"cmd":"start_quick_order","table_token":"<tableToken>","table_session_id":123}` with the current physical session ID. The server checks the exact Bot visit or existing membership before continuing. A legacy payload lacking the ID requires an already confirmed matching Bot visit. When Telegram sendData is unavailable, the Mini App opens the configured bot chat directly. The guest can inspect its current table or explicitly scan a table QR.
- Real Telegram client fallback ordering remains part of release smoke.
- Shared-tab fallback selection and structured menu mapping are future/partial unless implementation evidence exists.

## Staff-Call From Bot

Target:
- Bot table context can create `STAFF_CALL`.
- Staff-call is not support ticket and not venue chat.
- Target statuses:
  - `new`;
  - `acknowledged`;
  - `completed`;
  - `cancelled`.
- Staff-chat notification is allowed for staff-call.
- Support tickets, venue chats and the booking-chat message stream must not go to staff-chat. One
  bounded fact-only new-Guest-booking-message radar alert is allowed by the policy below.
- Rate-limit by user, table_session and table.

Current vs target:
- Staff-call create/status and ACK/DONE lifecycle are smoke-closed across Venue Mini App and Telegram staff-chat callbacks.
- Guest staff-call status includes `NEW`, `ACK`, `DONE` and `CANCELLED` only for the current guest and current `tableSessionId`; `CANCELLED` uses copy `Вызов отменён`.
- Venue active queue remains `NEW` / `ACK`; `CANCELLED` is terminal history/status, not active staff-chat work.
- Row-level actor/timestamps, manual cancel UI and quick replies such as `Иду` / `2 минуты` remain future/partial unless later implemented.

## Staff-Chat Link / Unlink / Test

Target link flow:
- Owner or allowed role generates one-time staff-chat link code from Venue Mode or bot.
- Venue adds bot to group.
- Authorized user runs `/link@BotUsername <code>`.
- Bot verifies code, venue scope, expiry and actor permission where possible.
- Backend saves `chat_id`, linked timestamp and actor.
- In `PRODUCT`, the unlinked group receives no general trust: only the narrow link bootstrap may
  proceed, and success binds exactly the code's venue. Linked commands/callbacks must originate from
  that venue's current staff chat and carry the same venue scope before any mutation.

Unlink:
- Owner-only unless product explicitly allows Manager.
- Writes audit where implemented.
- Clears active staff-chat binding without deleting historical notification records.
- Cancels pending authority and invalidates live-message targets for the removed link so a later
  bind cannot receive or edit the previous venue's queued content.

Test:
- Sends a diagnostic test message through Telegram outbox.
- UI copy must say queued/accepted by outbox, not guaranteed delivered, unless delivery is confirmed.
- Last delivery state/history is future unless implemented.

UX05 local diagnostics behavior:
- Before a successful status GET, show unknown/loading state and permit only read-only refresh.
- Opening/reloading the screen never creates a code, sends a test or unlinks automatically.
- Locally generated codes expire on the open screen; copy checks expiry again at action time.
- An unconfirmed generation response stops advertising the previous full code, explains that it
  may have been replaced, and refreshes status with GET only. Creating another code is explicit.
- Code/test/unlink requests cannot compete while pending. Clipboard failure selects the visible
  command without claiming copy success. Queued test copy remains distinct from delivered.
- Venue disposal discards late responses and clears the local expiry timer.
These are local UX05 changes, pending their separately authorized staging/Telegram smoke.

Privacy mode:
- Bot should not need to read all group messages.
- Commands should use `/link@BotUsername` for reliability in groups.

Staff-chat must not accept raw menu price edits, settings changes, billing actions or support-ticket workflows from ordinary group text.

Current vs target:
- Staff-chat link/test/unlink diagnostics are documented as M6 closed / staging smoke passed.
- Personal staff notifications, delivery-history UI and Telegram forum-topic routing remain future.
- Staff profile/today-shift Phase 1 is implemented in Venue/Guest Mini App, but staff-chat does not
  manage schedules or public profile state. Future shift confirmations, shift sign-up or swaps may
  use personal bot notifications/buttons; Venue Mode schedule must remain the source of truth.
- Separate staff communication chat/forum topics are an open future decision. Current recommendation:
  do not add a second group yet; consider one staff-chat with forum topics, personal bot
  notifications, or a dedicated staff communication group only for larger venues after
  `STAFF_SCHEDULE` is specified.

## Staff-Chat Notification Policy

Local Venue monitor candidate (`HT-VENUE-DASHBOARD-ALERTS-01`) adds device-only sound and
optional generic system notifications while Mini App is active. Its source is committed domain
records, with separate batch IDs for append orders, rather than Telegram messages or outbox
attempts. It adds no Telegram sends, recipients, staff DMs, outbox rows or callback behavior.
Existing Staff Chat deduplication, live activity cards, inline buttons, RBAC and delivery policy
remain unchanged. Device mute never acknowledges a call or executes an order action.

The UI states that when Mini App is closed, Telegram notifications depend on Telegram, group
and device settings. Web Audio requires a user gesture; hidden/deactivated app polling and sound
are paused. System notifications are optional, click-permission-gated, silent and privacy-safe;
they are not background push or a replacement for Staff Chat. Live Telegram smoke for this
candidate is **NOT EXECUTED**. The findings fix uses bounded protocol 2 (current NEW events,
explicit overflow), with independent detection/audio/desktop receipts and expiring cross-tab
delivery leases. A sound-OFF tab does not consume another tab's audio. Completed/deleted events
before first observation may be unavailable without a durable log; no delivery guarantee was added.

Allowed events:
- new order batch;
- important order status updates when useful;
- staff-call created / acknowledged / completed;
- booking operational notifications where venue policy allows;
- one fact-only new-Guest-message alert for a canonical `BOOKING_THREAD` when the venue already has
  an enabled linked staff-chat;
- staff-chat link/test diagnostics.

### Venue notification settings

Owner → Настройки → Уведомления in Venue Mini App and Owner Bot use the same existing
`venue_settings` row. Each switch saves one explicit value for the selected venue.

| Switch | Staff-chat delivery controlled |
| --- | --- |
| Заказы и дозаказы | New orders and add-batches, their radar messages and order-driven live-card updates, including shift extensions on that card. |
| Вызовы персонала и запросы счёта | Calls and bill requests. With orders off, they use standalone messages even if an older order card exists. When both flags are enabled, linked calls and bill requests can update the card. With calls off, order snapshots omit call summaries and actions. |
| Отмены бронирований | Guest and venue cancellation notices on flows that already notify the staff group. |

The previous policy sent these events to a linked group regardless of the stored flags.
This change makes existing values effective. All three default to enabled for venues
without a settings row. Existing values are preserved, including previously saved
disabled flags. Group linking and outbound policy still apply. The switches apply when
the notifier handles a new event. Messages already queued or sent are retained.
A settings read error suppresses the affected delivery and is logged as a failure.
The existing checkout outbox retries that failure. A confirmed disabled flag completes
the delivery decision without enqueueing a Telegram message or replaying it on re-enable.

A new batch with an already bound live card may produce a short radar message and a
card edit. That pair shares one claim, and callbacks from the radar leave the canonical
card ID intact. Full-card envelopes queued before the first Telegram response are
processed in order. The first successful send establishes the card and later envelopes
update it. These events share the initial notification signal. Repeats of the same
batch use the original claim.

New or changed booking notices, booking attendance, the fact-only booking-thread
alert, private guest booking messages and staff-chat test sends retain their own
rules. The flags govern delivery only. Order, call and booking writes and their
Venue queues remain authoritative. Device sound and system notifications stay in
«Требуют внимания» → «Оповещения на этом устройстве». Group connection and test
delivery stay in «Чат персонала».

Booking notification buttons are state-aware:
- `PENDING`: confirm, cancel, message; no `Гость пришёл` / `Не пришёл`.
- `CONFIRMED`: `Гость пришёл`, `Не пришёл`, cancel, message.
- `CHANGED`: cancel and message only; no confirm and no arrival buttons.
- Terminal booking statuses: no dangerous lifecycle action buttons.

Forbidden events:
- `SUPPORT_TICKET` create/reply;
- `VENUE_CHAT` create/reply;
- post-visit feedback submit and low-rating feedback follow-up context;
- full `BOOKING_CHAT` message stream;
- raw support text;
- raw payment secrets/provider payloads;
- raw Telegram initData;
- raw menu price edits through group text.

Clarifications:
- Staff-chat is notification/radar/shortcut.
- Venue Mode and backend domain tables are source of truth.
- Callback actions must verify role and venue scope server-side.
- Booking arrival callbacks must re-load the booking and require `CONFIRMED`; stale callbacks answer `Бронь уже изменилась. Откройте кабинет.`
- No-permission callbacks answer `Нет прав.`
- Guest booking replies persist to `BOOKING_CHAT`; raw text never posts into staff-chat. One
  committed message may enqueue one deduplicated radar alert containing the authoritative
  venue-local booking label, safe Guest label and exact Venue Mini App conversation link. Missing,
  unlinked or disabled staff-chat produces no venue-alert outbox row and records no venue-alert
  success; the canonical `staff_chat_id` is read under the venue-row lock so unlink/relink is
  serialized with alert enqueue. The separate private Guest acknowledgement keeps its existing
  contract.
- Validation is deliberately split by tier: backend integration proves outbox cardinality,
  transaction rollback, replay/retry and unlink serialization; Playwright proves visible unread
  badges, exact deep-link/callback navigation and safe mock alert counters; only a bounded staging
  smoke proves real Telegram delivery to the linked group. A local or mocked send is not delivery
  evidence.
- Post-Visit Feedback is guest-initiated from History detail only. `VisitFeedbackWorker`, scheduled Telegram prompts and marketing feedback pushes remain disabled.
- The public review URL configured in Bot and Venue Mini App is one shared backend setting. Telegram must not create a second review-link source, auto-prompt the guest or auto-open Yandex.
- Low-rating follow-up uses exact `VENUE_CHAT`; its system/context message and later replies do not post to staff-chat or create a support ticket.
- Staff-chat messages should include minimum operational context and avoid unrelated PII.

## Inline Callback Actions

Rules:
- `callback_data` uses opaque short ids/tokens only where feasible.
- Do not include raw `user_id`, raw `table_id`, price, role grant payload, payment/provider payload, initData, secrets or message text.
- Server checks:
  - actor Telegram user id;
  - actor role/permission;
  - venue scope;
  - entity state transition;
  - idempotency and concurrency/stale state.
- Answer messages should be short and safe:
  - `Принято`;
  - `Уже обработано`;
  - `Нет прав.`;
  - `Бронь уже изменилась. Откройте кабинет.` for stale booking lifecycle callbacks.
- Editing the staff-chat message after action should reflect the latest state to reduce duplicate work and stale callbacks.

Current vs target:
- Existing callback strings may still contain compact numeric ids in older flows. Treat them as internal short pointers only if they are re-authorized server-side and do not expose secrets/PII.
- New callback families should prefer opaque tokens when practical.
- Platform Guest QR confirm/cancel callbacks carry distinct opaque references only. Direct Guest/Venue Owner/Manager/Staff calls, wrong actor/chat/reference, expired/missing/consumed pending and repeat confirm/cancel fail closed with safe copy and disclose no token or internal venue/table identity.

## Telegram / Mini App / Staff-Chat Parity Matrix

| Feature | Telegram private bot current | Guest Mini App current | Venue Mini App current | Platform Mini App current | Staff-chat current | Target / gap | Priority |
| --- | --- | --- | --- | --- | --- | --- | --- |
| QR start/table context | `/start <table_token>` supported; exact Platform Owner gets explicit bounded confirm/cancel and tokenless `/start` preserves active Guest routing. Fallback table writes share the exit context lock. | Confirmed Platform test opens ordinary Guest `mode=guest` only with matching server-owned chat context; old token/session entry after exit is denied, and table mutations recheck context in their write transaction. | No new guest authority. | Platform Mode returns after explicit Guest exit. | No. | Opaque TTL pending, atomic activation/mutation authorization, availability-independent teardown and fail-closed Mini App re-entry are staging-smoke-passed for the bounded Phase 1. | Regression |
| Open Mini App | WebApp buttons exist. | Primary UI. | Primary venue UI. | Platform cockpit. | No. | Keep `initData` path and URLs in smoke. | Regression |
| Fallback order | Chat quick-order path exists. | Sends `start_quick_order` payload where Mini App fallback used. | Queue receives resulting batch. | No. | Order notification allowed. | Real Telegram fallback remains release smoke; shared-tab fallback future. | Regression |
| Staff call | Bot table context/staff-chat callbacks exist. | Guest create/status plus `CANCELLED` smoke-closed. | Active queue ACK/DONE smoke-closed. | No. | Notifications and ACK/DONE callbacks. | Manual cancel UI and quick replies future. | Regression/P2 |
| Active order view | Bot order/bill paths exist. | Active order/bill smoke-closed. | Detail/bill smoke-closed. | No ordinary order workspace. | Activity-card shortcut. | Venue Mode remains source of truth. | Regression |
| Bill/request bill | Bot/staff bill surfaces exist. | Request bill/payment note smoke-closed. | Bill/request context visible. | No. | Activity-card can show bill context. | Online payment is separate future work. | Regression |
| Booking list/actions | Bot `/my` and booking actions exist. | `Мои брони` parity documented. | Queue/lifecycle smoke-closed. | No ordinary booking ops. | State-aware operational notifications; no full chat stream. | M7c rollout disabled by default; two-account smoke unverified. | Regression |
| Booking chat | Guest bot replies supported. | `Чаты` includes booking threads. | `Переписки` includes booking threads and exact unread state. | No ordinary booking chat. | One fact-only new-Guest-message alert; not the chat stream. | Must not mutate booking lifecycle or grant Staff thread access. | Regression |
| Venue chat | Bot support depends on current implementation. | Catalog/detail `Задать вопрос` -> `VENUE_CHAT`. | Owner/Manager can reply. | No ordinary venue chat. | Forbidden. | Bot venue-chat entry is target/needs verification if not implemented. | P2 |
| Post-visit feedback | No automated feedback prompt; public review URL shares backend source with Venue Mini App. | Manual submit from History detail; explicit public review click only after `5/5` when configured. | Owner/Manager feedback list and exact low-rating `VENUE_CHAT`; Owner-only URL edit. | Feedback dashboard future. | Forbidden. | Keep worker/prompts/auto-redirect disabled. | Regression |
| Support ticket | `/support` fallback where implemented; exact Platform table-context creation uses the shared transaction guard. | `Помощь`; exact Platform `tableToken`, including token-only, requires confirmed context, while ordinary Guest compatibility remains. | Own-venue `Поддержка`. | Support Center. | Forbidden. | Table-bound create/read-receipt/reply/status is exit-race-safe; global support and ordinary chats remain separate; no staff-chat spam. | Regression |
| Orders queue | Bot shift hub exists. | No. | Primary queue. | No. | Shortcut/notification only. | Large queue/pagination parity needs smoke. | P2 |
| Staff-call queue | Bot shift hub/staff-chat callbacks exist. | No venue queue. | Primary queue. | No. | Shortcut/notification. | Venue Mode source of truth. | Regression |
| Staff-chat link/test | Bot paths exist. | No. | M6 smoke-closed. | No. | Target group. | Delivery history future. | Regression |
| Stop-list actions | Bot callbacks exist. | Guest availability read only. | Staff/Manager/Owner stop-list paths. | No. | Shortcut only if role-checked. | Staff parity is current; per-venue flag future. | Regression |
| Owner/Manager/Staff role menus | Bot role menus exist. | No. | Role-specific Venue Mode. | No. | No private role menu. | UI hiding is not security. | Regression |
| Platform Owner menu | Bot platform paths exist. | No. | No. | Platform Mode. | No. | Placeholder/platform parity needs verification. | P2 |

## Role-Specific Telegram Behavior

Guest:
- catalog and venue card;
- table QR context;
- fallback order;
- staff call;
- active order/bill;
- booking list/actions;
- `Чаты` and `Помощь` where implemented;
- no venue/admin/platform controls.

Staff:
- operational order/call/booking arrival/no-show actions only, with booking arrival actions limited to `CONFIRMED`;
- no support tickets;
- no ordinary `VENUE_CHAT`;
- no billing/settings/platform;
- stop-list behavior must match final RBAC policy in Telegram and Mini App.

Manager:
- venue operations, orders, staff calls, bookings and stop-list according to RBAC;
- no platform-wide controls;
- no venue billing/payment controls.

Owner:
- venue operations;
- staff-chat link/test/unlink according to current owner/manager split;
- staff/invites, menu/stop-list/settings and billing view/pay according to RBAC.

Platform Owner:
- platform menu/support/billing where implemented;
- exact actor may use the explicit controlled `Продолжить как гость` QR escape; it grants only the ordinary guarded Guest table context and returns to Platform menu through existing visit exit.

## Staff-chat delivery diagnostics

Venue Owner can open **Чат персонала → Доставка уведомлений за 7 дней**. The
read-only, `private, no-store` endpoint pages over recent staff calls and bill requests
for the selected venue. A current Owner membership is required. Other roles keep their
existing operational and staff-chat controls. The response contains a call reference,
timestamps, a delivery status, a safe error category where available, and a separately
confirmed call action. Chat identifiers, guest or actor data, payloads and raw errors
are outside this response.

The dedupe claim proves reservation of an initial notification envelope. Enqueue and
the latest persisted transport outcome come from the correlated outbox, including the
existing order-card fallback when applicable. A current-chat policy decision can prove
that sending was skipped. Telegram acceptance proves that Telegram acknowledged the
send or edit. It gives no read receipt. An unrelated update to the same order card is
not evidence of this notification. Historical calls with no reliable correlation,
unconfirmed attempts and ambiguous retries stay unknown.

The display separately labels an applied ACK/DONE from a staff-chat callback when both
the transition and matching audit are present. Replays add no success audit. On PRODUCT
traffic the transaction rechecks the bound chat and current venue membership before
the transition. Delivery evidence retained for the venue can remain visible after
unlink/relink. A pending envelope revoked before its first attempt is a policy skip.
Reading the history neither sends nor resends a message.

### Deferred real-group check

Keep `QA-STAFF-CHAT-PILOT-001` open and extend the shared iPhone staging acceptance
for PR #321 and #323 once the relevant artifact is admitted. In the designated
test venue and real linked staging group:

1. Create a staff call and a bill request from test visits. Check the correct event
   in the overview and the matching Telegram message or order-card update. As Owner,
   verify the delivery diagnosis and call link for each event.
2. Process a call from its group button and press the same button again. Verify a
   single state change, the separate applied-action fact, and the completed entry
   in the call history.
3. Disable call alerts for the test venue and create another test call. Verify the
   active queue still works and the Owner sees a policy skip. Restore the setting.
4. Relink only the isolated test group within the agreed fixture. Verify old buttons
   cannot change the call and Owner diagnostics omit group identifiers. Confirm Manager
   and Staff still have their existing actions and the Owner-only history is absent.

Keep the retry/failure evidence in synthetic tests unless a real failure is observed
during the pilot. Record release, device, role and result. Restore the notification
setting and chat binding, and close test visits through the normal workflow.

## Current Known Gaps

- Fallback quick-order payload contract is code-test closed in current docs, but real Telegram client fallback remains release smoke.
- Staff-call ACK/DONE and guest-visible `CANCELLED` are smoke-closed; manual cancel UI, row-level actor/timestamps and quick replies remain future.
- Mini App-created staff-call notifications and Telegram staff-chat ACK/DONE are smoke-closed, but every pilot venue still needs real group binding smoke.
- Staff stop-list parity is documented as aligned for current item/option availability; per-venue `staff_stoplist_enabled` remains future.
- Telegram multi-venue selected context is documented as implemented; keep selector/entry in regression for multi-venue users.
- Telegram Platform menu placeholders/parity are **PARTIAL / needs verification** compared with Platform Mini App cockpit.
- Delivery diagnostics cover staff calls and bill requests. Broader delivery history, topic routing and personal staff notifications remain future.
- Staff-chat diagnostics/link/test/unlink are M6 closed for current paths; link-code expiry/actor audit and per-venue delivery must stay in regression.

## Analytics And Events

Canonical event rules: `docs/ANALYTICS_EVENTS.md`.

Target events:
- `bot_start_received`;
- `table_token_resolved`;
- `bot_table_context_shown`;
- `fallback_order_started`;
- `fallback_order_confirmed`;
- `fallback_order_cancelled`;
- `fallback_order_batch_created`;
- `staff_call_created_from_bot`;
- `staff_chat_link_code_created`;
- `staff_chat_linked`;
- `staff_chat_unlinked`;
- `staff_chat_test_sent`;
- `staff_chat_notification_enqueued`;
- `staff_chat_notification_delivered`;
- `staff_chat_callback_action_clicked`;
- `staff_chat_callback_action_rejected`.

Rules:
- Client/bot UX events are lower-trust diagnostics unless emitted/validated server-side.
- Staff-chat delivery/outbox events are technical telemetry, not business source of truth.
- Do not copy support/chat message text into analytics payloads.

## Security And Privacy

- Mini App `initData` validation belongs to Mini App auth; never trust `initDataUnsafe`.
- Telegram webhook should use `secret_token` when configured.
- Telegram callback data must be short, opaque and re-authorized server-side.
- Staff-chat messages include minimum PII and no secrets.
- Support/chat text stays in domain message tables with RBAC; it must not be copied to analytics/staff-chat.
- Rate-limit:
  - unknown/new private users and spam commands;
  - invite preview and repeated invalid-token attempts;
  - group link and operational attempts;
  - fallback order attempts;
  - staff calls;
  - support create/messages;
  - staff-chat notifications;
  - callback actions if abused.
- Outgoing messages should use outbox/retry/backoff and respect Telegram limits.
- Telegram API `QUEUED`/outbox acceptance is not proof of user/group delivery unless a delivery state exists.

## Roadmap Status

- Telegram fallback/staff-chat spec: `UPDATED`.
- Fallback order: `CLOSED for payload contract / PARTIAL for real Telegram client smoke and shared-tab UX`.
- Staff-call lifecycle: `CLOSED for ACK/DONE MVP plus guest-visible CANCELLED / PARTIAL for manual cancel UI, quick replies and row-level actor columns`.
- Staff-chat policy: `DOCUMENTED`.
- Public-pilot `PRODUCT` admission: `LIVE STAGING ACCEPTANCE PASSED / MAIN PORT LOCAL VALIDATION
  COMPLETE / INDEPENDENT REVIEW IN PROGRESS`.
- Staff-chat as source of truth: explicitly `NO`.
- Telegram/Mini App parity: `PARTIAL`, with closed slices and documented exceptions.
- Platform Telegram menu placeholders: `OPEN/PARTIAL / needs verification`.
- Platform Owner controlled Guest QR test: **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP / STAGING-SMOKE-PASSED**; `NO_MIGRATION`, with CI, staging deploy and bounded Telegram smoke complete.

## Smoke Checklist

1. Guest starts bot without table and sees global menu.
2. Guest scans table QR and sees venue/table context.
3. Table QR menu opens Mini App.
4. Fallback chat order creates order batch with `source=bot_fallback`.
5. Fallback chat order appears in Venue Mode queue.
6. Fallback chat order sends staff-chat notification if staff-chat is linked.
7. Guest staff-call from bot creates `STAFF_CALL`.
8. Staff-call appears in Venue Mode active operational queue while `NEW` / `ACK`.
9. Staff accepts and completes the call; guest sees terminal `DONE`.
10. Auto-cancelled/`CANCELLED` call appears to the same guest in the current table session as `Вызов отменён`.
11. Venue active queue does not show `CANCELLED`.
12. Staff-call is not mixed with support tickets.
13. Staff-chat receives order/staff-call notifications.
14. Staff-chat does not receive `SUPPORT_TICKET` or `VENUE_CHAT` messages.
15. Staff-chat callback action checks role and venue scope.
16. Unauthorized user pressing staff-chat button gets safe denial.
17. Booking `Открыть переписку` opens `BOOKING_CHAT` / `Чаты`, not Support.
18. Pending booking staff-chat message has no `Гость пришёл` / `Не пришёл`.
19. Confirmed booking staff-chat message has arrival buttons.
20. Changed/proposed-time booking staff-chat message has no arrival buttons.
21. Terminal booking staff-chat messages have no dangerous lifecycle buttons.
22. Stale booking callback answers safely and does not change booking.
23. A new Guest booking message may create one fact-only alert with exact-thread navigation; its
    raw text and the rest of the booking-chat stream do not appear in staff-chat.
24. Support booking issue creates `SUPPORT_TICKET` with verified booking/venue context.
25. Staff cannot see support tickets or venue chats from Telegram.
26. Manager cannot access billing/settings from Telegram.
27. Platform Owner tokenless `/start` opens Platform Mode without active Guest context; with active confirmed context it keeps Guest routing and shows table menu or safe exit instruction.
28. Valid QR shows safe labels and exact confirm/cancel buttons without pre-confirm context/session/exit/dialog/booking/cart/draft/audit mutation.
29. Concurrent confirm/cancel and double-confirm have exactly one conditional-consume winner; cancel winner has no audit/activation, confirm winner has one confirmation audit and one activation attempt.
30. Confirm writes confirmation-only audit, then atomically revalidates exact token/venue/table and availability, resolves/touches session, clears exit/dialog and saves context; injected late failure rolls all activation writes back.
31. Cancel, stale/rotated/disabled token, unavailable venue/subscription, audit/repository failure, expired/wrong/consumed pending and direct non-Platform callbacks create no Guest context and disclose no raw token/internal ids.
32. Confirmed Platform Owner opens normal Guest `mode=guest`; Mini App mismatched/old token or session after exit is denied without session touch/create, personal-tab creation or exit-marker clearing.
33. Bot/Mini App order/bill, staff-call, tab, shift-extension and table-bound support writes lock the confirmed chat context and commit final authorization with the domain row. Exit-first creates no row; notifications remain after commit. Token-only support is guarded and returns the same private denial for missing, mismatched or exited context.
34. `Завершить визит` clears context/dialog/cart/draft/pending and preserves exit semantics after token rotation/revoke, table disable/delete, venue pause/unpublish or subscription block, then returns Platform menu; new QR + confirm can re-enter.
35. Multi-venue user selects correct venue or current gap is documented.
36. Bot and Venue Mini App read the same public review URL; clearing it removes the Guest `5/5` CTA.
37. No `VisitFeedbackWorker` or scheduled Telegram feedback prompt is started, and no Yandex link opens automatically.
38. Feedback submit/follow-up context creates no staff-chat notification and no support ticket.
39. A completely new identity absent from every static manifest starts the bot, receives Guest
    navigation, authenticates with valid fresh initData and can read public Guest catalog/venue
    information, while Venue and Platform APIs remain denied.
40. Platform Owner creates one exact OWNER invite for a second completely new identity; that user
    previews Accept/Decline, accepts once and gains only OWNER in the invited venue.
41. The new Owner creates one exact STAFF or MANAGER invite for a third completely new external
    identity. That recipient previews and accepts once, receives exactly one membership with the
    selected role and opens only that venue. Automated coverage must exercise both role variants.
42. Existing pilot Owner behavior remains compatible; no identity in this chain requires a static
    manifest edit, and unrelated private users remain Guest.
43. Malformed, expired, revoked, used and concurrent/double invite acceptance creates no extra
    membership, preview, audit, update, outbox row or delivery.
44. Unrelated group traffic creates no link or venue action. A valid one-time link code from an
    authorized own-venue actor links only the intended group; foreign/copied callbacks are denied.

### Accounting auto-open — HT-ACCOUNTING-AUTO-OPEN-MAIN-INTEGRATION-01 (local candidate)

Confirmed Bot catalog checkout and confirmed quick text orders use the existing transactional
order writer: the first order atomically creates/attaches the accounting shift, recording the
real initiator. No OPEN command or staff-chat action is required. Quick-order confirmation keeps
a durable request UUID and frozen token/session/tab in its dialog; exact replay does not create
a second batch, shift or notification. Confirm/edit/cancel serialize on that request; terminal
context rejection cannot execute later from an old callback. An old dialog lacking frozen context
must restart from QR. Merely opening a catalog/quick-order
prompt or typing a draft does not create a shift. Text orders retain CHAT source, author and
unpriced text semantics; automatic opening neither invents priced lines nor records a receipt.
Accounting closure remains manual OWNER/MANAGER work in Venue Mode.
