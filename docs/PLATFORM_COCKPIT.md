# Platform Cockpit Model

## Venue management in the Platform Mini App

The venue list keeps the name search and separate publication and subscription
filters. Returning from a venue restores the list position and focus. The venue
overview shows publication, guest availability and subscription as separate facts.
The **Подписка и счета** entry shows the current payable invoice when available.

Four sections keep the existing operations in context: basic details, owners and
access, subscription and invoices, and publication and the guest link. Invoices
are at the top of the finance section, with the current payable invoice expanded.
Section changes keep form inputs while the same venue is open. Leaving the finance
section invalidates an outstanding correction preview before it can ask for
confirmation. Browser and Telegram Back return through the venue overview.

The server continues to enforce the existing access, publication and billing
rules. Destructive confirmations and the V151 invoice correction contract remain
in force.

## Подключения в кабинете платформы

Первый локальный срез `PLATFORM-GTM-PIPELINE-001` доступен только Platform Owner
через «Подключения» на экране заведений (`#/pipeline`). После перехода из списка
к заявке, действующему владельцу, заведению, публикации, назначению владельца
или счетам возврат восстанавливает фильтр, поиск, страницу, фокус и позицию.
После возврата список заново читается с сервера. Состояние хранится в памяти
текущего кабинета. Изменения по-прежнему выполняются только в исходных разделах.

При истечении сессии «Подключения» скрывают данные до повторной проверки
того же аккаунта через `/api/platform/me`. После подтверждения прав кабинет
загружает выбранную страницу с прежними фильтрами. При смене аккаунта или
отказе в доступе прежние записи остаются скрытыми. Запоздалый ответ 401
при проверке доступа не сбрасывает сессию другого аккаунта или обновлённый токен.

`GET /api/platform/pipeline` читает согласованный снимок без создания подписки.
Параметры `section=applications|venues`, `filter`, `q` и `beforeId` задают выборку.
Поиск учитывает название, город и точный номер заявки или заведения. Счётчики
учитывают поиск по всем записям раздела. Фильтр ограничивает строки до выдачи
20 записей по убыванию ID. Для следующей страницы используется возвращённый
`beforeId`. Счётчики по разным признакам могут пересекаться.

- Заявки показывают сохранённое решение и связь по `linked_venue_id`.
  «Связаны» требует существующего неудалённого заведения. «Одобрены без
  заведения» требует `APPROVED` и отсутствия ссылки. Назначение определяется
  по текущим членствам `OWNER`, независимо от личности заявителя.
- В раздел заведений входят и созданные напрямую заведения. Удалённые
  исключены. Полнота названия, адреса, описания, часов и меню оценивается
  по критериям публикации. Сама публикация, доступ гостям и подписка
  показаны отдельно. `PAST_DUE` сам по себе гостевой доступ не закрывает.
- «Пробный» учитывает действующий `TRIAL` с известным неистёкшим сроком.
  Дата в карточке учитывает настройки биллинга. Отсутствие подписки
  показывается как неподтверждённое состояние.
- «С оплатой» считает заведения хотя бы с одним подтверждённым счётом
  за всю доступную историю. Для `PAID` нужны время оплаты и единственное
  успешное событие `manual:<id>` с совпадением счёта, провайдера, суммы
  и валюты. Повторы, возвраты и противоречия требуют сверки, даже если
  отдельное ручное подтверждение учтено в [аналитике](ANALYTICS_EVENTS.md).
  Банковское зачисление этим не подтверждается.
- «Внимание» охватывает просроченные и спорные счета, отсутствие владельца
  или данных подписки, истёкший либо неизвестный срок `TRIAL`, статусы подписки
  вне `ACTIVE` и `TRIAL`, приостановку публикации `SUSPENDED`.

Для конверсии от лида до оплаты ещё требуется согласовать источники
и партнёров, события квалификации, демонстрации и активации, их время,
ответственных и видимость заметок. Для хранения новых фактов понадобится
отдельная миграция. Этот срез не вводит стадии продаж и не выводит историю
переходов из текущих состояний.

## Platform Analytics read models — stage 2

`GET /api/platform/analytics/v1` is **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS**, Platform Owner only.
It provides SQL aggregates for lifecycle, availability, WAAV, subscriptions/paid-through/courtesy,
invoice states/currencies/reconciliation warnings, onboarding, staff-chat bindings and support.
Selected UTC dates apply only to period metrics; state metrics are labeled snapshots at one asOf.
No write-capable subscription getter or capped HTTP list supplies these totals. Missing history
is partial/unavailable, never invented zero. Paid invoice/manual confirmation is not bank
settlement; courtesy is not payment. Support uses only SUPPORT_TICKET and human reply timestamps.
No automatic access to a venue's accounting. No chat IDs, message content or provider secrets.
Exact contract/formulas: `ANALYTICS_EVENTS.md`.

## Platform Analytics UI — stage 4

