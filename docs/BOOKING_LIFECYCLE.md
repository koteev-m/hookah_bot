# Booking Lifecycle Model


F3/F5 correction / LOCAL REVIEW PENDING: attention сообщения определяется активным BOOKING_THREAD,
непрочитанным GUEST message текущего гостя брони и BOOKING_MANAGE в том же venue. SEATED не закрывает
разговор; CONFIRMED/CHANGED/SEATED и иные поддержанные состояния брони сами не заменяют thread lifecycle.
CLOSED/RESOLVED threads не входят в активную очередь. Для PENDING уже есть отдельная задача решения,
поэтому сообщения не дублируют её. GET не меняет read cursor, не открывает thread и не отправляет radar.
Задача сообщения открывает точный существующий threadId в Messages, в том числе после SEATED и вне
активной booking queue. Только PENDING-задача решения брони ведёт в Bookings.
Deep link bookingId для booking task восстанавливает highlight на каждом актуальном render; scroll выполняется один раз
для выбранной цели. Disposal/смена контекста/отзыв доступа не возвращают прежнее выделение.


## Бронирования в рабочем обзоре — локальная доработка

HT-VENUE-OPERATIONS-STATS-UX-01 / REVIEW PENDING: protocol 3 включает PENDING в рабочие задачи
только для BOOKING_MANAGE. CHANGED означает ожидание гостя и сам по себе не создаёт срочную задачу.
Для CONFIRMED/CHANGED новая task появляется только при непрочитанном GUEST message существующего
BOOKING_THREAD по last_read_message_id текущего разрешённого актёра. Текст и контакты не возвращаются.
Pending booking не дублируется отдельной message task. Future confirmation без сообщения не требует
первичной реакции. Read path не двигает cursor; штатное открытие переписки остаётся authority чтения.


## Рабочая вкладка «Брони» — HT-VENUE-BOOKINGS-UX-001

- «Заявки» показывает PENDING в группе «Нужен ваш ответ» и CHANGED в группе «Ждём ответа гостя».
  Счётчик для BOOKING_MANAGE показывает все PENDING заведения независимо от даты, переписки и страницы.
- «Ждём гостей» открывается по умолчанию. Здесь остаются только CONFIRMED, в том числе ручные брони
  и нерешённые опоздания. Просрочка удержания выделяется по времени сервера и сама по себе не меняет статус.
- «История» доступна с BOOKING_MANAGE. «Пришли», «Отменены», «Не пришли» и «Истёк срок»
  соответствуют SEATED, CANCELED, NO_SHOW и EXPIRED. SEATED совместим с продолжающимся посещением.
- «Все даты» не ограничивает нерешённые брони календарным окном. Выбранная дата относится к
  местному календарному дню прихода в часовом поясе заведения. Service date остаётся в деталях.
- «Непрочитанные» фильтрует существующие переписки броней по маркеру текущего сотрудника.
  Просмотр списка и раскрытие записи не двигают маркер. Из переписки можно вернуться к той же брони.
  Раскрытая запись объединяет гостя, число гостей, стол и статус в сводке. Полный заголовок
  сохраняет номер и время брони. Проверенная переписка открывается перед списком других диалогов
  без повторной карточки предпросмотра.

Новый режим чтения `GET /api/venue/bookings?venueId=…&section=requests|expected|history` поддерживает
`date=YYYY-MM-DD`, `outcome` для истории, `unread=1` для BOOKING_MANAGE и непрозрачный `cursor`.
Фильтры применяются до лимита в 24 записи. Ответ содержит `page.nextCursor`, календарный день заведения,
опорное время удержания и, при наличии права, `page.pendingCount`. Продолжение использует время сортировки
и идентификатор, а обзор после обновления учитывает новые записи и перемещения между разделами.
Старые запросы с `view=history`, без параметров очереди и с точным `bookingId` продолжают работать.
Точная ссылка проверяется по заведению и правам отдельно от страницы и фильтра.
Из главной точная бронь определяет раздел по своему текущему статусу. После назначения стола
или просмотра переписки возврат к этой записи сохраняет контекст исходной главной.
Счётчик заявок в «Бронях», события у «Главной» и непрочитанные у «Ещё» считаются независимо.
Индикатор сообщений в строке использует сверенные данные переписки. Отсутствующее число
непрочитанных остаётся неизвестным. Если связь уже известна, повторное чтение передаёт
и threadId, и bookingId для проверки до сдвига маркера. Расхождение блокирует ответ до сверки.
Пока идёт сверка переписок, для назначенного стола можно открыть форму посадки.
Саму посадку подтверждают в зале после проверки актуального состояния.

После отметки прихода из очереди зал находит текущее посещение по bookingId.
При доступе к истории возврат открывает ту же бронь в «Пришли» с учётом её актуального статуса.
Из раскрытой записи «Пришли» можно найти посещение в зале с TABLE_VIEW.
Если посещение завершено, другая компания за тем же столом или с тем же номером брони
не выделяется. У Staff доступ к истории не появляется.



For Hall SEAT of an existing booking, party size and agreed end are read-only agreement fields.
OWNER/MANAGER can change them through ASSIGN_BOOKING before seating, with current revision and
availability validation; STAFF gets guidance without expanded booking-edit rights. SEAT accepts
omitted fields or explicit matching legacy values, but returns SEATING_CONFLICT for different
values without seating/booking/revision/audit changes. Walk-in SEAT retains editable party/end.
After a revision conflict the form shows current agreement values and preserves applicable draft
fields; explicit acknowledgement and a new request remain required.

## Addressed reservations and offline bookings (HT-HALLS-SEATING-TABLE-BOOKING-01)

This section defines the enabled table-booking policy. It extends the same `bookings` records;
there is no separate reservation registry. `table_id`, `agreed_end_at`, duration/buffer snapshots,
source/author and seating revision are additive. Guest records retain their real Telegram id;
offline STAFF records have NULL `user_id` and a required offline label. Existing rows are not
backfilled with fabricated capacities, ends or identities.

| Status | Addressed interval blocks availability | May seat |
| --- | --- | --- |
| PENDING | Yes, until a persisted lifecycle transition | No |
| CONFIRMED | Yes | Yes, same booking and visit |
| CHANGED | Yes, proposed interval replaces original atomically after validation | No |
| CANCELED / EXPIRED / NO_SHOW | No | No |
| SEATED | Physical seating is the authority, until explicit release | Already seated |

Choosing a marker or viewing a form creates no hold. Guest submit creates PENDING. When
guest table choice is enabled, guests can request a specific table or select «Стол подберёт
заведение». The latter is an unassigned application without a table promise. Bot creation is
equivalent to the unassigned option. Pending unassigned applications leave the public plan and
availability usable. Enabling the mode requires resolving confirmed unassigned commitments.
With the mode enabled, an unassigned application is confirmed with a selected table in Mini App
in one transaction. The save revalidates the booking revision, membership, and interval.
Capacity is enforced when guests choose a table, move an addressed booking to a different time,
or increase its party size. Staff can use an active table in their venue
without a plan or marker. Capacity is advisory for manual booking, assignment, confirmation
with a table, and seating operations.
With the mode disabled, confirmation and arrival can proceed without a table, even if the venue
previously used the plan or has other addressed bookings. Existing assignments remain protected.

