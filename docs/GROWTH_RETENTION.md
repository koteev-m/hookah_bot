# Guest Growth And Retention Model

Evidence reconciliation (2026-11-09): Gift/Repeat code is in main `8292696…` and the reported
staging image, but their complete feature-specific live acceptance is not proved; older
“review before commit” wording describes history. PR #247 also implements catalog promotions,
separate visit/booking/order history reads and the Guest Mini App loyalty progress/reward/target
screen (`GuestLoyaltyRoutes`, `guestLoyalty.ts`, authenticated route and browser tests).
`GROWTH-LOYALTY-PRODUCTIZE-001` still owns enablement/financial-lifecycle/compatibility evidence;
`REPEAT-MANUAL-001` still owns the deferred live scenario. See
[roadmap Section 13.0](UPDATED_PRODUCT_AI_ROADMAP.md#130-current-evidence-boundary--2026-11-09).

Дата актуализации: 2026-08-15.

Статус: **current product reference / SPEC UPDATED**. Runtime-фичи growth/retention не считаются release-ready, пока для них нет требуемого CI/staging evidence. Guest visit/order history foundation, Post-Visit Feedback MVP, Guest Favorites Phase 1 and Simple Venue Promotions Phase 1 are **DONE / MVP / STAGING-SMOKE-PASSED**. Repeat as Template Phase 1 is **MVP IMPLEMENTED / LOCAL VALIDATION PASSED / DEFERRED MANUAL SMOKE**; its environment-dependent production-readiness gate remains open in [`REPEAT-MANUAL-001`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#repeat-manual-001), while independent bounded development may continue. Executable Promotions Phase 2 / Happy Hours Percent is **DONE / STAGING-SMOKE-PASSED**. Gift parity is **GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT**; CI and staging evidence remain open. Promotion creation audit is **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Promotion effective state clarity is **PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP / STAGING-SMOKE-PASSED**. Promotion lifecycle status/archive audit is **DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Venue promotions tabs are **VENUE PROMOTIONS LIST / CURRENT AND ARCHIVED TABS UX / DONE / MVP / STAGING-SMOKE-PASSED**. Promotion configuration edit audit is implemented with local validation; CI and staging acceptance remain open. Broader dangerous-action audit remains partial.

## Nth Hookah productization — HT-GROWTH-LOYALTY-PRODUCTIZE-001 / 002 / 003

Owner decisions for `HT-GROWTH-LOYALTY-PRODUCTIZE-002` and `003` supersede the earlier
CLOSED/payment, reservation, terms, limits and closed/multi-unit correction questions.
Status: **LOCAL IMPLEMENTED / REVIEW PENDING** under the existing feature ID
`GROWTH-LOYALTY-PRODUCTIZE-001`. Retained 001/002 fixes are not replaced. No program is
activated automatically; old balances are neither reset nor retrospectively declared paid.

### Authoritative qualification and prospective cutover

- Earn requires a digital `order:<id>` sale for the same venue/order/shift. With split bills,
  only the addressed closed `tabId` qualifies. Its positive payable must equal its non-void
  receipts. Only eligible positions on that bill are considered. The order can remain ACTIVE
  while other bills are served. A canceled sale does not qualify. With legacy whole-order
  settlement the order and sale must be closed, fully paid and free of cancellation, dispute
  or issue. Neither path credits partial payments, manual sales, shift totals or bill requests.
- Reconciliation runs inside the existing accounting mutation transaction after its immutable event
  and audit. Receipt, command idempotency, loyalty units/ledger, balances and audit commit or roll
  back together. The old `accrueForClosedOrder` entry point is a safe no-op for legacy callers.
- PostgreSQL V136 / H2 V137 capture the first prospective item id and preserve existing
  progress/rewards as `LEGACY` / `LEGACY_CUTOVER`, including a cutover snapshot of the currently
  effective N/targets. This is a forward-use baseline, **not proof of old payment or historical
  terms**. Old SQL/checksums and ledger rows remain intact; no mass backfill occurs.
- Old partial progress within its cutover threshold continues the frozen legacy cycle. An old
  progress value already outside that threshold stays preserved separately for venue review;
  it is neither converted into guessed rewards nor deducted from new paid cycles. Legacy rewards
  remain distinguishable from payment-origin units.
- Only explicitly fulfilled, positive-price, attributable units qualify. Checkout stores semantic
  type and immutable base/option price snapshots; current menu price/type never revalues them.
  Rejected/canceled/excluded/gift units do not earn. A loyalty adjustment covers exactly one unit;
  other charged units on that line remain eligible. Minor-unit rounding never credits more
  positive-charge units than the line's actual payable supports.
- Attribution uses existing guest batch idempotency, then non-venue-member batch author, then
  personal-tab owner. Shared membership alone does not distribute a purchase. The earned unit's
  original cycle/guest attribution is preserved for subsequent financial compensation.

### Cycles, reservations and actual delivery

- A cycle stores immutable N−1 and earn/reward targets. Later N/target edits affect the next
  cycle, not a started one or earned reward. Units fill the oldest unfinished cycle under its
  frozen targets. Historical corrections may expose several unfinished cycles; Guest reads show
  them separately. Available rewards retain their own target snapshot; current item/option
  availability and server price still validate in the existing checkout.
- Preview has no writes. Checkout reserves one concrete reward and its unit in the same transaction
  as the existing batch, promotion application/adjustment and idempotency. The financial discount
  is persisted at reservation; confirmation never adds another discount.
- AVAILABLE → RESERVED → APPLIED is authoritative. RESERVED is not physical delivery. The existing
  explicit audited `Доставлено` action records fulfillment for its actual batch/items and applies
  their reservations. CREATED, ACCEPTED and CLOSED never infer delivery, and old delivered rows
  are not backfilled with new fulfillment facts.
- Venue order detail also provides `Подтвердить выдачу наградного кальяна` for an explicit single
  reward-unit confirmation, including after a corrected mark on a closed order. It uses existing
  ORDER_STATUS_UPDATE authority, current membership and the same order transaction/locks. Confirming
  this unit does not assert fulfillment of other paid units; normal batch delivery must precede close.
- The DB enforces one active RESERVED/APPLIED slot per **program + guest + table session**.
  Different guests in a shared order use their own entitlements. More batches/orders do not reset
  the guest's visit limit. A canceled reserve frees that slot; an applied reward keeps it.
- Delivery operations persist actor, request id, action and payload plus the previous issue fact.
  A successful replay returns current state without applying again, even after a later correction;
  reuse with different content fails. Delivery versions distinguish a later legitimate confirmation.

### Cancellation, exact-unit correction and venue funding

- Ordinary cancellation/rejection/exclusion before physical issue releases an **earned** RESERVED
  entitlement once. An APPLIED reward is never refunded by ordinary cancellation. OWNER/MANAGER
  alone may correct an erroneous issue with a reason and durable operation id; its prior actual
  issue, correction and later legitimate reissue versions remain in history. A live line returns
  to RESERVED; an already canceled line returns only a still-valid earned entitlement.
- An OWNER/MANAGER corrects one explicit paid unit in existing order detail, including a fully
  paid CLOSED sale or `qty > 1`. The server verifies paid-unit id, original batch/item and
  one-based index, authenticated venue/actor, EARN provenance, fulfillment and historical
  base/option/accounting snapshots. Missing proof rejects before writes. A reason (1–500 Unicode
  code points), confirmation and stable operation id are required. A different operation on the
  same corrected unit conflicts; exact replay returns current state and is identified as replay.
- PostgreSQL V137 / H2 V138 append `loyalty_unit_corrections` and compensation cancellation
  receipts plus funding/expense provenance fields. The correction stores original payment fact,
  guest, cycle, historical unit price, actor/actor-label snapshot, reason and time. It deactivates
  only that paid unit and appends an ADJUST and detailed audit. No order quantity, price, bill,
  receipt, promotion or gift snapshot is changed. Later accounting reconciliation cannot reactivate
  a permanently corrected unit. Historical SQL/checksums remain unchanged.
- Unused progress/available rewards reconcile without negative balances. If the original cycle
  already promised a RESERVED/APPLIED reward, the same redemption stays in place and changes
  from `EARNED` to `VENUE_COMPENSATION`; audit records the cause and unchanged guest payable.
  This is **not** a new reward credit. It neither consumes other available rewards nor withholds
  future ones. Remaining valid contributions already allocated to that cycle stay allocated to
  the honored promise; a later canceled unissued promise releases only its valid remainder to
  unfinished progress. The corrected unit never returns. No guest debt is created.
- The promised discount remains unchanged even in a closed multi-unit bill. Explicit authoritative
  delivery moves this RESERVED reward to APPLIED as usual. An already APPLIED promise remains
  issued. In either case the venue-funded issue creates one `loyalty_correction_expenses` fact for
  the redemption and physical delivery version, using the original stored discount amount, with
  actual issue and correction provenance. Concurrent/replayed correction or issue cannot duplicate
  it. An erroneous-issue correction resolves the expense with history; legitimate reissue has its
  own version. Receipt void/reconfirmation may resolve/reactivate the same physical-issue fact,
  never charge twice for it.
- Before actual issue, ordinary supported cancellation or the narrow OWNER/MANAGER action
  «Отменить невыданную компенсацию» releases the sponsored reserve once, including after CLOSED
  and for one free unit of a multi-unit line. This changes only the loyalty obligation: historical
  line/discount/payable/receipts and paid neighbors are intact. No invalid entitlement returns to
  AVAILABLE and no issue expense arises. A repeated cancellation is a no-op; a new delivery after
  cancellation is refused. The canceled discounted unit remains ineligible for earning.
- Voiding/correcting an earning receipt or canceling its sale still reconciles exact original paid
  units through the existing accounting transaction and ADJUST ledger. Reconfirmed receipts retain
  provenance/terms and never duplicate entitlement. The same venue-funded promise policy applies
  to an underfunded reserved cycle; the old atomic-refusal limitation is removed.
- Expense is a verifiable **noncash loyalty fact**, not a CASH/CARD/TRANSFER receipt, payment or
  refund. Existing accounting cash totals and historical sales remain unchanged. The current cash
  report has no separate loyalty posting. Management sees linked facts in order detail and separate noncash
  totals in the loyalty overview. One expense can appear in both the source and reward orders.
  Never sum those two projections.
- Venue → current membership → order/context → loyalty facts is the established writer lock order.
  Correction, cancellation, delivery, checkout and accounting reconciliation use it. Each state,
  balance, operation receipt, ledger, expense and audit write commits together or rolls back.
  Operation receipts and corrected-unit uniqueness survive backend restart. No second order or
  payment lifecycle is introduced.

### Venue overview and order history

Venue → Настройки заведения → Меню и предложения → Лояльность reads
`GET /api/venue/{venueId}/loyalty`. Current OWNER/MANAGER membership is checked for the
selected venue, including its deletion status inside the read snapshot. The summary and order
detail use `private, no-store`. Hiding the summary clears its contents. Resuming it requires
a fresh read for the same account and venue. This screen does not change settings.

- The program shows current targets and N. Existing cycles and rewards retain their own terms.
  Earned from payments counts cycles backed by at least their frozen N−1 active paid units
  after corrections. Available and reserved are current balances and may include legacy rights.
  Issued counts confirmed PAYMENT_POLICY APPLIED redemptions. These figures overlap.
- Noncash totals count unresolved expense facts once per program and saved issue currency,
  tied to the confirmed redemption and delivery version. A corrected issue no longer contributes.
  Both views use the saved currency's ISO 4217 scale. Missing or unknown currency and unsafe
  amounts require reconciliation. Neither a reserve nor a funding flag is an expense.
- The order shows the attributable bill when known, the first earning time and the original
  unit price including options before discounts. A correction has its own time, actor and
  recorded reason. Inactive units without a manual correction do not acquire an invented reason.
  Missing historical values are not replaced with current menu prices or a zero receipt.

### Staff, management and Guest explanation

- STAFF sees safe RESERVED/APPLIED/canceled and venue-funded explanations in existing operational
  order views. Delivery requires a meaningful confirmation explaining actual issue and why ordinary
  cancellation cannot restore a used reward. An earning error directs STAFF to the manager;
  STAFF cannot correct earnings, issue marks, compensation or program settings.
- OWNER/MANAGER sees exact eligible units, original confirmed earning event, historical price,
  explanation of unchanged closed bills and expense timing, mandatory reason/confirmation, and
  correction actor/time/reason. Conflicts and denial preserve the draft and explain the next safe
  step. Unknown-result retries keep the same request id; account/venue-scoped browser drafts do
  not grant authority. Already corrected units are marked with history, never offered as new work.
- Telegram's existing delivery callbacks use a short actor/chat-bound expiring confirmation token;
  role is rechecked on confirmation. Lost/restarted UI confirmation safely requires reopening;
  financial idempotency remains in the database. Management authoring stays in Venue Mini App.
- Guest Mini App/Bot explains confirmed full payment, frozen progress, available/reserved/used
  rewards and that a free unit does not earn. A honored sponsored promise looks like the same
  promised reward with the same discount, without debt or internal cause. Guest DTOs exclude
  correction reasons, actor history, paid-unit/payment-fact ids and venue expense/funding metadata.

Guest/Bot show saved cycle/reward targets. Guest refresh reloads confirmed facts, explains settlement of the specific bill independently of other bills, and reads the authenticated user’s own session-limit hint; a client session pointer never authorizes checkout.

PAUSED/ARCHIVED preserve balances and conditions. Existing active-only redemption authority is
retained. Guest/Bot disclose the unavailable state. The [compatibility policy](#promotion-compatibility-policy)
preserves the loyalty-first selected-line exclusion and the established manual-discount guards.

### Read visibility and cancellation guidance — HT-GROWTH-LOYALTY-REVIEW-FIX-01 / CONFIRM-HISTORY-FIX-01

Status remains **LOCAL IMPLEMENTED / REVIEW PENDING**. Existing financial writers are unchanged.
The general Guest/Bot list retains a program with the authenticated user's payment-origin APPLIED
rewards even when progress/available/reserved are zero. It uses a scoped EXISTS rather than a
one-to-many join, preserves ACTIVE/PAUSED/ARCHIVED visibility and does not fabricate a balance.
Venue-specific and general counts agree; empty users do not acquire another guest's history.

OWNER/MANAGER order detail includes read-only `loyaltyHistory` for **CONFIRM → CORRECT → CANCEL**.
Authoritative payment-origin issue/correction facts are `audit_log` events
LOYALTY_REWARD_APPLIED / LOYALTY_DELIVERY_CORRECTED; explicit compensation cancellations come from
`loyalty_compensation_cancellations`. Each issue audit becomes one DELIVERY_CONFIRMED / REWARD_APPLIED
entry, with its actual actor/time, including operational STAFF confirmation. Its outcome remains
historical APPLIED even after correction clears the current issued_at and cancellation changes the
redemption. Confirmation through existing batch delivery uses the same authoritative issue fact;
joining each audit to all command receipts would duplicate it and is not used.

`issued_at_snapshot` in delivery operations is the prior issue time, not an operation timestamp.
CONFIRM audit normally has no reason: `reason` is nullable and the UI omits it unless the source
event actually saved one. It never invents a reason from a role, command label or current state.
CORRECT/CANCEL retain their stored reasons, actual actor IDs and timestamps. The ordinary
`order_audit_log` need not contain any of these events. No copy/backfill, writer change or new
financial table is introduced; legacy APPLIED is not reinterpreted as proof of physical issue.

Entries link the original position/name and one reward unit by redemption id, without inventing an
unrecorded physical-unit index or historical staff name. A cancellation link means the same
redemption has that recorded cancellation; it does not assert past funding conditions. Sort is
operation instant then stable source key. Exact replays do not add entries. Reload/reopen reads the
same facts without changing ledger, audit, expenses, receipts, neighboring quantities/prices or bill.
STAFF/Guest DTOs omit management history entirely; existing own-venue role checks remain authority.

Guest Mini App/Bot makes cancellation conditional: before issue the status updates, and reuse
depends on program conditions. Ordinary valid earned reserves still return once; an invalid
venue-funded promise does not become AVAILABLE on cancellation. Guest sees the actual balance,
without internal funding/expense/audit reasons. Operational STAFF explanations remain role scoped.

### Local evidence and release boundary

Permanent H2/PostgreSQL, HTTP/RBAC, Telegram and Chromium regressions cover the policy,
including exact-unit closed bills, sponsorship/issue/cancel races, durable cross-process replay,
rollback and private DTOs. Fresh 003 commands, native results and content hashes are recorded in
`backend/build/HT-GROWTH-LOYALTY-PRODUCTIZE-003-REPORT.md` and `ht-loyalty3-result.json`;
002 counts prove only the prior candidate. The local full backend uses the previously measured
6 GiB test heap; production settings are unchanged. Hosted CI/full Linux cutover, independent
review, staging and physical Telegram/device acceptance remain separate, unexecuted gates.
The existing deferred manual checklist keeps the same feature ID.
A separately authorized release must drain old runtime writers before the policy migration;
mixed old CLOSED/APPLIED writers and new payment/reservation writers are not an admitted rollout.

## Core Rule

Growth не должен превращать QR-меню в спам-канал. Retention-фичи используют только подтверждённый guest context, не создают заказ без active table context and selected tab, не обходят stop-list/menu availability and do not send marketing notifications without opt-in.

Transactional flows remain separate:
- `BOOKING_CHAT`, `VENUE_CHAT`, `SUPPORT_TICKET` and `STAFF_CALL` are governed by `docs/COMMUNICATION_MODEL.md`.
- Booking lifecycle, hold/deadline, no-show/seated and reminder semantics are governed by `docs/BOOKING_LIFECYCLE.md`.
- Order/session/tab semantics for history, repeat and feedback dependencies are governed by `docs/ORDER_SESSION_TAB_CORE.md`.
- Growth analytics events and KPI formulas are governed by `docs/ANALYTICS_EVENTS.md`.
- Staff public profiles, today shift visibility and future staff-tip boundaries are governed by `docs/STAFF_PROFILES_SHIFTS_TIPS.md`.
- Booking reminders are transactional booking operations, not growth marketing.
- Staff-chat is operational and must not receive marketing/growth events unless a separate operational event already exists.

## Current Implementation

Current implementation is **partial**:
- Guest visit/order history foundation is **DONE / MVP / staging-smoke-passed**: `/api/guest/visits` and `/api/guest/visits/{visitId}` are scoped to the current user, booking `SEATED` and closed-order signals create/merge visits, non-seated booking statuses and bare table-session cleanup do not create visits, and closed-order details show only the guest's own billable batches/tabs.
- Post-visit feedback MVP and its smoke-fix are **DONE / MVP / staging-smoke-passed**: guests submit one rating `1..5`, optional fixed tags and optional comment from their own visible completed History detail only. Venue Owner/Manager read the own-venue aggregate/list; Staff is denied.
- Successful submit shows `Спасибо, отзыв сохранён.`; low rating `1..3` also shows the safe helper that the feedback is passed to the venue.
- A submitted `5/5` shows `Спасибо за высокую оценку!` and may show `Оставить отзыв на Яндекс.Картах` only when the venue has a validated public review URL. The transition is always an explicit guest click; clearing the setting removes the CTA. Ratings below `5/5` never receive the public review CTA.
- A low rating `1..3` exposes the manual Owner/Manager action `Связаться с гостем`: it opens the exact active `VENUE_CHAT`, reuses an existing active thread or creates a new active thread after a closed/resolved one, and adds a system/context message `Отзыв после визита` with rating, tags, comment and visit date. It does not auto-send an Owner message, create a support ticket or notify staff-chat.
- Booking-only `SEATED` visits remain eligible and explain that the guest can evaluate the booking, welcome and service even when there are no order lines.
- Automated Telegram prompts, `VisitFeedbackWorker`, scheduled feedback requests, marketing sends, automatic Yandex redirect, rewards, loyalty, tips and payments remain disabled/out of scope.
- History list/detail shows real completed visits/orders:
  - `ORDER_CLOSED` / closed order visit;
  - `BOOKING_SEATED` / seated booking visit;
  - merged/deduped visit when booking seated + order closed represent the same real visit.
- `CANCELED`, `NO_SHOW`, `EXPIRED`, `PENDING` and `CHANGED` bookings are excluded from History as visits. Legacy invalid rows are preserved in storage and hidden by query/filtering; no cleanup migration is required for the closed bugfix.
- Closed order detail opens for the current guest, including old closed orders that do not have `promotionDiscounts`, options, notes or complete item fields. Backend returns `promotionDiscounts: []`; Mini App tolerates missing optional `promotionDiscounts`, `items`, `itemName`/`itemId`/`qty`, options and notes.
- Mini App `История` separates `Бронирования`, `Посещения` and `Заказы`. The booking archive uses
  terminal booking rows. Orders use closed-order history filtered by current-guest billable
  batches, and the visit list paginates by occurrence time and visit ID. Both Back controls return
  from details to the originating history list. Loading failures have a separate retry state.
- Privacy filters remain strict: foreign visit detail returns 404, another guest's personal tab/order detail is hidden, and shared-tab-only members do not see чужие personal/order details.
- Repeat as Template Phase 1 is **MVP IMPLEMENTED / LOCAL VALIDATION PASSED / DEFERRED MANUAL SMOKE**. `POST /api/guest/visits/{visitId}/repeat-plan` builds a transient, server-owned plan for one completed order; it never creates an order, batch, notification or persistent template. Required two-venue/real-QR/tab/privacy/Bot parity checks are not marked passed and remain canonical in [`REPEAT-MANUAL-001`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#repeat-manual-001).
- One shared `RepeatOrderResolver` serves Guest Mini App and Telegram. It scopes History to the authenticated user, requires an active same-venue table session and an authorized personal/shared tab, checks guest venue availability, and re-resolves current menu items, option IDs, availability, item prices and option deltas.
- Mini App History shows `Повторить заказ` only for visits with orders and keeps multiple orders separate. Preview lists eligible lines at current prices and skipped lines with explicit reasons; only `Добавить в корзину` mutates the local cart. Existing cart preview/add-batch remains the only later order-creation path.
- HT-MODE-S-SWITCH-001 (local). Initial repeat and confirmation both check the same active
  participation and a writable bill. A shared bill requires an explicit choice. At confirmation
  the app requests a fresh plan for the source order. Changes to prices, options or availability
  require review before adding any lines. Compare totals only between successive server previews
  with the same items, options, quantities, notes, exclusions and currency. Keep the historical
  order total separate. Show skipped lines with their reasons even if nothing can be repeated.
  A frozen bill, account change, failed read or late reply cannot apply the earlier plan.
  Returning under another account clears history and favorites.
- Unavailable items, missing/unavailable options, legacy selected options without a reliable option ID and excluded/rejected/canceled lines are not substituted. A bad selected option skips the whole historical line. Reliable historical base-price snapshots are not available for every legacy line, so the MVP shows current prices without a universal old-vs-current price-change badge.
- Guest Favorites Phase 1 is **DONE / MVP / STAGING-SMOKE-PASSED** for favorite venues only: authenticated catalog/detail DTOs expose current-user `isFavorite`; catalog resolves favorite IDs in one batch query; Mini App catalog, venue detail and Account add/remove/read the shared `GuestFavoritesRepository` source used by Telegram bot.
- Favorites preserve current-user isolation and idempotency. Only guest-available `PUBLISHED` venues are addable/listed; hidden, paused, suspended, archived, deleted and subscription-blocked venues disclose no favorite card data. The row survives temporary unavailability and returns after republish; physical venue deletion keeps the existing cascade behavior.
- Account `Избранное` lists favorite venues with open/book/ask/remove actions and menu items
  in a separate `Позиции меню` section. The item list uses the same saved item IDs as Bot.
  It displays the current item name, price and eligible menu photo. Opening a favorite takes
  the guest directly to the same item dialog used by the menu. Closing it returns to the
  favorites screen. Options follow the normal visit and ordering rules. A favorite stores
  only the item ID. Opening it from the Mini App profile
  leaves the cart and order unchanged. Bot retains its regular quick-add action for a selected
  item without options. Order submission remains a separate action.
- In a venue's structured guest menu, `Избранное` appears first in the category list when
  the guest has at least one saved, currently available item from that venue. It uses the current
  menu cards and item dialog. A confirmed change updates the section immediately. Removing the
  last entry returns the guest to the category list. A failed read shows a retry message and keeps
  the last confirmed selection, when available. The profile and Telegram Bot share the same saved items.
- Temporarily unavailable items and items from unavailable venues disappear from the list.
  The same saved record becomes visible again when normal guest availability returns.
- Telegram Bot exposes the same venue favorites from both Catalog and Profile. Back navigation is source-aware: a Catalog-opened list returns to Catalog and a Profile-opened list returns to Profile.
- Venue-favorites Phase 1 closure evidence includes focused backend favorites tests, `compileKotlin`, `ktlintCheck`, Mini App build, full browser e2e smoke `62/62`, green GitHub Actions and manual staging smoke for catalog/detail/Account, two-user isolation, unavailable filtering/restoration, Bot/Mini App synchronization and both Telegram entrypoints.
- Booking `SEATED`, order close and table-session close signals exist as foundations for visit history; no-show remains a non-visit booking outcome.
- Simple Venue Promotions Phase 1 is **DONE / MVP / STAGING-SMOKE-PASSED**. Venue Owner/Manager use the Venue Mini App to list, create, edit, activate, pause and archive informational `TEXT_ONLY` promotions; Staff is hidden and denied server-side. Rule-backed promotion templates remain in their existing Telegram flows and cannot be mutated through this focused API.
- `VENUE-PROMOTION-OPEN-END-001`: Owner/Manager can choose «Без даты окончания» or enter a dated end when creating or editing an informational `TEXT_ONLY` promotion in Venue Mini App and Telegram Bot. The venue-local start is required. Bot’s «Период акции» action edits the start and end together. A Mini App create or update carries an explicit `endsAt: null` to save or clear the end, or a timestamp to set it. The selection keeps any typed end while switching modes within the same form.
- An open-ended `ACTIVE` promotion is scheduled before its start, then visible to guests from its start until paused or archived, subject to the existing venue availability checks. Guest Mini App displays the start alone, and Telegram displays the start with «без окончания». Finite periods keep their existing behavior. Legacy Telegram offers with neither date remain readable and can receive a period through the edit flow. The same `venue_promotions.ends_at` column and repository serve both clients. Happy Hours and gifts retain their existing period and rule behavior.
- Venue promotions list tabs UX is **VENUE PROMOTIONS LIST / CURRENT AND ARCHIVED TABS UX / DONE / MVP / STAGING-SMOKE-PASSED**. `Текущие` contains loaded `DRAFT`, `ACTIVE` and `PAUSED` promotions; `Архив` contains loaded `ARCHIVED` promotions. Only one panel is visible, neither tab shows a numeric count, and each panel has its own empty state.
- Promotion effective state clarity is **PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP / STAGING-SMOKE-PASSED**. The database lifecycle status is not rewritten automatically. The management UI derives `DRAFT`, `PAUSED`, `ARCHIVED`, `SCHEDULED`, `ACTIVE_NOW` and `EXPIRED` from authoritative lifecycle status and period only for presentation; `DRAFT`, `PAUSED` and `ARCHIVED` take precedence over time. `ACTIVE` before start is `Запланирована`, inside the inclusive period is `Действует сейчас`, and after end is `Период завершён`. An expired `ACTIVE` stays in `Текущие`, is hidden from Guest and excluded from promotion pricing, and offers extension/edit/archive without an automatic lifecycle mutation.
- `GROWTH-PROMO-UX-HARDENING-001` recalculates the open management screen at the start and immediately after the inclusive end, and rechecks time when the screen becomes visible again. An open-ended informational promotion has only a start boundary. Malformed or reversed dates on an active record show «Проверьте период» instead of an active badge. Empty form fields require correction before save. Time changes update presentation only. An expired active promotion retains «Продлить период», «Редактировать» and «Архивировать». Extension uses the existing update and authoritative reload.
- Authoritative same-venue refresh, including `STALE`, preserves the selected tab. Activation and pause stay in `Текущие`; archive moves the refreshed card to `Архив`. Venue/account switch disposes the old request and screen data and resets the new screen to `Текущие`.
- Tabs implement `tablist`, `tab`, `tabpanel`, `aria-selected`, roving `tabindex`, Arrow Left/Right,
  Home/End and visible focus styles. The selected tab is underlined, and Tab reaches the selected
  panel even when it has no actionable controls. Archived cards preserve title, description, terms, period,
  template and status with neutral archived copy, are read-only, and have no lifecycle actions or
  publication-readiness validation. A full archived rule-configuration viewer is not implemented.
- Both tabs use one management snapshot with up to 100 records per tab. An archive transition appears
  in one tab per snapshot. Empty messages require a successful load, with separate loading and error
  states. Database-wide totals, pagination and a separate archive endpoint remain outside this scope.
- Catalog `Акции` reads up to 50 current offers through `GET /api/guest/catalog/promotions`, with
  the public catalog visibility and subscription guards and venue-local date display. A venue's
  own card retains its direct-link access rules.
- Guest venue detail shows only `ACTIVE` promotions inside their current period after the existing `PUBLISHED` venue and guest/subscription availability checks. Draft, paused, archived, future and expired promotions are not disclosed.
- Mini App and Telegram reuse the existing `venue_promotions` schema and `VenuePromotionRepository`; no migration, parallel model or discount engine was added. Informational promotions do not change order totals or send marketing notifications.
- Promotion creation audit is **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. Every successful Mini App or Telegram parent creation routes through one repository transaction and appends exactly one `VENUE_PROMOTION_CREATED` for entity `venue_promotion` before commit.
- Parent, Mini App `afterInsert` initial Happy Hours/Gift rule and creation audit share one JDBC connection. Actor and `VENUE_MINI_APP` / `TELEGRAM_BOT` source are server-derived. Informational promotion creation uses `rules=[]`; Mini App Happy Hours/Gift includes the actually created initial rule; Telegram Happy Hours/Gift parent-draft creation correctly uses `rules=[]`. The safe payload contains only `venueId`, `promotionId`, `templateType`, `DRAFT` status, source and deterministic rule id/version/status rows. Denial, validation, `afterInsert`, SQL and audit failure create no success audit; audit failure rolls back parent and initial rules. Payload excludes promotion text/config/prices/media, raw Telegram payload/identity data and unrelated PII. Banner media persists separately. Media/banner audit, Banner retry duplicate-draft UX and broader dangerous-action audit remain future.
- Effective promotion configuration edits from Venue Mini App and Telegram commit with one `VENUE_PROMOTION_CONFIGURATION_CHANGED` per transaction. The standard audit row carries the authenticated actor and database timestamp. The payload carries venue and promotion IDs, server-owned source, changed fields and affected rule IDs/versions. The parent and rule are read under their mutation locks. Repeats, no-op, denial, validation errors and rollback produce no success audit.
- The payload includes old/new period and allowlisted rule scalars (discount percentage, schedule times, target type, priority, compatibility flag and reward quantities/mode). It records change markers for title, description, terms, conflict group, weekday structures and menu/reward references. It excludes raw text, full configuration, menu and reward names, prices, media, Telegram payloads and unrelated personal data. The Bot commits initial target/reward setup of a legacy rule with the rule and its configuration audit. For this setup the audit marks `initialSetup` and leaves the old version and values empty because the rule had no prior committed state. Media, parent creation and lifecycle use their separate contracts. No schema migration or calculation change.
- Promotion status/archive writes in Venue Mini App and Telegram now use one authoritative repository transaction. Parent status, currently synchronized rule statuses and exactly one `VENUE_PROMOTION_STATUS_CHANGED` or `VENUE_PROMOTION_ARCHIVED` audit commit together; audit failure rolls the lifecycle write back.
- Actor and `VENUE_MINI_APP` / `TELEGRAM_BOT` source are server-derived. The safe audit payload is limited to venue/promotion/template identity, old/new status, source and deterministic rule id/version/old/new status rows. No-op, stale/repeated, denied, invalid/not-found and rollback paths create no success audit.
- Mini App lifecycle `STALE` returns HTTP `409`, code `PROMOTION_LIFECYCLE_STALE` and message
  `Статус акции уже изменился. Обновите список и повторите действие.`. The client shows no
  false success, reloads the authoritative list once and never retries the mutation automatically.
- The Happy Hours percentage Phase 2 slice is **DONE / STAGING-SMOKE-PASSED**. Owner/Manager can configure title, description, terms, parent date range, venue-timezone weekday windows, one item/category target, percentage `1..100` and lifecycle in Venue Mini App; Staff is hidden and denied.
- Guest Mini App and Telegram route the same current-price cart through `OrdersRepository` and the shared `PromotionRuleEngine`. Preview is side-effect free; submit revalidates time, lifecycle, current menu/option prices and availability, session/tab authorization, persists one immutable application snapshot and is idempotent.
- Staging smoke covered creation and activation validation, weekday/time windows, item/category targets, current price, selected-option delta, cart preview, submit recalculation, persisted bill/History, no stacking, manual-discount rejection, Owner/Manager/Staff RBAC, Bot/Mini App parity and `TEXT_ONLY` regression.
- The Happy Hours slice applies at most one executable percentage promotion per line. Automatic promotion and manual item discount cannot coexist; persisted promotion facts drive Guest History, Venue bill and staff-chat.
- Gift status is **GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT**. Venue Owner/Manager have a separate `Подарок при покупке` preset; Guest Mini App and Telegram consume one explicit fixed/selectable/unavailable offer and accept/select/skip decision contract over the same engine.
- Gift preview is mutation-free and returns a 10-minute HMAC-signed `gift_decision` scope with a separate purpose/audience/domain. It binds authenticated user, venue, table session, tab, canonical cart fingerprint and promotion/rule/version/offer, and carries no trusted price, discount or final amount.
- Submit verifies signature, expiry and complete scope before revalidating current venue time, lifecycle, schedule, trigger and required options, allowlist, availability, prices, session/tab membership, one-gift winner and idempotency. Legacy unsigned choice/skip fields fail closed. A stale cart/session/tab decision persists nothing and returns `Корзина изменилась. Проверьте подарок ещё раз.`
- Mini App draft storage is a UX cache scoped by user, venue, table session, tab, cart fingerprint and token expiry. Account, venue, session, tab or cart changes clear it, including initial restore with no previous tab and a replacement session reached through the same physical QR. Telegram callbacks use amount-free per-offer tags; the process map is UX-only and stale/different-context callbacks fail safely.
- Canceling an unavailable trigger and excluding a trigger atomically apply the matching transition to its active linked reward. Repeat transitions are idempotent; an already inactive reward is not restored, and reward-only cancellation/exclusion never mutates the paid trigger. Guest bill, Venue bill, History and staff-chat read the same persisted result while applications, links and immutable snapshots remain present.
- Manual discount is rejected on both an active reward and its linked trigger with `На эту позицию уже действует акция. Ручную скидку применить нельзя.` No role bypasses the server check: STAFF is denied by the repository, and Telegram also hides the action and rejects direct or stale-dialog attempts. After the linked reward is inactive, the normal trigger discount workflow applies for an allowed Owner/Manager actor. Gift eligibility also fails closed when an incompatible manual adjustment already exists.
- Staff profiles / today on shift are a separate Phase 1 staff visibility module, not a growth
  campaign. They are done/local-smoke-passed in `docs/STAFF_PROFILES_SHIFTS_TIPS.md`. Staff tips
  are future and must not be treated as guest order online payment.
- Mini App `Лояльность` reads existing venue-scoped `NTH_HOOKAH_FREE` progress, earn/reward
  targets and distinct available/reserved reward counts. The selected venue can show an active
  program before the first qualifying order. A reward is applied through the existing eligible
  cart preview and batch submission during the appropriate table visit and tab.
- Persistent template storage, promo codes, points/cashback/tier loyalty, referrals, campaign segmentation and paid-ad productization remain future. Current code already contains favorite-item, Nth Hookah loyalty and manual placement foundations; their exact remaining outcomes and release status are `GROWTH-FAVORITE-MENU-001`, `GROWTH-LOYALTY-PRODUCTIZE-001`, `PLATFORM-PLACEMENTS-PARITY-001` and `GROWTH-PAID-PLACEMENT-001` in the master inventory.

## Promotion Compatibility Policy

`GROWTH-PROMO-COMPAT-001` · approved A/B slice, local candidate. Applies to new guest
submissions through Bot and Mini App. The staff order path and existing obligations stay unchanged.

- Owner and Manager read `GET /api/venue/{venueId}/promotions/compatibility`. Only the Owner
  confirms `PUT` with the current revision. The venue stores the mode and a fresh UUID under
  `venues.features.promotionCompatibilityV1` in PostgreSQL. Missing policy means `LEGACY`,
  revision `0`. The first choice defaults to A. No activation occurs on read. Stale writes
  return 409. A malformed stored policy fails closed. H2 keeps the legacy path.
- The existing loyalty reservation takes precedence and excludes its line, even with multiple
  units. Percentage discounts use current prices including options, rounded down per line.
  Keep one maximum discount per eligible line. Ties use lower priority number, then rule ID.
  For A/B, historical grouping metadata cannot move the displaced discount to another line.
  Receipts use the recorded rule type to distinguish discounts from loyalty. Only untyped
  historical labels need the legacy fallback.
- **A · EXCLUSIVE** compares each eligible gift and trigger against the basket without gifts.
  The gain is the variant's price minus the discount displaced on that trigger. Reject negative
  gain. At zero, use the same priority and ID tie-break against the displaced discount.
- **B · COMBINED** requires an explicit Owner selection. The trigger must still have a positive
  payable amount. Keep its discount and use the full gift value as the gain.
- Choose at most one gift per submission by greatest gain, lower priority, lower rule ID,
  then canonical trigger order (item, option, normalized note, quantity). Present eligible
  variants of that offer in stable item order, each with its own price. The guest explicitly
  accepts, selects or skips. Skip restores all eligible discounts and offers no substitute.
  Example for 2,000 ₽ and 1,000 ₽ at 20% with tea worth 300 ₽ on either line, A charges
  2,600 ₽ with tea or 2,400 ₽ without. B charges 2,400 ₽ in both cases.
- Each submission is bound to its own visit, participant and bill. A change of terms requires
  a fresh confirmation under the [order contract](ORDER_SESSION_TAB_CORE.md). Saved gift links,
  manual-discount denials, frozen bills, cancellation, correction and settlement rules remain.
  The transactional audit records `PROMOTION_COMPATIBILITY_CHANGED` on change and
  `PROMOTION_COMPATIBILITY_APPLIED` with the accepted revision and fingerprint on submission.
  The guest sees available options and totals without internal priorities or other bills.

`OVERRIDE`, promo codes and cashback remain outside this slice.

## Terms

| Term | Meaning | Status |
| --- | --- | --- |
| `FAVORITE_VENUE` | Guest saves/removes a venue and can list favorite venues. | DONE / MVP / STAGING-SMOKE-PASSED for venue-only Phase 1. |
| `VISIT_HISTORY` | Guest-visible history of confirmed visits derived from table session, booking `SEATED` and closed order signals. | DONE / MVP / staging-smoke-passed for completed visits and booking-only seated visits. |
| `ORDER_HISTORY` | Closed orders shown to the guest with safe venue/date/total/context data. | DONE / MVP / staging-smoke-passed for closed-order visit detail; transient repeat is local-smoke-passed. |
| `BOOKING_HISTORY` | Past and upcoming bookings shown in account/history context. | Partial foundation; keep booking MVP in regression. |
| `REPEAT_TEMPLATE` | A transient repeat plan for one past completed order, re-resolved against current menu state and applied only to the current cart. It is not saved as a library object. | MVP IMPLEMENTED / LOCAL VALIDATION PASSED / DEFERRED MANUAL SMOKE. |
| `POST_VISIT_FEEDBACK` | 1-5 rating, tags and optional comment submitted from completed History detail only; internal venue signal. A configured safe public review URL may be offered only after manual `5/5` submit and explicit guest click. | DONE / MVP / staging-smoke-passed. |
| `VENUE_PROMOTION` | Simple informational venue announcement with title, description, required period, optional terms and lifecycle status. | DONE / MVP / STAGING-SMOKE-PASSED for informational Phase 1. |
| `EXECUTABLE_PROMOTION` | A server-evaluated schedule + eligibility + reward rule with an immutable application snapshot in the order. | Happy Hours Percent: DONE / STAGING-SMOKE-PASSED. Gift parity: GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT. |
| `PROMOTION_COMPATIBILITY_POLICY` | [Guest percentage and gift rules](#promotion-compatibility-policy) with loyalty taking precedence. | LOCAL CANDIDATE. LEGACY until Owner opt-in to A/B. Manual override remains future. |
| `PROMO_CODE` | Code-based discount/reward with limits and accounting. | After MVP. |
| `LOYALTY_NTH_HOOKAH_FREE` | Existing bounded Nth Hookah ledger/progress/redemption foundation. | Runtime exists; product/release reconciliation remains `GROWTH-LOYALTY-PRODUCTIZE-001`. |
| `LOYALTY_POINTS` | Points/cashback-style ledger and redemption model. | Future; requires financial model. |
| `REFERRAL` | Guest referral reward/invite model. | Future; requires anti-abuse. |
| `OPT_IN_NOTIFICATION` | Guest consent to receive retention/promo notifications with frequency limits and unsubscribe. | MVP privacy requirement before any marketing sends. |

## MVP Scope

Guest Favorites Phase 1 DONE scope:
- favorite venues only, backed by the existing `guest_favorite_venues` storage and shared Bot/Mini App repository;
- add/remove actions in catalog and venue detail;
- Account list `Избранные заведения`, including open/book/ask/remove actions and empty state;
- current-user isolation with `user_id` derived only from the authenticated session;
- unavailable venue filtering without disclosing a hidden/blocked favorite venue; temporary hide/suspend keeps the row so the venue returns after restoration;
- Telegram Catalog and Profile entrypoints to the same list, with Back returning to the originating screen.

Remaining Favorites/retention scope:
- favorite option combinations, which are outside the item-favorites MVP;
- recommendations and frequent items;
- persistent repeat-template library;
- notification opt-in and any marketing or favorite-related sends;
- favorites-based promotions;
- loyalty product/release reconciliation, then any separately approved advanced model.

Broader Growth scope includes:
- Visit history based on `table_session` + booking + closed order, only after the visit/order model is stable.
- Repeat as template Phase 1: selecting one past completed order builds a transient plan only for the active same-venue table context and authorized tab; current menu validation happens before local cart mutation.
- Post-visit feedback: 1-5 rating, tags and optional comment; only after a confirmed visit.
- Simple venue promotions/banners: title, description, active period, terms and visibility/status.

MVP does not include:
- Promo-code limits or discount execution.
- Loyalty stamps/points/cashback.
- Referrals.
- Segmentation/campaign automation.
- Paid placement or promotion boosting.
- Taste quiz, advanced recommendations or AI-driven personalization.
- Phone/email collection.
- Staff tip payments or platform-collected staff tips.

## Target Guest UX

Guest surfaces should present:
- `Избранное` in catalog and venue card, with favorite/unfavorite and a favorite venues list.
- `История` as visits, bookings and closed orders, not a raw technical log.
- `Повторить заказ` as `REPEAT_TEMPLATE`: it validates current venue/menu/options/stop-list availability and requires same-venue table context plus an authorized tab before cart mutation; order creation remains a later explicit flow.
- `Оценить` only after confirmed visit/order close signal.
- `Акции` with clear period, terms and whether the promotion is informational only or backed by a real discount engine.
- Notifications only after `OPT_IN_NOTIFICATION`; unsubscribe must be visible wherever marketing opt-in is offered.

## Venue UX

Venue Owner/Manager manage `Акции`:
- create simple `VENUE_PROMOTION` records with title, description, period, terms, visibility/status;
- pause/archive promotions;
- see only honest status/copy for promotions that are informational only.

Closed feedback slice:
- Owner/Manager sees the own-venue feedback aggregate/list and can manually open `VENUE_CHAT` follow-up for ratings `1..3`; Staff does not see this area or action.
- Owner alone edits `Ссылка для отзывов`; Telegram bot and Venue Mini App use the same backend setting/source of truth.
- Settings helper: `Где взять ссылку: откройте карточку заведения в Яндекс.Картах, нажмите «Поделиться» и скопируйте ссылку. Если у вас есть доступ к Яндекс Бизнесу, лучше взять ссылку на форму отзывов в разделе «О компании» → «Промоматериалы».`
- Ethical hint: `Не обещайте скидки или бонусы за отзыв и не просите поставить конкретную оценку.`

Rules:
- Do not promise automatic discounts if there is no promo engine/accounting path.
- Terms, active period and status are required before a promotion is guest-visible.
- Staff does not manage growth campaigns.
- Promotion notifications require guest opt-in and frequency limits.

## Platform UX

Platform may moderate growth monetization later, but it is not required for MVP:
- Paid placements and promotion boosting are future/advanced.
- If paid placement exists later, it must be clearly labeled as advertising/promoted placement.
- Paid placement depends on Platform billing, moderation, analytics and dispute handling.
- Future analytics: favorite rate, repeat visit rate, promo view/redeem, review completion, opt-in/unsubscribe and abuse/rate-limit indicators.

## Dependencies And Blockers

- Growth implementation depends on stable visit/order history.
- Visit/order history foundation is stable enough for follow-on Growth MVP blocks; repeat/history still depend on active order scoped by `table_session` / `tab` according to `docs/ORDER_SESSION_TAB_CORE.md`. Favorite venues do not require table context.
- Repeat Phase 1 uses current menu availability, stop-list and selected-option IDs/prices through the shared resolver; persistent template storage remains out of scope.
- Feedback depended on a correct close visit/order signal; that dependency is satisfied by the staging-smoked History visit model and remains regression-critical.
- Preorder depends on booking lifecycle from `docs/BOOKING_LIFECYCLE.md`; `VisitRepository.getVisitCount()` exists, while eligibility/price/cutoff/fulfillment policy remains open.
- Paid placement depends on Platform billing, moderation and analytics.
- Cashback/points/flexible loyalty must not be implemented before a correct financial model and discount accounting.
- Promo codes require limits, abuse controls, accounting and the shared Promotion Compatibility
  Policy for conflicts with manual discounts/loyalty.

Target growth events after implementation:
- `favorite_venue_added` / `favorite_venue_removed`;
- `visit_recorded`;
- `repeat_template_created` / `repeat_template_applied`;
- `feedback_submitted` for the History-only internal feedback MVP; `feedback_requested` remains disabled/future;
- `promotion_viewed`;
- `promo_code_copied` / `promo_code_redeemed`.

These events are future/partial until the corresponding growth features are implemented and smoked. Favorites events remain a follow-up because the current idempotent repository contract does not prove a real insert/delete transition without refactoring; duplicate mutations must not emit false events. `feedback_submitted` is the implemented History-only exception; `feedback_requested` stays disabled/future.

## Privacy And Anti-Abuse

- The bot may send marketing messages only to users who already started a dialog with the bot.
- Promo/retention notifications require explicit opt-in.
- Every marketing channel needs frequency limits and unsubscribe.
- Do not collect phone/email for MVP retention.
- Feedback can be submitted only from the current guest's own visible completed History visit.
- Repeat plan can be built only from the current guest's own visible completed order, for an active same-venue table session and a personal or joined shared tab. Prices, availability and option validity are server-owned; foreign visits/orders keep the 404 style.
- Low rating must not expose a public review link. A `5/5` link is optional, validated, venue-configured and opened only by an explicit guest click.
- Feedback follow-up is a manual Owner/Manager `VENUE_CHAT` action. It must not create a support ticket, send an automatic Owner message or post to staff-chat.
- Referrals require anti-abuse, reward limits and fraud monitoring; not MVP.
- List cards, notifications and analytics must avoid unrelated PII, raw Telegram payloads, initData, secrets and provider payloads.
- Staff profile/today-shift public data must follow `docs/STAFF_PROFILES_SHIFTS_TIPS.md`: no public phone/email by default, no raw Telegram username without explicit opt-in and no guest exposure of `linked_user_id`.

## History Foundation Regression Checklist

1. New guest sees empty History state.
2. Closed order appears in History.
3. Old closed order with no discounts/options opens detail.
4. Detail shows positions and total.
5. Missing `promotionDiscounts`, options or note does not crash the UI.
6. Booking-only `SEATED` visit can show safe copy if no order lines exist.
7. `CANCELED`, `NO_SHOW`, `EXPIRED`, `PENDING` and `CHANGED` bookings do not appear as visits.
8. `← Назад к истории` returns to the History list.
9. Telegram BackButton inside detail returns to the History list.
10. Real 404/error shows `Не удалось загрузить детали истории.`.
11. Foreign detail returns 404; guest does not see another guest's personal tab/order detail; shared-tab-only member does not see чужие personal/order details.
12. Booking `SEATED` + order closed does not double-count the same real visit where merge/dedup applies.

## Post-Visit Feedback Regression Checklist

1. Eligible closed-order, booking-only `SEATED` and merged visits show `Оценить визит`; non-seated booking outcomes do not.
2. Guest submits rating `1..5`, up to five allowed tags and an optional comment from History detail only.
3. Successful submit shows `Спасибо, отзыв сохранён.`; low rating shows the venue-feedback helper. Duplicate submit returns the existing feedback and does not overwrite it.
4. Foreign/hidden/non-existent visit feedback is rejected with the existing safe not-found/denial style.
5. Booking-only `SEATED` detail keeps `Посещение по брони. Заказов в этом визите нет.` and adds `Можно оценить бронь, встречу и обслуживание.`
6. After manual `5/5`, the guest sees `Спасибо за высокую оценку!`; `Оставить отзыв на Яндекс.Картах` appears only for a configured safe URL.
7. Clearing the public review URL removes the CTA; there is no broken button, auto-redirect or public CTA below `5/5`.
8. Owner sees the settings helper and ethical hint; only Owner can edit the shared Bot/Mini App public review URL.
9. Guest `1/5` appears in Venue Feedback; Owner/Manager can use `Связаться с гостем`, while Staff cannot see the feedback area/action.
10. Follow-up opens the exact `VENUE_CHAT` with visible feedback context. An active thread is reused with new context; a closed/resolved old thread results in a new active thread.
11. No personal message is sent until Owner/Manager explicitly writes; the guest receives that manual reply in `Чаты`, not Support.
12. Feedback submit/follow-up creates no support ticket and no staff-chat notification.
13. `VisitFeedbackWorker`, scheduled Telegram prompts, marketing push and automatic Yandex redirect remain disabled.

## Acceptance / Smoke Checklist

Guest Favorites Phase 1 staging smoke (`PASSED`):
1. Add/remove favorite from Mini App catalog.
2. Add/remove favorite from Mini App venue detail.
3. Account shows the venue-only `Избранные заведения` list and open/book/ask/remove actions.
4. Empty favorites shows `Пока нет избранных заведений. Добавляйте их из каталога или карточки заведения.`
5. Two authenticated accounts have isolated favorite state.
6. Hidden/suspended or subscription-blocked venue disappears without disclosure while its favorite row is preserved.
7. Republished/restored venue reappears without recreating the favorite row.
8. Bot-created favorite is visible in Mini App and Mini App-created favorite is visible in Bot.
9. Telegram Profile entrypoint opens the current user's favorites; empty state works.
10. Existing Telegram Catalog entrypoint opens the same list.
11. Back returns to Profile or Catalog according to the entrypoint.

Repeat as Template Phase 1:

- automated state: `MVP IMPLEMENTED / LOCAL VALIDATION PASSED`;
- environment-dependent manual state: `BLOCKED_BY_ENVIRONMENT`;
- canonical prerequisites, scenarios, cleanup and closure criteria:
  [`REPEAT-MANUAL-001`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#repeat-manual-001);
- do not use `STAGING-SMOKE-PASSED` until that record is closed.

Simple Venue Promotions Phase 1 staging smoke (`PASSED`):

1. Owner/Manager management API and Mini App create/edit/status/archive flows use the existing repository.
2. Staff and foreign-venue access are denied.
3. Guest venue detail exposes only current `ACTIVE` promotions for an available venue.
4. Draft, paused, archived, future and expired promotions remain hidden.
5. GitHub Actions were green; staging deploy and manual cross-surface smoke passed.

Broader Growth smoke remains future:

1. Post-Visit Feedback regression checklist above remains green.
2. Notifications require opt-in and can be disabled.
3. Paid placement label is visible if/when paid placement is implemented.

## Status Summary

- Growth/retention: `SPEC UPDATED / PARTIAL-FUTURE`.
- Visit/order history foundation: `DONE / MVP / STAGING-SMOKE-PASSED`.
- History detail legacy order compatibility: `DONE`.
- Full base item historical snapshotting: `FUTURE/FOLLOW-UP` if a later audit still finds gaps beyond the current safe rendering.
- Favorite venues Phase 1: `DONE / MVP / STAGING-SMOKE-PASSED`. Menu-item favorites in Bot and Guest Mini App have separate local acceptance under `GROWTH-FAVORITE-MENU-001`.
- Repeat as Template Phase 1: `MVP IMPLEMENTED / LOCAL VALIDATION PASSED / DEFERRED MANUAL SMOKE`; [`REPEAT-MANUAL-001`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#repeat-manual-001) remains open. Persistent template library remains `FUTURE`.
- Simple Venue Promotions Phase 1: `DONE / MVP / STAGING-SMOKE-PASSED`.
- Venue Promotions Current/Archived Tabs UX: `VENUE PROMOTIONS LIST / CURRENT AND ARCHIVED TABS UX / DONE / MVP / STAGING-SMOKE-PASSED`.
- Executable Promotions Phase 2 / Happy Hours Percent: `DONE / STAGING-SMOKE-PASSED`.
- Gift parity: `GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT`; CI/staging gate remains open.
- Promotion lifecycle status audit: `DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED`; this closes only status/archive lifecycle audit, not the broader dangerous-action audit.
- Promotion creation audit: `DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP / STAGING-SMOKE-PASSED`; this closes only committed parent creation audit, not configuration edits, media or broader dangerous-action audit.
- Promotion effective state clarity: `PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP / STAGING-SMOKE-PASSED`; lifecycle status remains authoritative and is not rewritten by time.
- Reviews/post-visit feedback: `DONE / MVP / STAGING-SMOKE-PASSED`.
- Manual `5/5` public review link CTA: `DONE / MVP`; automated review prompts and public review automation remain `FUTURE / disabled`.
- Low-rating manual follow-up through exact `VENUE_CHAT`: `DONE / MVP`; Platform feedback analytics dashboard remains `FUTURE`.
- Nth Hookah loyalty: the approved paid lifecycle, frozen terms and exact-unit closed/multi-unit compensation are LOCAL IMPLEMENTED / REVIEW PENDING; promised discounts are honored as venue-funded bonuses. Points/cashback/tiers and referrals remain future.
- Manual placement management is available in Bot and the Platform and Venue Mini Apps. Charging and automatic boosting remain separate product decisions.
- Visit history foundation: implemented on top of order/session/booking lifecycle; keep privacy, dedup and terminal-status tests in regression.

## Latest Bounded Runtime Block

Guest Favorites Phase 1 is staging-closed. Repeat as Template Phase 1 is implemented and locally validated, while its environment-dependent smoke remains deferred in [`REPEAT-MANUAL-001`](DEFERRED_MANUAL_SMOKE_BACKLOG.md#repeat-manual-001). That open feature-specific production-readiness gate does not block an independent bounded runtime block. Read-only code verification also shows that the previously recommended Order Session Tab Core Hardening is already represented by current table-session active-order uniqueness, tab-scoped guest routes and regression coverage; do not reopen it without concrete regression evidence.

Closed bounded frontend block: **VENUE PROMOTIONS LIST / CURRENT AND ARCHIVED TABS UX / DONE / MVP / STAGING-SMOKE-PASSED**. It partitions the already loaded management response into mutually exclusive accessible `Текущие` and `Архив` panels without counts and changes no backend, lifecycle, audit, pricing, Happy Hours or Gift contract.

Recently closed bounded frontend block: **PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP / STAGING-SMOKE-PASSED**. One Mini App helper derives the displayed badge, current-tab group, explanatory copy and available card actions from the authoritative lifecycle status plus `startsAt`/`endsAt`. `DRAFT`, `PAUSED` and `ARCHIVED` take precedence over time; an expired `ACTIVE` remains editable in `Текущие`, hidden from Guest and ineligible for pricing, and never triggers an automatic status write, audit or background process. `Продлить период` uses the existing update plus authoritative reload. Guest visibility and executable-rule guards remain server-owned and unchanged.

Recently closed bounded runtime block: **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. One `createPromotion` transaction inserts the parent, runs caller-connection `afterInsert`, rereads the parent and ordered rule projection, appends one safe actor-bearing `VENUE_PROMOTION_CREATED`, then commits once. Validation, denial, `afterInsert`, initial-rule, SQL or audit failure produces no success audit and rolls back all create-transaction writes. Configuration edit, schedule/target/reward, media and compatibility audits remain future.

Closed bounded runtime block: **DANGEROUS ACTION AUDIT SLICE / PROMOTION LIFECYCLE STATUS AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**:

- preserves the existing `DRAFT` / `ACTIVE` / `PAUSED` / `ARCHIVED` lifecycle and routes all current Mini App and Telegram status/archive writers through one repository mutation;
- commits parent status, synchronized rule status and one safe actor-bearing audit on the same JDBC connection and transaction, or rolls them all back;
- derives actor/source on the server and writes no success audit for no-op, stale/repeated, denied, invalid/not-found or rolled-back mutations;
- preserves the existing `200` plus authoritative DTO contract for `APPLIED` and `NO_OP`; only
  `STALE` is now a typed safe `409` conflict;
- changes no Guest visibility guard, Happy Hours/Gift calculation, bill/History snapshot or
  compatibility/stacking policy.

Simple Venue Promotions Phase 1 remains `DONE / MVP / STAGING-SMOKE-PASSED`. The audit slice reuses
the current schema and repository with no migration. Promotion configuration edit audit and broader
dangerous-action audit coverage remain future.

Current staging correction: the repeated lifecycle smoke passed for Owner Mini App status/archive,
Manager transition, Staff and foreign-venue denial, Telegram activate/pause/archive, Mini App ↔
Telegram parity, Happy Hours and Gift lifecycle regression, exactly-one audit, no-op without a
duplicate audit, actor/source/action/payload privacy, Guest `ACTIVE`/`PAUSED`/`ARCHIVED` visibility,
Guest catalog/detail availability and cleanup. Guest availability was restored before the repeated
Guest smoke. The historical first failed smoke remains relevant: promotion pause succeeded, a
separate archive request followed, and Guest catalog was unavailable because the subscription was
`SUSPENDED_BY_PLATFORM`. That subscription incident was environmental and is not a promotion
defect.

Current tabs staging evidence passed for default `Текущие`, current/archive partition,
one visible list, mouse and keyboard tabs, pause staying current, archive cancel preserving status,
confirmed archive moving the card after authoritative refresh, archived read-only/no-readiness
behavior, Owner/Manager access, Staff denial, venue-switch isolation, automated empty-state
coverage and cleanup. The management API still returns at most `100` current and `100` archived
records; no totals, counts, pagination, `hasMore`, cursor or all-cardinality completeness is claimed.

Open P2/future remains unchanged: promotion configuration edit audit, audit payload
cardinality/summary policy, archived rule configuration viewer, menu price/archive audit,
`IMPLEMENT_DANGEROUS_ACTION_AUDIT_SLICE_NEXT — STAFF ROLE / REMOVAL AUDIT` (it begins with the
target-audit-identifier privacy gate and stops before runtime changes if no allowed identifier
exists; see `docs/SECURITY_RBAC_MATRIX.md` and `docs/UPDATED_PRODUCT_AI_ROADMAP.md`), force-close/
session audit, broader audit viewer and Promotion Compatibility Policy; plus pre-loading empty-state
correctness, duplicate promotion-ID reconciliation between current/archive queries, a non-color
selected-tab indicator, complete ArrowLeft/End/roving-tabindex e2e coverage and pagination/total/
`hasMore` only when real cardinality requires it.

## Executable Promotions Phase 2

Status: **EXECUTABLE PROMOTIONS PHASE 2 / HAPPY HOURS PERCENT SLICE / DONE / STAGING-SMOKE-PASSED**.

Implemented bounded behavior:

- existing `VenuePromotionRepository`, `VenuePromotionRuleRepository`, `PromotionRuleEngine`,
  `PromotionApplicationRepository`, `OrdersRepository` and promotion ledger remain the only
  calculation/persistence path; no second promotion engine was added;
- one rule stores normalized weekday windows with inclusive start/exclusive end in the venue
  timezone, alongside a versioned item/category target and percentage `1..100`;
- activation is one server-side Owner/Manager validation for parent lifecycle, target ownership,
  valid non-overlapping windows, percentage and timezone; Staff and foreign venue access are denied;
- preview creates no order, batch, ledger or notification; submit re-resolves current item price,
  selected-option deltas, availability and active session/tab authorization, then recalculates;
- deterministic no-stacking selects one winner per line; a manual item discount is rejected when a
  promotion adjustment exists, while exclusion remains a separate action;
- successful submit stores title, rule/config/target/version, eligible-line pricing, amounts,
  applied time, timezone and dedupe snapshots; replay cannot duplicate the application/adjustment;
- Guest cart, History, Venue bill and staff-chat render persisted original/discount/final facts.

Closure evidence covers required backend promotion/repository/routes/order/Telegram selectors,
Kotlin compile/lint, Mini App production build, deterministic Playwright smoke `71/71`, green
release validation and successful staging smoke for creation/activation, schedules, targets,
current price and option delta, preview/recalculation, immutable bill/History, conflict policy,
RBAC, Bot/Mini App parity and `TEXT_ONLY` regression.

Explicitly out of scope for this first slice: gifts, BOGO, second-item-free, free option/refill,
special fixed price, fixed-amount discount, loyalty/points/cashback, promo codes, birthday and
visit-count rules, referrals, notifications, paid placement/boosting, recommendations, payments,
arbitrary rule builder, multiple promotion stacking, automatic substitution and any change to
`REPEAT-MANUAL-001`.

### Promotion template UX

One server-owned Promotion Rules & Rewards Engine remains the only calculation path. Venue UX
exposes bounded presets rather than one universal Happy Hours form:

1. `TEXT_ONLY` — информационная акция.
2. `HAPPY_HOURS_PERCENT` — скидка по расписанию.
3. `GIFT_WITH_ITEM` — подарок при покупке.
4. BOGO / X+Y — later.
5. Специальная цена — later.
6. Бесплатная option/refill — later.

Schedule, targets, no-stacking resolution, preview, submit recalculation, ledger and History are
shared. Happy Hours stays a schedule-based percentage preset and does not become a container for
gift or future reward mechanisms.

### Implemented bounded slice — GIFT_WITH_ITEM Bot/Mini App parity

Status: **GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT**.

Implemented runtime evidence:

- existing `VenuePromotionRuleRepository`, `PromotionRuleEngine`, `OrdersRepository`, promotion
  adjustments, applications and reward-link ledger remain the only rule, calculation and
  persistence path; no migration or second engine was added;
- the shared server contract exposes `NO_GIFT`, `FIXED_GIFT_AVAILABLE`,
  `GIFT_CHOICE_REQUIRED`, `GIFT_UNAVAILABLE`, `GIFT_SKIPPED` and `GIFT_SELECTED`, with client
  decisions limited to `ACCEPT_FIXED`, `SELECT_ITEM` and `SKIP`;
- Venue Owner/Manager manage a draft-first `Подарок при покупке` preset with item/category
  trigger, fixed/selectable reward, date range, venue-timezone weekday windows and lifecycle;
  Staff is hidden and denied;
- Guest Mini App and Telegram render the same server-owned offer, require explicit confirmation or
  selection, support skip, never submit trusted price/discount facts and preserve normal cart
  confirmation before order creation;
- preview creates no order, batch, reward line, adjustment, application, reward link or
  staff-chat event. It returns a 10-minute HMAC-SHA-256 opaque token derived from the existing
  server secret with `gift_decision/v1` domain separation, purpose `gift_decision` and audience
  `hookah-order-submit`. The signed scope binds user, venue, table session, tab, canonical cart
  fingerprint, promotion/rule/version and offer type without financial amounts;
- the canonical fingerprint is server-owned and deterministic over venue/session/tab,
  order-independent menu items and quantities, sorted selected option IDs, normalized note/comment
  and promotion context. Submit verifies signature, purpose, audience, expiry and full scope before
  recalculating current venue time, lifecycle, schedule, trigger/options, deterministic winner,
  allowlist, required-option support, reward availability/current price, session/tab authorization
  and idempotency inside one transaction. Legacy unsigned gift choice/skip input fails closed;
- stale scope changes no financial state and returns
  `Корзина изменилась. Проверьте подарок ещё раз.`;
- at most one gift is persisted per submitted batch. Multiple triggers do not multiply it, reward
  lines cannot receive Happy Hours or manual discount, trigger lines with an active linked reward
  cannot receive manual discount, and fixed/selectable unavailable states never cause silent
  substitution;
- the reward line snapshots current original price, quantity, 100% adjustment, final zero,
  currency, promotion title, rule/type/version and selected item. Trigger/reward linkage and
  persisted facts drive Guest History, Venue bill and idempotent replay after later promotion/menu
  edits;
- canceling an unavailable trigger and excluding a trigger acquire deterministic
  order/batch → trigger → linked reward → link/application locks and atomically transition the
  active linked reward. Repeat operations and already inactive rewards are safe; reward-only
  cancellation/exclusion remains one-way. Rollback preserves the original bill, and application,
  link and immutable snapshots are never deleted. Guest/Venue bills, History and staff-chat use
  the same committed facts;
- Mini App LocalStorage remains a UX cache scoped by user, venue, table session, tab, canonical
  cart fingerprint and token expiry, and is cleared on account/venue/session/tab/cart changes.
  Telegram `ConcurrentHashMap` state also remains UX-only; amount-free tagged callbacks bind to one
  offer context and stale or missing bindings fail safely. Fresh resolver/router tests submit
  serialized fixed/selectable/skip decisions through the production repository path.

Local evidence: `PromotionRuleEngine` 37/0, `VenuePromotionRepository` 27/0,
`VenuePromotionRoutes` 9/0, signed-token tests 6/0, `GuestOrderRoutes` 51/0,
`VenueOrderRoutes` + `VenueOrdersRepository` 54/0, `GuestVisitRoutes` 6/0,
`VisitRepository` final 16/0 after one detected and fixed initial failure,
`TelegramBotRouter` 503/0 and real PostgreSQL concurrency 6/0 with
`JAVA_TOOL_OPTIONS=-Dapi.version=1.44` passed with skipped=0. Kotlin lint/compile, Mini App
production build and deterministic Playwright smoke `83/83` passed. GitHub Actions and staging
cross-surface smoke remain required before release; this slice is not `STAGING-SMOKE-PASSED`.

Exact out of scope: BOGO / X+Y, second-item-free, free option/refill, fixed-amount discount,
special price, cross-visit or cross-batch accumulation, loyalty, promo codes, notifications, paid
placement, payments/Stars/crypto, arbitrary rule builder, automatic substitution, multiple gift
rewards and changes to Repeat or `REPEAT-MANUAL-001`.