`HT-ANALYTICS-PLATFORM-DASHBOARD-IMPLEMENT-01` / `ANALYTICS-PLATFORM-DASHBOARD-001`:
**LOCAL IMPLEMENTED / REVIEW PENDING**. Stages 1–3 have owner-confirmed independent review PASS;
the complete block is **LOCAL / FINAL INTEGRATION REVIEW PENDING**, unpublished.

Existing «Аналитика» navigation opens «Аналитика платформы». Four overview cards highlight total
venues, active venues over 168 hours, overdue invoices and active support tickets. Five expandable
sections keep detailed metrics/distributions readable on a phone. Today/7d/30d/custom periods are UTC;
custom end is inclusive in the form and exclusive in GET. Only the API section filter is supported.
Server asOf, period and separate rolling activity bounds are visible; snapshots never masquerade as series.

Lifecycle and actual guest availability are separate. Missing subscriptions/legacy transitions are
explicit. Paid-through, server-selected effective paid-through and courtesy are distinct, without
frontend extension logic. Invoice amounts use exact ISO/BigInt formatting by currency; paid status,
manual confirmation and reconciliation warnings are not bank settlement. Overdue invoices overlap open.
Onboarding counts applications and confirmed links, not paying customers; staff-chat links do not prove
delivery. Support uses only tickets, human TTFR, unknown replies and oldest active age. Availability
reason distribution, support status distribution and resolution metrics are unavailable in v1 and are
not reconstructed from lists or updated_at. No fake growth charts, MRR, profit, refunds or AI reports.

Platform sample captions are explicit presentation metadata in the existing card definitions:
WAAV uses the confirmed venue count, oldest active ticket age uses the active queue size, and TTFR
uses the measurable human-reply count. Their real zero samples remain visible. Default `samples=0`
for guest availability and both paid-through COUNTs is not a defined sample size: show the observed
count, unknown cases and coverage warning without a sample caption. Other ordinary counts show their
count without duplicating it as sample metadata. This does not derive samples from value or alter v1.
`HT-ANALYTICS-PLATFORM-SAMPLES-FIX-01` remains local / review pending; no overall acceptance is implied.

`Как считается` works by tap and keyboard. Partial observed samples and unknown counts are labelled;
null is never zero. Slow loading/timeout/retry, invalid periods and incompatible responses have safe
Russian copy. Sequence guards, abort, context checks before paint and lifecycle cleanup clear previous
values on period/context change, logout, backgrounding or 401/403. Return/reload reads fresh values.
Links open existing venue list/billing, applications or Support Center without pretending to retain
analytics filters. No new management actions, raw identifiers, message content or provider details.
See `TESTING_QA_SMOKE_STRATEGY.md` for real Ktor/H2 → HTTP → adapter → screen evidence and limitations.


Дата актуализации: 2026-10-14.

Статус: **current product reference** for Platform Mode. Platform guest QR and the bounded
Platform/Venue onboarding and ownership cockpit are **DONE / MVP / STAGING-SMOKE-PASSED** for their
recorded release scopes. This does not make the whole product production-ready or close broader
Platform/Guest parity. Use this document together with `docs/UPDATED_PRODUCT_AI_ROADMAP.md`,
`docs/COMMUNICATION_MODEL.md`, `docs/SECURITY_RBAC_MATRIX.md` and `docs/ANALYTICS_EVENTS.md` before
opening new Platform, billing, support or analytics tasks.

## Scope

Platform Mode is the operator cockpit for the whole marketplace. It is separate from Venue Mode: Platform Owner can manage platform-owned objects and commercial state, but does not automatically bypass venue-specific RBAC for ordinary venue operations.

Ordinary venue operations such as orders, staff calls, booking queues, menu/stop-list, tables/QR, staff-chat and venue stats are defined in `docs/VENUE_OPERATIONS.md`; booking lifecycle details are defined in `docs/BOOKING_LIFECYCLE.md`; Telegram fallback/staff-chat behavior is defined in `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md`; QA/staging policy is defined in `docs/TESTING_QA_SMOKE_STRATEGY.md`; deployment/runbook operations are defined in `docs/DEPLOYMENT_RUNBOOK.md`; Platform Mode should not become the normal venue operations workspace.