Manual submit creates CONFIRMED without Telegram registration or a second guest confirmation.
Arrival records an operational visit. In the Hall, an assigned booking offers immediate seating
or attendance alone. Attendance without seating keeps an existing table reservation and opens
no table session, order, or bill. Later seating attaches the physical session to the same visit.
Scheduled time, actual arrival, seating start and agreed end remain distinct. Staff capacity
remains advisory. The Hall can close an unseated visit explicitly. A seated visit uses table
release with its existing order and call guards.
Arrival at an assigned table keeps the existing physical checks. Offline visits remain anonymous.
An unsuccessful change preserves the original booking and interval. Assigning a table and recording
physical seating still require a guest count. Ordinary bookings use the existing guest schedule and
authorization requirements.

The existing `arrival_deadline_at`/hold and expiry worker remain authoritative (runtime fallback:
30 minutes). No new selection TTL exists. A deadline alone does not silently release a table:
reservation state changes only through the normal expiry/no-show/cancel lifecycle. Active queues
retain unresolved overdue records until that transition. CHANGED never enables arrival actions.

Time policy:

- Venue timezone is used for input, schedule and display; existing unset-zone fallback remains
  Europe/Moscow. Ambiguous/nonexistent local input at DST transitions is rejected with guidance.
- «Ограничивать длительность визита» is OFF by default. When enabled, editable duration supplies
  the standard end (configured 120 is merely the initial editable value); buffer is independent
  and permits zero. Hold-on-lateness is a different setting.
- Limited guest reservations receive the full standard duration. Staff shortened seating requires
  explicit end and acknowledgement that guests were warned. Late arrival preserves the agreed end.
- Unlimited reservations of a specific table extend to the finite end of the continuous working
  interval, including service through midnight. When service is continuous 24/7 and the duration
  limit is off, a booking can reserve a specific table from the scheduled start with no end.
  Guest selection, staff assignment and confirmation with a table use the same overlap check.
  Earlier reservations remain possible if their end and the required buffer fit before the open
  period starts. Physical occupancy continues until explicit release.
- Every finite interval must fit effective weekly/date-override hours. Explicit finite intervals
  are bounded to 31 days to keep schedule validation bounded; open-ended physical visits have no
  artificial elapsed-time release. Explicit agreement beyond this API bound requires venue review.
  A closing found from the calendar can be farther away. Moving that booking keeps its length
  only if the whole shifted interval fits the new hours.
- On creation and rescheduling, validate the effective calendar and the whole visit on the
  writing connection after locking the venue and its seating rules. Include the previous
  service day for overnight hours. The Bot and the ordinary guest API keep their existing
  latest-start rule. A missing, closed or shortened interval cannot produce a partial booking
  or a success notification. This also applies when the venue will select the table.
- Once saved, a booking keeps its agreement across later calendar edits. Confirmation and
  table-only assignment use the saved finite end or explicit open agreement and still enforce
  table conflicts. A party-size edit at the same start keeps the service date, period and
  buffer. A missing historical end alone never authorizes an open table reservation.
  When the end, duration and open agreement are all missing, a guest cannot infer terms
  by moving that booking. An authorized venue reschedule can agree a new open period
  under continuous hours without a duration limit.
- Applied duration and buffer are snapshots. Settings changes do not rewrite existing agreements
  or history. Between two commitments the stricter of their buffer snapshots applies once.
  Therefore a 20:00 booking with buffer 10 requires the prior end at or before 19:50.
- After explicit release, preparation starts at the actual persisted `released_at`, whether earlier
  or later than the agreed end. A move starts the same preparation at `moved_at` on the old table.
  Physical occupancy ends immediately; availability remains blocked until actual release/move plus
  the stricter of the released visit's buffer snapshot and the next commitment's buffer snapshot.
  Changing venue settings never replaces the released visit's snapshot. Replaying release/move
  never restarts preparation. Guest/manual booking and walk-in seating use this same calculation.
- Assigning another table preserves an existing booking's agreed start/end, duration and buffer
  snapshots. Ordinary and addressed creation capture whether an open period was agreed. Later
  schedule changes preserve that period for the original booking time. The table-only editor
  checks the existing agreement without asking for an end. A legacy record without sufficient
  saved terms may still need a venue review before a table can be promised.
- Rejected terminal/stale booking updates change no fields or revision and emit no successful audit
  or outbox event. Accepted time/end/revision updates are one guarded SQL mutation.
- Future expected availability may follow a current agreed end. Actual overdue/open-ended occupancy
  remains blocked until explicit release/extension; it is never labelled free by a timer.

Extension retains the original visit start and agreement snapshots, but checks destination occupancy
from the latest arrival at that table after MOVE. Completed preparation before that arrival cannot
block extension; active buffers and future reservations still apply without managerial override.
Movement validates the remaining interval at the destination. Assignment/time changes lock and validate before changing the reservation;
a new proposal cannot destroy the old reserve on conflict. A guest time proposal becomes CHANGED;
manual agreed edits keep the existing confirmed lifecycle and existing management RBAC.

Commands use actor/venue/request UUID plus payload hash. Retry after timeout must reuse the same
payload/key; changed payload returns conflict. A committed guest request can be replayed even if the
feature was subsequently switched off. Staff replay still requires current membership/role.
Transactional audit records only successful changes; a rollback leaves neither operation nor audit.
Hall SEAT requires the current booking revision under the booking lock. A stale new command returns
HTTP 409 without changing booking/session/visit/audit/outbox; exact committed replay remains valid.
Legacy arrival resolves its current revision internally under the same lock, without a Hall bypass.
Hall guest start-time proposals enqueue the existing guest notification and reschedule enabled
reminders in the mutation transaction. Replay, unchanged start, failed validation and offline guests
produce no duplicate notification. Outbox NEW means queued, not delivered; existing traffic policy
can suppress enqueue without inventing delivery status.
Order status transitions enter the venue lock before order locks, like Hall/accounting mutations.
Session/tab context writers use NO KEY UPDATE on PostgreSQL so visit FK checks remain compatible;
MOVE creates no financial object and RELEASE neither pays nor writes off debt.

Дата актуализации: 2026-08-18.

Статус: **current product reference / SPEC UPDATED**. Booking flows are implemented in several bounded slices: guest booking create/list/cancel/change acceptance foundations, Venue Mini App booking queue/lifecycle, hold settings, `arrival_deadline_at`, confirmed-only arrival terminal actions, state-aware staff-chat booking buttons, booking conversation threads, booking `SEATED` -> Guest History integration and opt-in reminder code are documented as smoke-closed or code/test-backed in the current roadmap. The complete booking lifecycle is still **PARTIAL / needs verification** for rollout-gated reminders, full automation, preorder, feedback and all analytics/audit event coverage.

## Core Rule

`BOOKING` is a pre-visit operational workflow, not a support ticket and not an ordinary venue chat. Booking lifecycle state belongs to booking domain tables and Venue Mode booking queues. `BOOKING_CHAT` is the conversation attached to one booking. Staff-chat may receive operational booking notifications according to venue policy, but it is not the source of truth and must not receive the full booking chat.

Canonical dependencies:
- `docs/COMMUNICATION_MODEL.md` for `BOOKING_CHAT`, `VENUE_CHAT`, `SUPPORT_TICKET` and `STAFF_CALL` separation.
- `docs/VENUE_OPERATIONS.md` for Venue Mode booking queue behavior.
- `docs/SECURITY_RBAC_MATRIX.md` for booking roles, scopes and callback trust boundaries.
- `docs/ORDER_SESSION_TAB_CORE.md` for `VISIT`, `TABLE_SESSION`, active order and seated-booking dependencies.
- `docs/GROWTH_RETENTION.md` for history, feedback, repeat, loyalty and preorder dependencies.
- `docs/ANALYTICS_EVENTS.md` for booking analytics events and KPI formulas.
- `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md` for Telegram booking entrypoints, staff-chat notification policy and callback security.
- `docs/TESTING_QA_SMOKE_STRATEGY.md` for validation, CI, staging and booking smoke strategy.
- `docs/DEPLOYMENT_RUNBOOK.md` for release/deploy, migration, logs and incident operations.

## Canonical Terms

| Term | Meaning | Status |
| --- | --- | --- |
| `BOOKING` | Guest request/reservation for a planned visit at one venue. It has `venue_id`, `guest_user_id`, `scheduled_at`, `party_size`, optional comment and status. | Current domain exists; lifecycle is partial by advanced automation. |
| `BOOKING_REQUEST` | Initial guest-created booking before venue confirmation. | Current status maps to `PENDING`. |
| `BOOKING_CHAT` | Conversation tied to exactly one `booking_id`, opened from booking action `Открыть переписку`. | Implemented/smoke-closed through booking conversation threads; not support. |
| `ARRIVAL_DEADLINE` | Local deadline until which the venue holds a confirmed booking. A changed/proposed-time booking may carry a deadline snapshot, but it is not arrival-ready until confirmed. Target default is `scheduled_at + hold_minutes`. | `arrival_deadline_at` is documented as persisted/smoked; automation semantics remain partial. |
| `HOLD_MINUTES` | Per-venue setting for how long a booking is held after scheduled time. | Current docs say Venue Mini App settings route exists. Runtime fallback: 30 minutes; existing configurable hold rules remain in force. |
| `SEATED_VISIT` | Booking whose guest arrived and was marked seated. It can become a Guest History source. | Current enum/status exists; booking `SEATED` -> Guest History integration is staging-smoked. |

## Status State Machine

Current implementation uses these booking statuses:
- `PENDING`;
- `CONFIRMED`;
- `CHANGED`;
- `CANCELED`;
- `EXPIRED`;
- `NO_SHOW`;
- `SEATED`.

Target product labels:
- `pending`;
- `confirmed`;
- `proposed_time` / `changed`;
- `canceled_by_guest`;
- `canceled_by_venue`;
- `expired`;
- `no_show`;
- `seated`.

Compatibility rule:
- Runtime currently has one `CANCELED` status with cancellation metadata/reason where implemented. Product copy may distinguish guest vs venue cancellation, but persistence must not be described as split until implemented.
- Runtime currently uses `CHANGED` for venue-changed/proposed time. Target copy can call this `proposed_time`, but compatibility with `CHANGED` must stay in tests and UI mappings.
- `CHANGED` means venue-proposed time / waiting state. It is not an arrival-ready confirmed booking and must not allow `SEATED` or `NO_SHOW` until the booking is explicitly confirmed.

Target transitions:

| From | To | Actor | Notes |
| --- | --- | --- | --- |
| `pending` | `confirmed` | Venue Owner/Manager | Venue accepts the requested time. |
| `pending` | `proposed_time` / `changed` | Venue Owner/Manager | Venue proposes another time. |
| `pending` | `canceled_by_guest` | Guest | Runtime may store as `CANCELED`. |
| `pending` | `canceled_by_venue` | Venue Owner/Manager | Requires reason where implemented/target. Runtime may store as `CANCELED`. |
| `pending` | `expired` | Worker or policy | For unconfirmed requests after policy deadline. |
| `proposed_time` / `changed` | `confirmed` | Guest or Venue depending on flow | Guest acceptance should preserve venue-local time semantics. |
| `proposed_time` / `changed` | `canceled_by_guest` | Guest | Runtime may store as `CANCELED`. |
| `confirmed` | `canceled_by_guest` | Guest | Allowed until venue policy cutoff. |
| `confirmed` | `canceled_by_venue` | Venue Owner/Manager | Requires reason where implemented/target. |
| `confirmed` | `seated` | Venue Owner/Manager; Staff where allowed | Can become visit source. |
| `confirmed` | `no_show` | Venue Owner/Manager; Staff where allowed; worker future | Only after `arrival_deadline`. |
| `confirmed` | `expired` | Worker or policy | If booking expires before confirmation/arrival policy applies. |
| `seated` | immutable | System | Booking lifecycle stops; visit/order/table-session may continue separately. |

Runtime arrival guard:
- only `CONFIRMED` may transition to `SEATED` or `NO_SHOW`;
- `PENDING`, `CHANGED` and terminal statuses (`CANCELED`, `EXPIRED`, `NO_SHOW`, `SEATED`) must reject seat/no-show actions;
- denied arrival transitions must not create visits, booking history success markers or staff-chat state changes.

Actor rules:
- Guest creates own booking, cancels while allowed, accepts a proposed time where implemented, opens `BOOKING_CHAT` and reports a booking problem through support when needed.
- Venue Owner/Manager manages own-venue booking queue: confirm, propose/change time, cancel, mark seated/no-show and open `BOOKING_CHAT`.
- Staff access is operational only where allowed by RBAC: current docs say Staff can view bookings and mark `SEATED` / `NO_SHOW` only for `CONFIRMED` bookings; Staff cannot confirm, cancel, change/propose time, message the guest or change booking settings.
- Platform Owner does not manage ordinary bookings by default. Platform may intervene only through platform support/audit/lifecycle policy if a future task explicitly adds that path.

## Guest Booking UX

### Повтор обычной заявки

`POST /api/guest/booking/create` принимает необязательный `requestId` (канонический UUID).
Один ключ соответствует одной отправке конкретного гостя в конкретном заведении. Проверки
текущего доступа и доступности заведения действуют и при повторе. В существующем журнале
`seating_operations` ключ общий с командами посадки. Смена действия, способа задания времени
(локальное время или абсолютный момент), времени, числа гостей либо нормализованного
комментария с занятым ключом даёт 409 `SEATING_CONFLICT` с
`details.reason = IDEMPOTENCY_PAYLOAD_MISMATCH`. Ключ другой заявки позволяет повторить все поля.
Клиенты без ключа по-прежнему создают независимые заявки при каждом успешном POST.

Под блокировкой заведения и правил посадки сервер сначала проверяет квитанцию.
Для новой команды проверка календаря, бронь, присвоение номера, аудит `BOOKING_CREATED`
и квитанция фиксируются вместе. Откат не расходует ключ. Повтор возвращает исходный ответ
создания, включая местное время и согласованное окончание, даже после смены графика
или часового пояса. Текущий статус читается в «Мои брони». Повтор не инициирует
уведомление персоналу. Действующая отправка после фиксации не гарантирует доставку
при остановке процесса между записью брони и постановкой уведомления в очередь.

Mini App и самостоятельная Web-версия сохраняют UUID и поля перед отправкой в сессии вкладки для гостя и заведения.
Если результат неизвестен, повтор после перезагрузки сохраняет ключ и данные. Новый
выбор столов не меняет тип начатой заявки. Успешный ответ завершает отправку.
После отказа из-за времени гость может исправить форму. При несовпадении параметров
сохранённой команды или сбое входа ключ сохраняется. Рядом с сообщением доступны
«Повторить отправку» с исходным ключом и «Мои брони» для обновления списка.
«Создать другую заявку» предупреждает о возможной второй брони. Отмена сохраняет
исходный ключ. Подтверждение открывает форму и само по себе ничего не отправляет. Очистка хранилища
или другая вкладка могут лишить клиента исходного ключа. В боте ключ привязан к кнопке
подтверждения. Старая кнопка может показать номер принятой заявки тому же пользователю.
Для новой отправки бот сверяет шаг 30 минут от текущего открытия смены под блокировкой.
После потери черновика кнопка не создаёт бронь.

### Гостевой Web · HT-WEB-003