| Area | Current implementation status | Product rule |
| --- | --- | --- |
| Venues | Platform Mini App can list/open venue details and run implemented lifecycle actions. | Platform cockpit is the source of truth for marketplace-level venue state. |
| Onboarding requests | Telegram and Venue Mini App submit through one shared contract; Platform Mini App has actionable `Заявки`, `Кальянные`, `Владельцы`, including retry-safe create/link. The bounded release is staging-smoke-passed. | Telegram and both Mini Apps use one backend application/orchestration contract; no second onboarding engine. |
| Owner / access | Owner invite, accepted Telegram deep links, active OWNER membership list and last-owner-safe OWNER revoke are smoke-passed. | Runtime venue ownership is `venue_members(role=OWNER)`, not legacy owner linkage alone. |
| Billing / subscriptions / invoices | Manual/fake billing cockpit, subscription overview, invoice ensure, manual mark-paid, next-period invoice and courtesy days are staging-smoked. | GET overviews are read-only; money/state mutations require explicit POST actions and audit. |
| Support Center | Support Tickets MVP is smoke-passed for `SUPPORT_TICKET`, including platform-only and venue-transferred tickets. | Platform sees support tickets, not ordinary `VENUE_CHAT`. |
| Controlled Guest QR test | Exact Platform Owner can explicitly confirm one guarded Telegram table QR; activation and every later table-bound mutation use transaction-bound final authorization, and visit exit does not depend on current Guest availability. | Five-minute opaque process-local pending in single-instance long-polling Phase 1, shared exit/mutation chat-context lock, public Guest guards and fail-closed audit-before-apply grant no Venue authority or persistent impersonation. A callback missing on another instance fails closed. |
| Analytics / audit | Audit rows exist for critical operations; the bounded Platform analytics v1 dashboard is locally implemented, review pending. | `docs/ANALYTICS_EVENTS.md` is the source for event names/KPIs; Platform cockpit should show reliable operational metrics only after event semantics are stable. |
| Growth / placements | Guest growth/retention is specified in `docs/GROWTH_RETENTION.md`; paid placement and promotion boosting are future. | No paid placement in the MVP; if implemented later, promoted content must be labeled and backed by billing, moderation and analytics. |
| Risk / health | Billing state, venue availability and support queue status are partially visible. | Future cockpit should highlight blocked venues, overdue invoices, support queues and integration health without exposing secrets. |

Menu `FEATURED` / `TOP_LIST` is venue-managed menu presentation, not Platform paid placement. Menu governance is defined in `docs/MENU_OPTIONS_STOPLIST.md`; paid placement remains a separate future Platform/Growth capability.

## Venue Lifecycle

Current implementation uses the `VenueStatus` enum:

| Current status | Meaning in current code | Notes |
| --- | --- | --- |
| `DRAFT` | Created/unpublished venue. | Legacy `draft` and `onboarding` rows were normalized to `DRAFT`. |
| `PUBLISHED` | Guest-visible venue when subscription also allows access. | Publishing requires at least one owner-like user. |
| `HIDDEN` | Hidden from public guest flows. | Current `hide` action applies from `PUBLISHED`. |
| `PAUSED` | Owner/platform pause state in current implementation. | Legacy `paused_by_owner` maps to `PAUSED`; ownership semantics are not split in DB. |
| `SUSPENDED` | Suspended venue publication. | New Platform suspension transitions have a recorded manual source. Historical records can have unknown origin. The subscription is a separate axis. |
| `ARCHIVED` | Archived venue, not part of normal active operation. | Current publish action can restore from `ARCHIVED`; smoke docs must keep copy explicit. |
| `DELETED` | Soft-deleted venue with `deleted_at`. | Normal lists should not include deleted venues. Hard delete is not the normal flow. |

Target product model:

| Target state | Current mapping | Follow-up |
| --- | --- | --- |
| `draft` | `DRAFT` | Already represented. |
| `onboarding` | currently folded into `DRAFT` | Add only if onboarding needs a separate cockpit lane. |
| `published` | `PUBLISHED` | Already represented. |
| `hidden` | `HIDDEN` | Already represented. |
| `paused_by_owner` | currently `PAUSED` | Split from platform pause only if product needs owner-controlled pause semantics. |
| `suspended_by_platform` | currently `SUSPENDED` | Needed before broad auto-reactivation or billing-created suspension recovery. |
| `archived` | `ARCHIVED` | Already represented. |
| `deletion_requested` | currently no separate state; old rows mapped to `DELETED` | Add only if a legal/data retention review flow is required. |
| `deleted` | `DELETED` | Already represented as soft delete. |

Implementation note: until a migration explicitly splits `PAUSED` / `SUSPENDED`, docs and UI copy must describe the current enum honestly and avoid promising separate owner-vs-platform suspension recovery.

## Billing / Subscriptions / Invoices

Implemented or partial:

- Venue subscription statuses: `trial`, `active`, `past_due`, `canceled`, `suspended`, `suspended_by_platform`.
- Guest availability blocks `canceled`, `suspended`, `suspended_by_platform` and unknown subscription state; `past_due` is documented as non-blocking for guest ordering/booking.
- Platform can manage subscription settings, per-venue price and future price schedule where implemented.
- Each Platform or Venue Owner billing GET reads the subscription, coverage dates, payable invoice,
  outstanding page and invoice history from one read-only database snapshot. A payment committed
  after that snapshot appears on a later GET. Each cursor request takes its own snapshot.
- Invoice/checkout creation uses explicit POST ensure actions.
- Manual/fake invoices avoid exposing provider-internal fake URLs to users.
- Platform Owner can manually mark an invoice paid; audit action includes `BILLING_MARK_PAID`.
- Platform Owner can create/reuse next-period invoices from effective paid-through + 1 day.
- Courtesy/free days are stored in `billing_adjustments` with kind `COURTESY_DAYS`, require a reason, write `BILLING_COURTESY_DAYS_ADDED`, and do not mutate paid invoice history.
- Checkout ensure audit uses `BILLING_CHECKOUT_ENSURE`.

### Correcting an unpaid subscription invoice