`web.html#/reserve/<slug>` открывает общую форму после полного личного входа.
Создание использует обычную команду или `table-bookings` при доступном выборе стола.
В обоих случаях при неполной квитанции, разрыве связи или неизвестном результате
ключ остаётся в этой вкладке. При утрате ключа сначала проверить «Мои брони».
У намеренно новой команды новый ключ. Прежние клиенты без ключа не получают этой гарантии.
Правила расписания, периода, открытого окончания и назначения стола из HT-BOOKING-001
применяются ко всем каналам. Текущее время показывается в зоне заведения.

До отправки форма показывает предварительный период. Если во время проверки столов
меняются параметры или выбор, отправка останавливается. После записи кнопка
«Открыть эту бронь» ведёт на `#/bookings?bookingId=…`. Уточняющий параметр
`GET /api/guest/bookings?bookingId=…` выбирает одну свою запись независимо от
границы списка и её статуса. Чужая и отсутствующая запись возвращают пустую выдачу.
Для завершённой записи доступна история. Срок удержания при опоздании не задаёт конец
визита. Когда срок прошёл, до серверного перехода запись остаётся в активных.
Ответ гостя на предложение времени фиксирует намерение прийти. Сам по себе такой
ответ не переводит CHANGED в CONFIRMED.

`#/bookings` показывает собственные активные заявки и доступные действия из того же
контракта. `#/bookings/archive` читает историю страницами по 20 через
`GET /api/guest/bookings/archive?beforeId=…` от более новых идентификаторов к старым.
Архив включает SEATED, CANCELED, EXPIRED и NO_SHOW. В нём можно открыть только уже
существующую переписку. Отмена освобождает место, новая отправка требует отдельной заявки.

### Форма и действия гостя

Entry points:
- catalog card or venue detail action `Забронировать`;
- account/profile booking list, such as `Мои брони`;
- `История → Бронирования` for seated, canceled, expired and no-show bookings. The archive is
  read-only and scoped to the current guest. It does not create visit records.

Form fields:
- date;
- time;
- party size;
- optional comment;
- contact through Telegram identity by default.

Guest-visible statuses:
- `ожидает подтверждения`;
- `подтверждена`;
- `предложено другое время`;
- `отменена`;
- `истекла`;
- `не пришёл` / no-show, only if product chooses to show it carefully;
- `гость пришёл` / seated, only if useful in account/history.

Guest actions:
- create booking from venue context;
- cancel while allowed;
- accept proposed time where implemented;
- choose another time where implemented;
- open booking chat through `Открыть переписку`;
- use Help/support for a dispute or problem.

Guest copy:
- Confirmed with hold: `Бронь держится до HH:mm`.
- Expired: `Время брони прошло. Создайте новую бронь или свяжитесь с заведением.`
- Proposed time: `Заведение предложило другое время: HH:mm.`

Current vs target:
- `bookings.display_number` is authoritative and unique within one venue service day; it may
  legitimately restart on another service day. Every Guest/Venue booking and booking-conversation
  surface therefore uses `Бронь №<display_number> · <venue-local dd.MM.yyyy, HH:mm>`.
  Missing/invalid numbers fall back to stable `Бронь #<booking_id>`, never a list index or
  generic `Бронь 1` placeholder. Sort, filter and reload do not change the label.
- Bot `/my` and Guest Mini App `Мои брони` additionally show status, party size,
  comment and `Держим до HH:mm` when applicable.
- Real two-account Telegram runtime isolation for Guest booking list remains explicitly unverified in current role docs; keep it in regression.

## Venue Booking Queue

Venue Mode booking queue belongs to Venue operations.

Visibility:
- Owner/Manager: visible and manageable for own venue.
- Staff: visibility/actions follow RBAC; current docs allow booking view plus confirmed-only arrival/no-show.
- Platform: no ordinary booking operations workspace by default.