Platform Owner can open **Исправить счёт** from the Platform Mini App invoice list in manual
billing. The server previews the original period and amount, the replacement at the tariff
effective for its start, and any requested free days. For a future invoice that overlaps the
requested courtesy period, the existing paid-through rules determine the shifted period.
The operator confirms that calculation with a reason. A zero-price period produces no invoice.

The confirmation moves an eligible unpaid invoice to `VOID`, preserves its original dates
and amount, and commits the replacement, any courtesy adjustment, the operation receipt and
`BILLING_INVOICE_CORRECTED` in one transaction. Only the existing courtesy rule for `PAST_DUE`
applies when days are granted. Paid invoices, any invoice with a payment record and invoices
with external checkout are ineligible. An overlapping second invoice or a changed preview
requires a fresh decision. The same operation key and payload return the stored outcome after
response loss. The Platform UI can recover the key even when the original invoice drops out of
the current history page.

PostgreSQL V151 and H2 V152 retain old invoice rows and reserve one active slot per exact venue
and period. The previous PostgreSQL writer depends on the former unique constraint. A production
transition requires the strict release procedure, writer drain and a qualified restore point.
A binary-only rollback to the V150 writer on V151 is incompatible.

Future or partial:

- Real acquiring provider rollout is not closed by the manual/fake billing MVP.
- `GenericHmacBillingProvider` exists as an integration base, but production provider secrets, webhook verification, idempotency and smoke are provider-specific work.
- Telegram Stars is future unless a dedicated Stars flow is implemented and smoked.
- Automatic recurring card payments are future.
- A standalone void policy for a billable period, including how ordinary issuance should recover
  afterward, requires separate agreement.
- Automatic reactivation requires a separate policy. Recording the source does not change any recovery authority.
- Venue-facing payment UX is partial: Venue Owner can see subscription/payment state, but real self-serve provider payment depends on the provider rollout.
- Payment/support issues should be raised as `SUPPORT_TICKET` and handled in Platform Support Center when platform-scoped.

### Publication, guest availability and billing

Bot and Mini App show publication and Guest availability as separate facts. The existing
lifecycle, subscription and maintenance policies determine guest availability. `PAST_DUE`
alone leaves a published venue available. A published venue without a subscription row
shows unconfirmed availability in management surfaces. These reads do not start a trial.

- Platform Owner sees the reason, subscription state, coverage dates, the next payment date
  and current invoice. Publication, resume, payment and support actions stay in their existing
  sections and follow their existing rules.
- Venue Owner sees the restriction reason, subscription coverage, current invoice state and
  the supported next step in «Подписка». Existing support handles manual payment and questions
  about restoring access.
- Manager and Staff see publication, guest availability and operational guidance. Financial
  state and subscription-specific reasons are restricted to owners. Guest QR and action errors
  expose availability without exposing subscription state or the billing reason.
- PostgreSQL V152 / H2 V153 independently store `MANUAL_PLATFORM` on a new
  publication suspension and `BILLING_RULES` when the billing worker suspends a
  past-due subscription after the existing grace period. Existing rows retain
  unknown origin. A same-status retry does not classify them. Maintenance,
  publication and subscription reasons can appear together.
- Payment, courtesy days, invoice correction and explicit resumption of a
  subscription do not change publication. Resuming the subscription can leave
  publication or maintenance restrictions in effect. Existing commercial
  history remains in «История операций» with its original audit contract.
- Date-only invoice deadlines use the existing billing timezone on both surfaces.
  Venue test mode and new payment providers remain separate product decisions.

Local automated acceptance uses Ktor, PostgreSQL with Flyway V148, Chromium and a synthetic
Telegram transport. It covers eight state combinations, role and tenant separation, denied
direct payment/resume requests and unchanged business records. Staging and real Telegram
WebView verification remain separate.

## Support Center

Platform Support Center is for `SUPPORT_TICKET` only. It must not become an all-message inbox.

- Platform Owner can see platform-only support tickets and venue tickets transferred with `Передать платформе`.
- Platform Owner can reply/close support tickets where implemented.
- Venue-related support belongs to Venue first unless transferred or categorized as technical/platform/billing.
- Technical/Mini App/bot/QR/access/payment problems can route directly to Platform.
- Staff never sees support tickets in MVP.
- Support ticket create/reply paths do not post to staff-chat.
- Ordinary `VENUE_CHAT` remains hidden from Platform unless future policy explicitly changes.

Future support features:

- SLA automation and auto-escalation.
- Macros/canned replies.
- Attachments and diagnostic reports.
- CSAT.
- Support analytics: TTFR, TTR, escalation rate, reopen rate, top issue themes and queue aging.
- Individual assignees beyond venue/platform scope.

## Analytics / Audit / Events

Canonical analytics/event model: `docs/ANALYTICS_EVENTS.md`.

Current audit/event foundation is partial and operational:

- Venue lifecycle/status changes write platform status audit evidence.
- Owner invite create/accept and OWNER revoke write audit evidence.
- Billing checkout ensure, manual mark-paid and courtesy days write audit evidence where implemented.
- Support status/scope/assignment/escalation and message-add audit exists for support-ticket operations.
- Staff-call ACK/DONE audit exists from Venue Mini App and Telegram staff-chat callbacks.
- Order audit exists for several venue order mutations.
- Controlled Guest QR confirmation writes `PLATFORM_GUEST_QR_TEST_CONFIRMED` before atomic Guest context activation, using the standard actor field plus safe `venueId`, `tableId` and `source=TELEGRAM_QR_TEST` only. It records the confirmation decision only and is not `GUEST_CONTEXT_APPLIED`; activation may subsequently roll back without making that truthful audit invalid.

### Venue operation history

`PLATFORM-AUDIT-VIEWER-001` adds **История операций** to the selected venue card
in Platform Mini App. `GET /api/platform/venues/{venueId}/history` requires
Platform Owner and returns private, non-cacheable pages of up to 20 entries.
The opaque-to-the-client `beforeId` cursor continues below the last returned
audit ID in descending order. The UI keeps the selected venue on return.

The first commercial slice reads existing audit evidence for:

- Venue creation and changes in publication or lifecycle status.
- Owner assignment, revocation and role changes that grant or remove OWNER access.
- Owner invitation creation and acceptance. The acceptance result distinguishes
  access granted, role changed and access unchanged where both flags are recorded.
- Unpaid subscription invoice correction. The original invoice binds the event
  to the venue. A replacement number is shown when both the audit entry and the
  recorded financial operation establish the same in-venue link.

The projection uses separate actor and affected-user IDs, audit time, and
typed operation outcomes. Unverified details are shown as unknown. Statuses
describe the recorded operation, including for an invoice later paid or
reissued again. Free-text reasons, invite identifiers, contact details,
conversation data and raw audit payloads are excluded. Existing gaps in
historical writes remain gaps. Broader audit coverage and export have no
approval in this slice.

Needed Platform cockpit reporting:

- WAAV: weekly active accepted venues.
- Venue counts by lifecycle, city, subscription state and risk state.
- Billing metrics: active/trialing/past_due/suspended venues, MRR, paid-through risk, open invoices, overdue invoices, provider/card/Stars split after providers exist.
- Support metrics: open tickets, platform-assigned queue, transferred tickets, TTFR, TTR, escalation rate, reopen rate, CSAT and top issue themes.
- Future growth metrics: favorite rate, repeat visit rate, promo view/redeem, review completion, opt-in/unsubscribe and abuse/rate-limit indicators.
- Onboarding funnel: lead/request status, approval time, activation time and owner invite acceptance.
- Platform-wide fallback/reject/SLA metrics after event emission is reliable.
- Operational health: webhook/outbox backlog, billing webhook failures, Telegram delivery failures, staff-chat link health and Mini App error rate.

Safety rules:

- Platform permissions, dangerous actions and audit expectations are canonical in `docs/SECURITY_RBAC_MATRIX.md`.
- Do not expose secrets, raw Telegram payloads, provider raw payloads, `.env`, initData, callback payloads or unrelated PII in Platform dashboards, audit payloads or support cards.
- Platform Owner Telegram menu parity remains partial. The bounded Guest QR escape is staging-closed: exact actor/chat opaque TTL pending, single-transaction activation with final token/venue/subscription/table revalidation, server-owned Mini App re-entry guard, availability-independent exit and ordinary Guest `mode=guest` stay in regression.
- Prefer safe aggregate metrics and opaque ids unless an operator needs a specific entity id for support.
- Client events are lower-trust UX diagnostics and must not drive money, access, billing, order state or venue lifecycle.

## Platform & Venue Onboarding / Ownership Cockpit

Status: **PLATFORM & VENUE ONBOARDING / OWNERSHIP COCKPIT / DONE / MVP /
STAGING-SMOKE-PASSED** for release HEAD `e35def99ea8429462e5fdaaeee914f57da72e775`.

### Implemented behavior

An authenticated Telegram user can submit a first or additional venue, including when they have no
active OWNER membership. An existing active operational Owner can also submit an additional venue
from Venue Mini App. The submission adapters use one shared onboarding service and repository writer; the
applicant and source are server-derived. Manager, Staff, foreign and Platform-only identities have
no Venue Mini App application authority.

The application stores only venue name, city, contact and optional comment and remains one of exactly
`PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`. Applicant-row locking serializes simultaneous
cross-surface submit. The writer compares the server-side canonical tuple of normalized venue name,
city, contact and optional comment against every `PENDING` and `APPROVED`-unlinked row. An exact retry
returns the authoritative existing request with no insert/audit; a distinct tuple creates a separate
`PENDING` request and one submit audit. `REJECTED` and `CANCELLED` rows do not block a new application.

Venue Mini App exposes `Мои заведения`, authoritative OWNER cards and own application history plus
submit/edit/cancel. Manager/Staff and unaffiliated/Platform-only actors are denied. Approval alone
remains non-seeding and creates no access. After successful create/link, the next authoritative
`/api/venue/me` reload adds the membership/card/selector option. The Guest application’s cabinet button selects
the linked venue explicitly after a fresh membership and visit check. Revoking this membership
leaves the historical approval and link intact. The former owner can apply again through Guest.

Platform Mini App exposes `Заявки`, `Кальянные`, `Владельцы`. Requests support safe list/detail,
approve/reject/close, commercial terms and create/link; venue rows include city and every safe active
OWNER identity; owners are aggregated from operational memberships with portfolio drill-down. The
existing direct Platform ownerless `DRAFT` tool and existing detail/invite/revoke/lifecycle surfaces
remain available.

Telegram and both Mini App adapters call the same writer/orchestrator. Platform create/link locks the
applicant, request and commercial account in a fixed order, checks quota only at this boundary and
commits the `DRAFT`, OWNER membership, commercial settings, request link and safe audits together.
Failure rolls the whole transaction back; lost-response/concurrent retry returns the linked venue.
For a first applicant without a commercial account, create/link preserves the former authoritative
connection-request semantics: create the account with the existing default limit of one and apply
the already-recorded terms; it does not invent a new default quota or account policy.
`owner_quota_create_start` and persisted legacy direct-create dialogs only enter the application
flow and perform no direct venue/member/link/selection writes.

### Application, access and publication UX

Telegram shows the new application before submission. Confirm and cancel act only on
the current draft for that chat and applicant. The database consumes confirmation
in the same transaction as the application and its audit. Platform Mini App reads the
current request after an unknown or conflicting decision and shows its actual state.
A create/link replay opens the same cabinet.

Platform access uses the existing assignment and invitation operations. If assignment
loses its response, re-read the venue's owners before retrying for the same person.
An invitation is issued for the selected duration or the server default and displays
its expiration. Another issue request after an unknown result creates another link.
The venue list exposes only the existing subscription flag and dates. The finance
section is the source for subscription states and invoices.

Venue Card guides the Owner through saved-card preview, readiness, publication and
the existing link section. Guest availability and the configuration of a shareable
Telegram entry are checked independently. Platform hides exceptional lifecycle
actions behind a separate disclosure and keeps their confirmations.

### Independent review closure evidence

Five bounded review findings were closed before release without expanding the product scope:

- `ONBOARDING-CANON-UNICODE-001`: the production tuple applies Unicode NFKC, collapses the full
  Unicode `White_Space` class, trims, lowercases with `Locale.ROOT` and maps a whitespace-only
  optional comment to `null`. Repository and PostgreSQL tests prove Unicode-equivalent retries keep
  one physical request and one submit audit, while a real non-whitespace difference creates another.
- `ONBOARDING-VENUE-ROUTE-COVERAGE-001`: production-module Venue route tests separately prove exact
  retry, a distinct second application in the own list, server-owned applicant/actor/source/entry
  policy/link authority despite spoof-like extra fields, safe `503 DATABASE_UNAVAILABLE` rollback,
  and the exact `APPROVED`-unlinked retry response with no second `PENDING` row.
- `ONBOARDING-PG-FIRST-APPLICANT-001`: a users-only PostgreSQL fixture starts with zero owner account,
  venue, membership, subscription, request link, selected venue and menu category. Concurrent
  create/link produces exactly one default commercial account with `allowedVenuesCount=1`, one
  linked `DRAFT`, OWNER membership, settings and subscription; retry returns the same authority,
  while selected context and menu categories remain absent.
- `ONBOARDING-A11Y-CREATE-LINK-FOCUS-001`: successful create/link and linked retry wait for the
  authoritative venue detail and focus its stable `h2`; disposed or replaced screens cannot reclaim
  focus.
- `ONBOARDING-OWNER-PLURAL-001`: owner list and detail use one Russian venue-count helper, with
  focused assertions for `1`, `2`, `5`, `11`, `21`, `22` and `25`.

Measured local backend evidence is repository `13`, Venue routes `8`, Platform routes `15`, Telegram
`18 / 552 / 169`, and PostgreSQL onboarding concurrency `7`. The exact route/security aggregate is
`1247`; the mandatory PostgreSQL vector is `8 / 14 / 2 / 44 / 9 / 7` (`84` total). Focused Mini App
assertions cover focus restoration and pluralization. For the release HEAD, the user confirmed fully
green GitHub Actions, staging deploy, the consolidated onboarding/ownership smoke and cleanup. The
smoke covered first and additional applications, exact-versus-distinct retry, Platform request/
venue/owner visibility, exactly-one create/link and OWNER membership, explicit venue selection,
legacy quota-flow convergence, multi-owner portfolios, first-applicant baseline limit `1`, and
server-derived applicant/actor/source. Local GitHub CLI authentication is invalid, so Actions are
recorded as user-confirmed rather than independently queried in this docs-only closure.

### Canonical contract