В Mini App действует [рабочая вкладка «Брони»](#рабочая-вкладка-брони--ht-venue-bookings-ux-001).
Прежние ограничения в 20 активных и 50 завершённых записей относятся к старым API-запросам,
которые сохранены для совместимости.

Ссылка из брони открывает точную переписку или подсвечивает бронь в зале. Сервер сверяет пару «бронь → переписка» перед отметкой прочтения. Посадка начинается отдельным действием. Обратная ссылка ведёт к той же брони в текущем заведении. В истории доступны существующие переписки в пределах действующих прав.

Card fields:
- the same authoritative booking display label used by Guest, conversations and Telegram;
- safe guest label;
- scheduled venue-local time;
- party size;
- guest comment where safe;
- status;
- назначенный стол или отметка «Без стола»;
- arrival deadline;
- last booking-chat message preview where implemented;
- attendance/reminder response where implemented.

Actions:
- confirm;
- propose another time;
- cancel with reason;
- mark seated;
- mark no-show;
- open booking chat.

Action availability:
- `pending`: confirm, propose/change time, cancel, open booking chat where allowed; no `mark seated` / `mark no-show`.
- `confirmed`: mark seated, mark no-show, cancel, open booking chat where allowed.
- `changed` / `proposed_time`: cancel and open booking chat where allowed; no confirm-from-staff-chat and no arrival terminal actions until explicit confirmation.
- terminal statuses: no dangerous lifecycle action buttons.

Important actions:
- cancel with reason;
- no-show with optional reason;
- manual expire/no-show;
- seated.

These actions should write audit where implemented/target and must preserve venue-local timezone semantics.

## Hold Minutes And Arrival Deadline

Target:
- Venue setting `booking_hold_minutes`.
- Recommended launch default: 15 minutes.
- Supported values: 15/30/60 minutes; custom values can be future if the UI/backend validates them safely.
- `arrival_deadline = scheduled_at + hold_minutes` in venue local time.
- Existing bookings should keep a snapshot deadline/hold where the runtime stores it; changing the setting should affect future bookings by default.

Rules:
- Use venue timezone, not server default, for displayed schedule and deadline.
- UI must show exact local time.
- Confirmed bookings remain arrival-actionable until `arrival_deadline` or manual terminal action.
- Changed/proposed-time bookings may remain visible as waiting state, but they are not arrival-actionable until confirmed.
- After deadline, either a worker marks no-show/expired or Venue manually marks no-show depending on implementation state.

Current vs target:
- Current docs say booking hold settings route uses `venue_booking_settings.hold_minutes`, and `arrival_deadline_at` is persisted/displayed.
- Automatic no-show/expiry policy must remain marked partial/future unless the specific worker/action is verified for the release.

## Reminders

Target reminder:
- one transactional pre-visit reminder per eligible booking;
- suggested timing: venue-local 24h preferred target with 3h fallback where applicable, or a simpler same-day rule for MVP;
- buttons: `Подтвердить`, `Отменить`, `Перенести`;
- store scheduled/sent/queued/canceled state to prevent duplicates;
- respect Telegram constraints: the bot can message only users who started it;
- respect rate limits and quiet hours;
- guest attendance confirmation does not change venue-controlled booking status by itself.

Current vs target:
- Current roadmap says M7c reminder code/tests and one controlled Telegram staging smoke passed, but runtime remains disabled by default and requires explicit opt-in.
- Outbox enqueue means `QUEUED`, not Telegram-delivered.
- Local HT-BOOKING-REMINDER-ROLLOUT-001 adds an explicit venue decision in
  **Настройки → Настройки бронирования → Напоминания гостям**. An owner may
  change their own venue's preference. Managers may inspect it and open a
  booking from the five most recently created M7c plans. The linked number
  and date identify the booking as it is now. Previous plans are marked.
  Delivery details and guest attendance remain in the existing booking view.
- PostgreSQL stores the opt-in and revision under `venues.features.bookingRemindersM7c`.
  A missing setting is off. The independent service flag
  `BOOKING_REMINDER_WORKER_ENABLED` defaults off. Saving a preference cannot start
  the worker. A configured worker does not prove availability or delivery.
  H2 lacks this feature column and supports scheduling tests only. It cannot
  enable the preference or pass the transport gate.
- Changing the preference invalidates outstanding plans without replaying them.
  Only eligible confirmations and schedule changes under both gates create new
  plans. A Bot or Mini App callback after commit must match the opt-in revision
  captured during the booking change and the same booking, guest, status, time
  and schedule version. An intervening opt-in or disable/re-enable cannot
  schedule an earlier event. An already started send may complete before disable takes effect.
  At dispatch, rebuild the message from the locked booking, including the current party size.
  A party-size edit alone does not schedule another send. The settings response reads the venue
  timezone and five most recent plans while the same membership lock protects the role check.
  Existing traffic restrictions remain in force. Operational activation,
  manual smoke and long-term analytics remain open.

### Персональная видимость актуальной брони

В Guest Mini App блок над каталогом показывает ближайшую актуальную бронь
гостя, включая название заведения. На карточке заведения блок учитывает
только брони этого заведения. Остальные открываются в действующем списке.
Блок показывает время заведения, статус, число гостей и срок удержания
по действующим правилам. Новое время без ответа требует отдельного действия.

Из блока открывается конкретная бронь с её текущими действиями и перепиской.
Возврат восстанавливает каталог или выбранное заведение. Данные обновляются
при входе на экран и возвращении в приложение. Ошибка даёт повторить чтение,
успешный пустой результат скрывает блок. Запоздалый ответ не попадает в
другой экран или аккаунт.

Используются существующие авторизованные списки броней с `private, no-store`.
Публичная карточка, ссылка и предпросмотр не получают данные брони.
Открытие брони не создаёт посещение, посадку или право заказа. Политика
действий, жизненный цикл и напоминания сохранены. Ручная приёмка в Telegram
для `HT-GUEST-BOOKING-VISIBILITY-001` открыта.

### Booking reminder operational history

The Venue booking queue, under the existing `BOOKING_VIEW` permission, shows the
reminder for the current schedule and a collapsible history of prior schedules.
Timestamps use the venue display timezone. The guest's «Да, буду» response is
shown separately and never changes the venue-controlled booking status. A
successful response writes one scoped `BOOKING_ATTENDANCE_CONFIRMED` audit event
with booking, venue, schedule and confirmation time, plus the reminder ID when
the response came from a reminder. Replays leave the original response and audit
intact. After a transfer the current response is reset; the audit preserves the
previous response.

- Scheduled, queued, retrying, accepted by Telegram, canceled, skipped, preparation
  error, delivery error and unknown outcome are distinct. Accepted means a successful
  Telegram API response. It does not prove that the guest has read the message.
  The Venue API omits transport error details, message content and provider payloads.
- Cancellation and rescheduling invalidate unsent reminders. A queued envelope is
  checked again under the booking lock just before sending. If nothing was accepted,
  a new eligible schedule can receive a replacement. A confirmed or indeterminate
  send consumes the one-reminder allowance; automatic retries do not resend an
  indeterminate Telegram attempt. Known retryable Telegram responses retain the
  outbox backoff. The original delivery record remains available for diagnosis.
- Reminder actions bind to their reminder. The final cancel or transfer write validates
  that reminder again under the booking lock. Older unversioned action buttons send
  the guest to «Мои брони» for the current booking.
- The existing 10:00–22:00 venue-local window applies both to scheduling and
  the final dispatch decision, including delayed retries. A call past the exact
  22:00 boundary is skipped, even for a target adjusted to 22:00. There is no
  catch-up the next morning. A visit that has started is ineligible. The time
  Telegram accepts or displays a message is outside the dispatcher's control.
- Before any separately authorized rollout, stop older workers and confirm
  capacity for the lock connection and short independent marker write. A
  mixed worker set or rollback to a worker without these guards is unsafe
  with live pending envelopes. Keep actual delivery disabled until controlled
  acceptance and an operational monitoring owner are agreed.
  Automatic no-show and expiry semantics remain separate and unchanged.

## Booking Chat

Rules:
- `BOOKING_CHAT` is tied to exactly one global `bookings.id`; `booking_id`, not
  `(venue_id, booking_id)`, is its canonical identity.
- At most one non-null `BOOKING_THREAD` exists for a booking. The backend locks the canonical
  booking row, derives the venue and guest from it, then resolves the thread and writes the first
  or later message in one transaction.
- Every Guest/Venue Mini App and Telegram message write goes through the booking-specific
  repository writer. That writer reloads the thread, derives `booking_id`, locks the canonical
  booking, locks and reloads the canonical thread, re-checks the locked booking's Guest identity or
  Venue linkage, stored thread ownership and locked conversation status, then inserts the message and updates status/
  timestamps in the same transaction. A concurrently `CLOSED` thread is rejected before message
  facts and is never reopened. The generic message writer positively allows only `VENUE_CHAT` and
  `SUPPORT_TICKET`; `BOOKING_THREAD` and unknown/future types fail closed.
- Venue can message guest about time, comment, arrival and ordinary booking coordination.
- Guest can open/reuse the thread from the own-booking Mini App action and reply from Bot/Mini App;
  Venue Owner/Manager can reply only for the own venue. Staff and Platform do not receive ordinary
  booking-chat access.
- Booking `Открыть переписку` opens `BOOKING_CHAT` / `Чаты`, not `SUPPORT_TICKET`.
- Booking chat has its own active/resolved conversation status where implemented; resolving a chat must not confirm, cancel, seat, no-show or otherwise mutate the booking.
- Guest booking replies persist to `BOOKING_CHAT`. The full message stream never posts to
  staff-chat; a newly committed Guest message may create one fact-only alert in the canonical
  venue's existing linked staff-chat, with the authoritative booking label, safe Guest label and
  exact conversation link but without message text.
- If a booking problem becomes a dispute/complaint, the guest uses Help -> `SUPPORT_TICKET` category `Бронь`.
- Booking support outside table requires verified booking or venue context.
- Telegram retries use the persisted inbound message id for per-thread message idempotency; guest
  notification and acknowledgements use stable outbox dedupe keys.
- Every Mini App booking reply carries an opaque `clientMessageId` generated for that pending send.
  It contains no actor, booking, thread or message data and is not authority. The client keeps it
  only for an unchanged manual retry after an ambiguous network result; editing the draft, a
  successful response, or changing account/venue/thread/booking invalidates it. There is no
  automatic resend loop.
- Each active booking context exposes an explicit reconciliation state: `LOADING / UNKNOWN`,
  `READY_NO_THREAD`, `READY_WITH_THREAD` or `ERROR`. Guest/Venue dedicated booking cards and generic
  booking-thread screens do not expose the composer, send action or `Написать гостю` until an
  exact authoritative lookup succeeds for that booking. The read-only bounded batch endpoints
  `GET /api/guest/support/booking-threads?bookingIds=...` and
  `GET /api/venue/{venueId}/support/booking-threads?bookingIds=...` return one explicit
  `WITH_THREAD` or `NO_THREAD` result for every requested, server-authorized id (maximum 100 ids per
  request). Clients validate the full response and deterministically chunk larger authoritative
  booking sets; reconciliation completes only after every chunk succeeds. Absence from a capped
  thread list, an incomplete page/batch or a failed request never means `READY_NO_THREAD`. Existing
  exact/list/detail safety reads are `no-store` on both HTTP response and Mini App fetch so a stale
  pre-send result cannot survive a lost-response reload. Existing threads additionally require a
  successful message fetch. A failed lookup/message read preserves the draft, shows the screen-scoped
  `Обновить переписку` action and performs reads only; it never creates a fresh key or resends.

Current vs target:
- Booking conversation threads are implemented through `support_threads` / `support_messages`, with
  Guest Bot, Guest Mini App, Venue Telegram and Venue Mini App production writers sharing one
  persisted thread and transaction-bound message path.
- PostgreSQL V124 enforces a partial unique `booking_id` constraint; H2 V125 uses an equivalent
  nullable generated key. Safe legacy duplicates merge without deleting messages. Automatic merge
  is allowed only when the group has no read markers, or every represented user has exactly one
  marker on every duplicate thread and all of that user's `last_read_at` values are identical.
  Partial coverage or different timestamps stops the migration before domain mutation; the
  migration never selects `MIN`/`MAX` as an approximation for lost read evidence.
- The survivor is `MIN(thread.id)`. It keeps that id and receives exact group
  `MIN(created_at)`, `MAX(updated_at)` and `MAX(last_message_at)` with all-null preservation;
  statuses must already agree, while its other stored metadata stays unchanged. Message facts and
  known audit references are reparented without losing evidence. The production producer schema is
  `entity_type=support_ticket`, action `SUPPORT_TICKET_STATUS_CHANGED`, with exact top-level
  `ticketId` as its only thread reference. For each affected row, payload must be an object and its
  integer `ticketId` must equal the pre-migration `entity_id`; both are remapped to the survivor.
  Action/entity, actor, target, timestamp and every other payload value remain unchanged. Valid JSON
  keys are decoded, NFKC-normalized, lowercased with locale-independent semantics and compared after
  `_`, `-`, `.`, spaces are removed. Any additional recursive key containing
  `thread`/`ticket`/`conversation` plus `id(s)`/`ref(s)` fails before mutation; no unknown key is
  silently remapped. `conversationStatus` remains unrelated negative evidence. Missing, non-integer,
  mismatched or aliased thread references and unknown affected audit shapes stop before domain mutation,
  identical read rows collapse to one exact marker, duplicate rows are deleted only after remaps,
  and the unique invariant is installed last. Null/missing booking, canonical venue/guest mismatch,
  conflicting statuses or an unknown/unhandled reference family also stop before domain mutation
  under `STOP_FOR_BOOKING_THREAD_DEDUPLICATION_DECISION`.
- PostgreSQL V124 and the read-only preflight derive top-level `ticketId` from decoded JSON object
  entries. H2 V125 calls deterministic aliases backed by the duplicate-aware
  `BookingAuditReferencePolicy` semantic parser for cardinality, exact integer extraction and
  top-level remap. The H2 decision therefore does not depend on serialized key order, whitespace,
  minification or safe extra fields, and does not use a regex to extract or replace `ticketId`.
  Plain plus Unicode-escaped duplicate keys still fail before domain mutation.
- PostgreSQL V124 takes bounded `EXCLUSIVE` locks before its first guard, in the exact order
  `bookings`, `support_threads`, `support_messages`, `support_thread_reads`, `audit_log`. This blocks
  the confirmed booking/thread/message/read/audit reference writers while preserving ordinary
  reads. The other 15 non-audit durable JSON/payload/snapshot pairs are negative-evidence scans,
  not declared references or extra lock targets. Traffic drain and stopping old writers therefore
  remain mandatory for rollout; the locks are not permission to run mixed binaries.
- Booking read-marker transactions acquire parents first:
  `bookings -> support_threads -> support_thread_reads`. Non-booking callers that already own or
  inserted the thread use `support_threads -> support_thread_reads`; no path locks a read marker and
  then reaches back to the thread or booking. Authorization results and Guest/Venue/Platform role
  boundaries are unchanged by this ordering.
- `support_thread_reads.last_read_message_id` is the sole current unread authority. After the
  canonical parent locks, an accepted exact open snapshots `MAX(support_messages.id)`, advances the
  actor/thread cursor monotonically and returns the marker plus detail/messages in the same
  transaction. A detail failure rolls the marker back. Production unread SQL uses the null-safe
  `author_user_id IS DISTINCT FROM actor_user_id` contract. Unread is a foreign-authored message with a
  NULL cursor or `message.id > last_read_message_id`; equal timestamps do not collapse message
  order and own messages never count. Every user-visible message whose `author_user_id` is NULL is
  a system message and is foreign to every actor. It participates in per-thread/card unread and,
  for `BOOKING_THREAD` or `VENUE_CHAT`, the aggregate Venue conversation badge; the normal exact
  open clears it without expanding thread or RBAC authority. `last_read_at` remains wall-clock
  metadata only.
- PostgreSQL V126/H2 V127 add nullable `BIGINT last_read_message_id` and the exact
  `support_messages(thread_id, id)` index. Existing marker rows deliberately retain NULL cursors;
  there is no default, backfill, foreign key or destructive rewrite.
- Mini App idempotency is persisted as
  `(thread_id, source, author_user_id, client_message_id)`. Replaying the same key with the exact
  normalized stored text returns the original message without touching thread state or outbox;
  reusing it for different text fails with
  `BOOKING_MESSAGE_IDEMPOTENCY_PAYLOAD_MISMATCH` and zero writes. A new key creates a new message.
  Replay resolution occurs after canonical authorization/locks but before mutable closed-status
  rejection, so a response lost just before a later close is still recoverable; a new key on a
  closed thread remains denied. Telegram keeps its separate `telegram_message_id` contract.
- For a new Mini App booking message, authoritative booking/thread participant checks after the
  existing surface authentication/RBAC prerequisite, replay lookup,
  message insert, thread update and server-derived Telegram outbox insert use one JDBC connection
  and one commit. Venue replies notify the canonical guest; Guest replies retain the existing safe
  private acknowledgement and, only for the canonical venue with enabled linked staff-chat, enqueue
  one bounded fact-only staff alert. The message text is not copied into that payload. An outbox
  failure rolls everything back; replay after a lost committed HTTP response returns the original
  message and outbox rows without duplicates. Missing/disabled staff-chat safely omits the venue
  alert and records no venue-alert success; the separate private Guest acknowledgement is unchanged.
- The existing suspend `TelegramOutboxRepository.enqueue` remains the legacy key-only contract:
  a repeated `dedupeKey` is an idempotent no-op even if a caller regenerated mutable envelope bytes.
  The connection-aware booking-only method is separate and strict: equal
  `chat_id + method + canonical payload_json` replays, while any mismatch aborts the booking message
  transaction. Reminder, billing and ordinary Telegram callers do not inherit strict collisions.
- The implementation and regression matrix includes H2/PostgreSQL migration,
  repository race/idempotency/rollback, parent-first read cursor, RBAC route, Telegram and browser
  coverage. The current cursor gate requires repository `21`, real PostgreSQL read-race `6` and
  H2/PostgreSQL cursor-migration wrappers `4/4`; label parity requires Kotlin `2` plus the shared
  JSON fixture's dedicated TypeScript/Playwright cases; notification coverage requires real
  PostgreSQL booking idempotency `19`, notifier unit `8` and legacy outbox `13`. Guest surface
  guards require exact route XML floors `BookingConversationRoutesTest=10` and
  `SupportTicketRoutesTest=15` plus the structured Playwright floor `216`. Historical V124/V125
  semantic/recursive and message-metadata gates remain mandatory regression evidence. Independent
  review is still required; green Actions, cursor migration rollout and staging/two-account
  real-client smoke remain later release gates.
- The seven findings in the preceding integrity fix have local fixes and coverage, but each remains
  `LOCAL_FIX_REVIEW_REQUIRED` and the epic
  remains `REVIEW REQUIRED BEFORE COMMIT`. `BOOKING-DEDUP-AUDIT-REF-001` is not treated as a final
  complete-reference verdict; recursive coverage is the separate
  `BOOKING-AUDIT-UNKNOWN-REFERENCE-KEY-001` fix awaiting review.
- The five cursor/parity/notifier/documentation findings in the current UX/discoverability closure
  likewise remain `LOCAL_FIX_REVIEW_REQUIRED`; local validation does not mark the epic or release
  done.
- Guest exact detail/open is additionally type-clamped by a fixed server-owned surface:
  `CONVERSATIONS` is exactly `BOOKING_THREAD` + `VENUE_CHAT`, and `SUPPORT` is exactly
  `SUPPORT_TICKET`. Ordinary Guest and confirmed Platform Guest-context adapters pass that bounded
  contract into one repository-owned transaction. After fact-free preauthorization, it takes the
  canonical booking lock when applicable and `support_threads FOR UPDATE`, rechecks Guest ownership
  and the locked type, then and only then snapshots `MAX(message.id)`, advances the cursor and reads
  the detail. Wrong-surface opens disclose no message facts and write no marker, audit or outbox.
- `BOOKING-SAVEPOINT-COLLISION-001` stays `OPEN`: unique-conflict recovery is defensive-only behind
  the canonical booking-row lock and must not be removed without a separate concurrency review.

### PostgreSQL V126 behavioral and rollout invariants

This section defines booking/read-cursor behavior and smoke assertions only. The single current
ordered release, backup, drain, maintenance, migration, disable and recovery contract is
`docs/V126_STAGING_CUTOVER_CONTRACT.md`; do not reconstruct an execution order from this product
document or from historical task evidence. Nothing here records a staging migration, deploy or
smoke.

PostgreSQL V126 is additive. It adds nullable `BIGINT support_thread_reads.last_read_message_id`
with no default, no backfill and no destructive rewrite;
`last_read_at` and primary key `(thread_id, user_id)` remain intact. The old binary is
schema-compatible but updates only `last_read_at`. The new binary treats a NULL cursor as every
foreign-authored message unread, including a user-visible system message with
`author_user_id = NULL`. No message or marker data is lost, but badges can repeat or be inaccurate
during mixed-version operation. H2 V127 is the additive dialect-parity/test migration: it adds the
same nullable `BIGINT last_read_message_id` with no default, no backfill and no destructive rewrite,
preserves `last_read_at` and primary key `(thread_id, user_id)`, and applies only to H2/local/test.
Staging PostgreSQL applies PostgreSQL V126, never H2 V127.

V126 never permits a mixed V125/V126 canary. Before the new backend starts, every old backend and
application writer must be drained, PostgreSQL must remain ready, unidentified/idle-in-transaction
sessions, prepared transactions and replication slots must all be zero, the quiesced backup must
pass its own isolated rehearsal, and the final exact preflight must pass. Exactly one reviewed V126
backend then applies the migration under the identity-gated maintenance overlay. Release SHA,
two-build image identity, exact commands and ordering are authoritative only in the canonical
cutover contract.

After V126 applies, no V125 backend may start over that database. Partial restore, Flyway repair,
migration-history or cursor edits, and manual schema/domain-data repair are prohibited. Keep public
traffic drained and use a reviewed forward fix. A full consistent V125 restore is a separately
authorized recovered-DR outcome using a verified complete backup and zero-writer/session/prepared/
slot gates; it is not a successful V126 deployment. Runtime rollback never reverses committed
messages, memberships, invites or other product facts.

With exactly one new backend and old image running count zero, the bounded staging smoke must prove:

- a user-visible NULL-author system message in a real `VENUE_CHAT` produces an unread badge;
- exact open clears the badge, and a new system message after open becomes unread again;
- wrong-surface deep links leave raw read markers unchanged;
- the correct surface clears only the exact marker;
- Guest, Venue and account/venue isolation hold;
- a real staff-chat Telegram notification reaches the canonical linked chat;
- Support and Conversations remain separate and do not mix.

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

The historical preintegration record classified `BOOKING-UNREAD-NULL-AUTHOR-001`,
`BOOKING-UNREAD-GUEST-TYPE-GUARD-001` and `BOOKING-UNREAD-MIXED-VERSION-ROLLOUT-001` as
`LOCAL_FIX_REVIEW_REQUIRED` and the epic as **BOOKING CONVERSATION UX / DISTINCT LABELS, INBOX AND
UNREAD DISCOVERABILITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE
COMMIT**. Preserve that task result as history; it is not the current V126 release gate. Current
execution readiness is classified only by the G0-G9 matrix in the canonical cutover contract.

## Staff-Chat Notification Policy

Staff-chat policy is canonical in `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md`. Staff-chat may receive operational booking notifications according to venue policy:
- new booking request;
- confirmed/changed/canceled;
- arrival soon / overdue when future policy enables it;
- reminder attendance updates where current implementation does so safely.
- a fact-only new-Guest-message radar alert for `BOOKING_THREAD`, never the raw message stream.

State-aware booking notification buttons:
- `PENDING`: confirm, cancel, message; no arrival buttons.
- `CONFIRMED`: seated, no-show, cancel, message.
- `CHANGED`: cancel, message; no confirm and no arrival buttons.
- Terminal statuses: no dangerous action buttons.

Staff-chat must not:
- become the booking source of truth;
- receive full booking chat messages;
- receive support-ticket messages about booking problems;
- expose raw PII, raw callback payloads or unverified ids.

Actions from staff-chat callbacks must re-load booking state, verify server-side role and venue scope and must use opaque callback ids/tokens. Arrival callbacks are valid only while the booking is still `CONFIRMED`; stale state answers should direct the operator back to Venue Mode instead of mutating the booking.

## Visit, History And Growth Dependencies

- `CONFIRMED -> SEATED` creates exactly one `BOOKING_SEATED` visit where visit foundation is implemented.
- `CONFIRMED -> NO_SHOW` must not create a visit.
- Denied `PENDING` / `CHANGED` / terminal arrival transitions must not create visits.
- Confirmed but not seated should not count as a completed visit.
- Feedback after visit depends on `SEATED` or a closed order/table-session signal.
- Preorder for regular guests depends on reliable booking lifecycle and `visit_count`.
- Repeat/history/loyalty must not treat canceled, expired or no-show bookings as successful visits.

## Analytics And Events

Canonical analytics rules: `docs/ANALYTICS_EVENTS.md`.

Target events:
- `booking_created`;
- `booking_confirmed`;
- `booking_time_proposed`;
- `booking_guest_accepted_time`;
- `booking_guest_rejected_time`;
- `booking_canceled_by_guest`;
- `booking_canceled_by_venue`;
- `booking_expired`;
- `booking_no_show`;
- `booking_seated`;
- `booking_reminder_scheduled`;
- `booking_reminder_sent`;
- `booking_reminder_action_clicked`;
- `booking_chat_message_created`.

KPI formulas:
- booking submit rate;
- booking confirm rate;
- booking cancel rate;
- no-show rate;
- seated rate;
- time to confirm;
- reminder confirmation rate;
- booking-to-visit conversion.

Privacy:
- Analytics payloads must not include raw message text, raw Telegram initData, payment secrets, phone/email or unrelated PII.
- Booking chat text belongs in domain message tables with RBAC, not analytics events.

## RBAC And Security

- Guest sees only own bookings and own booking chats.
- Venue Owner/Manager sees only bookings for their own venue.
- Staff booking access is operational and limited by RBAC; current docs allow view plus confirmed-only seated/no-show.
- Platform Owner does not manage ordinary bookings by default.
- Venue users cannot access another venue's bookings.
- Venue booking mutation routes check current membership, including for a previously issued JWT.
  The direct HTTP regression covers `change`, `cancel`, `seat` and `no-show`: a Manager can
  execute the permitted actions before membership is removed. The same JWT then gets `403 FORBIDDEN`
  for each action in that venue. Denial leaves the booking row unchanged and adds no audit, outbox
  or visit records. The token still works in a venue where the Manager retains membership.
- `booking_id` in callbacks must be an opaque/short pointer; callback handling must resolve and authorize server-side.
- No raw PII in analytics or staff-chat notifications.
- Reasons/comments visibility must be controlled by audience.
- Cancellation/no-show/seated actions should be audited where implemented/target.

## Current Implementation Vs Target

| Block | Current implementation from docs/code scan | Target product model | Gap / future note |
| --- | --- | --- | --- |
| Guest booking create/list/update/cancel | Guest booking MVP exists; Bot `/my` and Guest Mini App `Мои брони` parity is documented. | Guest owns create/list/cancel/proposed-time response for own bookings. | Real two-account Telegram isolation smoke remains explicitly unverified. |
| Venue booking status actions | Venue Mini App queue/lifecycle is smoke-closed; Owner/Manager confirm/change/cancel/message/settings, Staff confirmed-only arrival/no-show split exists. | Full venue queue with filters, reasons, audit and timezone-safe actions. | Keep route/RBAC, confirmed-only arrival guard and cross-venue regression; audit completeness needs verification. |
| Mini App guest booking screen | `Мои брони` active/upcoming list with public label/time/deadline is documented; Guest History Foundation is staging-smoked for booking-only `SEATED` visits and non-seated booking filtering. | Account booking list/history with safe status labels and actions. | Broader booking-history polish, feedback and retention loops remain future. |
| Venue Mini App booking queue | Implemented/smoked for M3/M7a/M7b/M7c slices. | Source-of-truth operational queue under Venue Mode. | Overdue automation, broader reminder UI and preorder remain partial/future. |
| Telegram `/my` booking list | Implemented and compared visually with Guest Mini App for public label/time/deadline. | Same identity/status/deadline semantics across Bot and Mini App. | Keep runtime regression. |
| Booking chat | Implemented as one persisted thread per global `booking_id`; `Открыть переписку` opens the exact active or resolved thread. | DB uniqueness, booking-row serialization, atomic messages, retry dedupe and Guest/Venue/Platform isolation are locally proved. | Green Actions, migration preflight and bounded staging/two-account Telegram smoke remain release gates; Bot full inbox remains future. |
| Booking lifecycle statuses | Runtime statuses include `PENDING`, `CONFIRMED`, `CHANGED`, `CANCELED`, `EXPIRED`, `NO_SHOW`, `SEATED`. | Product copy distinguishes proposed time and cancellation actor. | Split `canceled_by_guest` / `canceled_by_venue` only when runtime supports it. |
| Hold minutes / arrival deadline | `venue_booking_settings.hold_minutes` and `arrival_deadline_at` are documented as implemented/smoked. | Venue setting with deadline snapshot and venue-local display. | Automatic policy edge cases need verification. |
| Reminders worker | M7c is code/test-backed and one controlled staging smoke passed; runtime disabled by default. | Rollout-gated transactional reminders with dedupe, quiet hours and safe actions. | Local owner control and manager visibility require explicit rollout and smoke. |
| No-show / seated | Runtime statuses, confirmed-only arrival guard and `BOOKING_SEATED` visit creation are documented; staging smoke confirmed non-seated booking statuses are hidden from Guest History. | Seated can feed visit; no-show must not. | Feedback, preorder and `visit_count` remain partial/future. |
| Analytics events | Analytics spec says booking events need verification. | Emit full booking lifecycle/reminder/chat facts. | Event emission/payload safety is partial/future unless tests prove it. |
| Staff-chat booking notifications | State-aware lifecycle notifications exist; the bounded new-Guest-message alert is locally implemented without raw chat text. | Staff-chat is radar only; no booking-chat stream, venue-chat or support-ticket spam. | Independent review, green Actions and a per-venue real Telegram group smoke remain required. |
| Support routing for booking problems | `SUPPORT_TICKET` category `Бронь` requires verified booking/venue context. | Booking problems escalate through support, not booking chat lifecycle. | Keep context verification and staff-chat denial in support regression. |

## Roadmap Status

- Booking lifecycle spec: `UPDATED`.
- Booking implementation: `PARTIAL / CLOSED by bounded MVP slices`; queue, hold settings, guest list parity and booking chat are smoke-closed in current docs, while complete automation and integrations remain partial.
- Booking Mini App management: `CLOSED for current MVP`, with future filters/history/polish.
- Hold minutes / arrival deadline: `CLOSED for current MVP`, with automatic policy edge cases needing verification.
- Reminders: `PARTIAL / rollout-gated`; implemented/test-backed and one controlled staging smoke passed, but disabled by default.
- No-show/seated: `CLOSED for confirmed-only operational guard`; booking `SEATED` -> Guest History integration is staging-smoked; feedback, preorder and `visit_count` remain future.
- Booking chat: `MVP / CLOSED for current smoke paths`.
- Visit/history dependencies: Guest History Foundation is staging-smoked; keep booking `SEATED` conversion, non-seated filtering, order/session/tab close signals and privacy/dedup in regression.

## Smoke Checklist

1. Guest creates booking from venue detail.
2. Guest sees booking in `Мои брони` / profile/history where implemented.
3. Venue Owner/Manager sees booking in Venue Mode queue.
4. Venue confirms booking.
5. Guest sees confirmed status.
6. Venue proposes another time.
7. Guest accepts proposed time where implemented.
8. Guest cancels booking.
9. Venue cancels booking with reason.
10. Confirmed booking remains active until `arrival_deadline`.
11. Pending booking cards and staff-chat messages do not show `Гость пришёл` / `Не пришёл`.
12. Changed/proposed-time booking cards and staff-chat messages do not show arrival buttons.
13. Venue marks confirmed guest seated.
14. Venue marks confirmed booking no-show after deadline/manual policy.
15. No-show does not create a visit.
16. Seated booking creates or links exactly one `BOOKING_SEATED` visit where visit foundation exists.
17. Booking `Открыть переписку` opens `BOOKING_CHAT` / `Чаты`, not Support.
18. Booking support issue requires verified booking or venue context.
19. A new Guest booking message creates at most one fact-only canonical-venue staff-chat alert with
    exact-thread navigation when linked; raw booking-chat text, support tickets and venue chats do
    not post to staff-chat.
20. Venue users cannot access another venue booking.
21. Staff access matches final RBAC policy: view + confirmed-only seated/no-show unless changed intentionally.
22. Booking analytics/audit events exist where implemented, and payloads contain no raw message text/initData/secrets.
23. A user-visible NULL-author `VENUE_CHAT` system message appears unread in the exact card and
    aggregate Venue conversation badge, then clears only for the actor/thread opened; another actor
    and unrelated thread marker remain unchanged.
24. Ordinary Guest and confirmed Platform Guest-context crafted wrong-surface opens disclose no
    messages and preserve exact raw `thread_id`, `user_id`, `last_read_message_id`, `last_read_at`;
    correct `CONVERSATIONS` / `SUPPORT` opens update only their exact marker.
25. After an authorized V126 staging cutover, verify exactly one backend with the new image, no old
    image, account/venue isolation and the complete NULL-author/wrong-surface smoke from the rollout
    boundary above.