Venue Owner Mini App receives `Мои заведения`: current venue cards, entry to the existing selector,
`Добавить заведение`, own request list/detail and submission/edit/cancel through the same domain
contract as Telegram. Expose only the actual four states and explain approved-but-unlinked state.
Keep `PENDING` and `APPROVED` without a linked venue in the active list; keep linked, rejected and
cancelled requests in an expandable history. Open owned unpublished venues from authenticated Venue
access data; public Guest venue visibility remains unchanged.
Exact canonical repeat returns the matching authoritative request; a different venue name, city,
contact or comment creates another application. Implementation serializes simultaneous exact and
distinct submissions without relying on the client. After linking, the next authoritative access
refresh adds the venue card and selector option. Telegram supports first and additional applicants.

The Guest Mini App acquisition entry (local implementation, outside the staging closure above)
opens from the catalog card or Profile → “Для заведений”. Both show one form and the applicant’s
server-backed request history. Approval leaves the cabinet pending until Platform saves terms and
creates/links the DRAFT. For a linked request the applicant can refresh access and enter Venue Mode
when the linked venue’s OWNER membership is confirmed and the guest has no active visit. The
cabinet entry and the normal Home mode selector both recheck the visit. A closed order may still\nbelong to an active table session. After a confirmed exit the cabinet opens at the linked venue ID.\nThe cabinet starts unpublished. Owner publication still requires the existing readiness checks and
confirmation. Platform lifecycle controls, subscription eligibility and catalog listing still apply.

Platform Mini App receives one top-level onboarding/ownership workspace with:

1. `Заявки`: `PENDING` by default, with filters for other statuses, detail, approve/reject,
   commercial terms and current create-new-DRAFT-and-link action; no existing-venue chooser is implied;
2. `Кальянные`: name, city, lifecycle status, existing subscription/onboarding summary when present,
   all-owner count/names and transition to the existing venue detail;
3. `Владельцы`: safe platform-visible identity, venue count, counts by venue status, linked venues,
   search/filter and owner detail → venue list → existing venue detail.

Existing placements, support, analytics and billing capabilities stay reachable and unchanged;
this epic does not redesign them. Request decisions and create/link must use the same server-side
orchestration, state transitions, recovery/idempotency rules and audit policy from both Telegram and
Mini App. Approval remains non-seeding and no menu writer is added.

### API, repository and UI inventory

- Reuse `VenueConnectionRequestRepository` for the request record/state and add authenticated
  Venue-own and Platform-wide route adapters; do not duplicate its SQL in route or UI code.
- Reuse `/api/venue/me`, `VenueRoutes.kt`, `venueApi.ts` and `venueApp.ts` for membership cards,
  selector refresh and the owner workspace.
- Reuse `PlatformRoutes.kt`, `PlatformVenueRoutes.kt`, `PlatformVenueRepository`,
  `PlatformVenueMemberRepository`, `PlatformUserRepository` and `VenueOwnerAccountRepository` for
  venue/member/user/commercial facts. Extract the Telegram request decision/create-link sequence
  from `TelegramBotRouter.kt` into one backend service used by both surfaces.
- Extend `platformApi.ts`, `platformDtos.ts`, `platformApp.ts`, `platformVenuesList.ts` and
  `platformVenueDetail.ts`; add narrowly named request/owner screens only where existing screen
  composition cannot express the workspace.

### Ownership, RBAC and privacy

Operational ownership is every active `venue_members(role=OWNER)` row. Multiple owners per venue
and multiple venues per owner are valid and must be displayed without choosing a primary owner.
`venue_owner_accounts.primary_owner_user_id` is commercial quota/account ownership, not an
operational primary membership. The Telegram minimum-user-id quota lookup is only a current
heuristic and must not become API or UI semantics.

An authenticated Telegram applicant reads and mutates only their own request; active Venue Owner
Mini App users read and mutate only their own requests. Manager/Staff receive no Venue Mini App
application authority, but keep the ordinary authenticated Telegram acquisition entry. Platform
Owner reads all venues, owners and requests. Actor comes from validated server
session/current Telegram user; owner user id, request owner, linked venue and audit actor/source are
never client-controlled. Applicant contact/comment stays visible only to that applicant and exact
Platform Owner scope. Platform owner identity may use current allowlisted display name/username and
opaque/internal id; do not expose raw Telegram payload/initData, phone/private fields, secrets or
unrelated PII. Approve/reject/create/link and owner assignment remain explicit, audit-aware dangerous
actions with safe bounded payloads.

### Scope and migration verdict

Owner aggregation is an existing `users` + active `venue_members` + `venues` query. Request states,
link field, membership and commercial account tables already exist. **NO_MIGRATION_EXPECTED**.
Adding `NEEDS_INFO`, inventing primary-owner membership, commercial-account transfer/redesign, a new
venue lifecycle, billing/support/analytics/media/R2/menu work and a broad navigation redesign are
explicitly out of scope.

## Platform Smoke Checklist

Use this as the Platform-specific part of release smoke:

1. Platform Owner opens Platform Mode and `/api/platform/me` resolves by canonical Telegram owner id.
2. Non-platform user receives 403 for Platform Mode.
3. Platform Owner sees venue list and opens venue detail.
4. Venue lifecycle actions require explicit action/confirmation and dangerous actions are audited where implemented.
5. Deleted venues do not appear in normal platform/owner/guest lists.
6. Platform Owner creates OWNER invite; accepted Telegram deep link grants OWNER for the intended venue.
7. Platform Owner lists active OWNER memberships and cannot revoke the last active OWNER.
8. Revoked OWNER loses venue access and `VENUE_OWNER_REVOKE` audit exists.
9. Billing overview GET is read-only and does not create invoices, checkout links, lifecycle rows or adjustments.
10. Platform Owner creates/reuses current or next invoice via explicit POST; repeat next ensure does not duplicate.
11. Manual mark-paid writes audit and updates human paid-through/next-payment copy.
12. Courtesy days require reason, create `billing_adjustments`, write `BILLING_COURTESY_DAYS_ADDED` and do not mutate paid invoice rows.
13. Venue Owner sees adjusted subscription state; Venue Owner/Manager/Staff cannot mark paid or add courtesy days.
14. Platform Owner opens `Обращения` and sees platform-only or transferred `SUPPORT_TICKET`.
15. Platform Owner does not see ordinary `VENUE_CHAT`.
16. Platform Owner replies/closes support tickets where implemented.
17. Staff does not see Platform Mode or Platform Support Center.
18. Audit payloads contain safe ids/status/scope/reason fields and no secrets/raw provider or Telegram payloads.
19. Platform Owner `/start` without token shows Platform menu only when no active confirmed Guest context exists. With active context it keeps Guest routing and shows the Guest table menu or safe `Завершить визит` instruction.
20. Valid public table QR shows safe venue/table labels and exact confirm/cancel; prompt does not mutate Guest context/session, exit state, persisted dialog, booking draft, cart/draft or success audit.
21. Confirm/cancel and double-confirm conditionally consume one pending reference so exactly one action wins. Cancel produces no audit/activation; winning confirm produces one confirmation audit and one activation attempt.
22. Confirm writes truthful `PLATFORM_GUEST_QR_TEST_CONFIRMED`, then atomically re-resolves and validates token/venue/table/availability/subscription, resolves or touches the session, clears exit/dialog and saves exact context. Injected late failures roll back every authoritative Guest-state change; the audit denotes confirmation, not `GUEST_CONTEXT_APPLIED`.
23. Rotated/disabled token, unavailable table/venue/subscription, audit failure and wrong/expired/canceled/replayed/direct non-Platform callbacks fail closed without raw token/internal-id disclosure. Phase 1 assumes single-instance long-polling; a missing pending record on another instance also fails closed.
24. Exact Platform Owner Mini App create/touch requires the matching active Telegram chat context and no exit marker. Mismatched token/table/venue and old token/session/button after exit create no session or personal tab, touch nothing and do not clear exit.
25. Exact Platform order/bill, staff-call, tab, shift-extension and table-bound support create/read-receipt/reply/status mutations take the same context lock as exit and perform final authorization plus write in one transaction. Support with `tableToken` but no client session derives the live session only from confirmed context; missing/mismatched/exited context has one private side-effect-free denial.
26. `Завершить визит` uses stored context only as teardown identity and clears context/dialog/draft/pending plus preserves exit semantics even after token rotation/revoke, table disable/delete, venue pause/unpublish or subscription block; Platform menu returns.
27. A new QR plus confirmation can enter Guest mode again, and ordinary Guest create/resolve/exit behavior remains unchanged.

## Manual placements

Platform Mini App «Размещения» uses the same queues as Telegram Bot. The Platform Owner
reviews banner requests for the overall or venue promotions feed and requests to feature
a venue in «Рекомендуем». The existing workflow supports approval for a period, rejection,
pause and archive. Pending, active and finished records appear separately.
Approval supports 1, 7 or 30 days and custom calendar dates in the venue timezone.
Banner periods start immediately. Preset «Рекомендуем» periods start the next day in
the venue timezone, and manual periods use the selected start and inclusive end date.

In Venue Mini App, «Акции → Размещения» lets the venue owner or manager submit a request
and track its outcome for their venue. A banner request selects an eligible existing
promotion and a surface. A venue request enters the same moderation queue as in Bot.
Approval is manual. Paid placement, advertising billing and automatic boosting are separate.

## Open Platform Gaps

- The bounded onboarding/ownership cockpit is release-closed; broader lead/readiness funnel,
  moderation/bulk actions and risk/health automation remain separate work in the master inventory.
- Paid placement/promotion boosting is future and must follow `docs/GROWTH_RETENTION.md`: visible ad labels, moderation, billing and analytics are required before launch.
- Bounded Platform analytics v1 dashboard is LOCAL IMPLEMENTED / REVIEW PENDING; final integration review and separate release acceptance remain pending. Broader analytics stays future.
- Event/audit explorer is future/partial and must follow `docs/ANALYTICS_EVENTS.md` payload safety rules.
- Real acquiring provider / Telegram Stars / recurring payments are future.
- Advanced support automation, diagnostics, macros, attachments, CSAT and support analytics are future.
- Lifecycle normalization for `onboarding`, `paused_by_owner`, `suspended_by_platform` and `deletion_requested` requires an explicit migration/product decision if needed.
