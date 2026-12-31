# Product Spec v1 — Telegram Hookah Platform (Multi-tenant)

## Guest website · HT-WEB-003

The standalone entry in the existing Mini App build offers venue discovery, a public menu,
personal bookings, account access and a separate staff entry. The host may share an issued
`/v/<slug>`. Public reads require no login. For a remote reservation use a
[full personal account](UNIFIED_ACCOUNT.md) and the [existing booking lifecycle](BOOKING_LIFECYCLE.md).
Staff confirmation of a physical table remains necessary for browser ordering through QR/NFC.
Browsing or booking cannot establish a visit, change the active venue of an existing visit, move
a basket or open a bill. A Telegram account is optional.

## One account across guest and staff channels · HT-WEB-001

The [account and integration contract](UNIFIED_ACCOUNT.md) covers optional guest sign-in,
new browser accounts and verified links to existing Telegram users. Identity and current
venue authority are separate. Personal history must never authorize work, change staff roles
or move anyone else's balances. A browser guest may order without a permanent profile after confirmation
by staff. Saving a visit is voluntary and grants history only. See the
[table contract](ORDER_SESSION_TAB_CORE.md) and [account contract](UNIFIED_ACCOUNT.md#сохранение-браузерного-визита).

## Browser access for staff · HT-WEB-001 stage 2

The same backend and internal user can serve Telegram and a standalone staff browser. The
[staff access contract](WEB_STAFF_AUTH.md) specifies enrollment, personal access outside work,
work credentials, recovery and revocation. Browser access is opt-in. The
[staff entry point](VENUE_OPERATIONS.md) uses the same Mini App build. Anonymous browser
guests remain separate work.

People with an existing Telegram identity may enroll their first passkey in a system browser
without a password. A fresh Mini App launch, explicit code comparison and approval, and WebAuthn
user verification in the bound browser are required. The three-minute link cannot sign anyone
in. Existing browser credentials require the normal protected account flow for additional keys.

## Automatic venue time zone

Bot and Mini App use the same server catalogue to resolve the venue’s country, city and optional
region to an IANA time zone. Venue creation and city edits persist location and time zone in one
transaction. Address, contact, name and description edits keep the existing zone. Unknown and
ambiguous locations prompt for a correction or region. There is no manual time-zone input.

An unpublished draft can move to another zone before it has time-zone-dependent records. Once
a venue has operated or has dependent records, self-service changes are permitted within the
saved zone. A change that would replace its zone is refused with support guidance and the
current card and history are preserved. Existing time zones are preserved by the migration.
See [Venue operations](VENUE_OPERATIONS.md#automatic-venue-time-zone).

## Cross-platform access

A staff member with the same identity, venue and permissions must have the same business
actions and see the same server state on supported desktops, tablets and phones. This covers
off-duty access, work sessions, ordering, settlement and handoff between the standalone
browser and Telegram Mini App. Keep the same tenant boundaries, revocation, privacy and
protection against duplicate writes on every platform.

Support current stable browsers on widely used, supported OS versions.

| Platform | Required clients |
| --- | --- |
| macOS | Safari, Chrome, Yandex Browser, Firefox |
| Windows | Chrome, Edge, Yandex Browser, Firefox |
| iPhone (iOS) | Safari, Chrome, Yandex Browser |
| iPadOS | Safari, Chrome |
| Android | Chrome, Yandex Browser, Samsung Internet, Firefox |
| Telegram Mini App | Telegram on macOS, Windows, iOS and Android |

System prompts may differ. The standalone browser must support enrollment, login and
recovery with a password and mandatory TOTP when passkeys or biometrics are unavailable.
Keep account verification and session rules intact. Telegram keeps its own launch and
authentication contract. Use the [cross-platform acceptance matrix](TESTING_QA_SMOKE_STRATEGY.md#cross-platform-acceptance)
to record actual coverage separately from this support requirement.

## Analytics & Statistics implementation boundary

Stage 1 domain facts: **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS** (owner-supplied review).
Stage 2 shared read models and versioned Venue/Platform GET APIs: **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS**.
Stage 3 Venue UI, including the ISO money correction: **LOCAL IMPLEMENTED / INDEPENDENT REVIEW PASS**; existing OWNER/MANAGER statistics use
the v1 API, calendar periods, exact currency values and explicit coverage (`VENUE_OPERATIONS.md`).
Stage 4 Platform UI: **LOCAL IMPLEMENTED / REVIEW PENDING**; the existing Platform Owner analytics entry
uses v1 UTC aggregates, five groups, exact invoice money and explicit coverage (`PLATFORM_COCKPIT.md`).
Overall block: **LOCAL / FINAL INTEGRATION REVIEW PENDING**. All stages are unpublished. D1–D4 are approved; formulas,
period/timezone/coverage and truthful unavailable states live in `ANALYTICS_EVENTS.md`.
Current Venue today/7d/30d API stays compatible. No publication or production-readiness claim.


Nth Hookah loyalty (`HT-GROWTH-LOYALTY-PRODUCTIZE-001/002/003`, feature
`GROWTH-LOYALTY-PRODUCTIZE-001`): **LOCAL IMPLEMENTED / REVIEW PENDING**. The approved paid-sale,
RESERVED/confirmed-issue lifecycle includes exact paid-unit correction in closed multi-unit bills.
The original bill/receipts and promised discount stay intact; an underfunded reserved/issued
promise becomes a venue-funded bonus, without debt, negative balances or consuming other rewards.
Split bills qualify independently after full payment and fulfillment. Actual compensated issue
creates one noncash expense fact. The management loyalty overview shows these expenses separately
from cash receipts. Accounting and checkout remain authoritative. See `GROWTH_RETENTION.md`
for legacy preservation, permissions, explanations and validation/release limits.

Current implementation/release reconciliation: 2026-11-09, `HT-PRODUCT-DOCS-RECONCILIATION-01`.
See [roadmap Section 13.0](UPDATED_PRODUCT_AI_ROADMAP.md#130-current-evidence-boundary--2026-11-09).
Main through PR #256 and reported staging V133 include halls/seating/table booking, accounting/auto-open,
publication/personal links and Guest loyalty reads. Dated local-candidate wording below is not a
current integration/deploy blocker; feature-specific live acceptance remains separate and open.

VENUE-DASHBOARD-001 / Alerts are merged in main through PR #256 and, according to the
owner-supplied HT70 release report, installed on staging at
`07a78d7cdb01af795de9ec36b268c4f240158088`, PostgreSQL Flyway V133, technical smoke PASS.
Real Telegram/device smoke, including sound, remains **OPEN**. This task performs no server or
device actions; that release SHA is metadata, not the local implementation HEAD/BASE.

`MENU-DESCRIPTIONS-001` / `MENU-FEATURED-001` are **LOCAL IMPLEMENTED / REVIEW PENDING**
under `HT-MENU-DESCRIPTIONS-FEATURED-01-R1`: optional normalized descriptions up to 500 code points;
manual own-venue ordered selection of at most six existing items.
`HT-MENU-DESCRIPTIONS-FEATURED-FIX-01` adds version CAS + durable operation-id replay and explicit
description-edit intent; current saved state wins over historical successful operation output.
OWNER/MANAGER author through
MENU_MANAGE; Guest/Bot read plain text and current available recommendations. Existing ordering,
options, prices, historical bills and accounting are unchanged. See the
[canonical menu contract](MENU_OPTIONS_STOPLIST.md#item-descriptions-and-manual-recommendations--ht-menu-descriptions-featured-01-r1).
No item-media, automatic rankings, paid placement or AI descriptions are included.

## Product summary
A single Telegram bot + Telegram Mini App (WebApp) that serves many hookah lounges (“venues”) without code changes per new venue.
Guests can browse a catalog, book a visit, and in-venue scan a table QR to open the Mini App, view menu, place orders and call staff.
Venue OWNER/MANAGER/STAFF users manage their own venue according to runtime `venue_members` permissions: tables/QRs, structured menu/options and separate information media, stop-list, bookings, staff roles, and order processing.
Platform Owner manages onboarding of venues, venue OWNER invitations/revocation, lifecycle (publish/hide/suspend/archive/delete), subscriptions (trial/prices), support and analytics.
The Owner Bot and the local Venue Mini App publication flow share a server check and an
Owner-only `DRAFT → PUBLISHED` operation. Venue Mini App exposes the flow under Settings → Venue
Card; staging and Telegram acceptance for this change remain pending (`VENUE-OWNER-PUBLISH-UX-001`).

Hookah_Tootah — платформа управления заведениями. Первый законченный профиль — кальянные.
Кафе и рестораны идут следующим продуктовым этапом. Компьютерные клубы остаются возможным
отдельным направлением, веб-версия обсуждается. Себестоимость, склад, расширенная CRM и
интеграции планируются отдельными объёмами.

Owner-approved strategic direction: stabilize and launch the current Telegram Bot + Mini App product first, then gradually develop an independent Web version and separate iOS/Android apps. Telegram remains the starting and an additional channel.
This does not expand the current MVP; implementation, timing, technologies, budget and sequencing require separate decisions. The deferred work is tracked as `PRODUCT-INDEPENDENT-CLIENTS-001` in [the master roadmap](UPDATED_PRODUCT_AI_ROADMAP.md).

Assistant layer source of truth:
- The [existing assistant and its readiness gates](UPDATED_PRODUCT_AI_ROADMAP.md#8-ai-roadmap-integrated-with-product-roadmap) cover the current Owner/Manager tools for same-venue diagnostics, read-only summaries and drafts. Server-side RBAC, venue isolation and audience checks apply to every tool and response. Staff is denied today. Venue Mode and Platform Mode retain their existing permissions. The four communication scenarios keep their own participants, state and notification policy.
- The approved direction is readiness of the existing assistant, then public guest discovery inside the main Bot/Mini App. Guest Mode, Staff and other channels require separate decisions. Future confirmed actions use existing domain handlers with fresh authorization and explicit confirmation of the exact parameters. The model has no authority to write, publish or perform financial operations. Normal workflows remain available with AI off.
- The [seven delivery packages](UPDATED_PRODUCT_AI_ROADMAP.md#5-unified-delivery-program) connect these gates to the existing product inventory. The roadmap distinguishes implemented behavior, future proposals, technology candidates and open decisions. No package expands the MVP by itself.

Order/session/tab source of truth:
- Canonical `TABLE_SESSION`, `ACTIVE_TABLE_ORDER`, `ORDER_BATCH`, `TAB`, bill/request/close and visit-history foundation model is `docs/ORDER_SESSION_TAB_CORE.md`.
- Current runtime docs say the old active-order-by-physical-table risk is closed; future work must keep current-vs-target gaps explicit.

Analytics/events source of truth:
- Canonical analytics events, audit/event boundaries, KPI formulas, dashboards and privacy rules are tracked in `docs/ANALYTICS_EVENTS.md`.
- Analytics events are not source of truth for operations; domain tables remain authoritative.

Menu/options/stop-list source of truth:
- Canonical `MENU_CATEGORY`, `MENU_ITEM`, `OPTION_GROUP`, `OPTION_VALUE`, `STOP_LIST`, `SHIFT_CHECK`, media, featured/top-list, availability validation and menu permissions are tracked in `docs/MENU_OPTIONS_STOPLIST.md`.
- Structured menu is the source of truth for orders; `Фото-меню` / PDF media is view-only.

Venue media storage/upload source of truth:
- Canonical info-section media storage, upload, delivery, lifecycle, Bot/Mini App bridge and first
  bounded runtime slice are tracked in `docs/MEDIA_STORAGE_UPLOAD.md`.
- New PDF structural parsing runs only in the OS-limited `pdf-worker` from the same admitted image,
  with fail-closed Unix IPC and no backend fallback; see `MEDIA_STORAGE_UPLOAD.md`
  (`HT-VENUE-PDF-ISOLATED-WORKER-01`). Local proof requires independent review and staging admission.
- Venue information JPEG/PNG/PDF direct Mini App upload is deployed on the owner-selected private
  staging R2 bucket, using `venue-info/` and the existing metadata registry. PDF Inline UX is
  `USER_CONFIRMED_PASS / STAGING-SMOKE-PASSED` on release
  `099a5b7a9ab3d8e9a03b352daf548b5858d056ec`, with owner-confirmed iPhone acceptance on 2026-11-01.
  The production profile and local recovery procedure are documented in `PRODUCTION_PILOT.md`.
  Live production admission, operator restore acceptance, physical cleanup and unreported R2/device/error cases remain open; no container filesystem storage is authorized. See the bounded evidence and
  contract in `MEDIA_STORAGE_UPLOAD.md` and `TESTING_QA_SMOKE_STRATEGY.md`.

Security/RBAC source of truth:
- Canonical roles, scopes, permissions, surface parity, dangerous actions and current-vs-target gaps are tracked in `docs/SECURITY_RBAC_MATRIX.md`.
- Server-side RBAC is the source of truth. UI hiding, Telegram keyboards, QR/table tokens and tab invite tokens are never authority by themselves.
- Staff membership mutation status is **DANGEROUS ACTION AUDIT SLICE / STAFF ROLE AND REMOVAL
  AUDIT / DONE / MVP / STAGING-SMOKE-PASSED**. This closes only Owner-authorized same-venue role
  change/removal audit; the broader dangerous-action audit remains partial.

Venue operations source of truth:
- Canonical Venue Mode operating model for dashboard, orders, batches, tabs/bill, staff calls, bookings, menu/stop-list, tables/QR, staff/invites, staff-chat, settings and stats is tracked in `docs/VENUE_OPERATIONS.md`.
- Venue Mode is the source of truth for operations; staff-chat is notification/radar/shortcut only.

Staff profiles, Today Shift, Staff Schedule and staff tips source of truth:
- Canonical `STAFF_PROFILE`, manual `SHIFT_TODAY`, optional `STAFF_SCHEDULE` and future `STAFF_TIP`
  model is tracked in `docs/STAFF_PROFILES_SHIFTS_TIPS.md`.
- `STAFF PROFILES + TODAY SHIFT PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED`;
  `STAFF OPERATIONS SLICE A / MANAGER PARITY + SHIFT TIME DEFAULTS / DONE / MVP /
  STAGING-SMOKE-PASSED`; `STAFF IDENTITY LINKING UX + DUPLICATE PREVENTION / DONE / MVP /
  STAGING-SMOKE-PASSED`; `STAFF SCHEDULE PHASE 1 / DONE / MVP / STAGING-SMOKE-PASSED`; and
  `STAFF SCHEDULE / CANCELED SHIFT RESTORE + BULK ASSIGNMENT / DONE / MVP /
  STAGING-SMOKE-PASSED`. Green Actions, staging deploy and manual smoke are complete for those
  previously closed slices.
- `STAFF OPERATIONS SLICE B / OPTIONAL TEAM AND SCHEDULE MODULE / GUEST MANUAL OR SCHEDULE SOURCE /
  DONE / MVP / STAGING-SMOKE-PASSED`. OWNER and MANAGER
  manage the own-venue module through the narrow `STAFF_MODULE_SETTINGS_MANAGE` permission; this
  does not grant MANAGER broad `VENUE_SETTINGS`. Master-off retains memberships, invites, roles,
  profiles, shifts, nested settings and audit history, and leaves core venue operations available.
  Guest/Preview returns no team when master or Guest visibility is off; otherwise `MANUAL` keeps
  explicit Today publication and `SCHEDULE` selects only current active public presence with no
  MANUAL fallback or future/private schedule fields. Green GitHub Actions, staging deploy,
  PostgreSQL V121 application and the bounded manual staging smoke are complete. Detailed disable,
  RBAC/privacy, migration, test, rollout and semantic forward-fix rollback contracts remain
  canonical in the staff document.
  Staff tips and any payment provider/direct payout path are future and require separate
  legal/product decision.
- Staff photos: local direct OWNER/MANAGER upload/replace/delete now includes protected linked
  cards; STAFF has own preview only. Successful upload atomically becomes current without consent
  or a publish request. Card/Guest/Today visibility and all non-photo permissions are unchanged.
  This supersedes the former UX08 consent model; old private candidates stay private and existing
  active photos survive without a data migration. Owner-confirmed partial iPhone acceptance covers
  successful upload, OWNER/MANAGER, STAFF mutation denial and no consent/publish. Guest display
  (venue unpublished) and physical R2 cleanup deletion remain unverified; full UX08 is open.
  See `MEDIA_STORAGE_UPLOAD.md`. Public-card PDF/images are a separate direct Settings/card flow
  under the selected staging R2 contract, with the bounded PDF iPhone acceptance above; the Bot
  guide remains a fallback. Broader live media acceptance and production admission remain open.

Booking lifecycle source of truth:
- Canonical booking flow, queue, status state machine, hold/deadline, reminders, booking chat, support routing, analytics and RBAC rules are tracked in `docs/BOOKING_LIFECYCLE.md`.
- Booking `Открыть переписку` opens `BOOKING_CHAT` / `Чаты`; booking problems use `SUPPORT_TICKET` only through verified booking or venue context.

Telegram fallback and staff-chat source of truth:
- Canonical Telegram bot entrypoints, QR `/start`, fallback order, bot staff-call, staff-chat link/test/unlink, notification policy, callback security and Telegram/Mini App parity are tracked in `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md`.
- Telegram bot and staff-chat are interaction surfaces. Backend domain tables and Mini App/Venue Mode remain source of truth; staff-chat is radar/shortcut only.

Public-pilot Telegram admission source of truth:
- `ALLOWLIST` remains exact, fail-closed implementation/test compatibility, but its operational
  isolated-smoke role is superseded and has no current normal-staging, public-pilot, rollback or
  V126 authorization. `PRODUCT` is the explicit public-pilot mode; `UNRESTRICTED` is not a staging
  shortcut.
- In `PRODUCT`, any structurally valid positive private Telegram identity with matching actor/chat,
  and any normally signed and fresh positive Mini App identity, may enter the product as Guest.
  No static manifest entry is required and absence of venue/platform membership remains Guest.
- Any previously unknown Telegram user may preview and accept a valid active invite. The invite's
  persisted venue, role, TTL, revoked/used state and one-time/concurrency checks are authoritative.
  Platform Owner may invite a new Venue Owner; that active Owner may invite Staff or Manager only
  into an own authorized venue. No acceptance grants another venue or Platform Mode.
- Venue and Platform routes re-check membership/RBAC server-side on every request. Group traffic is
  limited to one-time authorized staff-chat linking and current linked-venue operations. Private
  and group outbound recipients come from current validated/product records or the exact active
  venue staff-chat link, never a global static user-ID list.

Identity-gated migration maintenance source of truth:
- `docs/V126_STAGING_CUTOVER_CONTRACT.md` is the single PostgreSQL V126 policy/state-machine
  authority. `scripts/v126-cutover.sh` is the only command authority, and
  `scripts/test-v126-cutover.sh` is its static/fixture test authority. Product and general runbook
  documents do not define a second execution sequence.
- The sequencer enforces exactly 20 predecessor-bound states through immutable intents/receipts and
  separate Gate A/B/C authorizations. Each receipt has an exact state-specific artifact inventory
  and replays its real operation log; remote action is reachable only through the internal
  run/script/intent-bound stdin envelope, not a public helper. Baseline content-binds the restricted
  database/identity files, exact-release Compose/maintenance/admission sources, the complete
  staging `.env` bytes and the ordinary Caddyfile bytes. Every dependent remote action rechecks the
  applicable immutable baseline or completed maintenance/Caddy receipt; only the exact inverse-
  reconstructable partial maintenance or Caddy transition at its bounded recovery predecessor is
  accepted. The sequencer never builds an image, keeps transfer separate from one-start/restart-
  disabled backend startup, activates Caddy before creating the drain marker and exposes only
  bounded pre-V126, post-V126-stop and full-DR-prerequisite recovery branches.
- `PRODUCT` remains the normal public-pilot policy. `STAGING_MAINTENANCE_MODE=OFF` is the default and
  maintenance identity lists have no authorization effect in that state. The overlay is temporary
  migration protection, not user management and not a replacement for invitations, memberships or
  RBAC.
- A separately reviewed `V126_SMOKE` start fails closed unless its restricted user/chat identity
  sets are exact, canonical, nonempty and internally consistent. The values are restricted
  operational evidence stored outside Git. Enabling or disabling the overlay requires a controlled
  backend start; there is no hot reload.
- An admitted maintenance identity still enters only through the ordinary PRODUCT contract. Private
  Telegram actor and chat must be the same allowed positive identity; staff groups must be exact
  allowed negative chats and retain linked-venue/actor/RBAC checks. Validated Mini App and JWT
  subjects are rechecked before domain work on every request. Maintenance admission never grants a
  venue role or Platform authority.
- During the overlay, excluded Telegram ingress is state-free and protected HTTP traffic receives a
  generic `503`. Excluded outbox rows are not claimed or changed, and direct Telegram calls cannot
  bypass the same recipient decision. Operator health/version reads and static Mini App assets may
  remain readable, but provide no stateful capability.

Testing/QA source of truth:
- Canonical local validation, GitHub Actions expectations, change-type test matrix, staging smoke policy, manual smoke suites and failure reporting format are tracked in `docs/TESTING_QA_SMOKE_STRATEGY.md`.
- Runtime changes must use area-appropriate checks; docs-only changes do not require staging deploy.

Deployment/runbook source of truth:
- Canonical release model, staging deploy command, environment inventory, migrations runbook, rollback policy, incident response and Codex/ChatGPT handoff are tracked in `docs/DEPLOYMENT_RUNBOOK.md`.
- The ordinary staging deploy command is not a V126 command and must not be called from the V126
  sequencer or recovery paths.
- Exact production deploy, rollback and backup commands remain `needs verification` unless a future operations task confirms them.

## Core surfaces
- Web is the primary venue workspace on desktop, tablet and phone. Staff use `web.html`.
  See the [venue entry map](VENUE_OPERATIONS.md#куда-перешли-функции) and
  [report scopes](VENUE_OPERATIONS.md#что-означают-цифры). The venue owner can
  run everyday operations directly. The manager and staff start with operational
  work. Venue access checks and the separate Platform Mode remain unchanged.
- Telegram Bot (chat): QR entrypoint, navigation, fallback ordering, booking fallback, staff-call fallback and notifications
- Telegram Mini App (WebApp) retains Guest, Venue and Platform modes and the shared venue workspace.
- Optional staff group chat per venue for operational notifications and live order activity-card shortcuts (venue creates it; platform stores chat_id and live message ids where needed)

## Roles (RBAC)
Platform:
- platform_owner (super-admin)

Platform Mode source of truth:
- Platform cockpit model and current-vs-target lifecycle/billing/support status are tracked in `docs/PLATFORM_COCKPIT.md`.
Venue:
- OWNER, MANAGER, STAFF in `venue_members`
- ADMIN is a legacy DB compatibility alias that maps to MANAGER; it is not a separate runtime permission model or selectable Platform Mini App assignment role.
Guest:
- guest (end users)
Derived responsibilities:
- Tab Host and Tab Member are scoped tab responsibilities, not global roles.
- Support actor is a derived responsibility for Guest, Venue Owner/Manager or Platform Owner inside a support ticket, not a separate global product role.

## Core entities (domain)
- venue: id, name, structured public location (country/city/address/formatted address/optional coordinates), description, hours, status(lifecycle), owner_account_id legacy/primary linkage, settings
- venue_members: (user_id, venue_id, role) as the source of runtime venue access
- menu_category, menu_item: name, price, description, photos, options (e.g., flavors), is_available (stop-list), is_featured (top list)
- table: id, venue_id, name/number, qr_token, status
- table_session: id, table_id, venue_id, started_at, ended_at, status
- order: one active per table_session
- batch: dosa order inside order; statuses new/accepted/in_progress/delivered/rejected/cancelled
- call: staff call (waiter/hookah/other), statuses new/accepted/done
- booking: id, venue_id, user_id, date/time, party_size(optional), status pending/confirmed/changed/cancelled/expired/no_show/seated; canonical lifecycle is `docs/BOOKING_LIFECYCLE.md`
- tab: personal/shared bill context inside table_session; membership list; permissions
- shift_extension_settings: per-venue paid extension policy, fixed duration/price, enabled flag
- shift_extension_request: guest request to extend active table/venue service window; statuses pending/approved/rejected/cancelled
- order_service_charge: non-menu bill charge such as approved paid extension; included in bill totals but not shown as a normal order-menu item
- staff_profile / staff_shift: current public opt-in profiles/manual Today Shift plus the bounded
  private Staff Schedule Phase 1; Manager manages only display-only/Staff-linked cards; effective
  venue hours are create defaults, never a server restriction; one planned interval per profile and
  venue-local start date. Guest Today uses the saved `MANUAL` or `SCHEDULE` source without fallback;
  canonical spec is
  `docs/STAFF_PROFILES_SHIFTS_TIPS.md`
- staff_tip_method / staff_tip_intent: future staff-tip model for a specific staff member; MVP money must not touch the platform and tip intent is not proof of payment
- subscription: venue_id, status trialing/active/past_due/suspended/canceled, price override, trial_end, paid_until, grace_end, methods enabled(card/stars)
- support_ticket: guest/venue/platform tickets with context (venue/table/order)
- visit: product-level history/retention concept derived from table session + closed order + booking `SEATED` where implemented; cancelled/no-show/expired/pending/changed bookings are not visits. See `docs/ORDER_SESSION_TAB_CORE.md`.

## Key UX decisions (must)
- Mini App is primary UX. If Mini App fails to load, show button: “Не грузится? → Оформить в чате” which triggers fallback ordering in chat.
- Telegram fallback and staff-chat behavior must follow `docs/TELEGRAM_FALLBACK_STAFF_CHAT.md`.
- Each venue builds its own menu inside the admin UX (no platform code changes).
- Stop-list is a 1-click toggle (checkbox) per item; unavailable items disappear from guest menu.
- Each table has one HTTPS QR. The camera opens a channel choice. A scan inside Mini App stays in the current application.
- Split bill must prevent abuse: by default personal tabs; shared tab requires explicit join/consent.

---

# Blocks 1–18 (requirements)

## Block 1 — Surfaces & navigation
MUST:
- Bot + Mini App. Guest/Venue/Platform modes in Mini App.
- Fallback chat flow for ordering/booking when Mini App fails.
- Guest navigation exposes `Заведение` (or `Заведения` without a selected venue), `QR`, `Чаты` and
  `Профиль`. Help lives in the profile and on relevant recovery screens. Browser Back and Telegram
  Back share the guest route history.
- Below the Guest catalog results or empty state, “У вас своя кальянная?” offers an application
  and discloses venue capabilities inline.
  “Подать заявку” and Profile → “Для заведений” open the same screen. Guest history retains the
  opening route across reload. The B2B address and its History entry exclude QR credentials and
  application fields. Reload restores the current visit through the authenticated Guest API.
  A linked applicant can open that specific cabinet after the server confirms their current OWNER
  membership and successfully checks visit state. An active visit is preserved. Pending requests, approvals awaiting creation,
  and confirmed owner cabinets appear first. Completed requests without confirmed owner access,
  rejections and cancellations stay in the collapsed history. A single refresh reads the applicant’s
  statuses and rechecks linked cabinets. The list appears as soon as the Guest API responds,
  including while cabinet access is being checked. After an uncertain submission, the same tab
  checks the guest’s list for a single new request matching the submitted fields, in any status.
  Confirmation clears the submitted draft if it is still unchanged. Edits made after session expiry
  stay in the open screen until the same guest authenticates again, then sync to the tab’s draft.
  An inconclusive read preserves the draft and requires a separate, explicit action to start another
  submission. If the server confirms no current OWNER membership for a linked venue, the guest can
  submit again when there are no other current requests.
- The venue card leads with name, address, today's schedule and `Меню`. It keeps booking and
  venue-question actions, secondary map choices and the full schedule. Additional information
  sections start collapsed. Expanding a section shows its text and materials inline, under the
  venue's section name, without technical file-format labels or a separate media route.
- `Личные данные` reads and edits the same profile as the bot. Only the guest's display name and
  day/month birthday are supported. Birthday is write-once, and no Telegram contact or role can be
  changed through these endpoints. The personal form, its drafts and the loyalty view belong to the
  guest and launch that opened them. On a detected account change, discard stale fields and replies,
  including on resume. Reopen the section from the profile. If the prior launch carries a venue
  or visit, close that view and ask the user to reopen the Mini App from Telegram without replaying
  the old QR or ending the visit. A late denial cannot clear a newer session.
- A Main Mini App launch without an explicit mode uses the authenticated role bootstrap. A single
  available work surface opens directly; multiple work surfaces require a choice. Roles and the
  active visit are checked again on a mode change. Explicit venue and table payloads enter Guest.
  An active visit defaults to Guest but permits an explicit switch to an authorized work surface.
  During that visit the mode selector stays visible while scrolling in Guest and after switching
  to work. It marks the active mode and only offers roles verified for the current user.
  Switching never ends the visit, submits a cart or changes a bill. Return restores the verified
  participation and rechecks the selected bill. Unsaved cart edits must be resolved before leaving.
  A stored guest browsing choice alone does not select Guest for a work-role launch.
- All modes share one palette and control system driven by Telegram themeParams, colorScheme
  and themeChanged, with a system fallback. Unreadable custom foreground/background pairs use
  contrast-safe fallbacks in Guest, Venue and Platform alike. Catalog rows lead to the venue
  card and keep one compact favorite action. Booking and questions remain on the venue card.
- Active-visit actions show the venue and table above the menu. Leaving an eligible visit requires
  confirmation explaining the table/cart exit and the need to scan QR again; cancelling sends no request.
- Inline guest photos preserve their full aspect ratio at the section width. PDFs render one
  page at a time at that width, including tall pages with vertical scrolling. Multi-page files
  expose previous/current/next controls in the section; single-page files need no controls.
  There are no guest open, zoom or download buttons. This UI does not prevent saving material
  by other means. Collapse cancels loading and releases canvas, worker and object-URL resources.
  Existing PDF.js safety, memory, visibility and access limits remain; errors offer an inline
  retry. The separate owner editor retains upload, replacement and visibility controls.
SHOULD:
- Deep links to open venue or table context.

## Block 2 — RBAC & permissions
MUST:
- Use `docs/SECURITY_RBAC_MATRIX.md` as the canonical permission model for roles, scopes, dangerous actions and current-vs-target gaps.
- Server-side RBAC checks on every admin/staff action.
- Venue owner can grant/revoke supported staff/manager roles inside its venue with last-owner protection.
- Platform Owner can create venues, invite/add venue OWNER users, list active OWNER memberships and revoke a venue OWNER only when another active OWNER remains.
- Invite recipients do not need prior static admission. A new Owner becomes venue-authorized only
  after accepting the exact Platform-issued OWNER invite; that Owner's later Staff/Manager invite is
  restricted to the exact own venue and exact stored role.
- Runtime venue ownership access is based on active `venue_members` rows with role `OWNER`; membership revoke does not relink `venues.owner_account_id` or legal/billing primary owner records.
- Staff has no support-ticket, ordinary venue-chat, billing, settings or platform permissions in the MVP.
- Manager may create/list/revoke only Staff invites, manage only display-only/active-Staff-linked
  cards and use the existing Staff Schedule permission. Owner/Manager profiles, roles, membership
  removal/deactivation, ownership, billing and platform settings stay outside Manager authority.
- Owner/Manager may manage the own-venue optional Team/Schedule module only through
  `STAFF_MODULE_SETTINGS_MANAGE`; Manager does not gain broad `VENUE_SETTINGS`. Disabling the module
  guards profile/Today/schedule surfaces but never removes staff data or core membership/invite/role
  and operational access.
- Manager duplicate link state is read-only with protected linkage redacted and `canManage=false`;
  duplicate repair is Owner-only through safe unlink of the wrong concrete card. Automatic
  merge/delete/relink is forbidden.
- Optional Staff Schedule Phase 1 adds only Staff read-own plus safe overlapping-colleague
  visibility. The safe colleague projection may expose profile-scoped `staffProfileId`, but never
  linked user/account ids or Telegram data. Owner/Manager manage their own venue schedule;
  Staff/Guest/foreign/Platform-only mutation is denied.
- Platform Owner sees support tickets but not ordinary `VENUE_CHAT` unless future product policy explicitly changes it.
SHOULD:
- Transaction-bound safe audit for staff invite create/accept/revoke and profile create/update/publish/hide,
  plus existing owner invite create/accept/revoke. Staff role change/removal already has transaction-bound targeted
  audit; never store invite secrets or profile/Telegram PII in audit payloads. Profile lifecycle
  audit remains a separate contract where not already implemented.

## Block 3 — Entry points & context (QR/deep links)


MUST:
- Catalog entry, venue link entry, table QR entry.
- Table QR sets context (venue_id + table_id via opaque token).
- Existing printed `https://t.me/<bot>?start=<table_token>` QR codes work through both the phone camera and the Mini App scanner. The scanner resolves the table inside the open Mini App; it never opens scanned URLs. Backend token, venue/table availability, session and tab checks remain authoritative.
- New table QR codes open `/miniapp/table.html#<table_token>` on the configured HTTPS Mini App origin.
  The public page shows the venue, table and «Где открыть меню?». «В браузере» opens the structured
  menu and a local basket without registration or Telegram. «В Telegram» uses the configured Main Mini App
  with the same table payload. The bot remains a fallback. Opening or previewing the page never admits a guest.
  The NFC link matches the QR. After one in-person Hall confirmation per browser guest, the current
  seating permits ordinary orders, calls and authorized bills without a permanent login. Profile linking
  needs explicit consent. See [guest entry boundaries](ORDER_SESSION_TAB_CORE.md#guest-ux).
- Ordinary Guest entry through the legacy Bot link first shows the public venue/table label and `Заказывать в Mini App` / `Заказывать в боте`. It removes any previous reply keyboard; the full bot order keyboard appears after the bot choice. Choosing an interface preserves the current visit, tab, cart and order.
- QR/table token is a context pointer, not authorization; server validates guest/session/tab/venue access for every order, staff call, bill and tab action.
- Tokens are non-guessable; support re-issue.
- Platform Owner controlled QR test status is **PLATFORM OWNER CONTROLLED GUEST QR TEST ESCAPE / DONE / MVP / STAGING-SMOKE-PASSED**; schema verdict is `NO_MIGRATION`. Commit/push, green Actions for the release HEAD, staging deploy and the bounded real Telegram role/privacy/exit smoke are complete. This closes only the controlled Phase 1 test escape, not the whole product or broader Platform/Guest parity.
- Exact Platform Owner `/start <valid_table_token>` first shows public venue/table labels and an explicit `Продолжить как гость` / `Остаться в режиме платформы` choice. The opaque callback reference points to a five-minute process-local pending record bound to the exact actor and chat; restart, expiry, cancel or consumption loses it safely. This is single-instance long-polling Phase 1: if a callback reaches another instance and the pending record is absent, it fails closed. Prompting does not save Guest context, touch/create a table session, clear an exit marker, Guest dialog, booking draft or cart/draft, or write success audit.
- Confirm conditionally consumes the pending reference exactly once, rechecks the authenticated exact Platform Owner and then writes fail-closed `PLATFORM_GUEST_QR_TEST_CONFIRMED`. This audit records confirmation only; it is not evidence that `GUEST_CONTEXT_APPLIED`. After audit, one JDBC transaction finally re-resolves the token, verifies exact token/venue/table identity and current published-venue, subscription and active-table guards, resolves/creates/touches the table session, consumes the exit event observed by the prompt (a later exit rejects activation), clears the persisted Guest dialog, and saves the exact chat/table context. Any repository/SQL failure becomes one safe domain failure and rolls back the entire activation; in-memory cart/draft cleanup runs only after commit.
- While the confirmed table context exists, the Platform Owner uses the ordinary Guest Bot/table/session flow and Guest Mini App `mode=guest`, with no persistent impersonation flag or Platform privilege in Guest APIs. Exact Platform Owner Mini App create/touch and explicit-session resolve require the matching server-owned Telegram chat context and no user-exit marker; an old token/button/session after exit fails closed without session touch/create, personal-tab creation or exit-marker clearing. Every subsequent table-bound Guest API still enforces the ordinary actor/session/tab checks server-side; confirmation is not blanket Guest authority. Ordinary Guest behavior is unchanged.
- For exact Platform Owner, every authoritative table-bound Guest mutation in order/bill, staff-call, tab/invite/membership, shift-extension and table-bound support create/read-receipt/reply/status flows locks the same exact chat-context row used by exit, repeats token/venue/table/session/exit checks and performs the domain write through the same JDBC connection and transaction. If exit commits first, the mutation is denied without a domain row or hidden session/tab write; if the mutation owns the lock first, its domain transaction completes before exit can continue. Telegram/staff notifications remain after commit. A support request containing `tableToken` uses this guard even when `tableSessionId` is absent; the server derives the live session only from the confirmed context. Global support, booking chat and ordinary `VENUE_CHAT` remain outside this table-only guard.
- A confirmed Bot visit can end before its first bill. The Bot action **🚪 Завершить визит** remains separate from switching Mini App modes. An old Mini App button keeps the exit in effect. Explicit rejoin restores only the visit, without creating a bill.
- Existing `Завершить визит` uses the stored exact actor/chat context for teardown without requiring the token, table, venue or subscription to remain Guest-available. It clears context, persisted Guest dialog, cart/draft and pending confirmation, records or preserves the user-exit marker when the linked table session remains resolvable, and then restores Platform menu precedence. If deletion makes the linked session unavailable, context and local Guest state are still cleared and the old entry remains fail-closed even though no marker can be recorded. While an active confirmed Guest context remains, `/start` without a token keeps Guest routing and shows the Guest table menu or the safe instruction to use `Завершить визит`; only after exit does tokenless `/start` show the normal Platform menu.
SHOULD:
- Venue “general QR” (no table) that opens venue card/menu preview.

### Personal venue links — HT-VENUE-PERSONAL-LINKS-01 (local candidate)

- One shared bot/Mini App/backend. `/v/<slug>` identifies exactly one `venue_id`; equal names,
  brands or franchises never merge venues or authority. The general catalog remains available.
- Every supported creation path reserves a deterministic lowercase Cyrillic-transliterated slug.
  Collisions use city/address and then a short suffix, with DB uniqueness and transactional retries.
  PostgreSQL V129/V130 (H2 V130/V131) backfill existing records without publishing or editing location.
- Issued slugs survive name/address edits. Owner or Platform Owner may explicitly confirm a change;
  every old alias remains reserved for the same venue, including deleted venues. Manager can copy only.
- `catalog_listed` defaults true independently of lifecycle. `Не показывать в каталоге` removes a
  venue from Bot/Mini App catalog/search, while direct public browsing still requires published
  lifecycle and guest-allowed subscription. This setting is not authorization or a private venue.
- Personal links use the Mini App's HTTPS origin and `/v/<slug>` by default. The single-instance
  HT70 prelaunch setup can explicitly issue branded path links or `https://<slug>.hookahtootah.club`
  after edge verification. Both formats use the same backend, venue registry and Telegram bot.
  Existing aliases and path links remain valid on routed hosts. New addresses are DNS labels of
  at most 63 characters and skip reserved service names. See the [activation checklist](VENUE_PUBLIC_LINK_ORIGIN_CHECKLIST.md).
- The compact transition uses the configured browser origin to open the specific venue page.
  The page keeps an explicit Telegram action. Without a site target the existing fallback remains.
  Telegram opens `startapp=venue_<base36-id>`
  after platform Main Mini App configuration is confirmed, otherwise `/start venue_<base36-id>`
  opens a WebApp button. Venue settings keep separate site and Telegram copy actions when targets are available. Copying requires open guest access. These pointers never establish table/session/tab or grant working roles.
- Browsing context is user-scoped and distinct from the active visit. Viewing B preserves A's cart,
  tab and order; B's menu remains browse-only without B's valid table context. `Вернуться к посещению`
  explicitly returns to A. Card/menu/Back and reopening the App preserve the browsing selection;
  `Все заведения Hookah Tootah` clears it. General role-aware entry remains unchanged without it.
- Local evidence and platform prerequisites: `docs/TESTING_QA_SMOKE_STRATEGY.md` and
  `docs/DEPLOYMENT_RUNBOOK.md`. No staging or real Telegram/iPhone acceptance is implied.


## Block 4 — Guest journey (catalog/booking/visit)
MUST:
- List venues with address, description, hours, menu preview and pricing.
- Catalog Search and Filter Phase 1 is **CATALOG SEARCH AND FILTER PHASE 1 / DONE / MVP /
  STAGING-SMOKE-PASSED**. Authenticated `GET /api/guest/catalog?q=&city=` uses optional trimmed
  `q` and `city`; blank values are absent, values over 100 characters fail safely, `q` searches
  name/city/address/formatted address case-insensitively, `city` is a case-insensitive exact match,
  and combined filters use `AND`. User `%`, `_`, `!`, backslash and SQL-like input remain literal
  through prepared parameters and explicit escaping.
- Catalog filtering must preserve deterministic ordering, `PUBLISHED` plus guest-allowed
  subscription/lifecycle guards, current-user favorites, today schedule/open state and batch-style
  enrichment without N+1 reads. The Mini App uses backend `q`/`city`, 300 ms debounce,
  abort/latest-response protection, distinct loading/error/empty/no-match states and reset.
- Booking: user selects venue + date/time; venue confirms/changes/cancels.
- Booking lifecycle, `Держим до HH:mm`, reminders, booking chat and no-show/seated semantics must follow `docs/BOOKING_LIFECYCLE.md`.
- Booking status notifications (within Telegram constraints).
- Guest booking parity: Telegram Bot `/my` and Guest Mini App `Мои брони` show the same active/upcoming booking identity, venue-local time, status, party size and `Держим до HH:mm` deadline when applicable.
- Guest table context must survive normal Telegram/Mini App refreshes during a visit, but must not trap the guest forever. Mini App and Bot expose `Завершить визит` for the current guest/table context.
SHOULD:
- Favorites and history (Block 15) integrate with catalog.
- Extended multi-venue catalog dataset regression is **NON-BLOCKING DEFERRED MANUAL SMOKE /
  CATALOG-SEARCH-MANUAL-001**. It is required before catalog pagination, ranking, map/geo or a
  large pilot rollout, but the limited current staging dataset does not downgrade the completed
  Phase 1 MVP status.
- Returning guest can safely restore an active table context while their table session/tab/order is still open, without rescanning QR. Manual `Завершить визит` stores a user-scoped exit marker so that guest no longer restores the table context; an ordinary Mini App guest scans the table QR again and confirms re-entry. Only the authenticated rejoin command for the current exit event clears that marker. A stale confirmation leaves a later exit in force.
- When a guest reloads “Для заведений”, the Mini App verifies the saved QR token and session together
  with authenticated `GET /api/guest/table/restore`. The exact lookup checks active table, token,
  unexpired session, tab membership, exit and venue availability. It performs no visit writes.
  A newly opened WebView can verify the last explicitly confirmed table and session using a
  per-user device pointer. An unavailable saved visit prompts a new scan. Without a pointer, the
  authenticated server can resume an eligible active visit even after the last order closes or
  before the first bill in a confirmed Bot visit. Controlled Platform Guest still requires its
  confirmed Bot binding. Discovery follows the actor’s latest eligible Bot confirmation, or a
  single eligible visit through bill membership. When several visits remain ambiguous, the guest can scan the intended table’s QR. A temporary failure keeps the exact visit and cart available for another validation
  using «Повторить загрузку стола». A confirmed exit clears that visit’s device pointers and
  draft. Reopening from the chat menu or Main Mini App does not create or extend
  a session or open a bill. The guest’s tab choice belongs to the user and session and must still
  appear in the active tabs response. A missing choice for an existing cart or a closed selected
  tab requires an explicit selection before pricing or checkout. Cart keys include the user, QR
  and session. Legacy drafts without a session identifier cannot be assigned to a later visit.
  Catalog cards and personal links preserve the browsing venue separately. The applications
  screen loads independently of that venue’s publication status. Browsing and unfinished applications
  are scoped to the current window and user. Sending or explicitly discarding the application clears
  its draft. A hash-only Telegram launch can resume the server-confirmed session until it expires.
  After losing a table, a retained SDK launch parameter requires a guest action to connect again.
  Reloading a linked owner cabinet rechecks OWNER at the requested venue.
- Both work-mode entry points use the read-only `GET /api/guest/table/restore?scope=active-visits`.
  It checks the actor’s eligible visits, including a physically active visit after order closure,
  and a confirmed Bot visit before its first tab. Exited sessions are excluded. Offering re-entry
  reads subscription status without starting a trial. Ordinary Bot staff may confirm re-entry at
  their own DRAFT venue. Platform-controlled entry still requires publication. The response only informs mode selection. A failed read blocks
  work-mode entry until a successful check. Verification reads use the existing subscription and
  a missing subscription makes the venue unavailable. Focus rechecks an already confirmed session
  with `verifyOnly=true` on table resolution, preserving its expiry, tab membership and exit marker.
- Telegram QR links and fallback chat navigation use the validated bot username returned by
  the current authentication session. If it is missing, the guest can use the table QR inside
  the app or manually return to the bot chat.
- Manual guest exit is blocked only for that guest's obligations in the current `table_session`: active order/bill batches or active `NEW`/`ACK` staff calls created by the guest. Empty personal tabs and another guest's order/call at the same table do not block exit.
- Current staging-smoked behavior: pre-visit venue card keeps address, route/copy address and booking actions; active table context hides those pre-visit actions and shows `Завершить визит`. Exiting does not close the shared physical `table_sessions` row for other guests.
- Adaptive booking reminders are implemented as M7c code/test-backed behavior and passed one controlled real Telegram staging smoke; runtime remains disabled by default and requires explicit opt-in. MVP sends at most one transactional reminder for `CONFIRMED`/`CHANGED` bookings, calculated in venue-local time with a 24h preferred target, 3h fallback, quiet window 10:00-22:00, and actions `Да, буду`, `Перенести`, `Отменить`. Legacy reminder rows are preserved but isolated by policy version; legacy unsent rows are reconciled to canceled by migration and cannot be claimed by the M7c worker. Outbox enqueue means `QUEUED`, not Telegram-delivered. `Да, буду` / `Я приду` records guest attendance intent separately from venue-controlled booking status, edits the guest reminder state, and exposes the response in Bot `/my`, Guest Mini App `Мои брони` and Venue Mini App booking queue. The latest enriched staff-chat attendance copy is code/test-backed but has not been manually re-smoked with a new booking.

Guest Mini App Back (`HT-GUEST-NAVIGATION-BACK-FIX-01`) is **LOCAL IMPLEMENTED / REVIEW PENDING**.
Main tabs share one replaceable history entry above the current content root; leaving a nested
branch discards that branch before opening another tab. Back follows logical parents, traverses
only entries on the current Guest trail, and replaces a direct deep link when its parent
has no browser entry. Back never pushes a new entry or ends a visit. Profile/chat drafts and the
table/cart context remain owned by their existing stores. Browser Back/Forward remain supported;
switching tabs after browser Back discards the previous Forward branch, including after reload. A confirmed change of
table/session or visit exit starts a fresh navigation boundary. Older entries cannot restore the
previous table URL. Reload preserves the profile's logical parent, the visit root and an explicit
catalog choice, including when reloading inside the profile. An expired session returns the guest
to the catalog with QR re-entry instructions. The first server response reporting expiration
invalidates the old history branch even when the entry URL already contained the session ID.
Subsequent reloads check that same table/session with the server and keep the new browsing branch.
A fresh scan can start a visit.
Guest history retains only supported route parameters, including on mixed
Telegram deep links. Dismissing the staff form updates the route and Telegram BackButton together.
Staff status polling belongs to the mounted venue screen and its current table session. Physical Telegram iPhone acceptance
requires a separately authorized release.

## Block 5 — Orders (one active order per table_session + batches)
MUST:
- Follow `docs/ORDER_SESSION_TAB_CORE.md` for canonical order/session/tab behavior and current-vs-target notes.
- One active order per `table_session_id`; multiple batches (dosa orders).
- Target scope for `ACTIVE_TABLE_ORDER` is `venue_id + table_id + table_session_id`, not physical `table_id` alone.
- Guest: browse menu, add to cart, submit batch with notes.
- Every `ORDER_BATCH` belongs to the active order and current `tab_id`, has source such as Mini App or bot fallback, is idempotent by client idempotency key and preserves item/price/option snapshots.
- Staff: receive and process batches with statuses.
- Staff assignment optional; prevent double-accept conflicts.
- PostgreSQL and the H2 test schema both enforce one `ACTIVE` order per `table_session_id`; the H2/PostgreSQL fidelity milestone is CLOSED / validation passed and did not change runtime API/routes/Mini App/Bot behavior.
SHOULD:
- Out-of-stock handling via stop-list, not via last-minute rejects.
- Staff-facing live order messages keep the main order and every add-batch/doporder visually separated, with batch status/action context clear to operators. Order/bill totals still come from the canonical backend bill snapshot.
- Guest/staff bill identity parity is CLOSED / staging smoke passed as of 2026-07-02: Guest Mini App, Venue Mini App and Telegram staff full-bill surfaces use human order labels (`Заказ №<display_number>`) when present. Guest Mini App shows the selected/current tab bill with a human account label (`Личный счёт` / `Общий счёт`) and does not use raw `tabId` or technical `orderId` as the primary visible identity. Venue Mini App full bill shows included/excluded/discounted items, service charges, closed-state copy and human personal/shared account context for batches and non-payable rows. Venue Mini App / Bot / Guest totals match in the verified smoke.
- Guest bill request / payment method UX is CLOSED / staging smoke passed as of 2026-07-02. Guest Mini App active order screen exposes `Попросить счёт`, then choices `Картой на месте`, `Наличными`, `Пока не знаю`. This is only an on-site operational note for staff, not online payment, acquiring, Telegram Payments/Stars or automatic bill close. Mini App sends JSON `POST /api/guest/order/bill-request` with `Content-Type: application/json`, Authorization, `tableToken`, `tableSessionId`, `tabId` and `paymentMethod`. Backend validates current Telegram user, active table session, tab membership and active order, stores structured context on `staff_calls`, dedupes active `NEW`/`ACK` requests per venue/table_session/tab, allows a new request after `DONE`, updates the order-scoped live staff-chat activity card with table/order/account/total/payment method when available, and falls back to standalone notification only if the live-card path cannot be loaded. Venue Mini App staff-call queue shows bill-request order/account/payment context through the existing ACK/DONE flow.
- Staff Chat Noise Reduction / Table Activity Card is CLOSED / staging smoke passed as of 2026-07-02. Venue Mode remains the source of truth; staff chat is a radar/shortcut. Order, reorder, bill request and safely linked staff-call activity update one live order card keyed by `orderId`; unsafe/no-order/ambiguous staff calls remain standalone. Manual `Обновить` preserves order activity, bill request and staff-call sections; activity uses compact visual markers such as `🆕`, `🚨`, `🛎️`, `🧾`, `💳`, `💵`, `❓`; DONE/CANCELLED generic calls do not remain in the active `Оперативно` section; closing the order/bill resolves linked active BILL requests and closed-visit staff-call leftovers. No staff-chat forum topics, table-session-level card storage, split-bill redesign or online payment provider was added.

## Block 6 — Split bill (personal/shared) with anti-abuse
MUST:
- Follow `docs/ORDER_SESSION_TAB_CORE.md` for canonical split-bill/tab invariants.
- Default personal tab per user in a table_session.
- Shared tab creation; join requires explicit consent/invite.
- Prevent ordering on another user’s tab without permission.
- Guest can add batches only to own personal tab or a joined shared tab.
- Closed/paid tabs are immutable for new batches unless reopened by an allowed role with audit.
- PostgreSQL and the H2 test schema both enforce one active `PERSONAL` tab per `table_session_id + owner_user_id`.
SHOULD:
- Show clearly “which tab you’re ordering to” in UI.
- Visible account labels must be human-readable. Raw `tabId` may stay in API payloads, selectors, internal state and debug logs, but not as customer/staff-facing account copy.

## Block 7 — Venue onboarding & settings
MUST:
- Venue owner/admin can set: description, hours, contact and public location/address; Mini App public-location editing must work provider-free through local country/city lists and manual address entry, with optional backend geodata providers kept disabled/commercial-only unless approved.
- M8a/M8b-Free public card/location basics are CLOSED after staging smoke: Venue Mini App lets OWNER/MANAGER edit public city/address/contact/description plus structured country/city/address fields, with STAFF denied.
- OWNER and MANAGER can rename their own venue in the public card form and in the Telegram bot (1–200 trimmed characters). STAFF and users of other venues are denied. A rename updates the existing venue row and preserves issued links, QR, history, memberships, commercial terms and publication status.
- M9b/M9b.1/M9b.2/M9b.3 schedule parity is CLOSED / staging smoke passed: Venue Mini App lets OWNER/MANAGER manage weekly working hours, date exceptions, inclusive exception ranges, post-save exception UX and changed date ranges after creation; STAFF stays denied/hidden.
- Bundled country/city data is a convenience seed, not address verification; full local street/house autocomplete requires a separate ФИАС/ГАР import/indexing slice and must not depend on runtime third-party geodata APIs.
- Create tables; assign staff roles; configure visible modules.
- Connect staff group chat (optional) by providing chat_id / invite flow.
SHOULD:
- Onboarding checklist + readiness score.
- Weekly working hours and concrete-date exceptions are displayed as distinct concepts: base weekday schedule, enabled/closed day state, and override state must not look like duplicate/conflicting controls.
- For launch, the existing weekly working-hours/date-exception model is intentionally the shared source for public venue open/closed state and booking slot availability. Missing schedule setup is shown as `График не указан` / `Заведение пока не настроило график бронирования.`, not as a deliberate closed day.
- Date exceptions support inclusive single-day or multi-day periods for closed dates and special hours; the same from/to date means one day. Optional guest-facing reason/comment may be shown in booking rejection copy; private admin notes must not leak through guest APIs.
- Range exceptions remain stored as per-date overrides for launch. Saving or editing a range upserts each target date, so overlapping target dates are deterministically overwritten by the latest saved closed/special-hours values and guest-facing reason/comment.
- Venue Mini App date-exception saves must give clear post-save feedback: close/reset the form, show the compact exception list, and render changed-hours rows with the date range, special hours and guest comment.
- Venue Mini App date-exception edits must allow changing the inclusive date range; when ranges are stored as per-date overrides, editing a grouped row replaces the old date set atomically.
- Guest booking rejection copy must be human in Bot and Mini App: missing schedule rejects direct booking with `Заведение пока не настроило график бронирования.`, closed dates say the venue does not work on the selected date and include the optional reason when present, and out-of-hours rejection says booking is unavailable with the effective hours for that day when known.

## Block 8 — Menu builder + photos + stop-list + top list
MUST:
- Use `docs/MENU_OPTIONS_STOPLIST.md` as the canonical menu/options/stop-list model and current-vs-target status.
- Categories, items, prices, descriptions, photos.
- Options: flavors/strength/etc (configurable per venue).
- Stop-list toggle per item (available true/false) with immediate effect.
- “Top list” / featured items pinning.
- Guest preview/submit validates item and option availability server-side; cart does not trust client prices.
- Item and selected option snapshots preserve names/prices for bills and history.
SHOULD:
- Bulk edit / import; optional PDF attachment as secondary (not primary).
- Informational `Фото-меню` can stay as one media list in simple mode, but may support optional owner-defined subsections in advanced mode. This is separate from the structured order menu.

### Guest/Menu Options & Flavors Parity — CLOSED / staging smoke passed

Product intent:
- Menu item options/flavors are structured order modifiers, not free-text comments.
- Guest Bot and Guest Mini App must both show and require the same option/flavor choice for menu items that have available options.
- Same menu item with different selected option/flavor is a separate cart/order line.
- Selected options can affect price through `priceDeltaMinor`; cart preview, checkout, order detail, bill and staff chat must all use the structured selected-option price.
- Staff/venue order detail and staff-chat live order messages must show selected options next to the ordered item.
- Stop-listed or unavailable options must be hidden from guest choice and rejected safely at preview/checkout if submitted stale.
- Guest Bot must stop relying only on comment-only flavor persistence such as `Выбранные вкусы`; comment can remain guest-visible context, but money/read-model truth must be structured.
- Optional guest preparation preference text (`Пожелание к вкусу`) is allowed only as a line-level note attached to the selected cart/order line. It is not a custom flavor, has no price semantics, must be length-limited, and must not replace venue-configured structured options.

Current state:
- Venue menu configuration supports item-scoped options/flavors and both item-level and option-level availability.
- Guest Bot and Guest Mini App submit structured selected options; cart/read models preserve selected option snapshots and line-level preparation notes when present.
- Guest Mini App hides unavailable options in the picker, and backend preview/checkout rejects unavailable or foreign selected options.
- Venue Mini App exposes item-scoped option/flavor CRUD for OWNER/MANAGER and operational stop-list toggles for STAFF/MANAGER/OWNER. STAFF may change only item/option availability; STAFF must not create/edit/delete/reorder items, edit prices, add/delete flavors or apply base flavor profiles. Hookah items show `Вкусы / опции`; non-hookah items show neutral `Опции` only when options are configured.
- Venue Mini App applies missing bot canonical base flavor profiles through item-scoped `Добавить базовые вкусы` for hookah items.
- Staging smoke passed: new/old hookah items show the same editor controls, base profiles are copied only to that hookah item, repeated apply does not duplicate profiles, owner/manager can add/edit/delete/toggle flavors, whole item stop-list and flavor-level stop-list work, water/kitchen/drink items do not receive hookah flavors, Guest Mini App shows the picker only for the selected hookah item, and hookah/flavor preparation notes use hookah-relevant placeholder copy (`Например: покрепче, полегче, больше мяты, без ментола`) while food/drink options keep the generic preparation examples.

Target behavior:
1. Guest menu DTOs expose available options for each item that needs a guest choice.
2. Guest Bot and Guest Mini App render an item option picker before adding that item to cart.
3. Cart identity includes item id plus selected option id(s) plus normalized line preference note, so `Classic · Ягодный · без мяты` and `Classic · Ягодный · покрепче` remain distinct lines.
4. Preview and checkout include option price deltas and validate the option belongs to the item/venue and is available.
5. Order/batch/read-model snapshots preserve selected option id, name and price delta at checkout time so later option edits do not rewrite historical bills.
6. Venue order detail, staff chat, Guest Bot `Мой заказ` and guest active order/bill show selected options and line-level preference notes in human copy under the ordered item.
7. If an option is disabled between selection and submit, preview/checkout rejects it with clear guest copy and does not silently downgrade to the base item.

Implementation slices:
A. Backend structured selected-option persistence and bill/read-model support, including stale/unavailable option rejection and price-delta calculation.
B. Guest Bot submits structured selected option data instead of comment-only flavor persistence, while preserving current flavor choice UX.
C. Guest Mini App item option picker, cart line identity by selected option and structured preview/checkout payload.
D. Venue Mini App option CRUD/flavor-profile parity for OWNER/MANAGER, with STAFF limited by existing menu/availability permissions.
E. Smoke/docs closure: bot vs Mini App option parity, staff chat/order detail display, unavailable option rejection and money snapshot tests.

Remaining follow-ups after parity closure:
- Application-level item lock, deterministic option-row lock order and DB-current recheck are
  implemented for guarded canonical create, actual rename and Telegram normalization; one Telegram
  normalization callback applies one item atomically and prevents duplicate canonical profiles.
- A DB unique constraint/general option-uniqueness rule is not implemented. The Mini App
  add-missing-profiles action still performs guarded per-option creates rather than one atomic bulk
  apply; a DB constraint or Mini App atomic bulk apply remains future only if product/operational
  evidence requires it.
- Broad Venue Mini App IA parity with bot sections remains separate. `Работа смены`, `Настройки`,
  read-only `Статистика` and read-only `Предпросмотр для гостя` now have backend-backed screens.
  Guest Preview is **VENUE MINI APP GUEST PREVIEW / PUBLISHED + PRIVATE DRAFT READ-ONLY / DONE /
  MVP / STAGING-SMOKE-PASSED**: OWNER/MANAGER use one
  `GET /api/venue/{venueId}/guest-preview`, the backend selects `PUBLISHED_PUBLIC` or
  `PRIVATE_DRAFT`, and both modes use the shared public-facing assembly without exposing draft
  through the public Guest API. Preview reads saved backend state and never unsaved form values.
  `Продвижение` remains governed by its own bounded roadmap status. Custom date range stats and
  AI-generated summaries are later follow-ups, not current launch scope.

## Block 9 — Tables & QR

Local hall/seating candidate HT-HALLS-SEATING-TABLE-BOOKING-01 extends existing physical tables
with halls, editable image plans and explicit seating. Addressed guest PENDING and offline manual
CONFIRMED bookings share availability; physical release remains separate from payment. Canonical
UX is in `VENUE_OPERATIONS.md`, reservation/time rules in `BOOKING_LIFECYCLE.md`, session/movement
isolation in `ORDER_SESSION_TAB_CORE.md`, and role boundaries in `SECURITY_RBAC_MATRIX.md`.
Local test evidence does not imply staging or phone acceptance.

MUST:
- Follow `docs/ORDER_SESSION_TAB_CORE.md` for `TABLE_SESSION` lifecycle, close/expire policy and guest re-entry rules.
- Table CRUD; unique QR per table.
- QR token rotation/reissue.
- Print/export QR for venues.
- Table sessions: created on scan; TTL/closing rules. Current `table_sessions` are shared by physical table, so a guest-level exit must not close the shared row.
- Per-guest visit exit is represented by a user-scoped marker keyed by Telegram user and `table_session_id`; restore ignores exited markers for that user, and explicit QR resolve clears that user's marker.
SHOULD:
- “Table code” confirmation for high-risk actions (optional anti-photo-QR).

## Block 10 — Shift ops + staff chat live-card behavior
MUST:
- Use `docs/VENUE_OPERATIONS.md` as the canonical Venue Mode operations model.
- Staff queue view (new/accepted/in_progress/delivered).
- Staff calls view and acknowledgements.
- Duplicate order/call notifications to venue staff group chat if configured.
SHOULD:
- SLA timers and alerts.
- Paid extension of the current venue/table service window can be requested by guest and confirmed by staff/manager; confirmed extension adds the agreed charge to the bill and extends the current operational/session window.

### Sales accounting and close — in main, live acceptance open

[Автоматический доступ по графику и табель](VENUE_OPERATIONS.md#personal-duty)
разделяют полномочия, план и подтверждённое время. Существующие заведения сохраняют
свободный режим. [Правила доступа](SECURITY_RBAC_MATRIX.md#personal-duty).

`Учёт смены` is a separate venue accounting period, not a staff schedule or paid service extension.
STAFF/MANAGER/OWNER record table sales and external receipts; MANAGER/OWNER inspect history and
confirm the frozen shift report. The first saved manual sale or authorized Guest Mini App/Bot order
opens the existing accounting shift automatically if none is open; reading screens/catalogs does
not. Midnight never closes a shift. An older open period remains active with an explicit Venue
warning until management confirms closure; the next sale then creates a new period.
Existing digital orders are attached once; manual sales create
no guest/session/order/notification. Estimates and operator-confirmed receipts stay separate.
Exact MVP prerequisites, correction boundaries and unpaid-close consequences are canonical in
`docs/VENUE_OPERATIONS.md`; RBAC in `docs/SECURITY_RBAC_MATRIX.md`; formulas in
`docs/ANALYTICS_EVENTS.md`. Main and reported staging contain the implementation; technical smoke
does not establish the live accounting/Telegram acceptance described in the QA strategy.

Оперативное обслуживание, учтённая продажа и зарегистрированная оплата — разные факты.
Заказы гостей и сотрудника используют единый путь учёта, когда отражены каноническим заказом.
QR — один канал заказа. Рабочий заказ сотрудника относится к обслуживанию, ручная продажа
записывает уже совершённую операцию. Целевая модель текущего посещения допускает приход
без брони, стола и идентифицированного гостя. Параллельный пакет HT2 ведёт реализацию
посещений и рабочих заказов. Подробности учёта в [Venue Operations](VENUE_OPERATIONS.md#учёт-смены--ht-venue-shift-sales-mvp-01-in-main-live-acceptance-open).

### Paid venue/shift extension — P1 design

Product intent:
- Paid extension is a table service request, not an ordinary menu item/cart item/order batch item.
- Guest sees it in the same table service/order flow as menu and bill, but the charge is created only after staff confirmation.
- Staff/manager sees it in the active table/order/bill context, not as a separate operational island.
- Confirmation adds a fixed, preconfigured charge to the current bill and extends the active table/session ordering window by the configured duration, default 60 minutes.
- Each approved paid extension adds its agreed duration to the current ordering deadline. All bills at a table share the physical session limit. A staff-recorded seating uses the staff floor extension with its next-booking check. No paid extension is offered on that seating.
- Staff chat must stay one live order/bill message where possible; extension state should update that message instead of creating noisy side messages.

Current implementation map:
- Backend/data/API: settings, pending requests, approve/reject, service charge creation, session extension and bill snapshot totals are implemented.
- Guest Mini App: active order/table state exposes service action `Продление работы заведения` only when extension settings and current order/bill state make it actionable; request/pending/confirmed states are implemented outside cart logic.
- Venue Mini App: owner/manager settings are implemented; order queue/detail exposes pending extension state and staff/manager/owner approve/reject from the order context.
- Staff chat: pending extension appears inside the existing live order/bill message with approve/reject actions; approved/rejected state refreshes the same live message and approval shows the service charge under bill service charges.
- Guest Bot: bot ordering menu section lists expose `Продление работы заведения` from `🍽️ Меню` and `Мой заказ → Дозаказать`; the request screen creates the same fixed-price pending request, shows duplicate pending state and keeps extension outside cart/menu-item/cart/order-batch logic.
- Owner/Manager Bot: extension settings flow is not implemented.

Guest Mini App target:
1. In active table context, show service action `Продление работы заведения` in the ordering section list only when venue extension settings are enabled, price is configured, and the table session/order is active.
2. Show the quoted duration on the action and display the current price, currency, target order and bill before confirmation.
3. Guest sends request with optional comment; UI state becomes `Ожидает подтверждения`.
4. If approved, guest sees `Продление подтверждено до HH:mm. Сумма добавлена в счёт.`
5. If rejected or timed out, guest sees `Продление отклонено. Обратитесь к персоналу.` or another clear non-mutating status, and the bill is unchanged.
6. The service action must never add anything to cart, menu items, order batches or batch item snapshots.

Guest Bot target:
1. In every bot ordering menu section list entry point, including `🍽️ Меню` and `Мой заказ → Дозаказать`, show `Продление работы заведения` only when the venue exposes enabled, configured extension settings and the current table/order state makes extension actionable.
2. Show the quoted duration, price, currency, order and bill and explain that staff must confirm.
3. Use the quoted duration on the action. Render the recorded request status after submission or replay.
4. Duplicate pending requests should show the existing pending state instead of creating another request.
5. Approval/rejection should be reflected on the next table/order refresh with human copy: `Продление подтверждено. Сумма добавлена в счёт.` or `Продление отклонено. Обратитесь к персоналу.`
6. Guest bot implementation must use the same fixed-price backend semantics as Mini App and must not create menu/cart/order-batch records.

Venue Mini App target:
1. Remove or demote the standalone primary `Продления` navigation entry after order-scoped handling is available.
2. Order/table queue rows show a compact pending badge/count, for example `Продление ожидает`, when an active order has pending extension requests.
3. Order detail shows an operational block inside the bill/order context:
   - title `Запрос на продление работы заведения`;
   - amount line `На 1 час — 3 000 ₽`;
   - current/proposed allowed-until time;
   - buttons `✅ Подтвердить продление` and `❌ Отказать` for roles with confirmation permission.
4. Approve/reject refreshes the same order detail and bill snapshot. Approval adds service charge `Продление работы на 1 час`; rejection must not mutate bill/session.
5. STAFF can see and approve/reject fixed-price requests, but must not see settings/price/duration edit controls.

Staff chat target:
1. Pending extension appears inside the existing live order/bill message under a section `Запрос на продление работы заведения`.
2. The section shows `На 1 час — 3 000 ₽`, current/proposed time and guest/comment if available.
3. Inline buttons on the live message: `✅ Подтвердить продление` and `❌ Отказать`.
4. Actions update the same live order/bill message and remove/disable stale pending buttons. Approval then shows the service charge under `Дополнительно`; rejection shows non-bill status or removes the pending block.
5. Do not send a new staff-chat message for every extension lifecycle step unless the live message is missing/unrecoverable; use existing fallback logic sparingly.

Owner/Manager settings target:
1. Venue Mini App and bot eventually both expose `Продление времени` settings for OWNER/MANAGER only.
2. Fields: enabled, duration minutes, price in ₽, currency `RUB`, optional max repeats later.
3. Toggle copy: `Показывать гостям возможность продления`.
4. Helper copy: `Если выключено, гости не увидят продление, но цена и длительность сохранятся.`
5. STAFF must not see configuration controls in any channel.

Venue/Staff copy:
1. Staff/manager sees a pending extension request with venue/table/session/order, guest display name, price, current allowed-until time and proposed new allowed-until time.
2. Buttons: `✅ Подтвердить продление` and `❌ Отказать`.
3. Approval is idempotent: one request can create one charge and one session extension only once.
4. Rejection requires either a short reason or safe default `Причина не указана`.

Role policy:
- STAFF may approve/reject fixed-price extension requests because this is an operational shift action, not arbitrary billing editing.
- STAFF must not configure extension price/duration, waive the charge, apply manual discounts or change session rules.
- MANAGER/OWNER may approve/reject requests and configure extension settings.
- OWNER/MANAGER configure: enabled, duration minutes, price, currency, optional max repeats per table session.

API/data target:
- `GET /api/guest/table/extension-options` returns enabled state, duration, price, current allowed-until and whether a pending request exists.
- `POST /api/guest/table/extension-requests` creates a pending request for authenticated tab member.
- `GET /api/venue/{venueId}/shift-extension-requests?status=pending` lists operational requests.
- Order queue/detail read models should expose pending extension request state by order/table so Venue Mini App and staff chat do not need a separate polling island.
- Staff chat needs request id and order id in inline callback payloads, guarded by the same `SHIFT_EXTENSION_CONFIRM` permission policy.
- Guest Bot and Owner/Manager Bot may call repository/service code directly instead of going through HTTP, but must share validation/copy/state semantics with Mini App APIs.
- `POST /api/venue/{venueId}/shift-extension-requests/{requestId}/approve` approves and atomically:
  - validates role/venue/session/order;
  - creates an `order_service_charge` with source `SHIFT_EXTENSION`;
  - extends `table_sessions.expires_at` to at least the approved `extended_until`;
  - refreshes Guest/Venue bill DTOs and staff-chat live order message through the canonical bill snapshot path.
- `POST /api/venue/{venueId}/shift-extension-requests/{requestId}/reject` rejects without bill/session mutation.

Bill/session rules:
- Extension charge is a dedicated service charge line, not a `menu_item`.
- Order bill snapshot must include service charges in gross/final payable totals and expose a readable line `Продление работы на 1 час`.
- Approved extension uses venue timezone for all user-facing times.
- `table_sessions.expires_at` is the current orderable-until/session window. Extension logic must not be shortened by normal session touch/restore operations.
- Closed bills, closed tabs, ended sessions and unavailable/deleted/suspended venues cannot be extended.

Current checkpoint:
- Backend data/API, Guest Mini App request UX, bill service charges, Venue Mini App order integration, staff-chat pending approve/reject actions and Guest Bot table-flow request entry are implemented.
- Remaining parity gap in this block: Owner/Manager Bot settings closure for enabled/duration/price where still required by the active roadmap.

Implementation slices:
1. Backend order-scoped read model: pending extension summary/count on order queue/detail, with no DB migration unless the existing request table cannot support the read shape.
2. Venue Mini App order integration: pending badge in queue, approve/reject block inside order detail, standalone `Продления` nav removed or demoted after parity is complete.
3. Staff chat live message integration: pending request block and inline approve/reject callbacks on the live order/bill message, with no noisy lifecycle messages.
4. Guest Bot table-flow request: service entry `Продление работы заведения`, request/pending state, same duplicate-pending behavior and service-charge visibility in `Мой заказ`.
5. Owner/Manager Bot settings parity: enabled/duration/price flow under venue settings; STAFF hidden/forbidden.
6. Regression closure: cross-channel bill snapshot, QR/table restore, role denial, pending/approve/reject, staff-chat one-message behavior and bot/Mini App parity smoke.

## Block 11 — Platform Mode (multi-venue onboarding & lifecycle)

Bounded release status: **PLATFORM & VENUE ONBOARDING / OWNERSHIP COCKPIT / DONE / MVP /
STAGING-SMOKE-PASSED** for release HEAD `e35def99ea8429462e5fdaaeee914f57da72e775`.
User-confirmed evidence records fully green Actions, staging deploy, consolidated cross-surface
onboarding/ownership smoke and cleanup. The closure covers shared first/additional application,
retry-safe Platform create/link and operational-owner portfolio semantics; it does not close the
whole Platform product, lifecycle normalization, billing, analytics, support automation or media.

MUST:
- Treat Platform Mode as one cockpit for venues, onboarding requests, venue lifecycle, owner/access, billing/subscriptions/invoices, Support Center, analytics/audit and operational risk/health indicators.
- An authenticated Telegram user submits a first or additional venue through the shared backend
  contract even without an active OWNER membership. Venue Mini App submission is an additional-venue
  entry available only to an active operational Owner; Manager, Staff, foreign and Platform-only
  identities are denied there. The adapter selects this policy server-side, applicant/source are
  never client fields. Guest Mini App also accepts authenticated first applicants without membership.
  All entry points use one service and repository writer. The Guest form collects venue name, city,
  contact and optional details and restores the applicant’s status from the server on every open.
  The linked cabinet opens through the role bootstrap after an OWNER access check for that venue.
  Create/link leaves the card unpublished. Catalog visibility requires separate publication,
  a guest-eligible subscription and enabled catalog listing.
- Submit creates only a request and is not blocked by commercial quota. Under the applicant row lock,
  an exact canonical tuple of normalized venue name, city, contact and optional comment returns the
  matching `PENDING` or `APPROVED`-unlinked request without insert/audit. A distinct tuple creates a
  separate `PENDING`; `REJECTED`/`CANCELLED` rows do not block it.
- Application lifecycle is exactly `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`. Platform
  create-and-link enforces commercial quota and atomically creates one `DRAFT`, assigns active
  `venue_members(role=OWNER)`, applies commercial terms and links the request. Failure leaves no
  partial venue/member/link/settings/audit state; retry returns the authoritative link. Neither
  submit nor approval/linking seeds menu categories or auto-selects a venue.
- Platform application review keeps terms saving and cabinet creation as separate explicit actions.
  The mobile detail groups applicant/contact/comment with venue and request status; a Telegram action
  accepts only a validated username, while arbitrary contact text is copyable without becoming a link.
  Subscription terms require an explicit free (0 RUB/month) or paid choice; optional trial and future
  price fields appear on demand, with the future amount/date required together. Unsaved edits block
  creation until saved. Closing an approved unlinked request remains a confirmed additional action.
  Creating a cabinet explains applicant OWNER access and the unpublished venue state; server quota,
  RBAC and atomic create/link remain authoritative.
- For an applicant without a previous OWNER membership or commercial account, Platform create/link
  preserves the former connection-request account semantics and existing default limit of one; it
  does not introduce a new quota/account policy.
- Telegram `owner_quota_create_start` is a compatibility alias into that shared application flow;
  it must never perform direct venue/membership/link/selection writes. Commercial owner accounts,
  quota and limit-request management remain separate commercial contracts and existing pilot-created
  venues are preserved without history rewrite.
- Platform Owner can create venue, invite/add venue OWNER users, list active OWNER memberships and revoke one OWNER only when another active OWNER remains.
- OWNER invite create/accept/revoke actions are audited; membership revoke does not relink primary/legal/billing owner linkage.
- Current implementation lifecycle statuses are `DRAFT`, `PUBLISHED`, `HIDDEN`, `PAUSED`, `SUSPENDED`, `ARCHIVED`, `DELETED`.
- Target product lifecycle is `draft`, `onboarding`, `published`, `hidden`, `paused_by_owner`, `suspended_by_platform`, `archived`, `deletion_requested`, `deleted`; currently `onboarding` is folded into `DRAFT`, `paused_by_owner` into `PAUSED`, `suspended_by_platform` into `SUSPENDED`, and `deletion_requested` into `DELETED`.
- Ability to hide/archive/delete venues; clean inactive venues.
SHOULD:
- Moderation flags and notes; onboarding request cockpit; bulk actions; risk/health indicators.

## Block 12 — Monetization & subscription
MUST:
- Subscription per venue with trial, `active`, `past_due`, `canceled`, `suspended`, `suspended_by_platform` and per-venue price overrides.
- Current staging-smoked MVP is manual/fake-provider billing: Platform/Venue overviews, explicit invoice/checkout ensure POST, manual mark-paid, next-period invoice creation and courtesy days. It does not close a real acquiring provider rollout.
- External card checkout and `GenericHmacBillingProvider` are provider-integration foundations; production acquiring still requires provider-specific secrets, webhook verification/idempotency and smoke.
- Optional Telegram Stars method remains future work unless implemented as a dedicated flow.
- Gating policy: `past_due` allows guest actions (orders/booking), while `suspended`, `suspended_by_platform`, and `canceled` block guest actions until status recovery.
- Platform owner can set/override prices without code changes.
- Platform Owner billing cockpit and Venue Owner subscription screen show read-only subscription/payment overviews through GET routes; invoice/checkout creation happens through explicit POST ensure actions.
- Manual/fake invoice flow must not expose provider-internal fake URLs or secrets to Mini App users; manual mark-paid writes audit evidence.
- Renewal invoices use real invoice periods: the next monthly period starts at current effective paid-through + 1 day, and repeated ensure reuses an existing OPEN/PAST_DUE invoice for the same period.
- Courtesy/free days are represented by `billing_adjustments` rows with kind `COURTESY_DAYS`, positive days, required reason, previous/new paid-through dates, actor user id and creation time. Courtesy writes `BILLING_COURTESY_DAYS_ADDED` audit and must not mutate paid invoice history.
- Venue Owner sees adjusted paid-through and next-payment dates but cannot mark invoices paid or add courtesy days. Manager/Staff cannot access billing payment controls.
- Payment/support problems route through `SUPPORT_TICKET` / Platform Support Center when platform-scoped.
SHOULD:
- Billing events log; self-serve invoice link generation.
- Platform Owner can preview and confirm correction of an unpaid manual subscription invoice,
  including a future invoice that conflicts with courtesy days. The operation preserves paid
  history and records the result for safe replay. [Billing correction](PLATFORM_COCKPIT.md#correcting-an-unpaid-subscription-invoice).
- Follow-up: distinguish billing-created from manual `SUSPENDED_BY_PLATFORM` before broader auto-reactivation.

## Block 13 — Analytics/KPI/events
MUST:
- Use `docs/ANALYTICS_EVENTS.md` as the canonical analytics/event model. Current status is `SPEC UPDATED`; implementation remains partial unless a specific event/dashboard is verified.
- Keep analytics facts separate from audit logs, support audit, billing events and notification/outbox delivery state.
- Current event/audit foundation is partial: platform venue status audit, owner invite/revoke audit, billing checkout/mark-paid/courtesy audit, support ticket status/scope/assignment/escalation audit and staff-call/order audit exist where implemented.
- Server-side events needed for reporting include: table_session_started, order_batch_created, order_batch_status_changed, booking_status_changed, subscription_status_changed, venue_lifecycle_changed, owner_invite_created/accepted, billing_invoice_state_changed, support_ticket_status_changed and support_ticket_scope_changed.
- Order/session/tab analytics from `docs/ORDER_SESSION_TAB_CORE.md` need: table_session_started/closed, order_batch_created/status_changed, tab_bill_requested/paid/closed, order_closed, booking_seated/no_show when implemented.
- Menu analytics from `docs/MENU_OPTIONS_STOPLIST.md` need: menu_item_created/updated/archived, menu_price_changed, menu_item_availability_changed, menu_option_value_availability_changed, menu_media_uploaded/removed, shift_check_completed and checkout_failed_out_of_stock where implemented.
- Event names use snake_case past-tense facts; event timestamps are UTC; venue timezone is used for reporting aggregation; payloads must not include raw PII, raw Telegram initData, message text, payment secrets or card data.
- Correlation IDs (venue/table/session/order/batch/tab).
- Minimal PII; pseudonymize in analytics if exported.
SHOULD:
- Dashboards: platform + venue (owner) + shift (manager).
- Platform cockpit reports: venue lifecycle/subscription distribution, active/trialing/past_due/suspended counts, MRR after real providers exist, open/overdue invoices, support TTFR/TTR/escalation/reopen/CSAT/top issue themes, onboarding funnel and integration health.
- Future growth analytics after `docs/GROWTH_RETENTION.md` MVP: favorite rate, repeat visit rate, promo view/redeem, review completion and opt-in/unsubscribe.

## Block 14 — Security/anti-fraud/audit
MUST:
- Use `docs/SECURITY_RBAC_MATRIX.md` as the canonical security/RBAC matrix and smoke checklist.
- Validate Telegram WebApp initData server-side.
- Never trust `initDataUnsafe`.
- Verify Telegram webhook secret token header.
- Tenant isolation + RBAC enforced server-side.
- QR/table token and tab invite token are context pointers, not authorities.
- Table-session-scoped actions must verify table session, tab membership and venue ownership server-side.
- Telegram callback payloads must use opaque ids/tokens and must not include raw sensitive data.
- Idempotency keys for create-order/create-batch/payment webhooks.
- Rate limiting for staff calls and spam orders.
- Audit logs for critical changes (roles, prices, stop-list, lifecycle).
- Dangerous actions such as owner changes, lifecycle changes, QR rotation, staff-chat link/unlink, order force close, tab reopen, invoice manual mark-paid, subscription override and support transfer/close require confirmation/reason/audit where implemented.
- Controlled Platform Owner Guest QR confirmation writes actor through the standard audit actor field and only safe `venueId`, `tableId` and `source=TELEGRAM_QR_TEST`; raw table token/hash, callback, initData, Telegram payload and PII are forbidden. The fail-closed audit is committed before atomic Guest-context activation. `PLATFORM_GUEST_QR_TEST_CONFIRMED` means that the actor confirmed the test, not that context application succeeded; it must not be interpreted as `GUEST_CONTEXT_APPLIED`.
SHOULD:
- Abuse detection heuristics and soft-lock.

## Block 15 — Growth (guest retention)
MUST:
- Use `docs/GROWTH_RETENTION.md` as the canonical model for guest growth and retention. Current status is `SPEC UPDATED / PARTIAL-FUTURE`, not a closed implementation claim.
- Current closed slices: Guest History Foundation, Post-Visit Feedback MVP and venue-only Guest Favorites Phase 1 are `DONE / MVP / STAGING-SMOKE-PASSED`. Feedback is submitted only from the current guest's visible completed History detail; booking-only `SEATED` visits remain eligible. Manual `5/5` may show a validated venue-configured public review URL only after explicit guest click. Low `1..3` follow-up is a manual Owner/Manager action through exact `VENUE_CHAT`; it does not create Support, staff-chat notification or an automatic Owner message.
- `FAVORITE_VENUE`: guest can favorite/unfavorite venues and list favorite venues. Phase 1 is current-user scoped, filters unavailable venues without deleting temporary hidden/suspended rows, and uses one Bot/Mini App source with Telegram Catalog/Profile entrypoints.
- `VISIT_HISTORY`, `ORDER_HISTORY`, `BOOKING_HISTORY`: guest history combines confirmed visits, closed orders and bookings only after the visit/order/session model is stable.
- `REPEAT_TEMPLATE`: repeat uses a saved template and applies it on the next verified table context; it must not create an order without QR/table context, selected tab and current menu/stop-list validation.
- `POST_VISIT_FEEDBACK`: rating 1-5, tags and optional comment only after a confirmed visit/order close signal. Automated Telegram/worker prompts and public review automation remain disabled/future.
- `VENUE_PROMOTION`: informational Phase 1 remains `DONE / MVP / STAGING-SMOKE-PASSED`.
  `VENUE-PROMOTION-OPEN-END-001` adds an optional end for `TEXT_ONLY` in both Telegram Bot
  and Venue Mini App. Owner/Manager set a start and can add or clear the end. Guest visibility
  begins at the start for an active, guest-available promotion. An open-ended promotion stays
  visible until paused or archived. The dated promotion and automatic rule policies stay the same.
  Promotion creation audit is **DANGEROUS ACTION AUDIT SLICE / PROMOTION CREATION AUDIT / DONE /
  MVP / STAGING-SMOKE-PASSED**. One committed Mini App or Telegram parent creation writes exactly
  one `VENUE_PROMOTION_CREATED` for entity `venue_promotion`; actor/source are server-derived, and
  parent, caller-connection initial rule and audit commit in one transaction. Informational and
  Telegram Happy Hours/Gift parent-draft creation use `rules=[]`; Mini App Happy Hours/Gift records
  the actually created initial rule. Banner media is separate. Denial, validation, `afterInsert`,
  SQL or audit failure writes no success audit, and audit failure rolls back parent and initial
  rules. The safe payload excludes promotion text/config/prices/media, Telegram PII and unrelated
  PII. Configuration edit, schedule/target/reward, media/banner audit, Banner retry duplicate-draft
  UX and broader dangerous-action audit remain future.
  Promotion effective-state clarity is **PROMOTION EFFECTIVE STATE CLARITY / DONE / MVP /
  STAGING-SMOKE-PASSED**. Database lifecycle status is not rewritten automatically. UI states are
  `DRAFT`, `PAUSED`, `ARCHIVED`, `SCHEDULED`, `ACTIVE_NOW`, `EXPIRED`; manual lifecycle states take
  precedence over time. `ACTIVE` is `Запланирована` before start, `Действует сейчас` inside the
  inclusive period and `Период завершён` after end. Expired remains in `Текущие`, is Guest-hidden
  and pricing-ineligible. `Продлить период` reuses update plus authoritative reload; there is no
  automatic pause/archive, worker, system actor or lifecycle audit. Live time-boundary refresh,
  invalid-timestamp fail-safe UI, exact-boundary fixtures and duplicate edit-action policy remain
  future.
  The bounded Happy Hours percentage slice is
  `EXECUTABLE PROMOTIONS PHASE 2 / HAPPY HOURS PERCENT SLICE / DONE / STAGING-SMOKE-PASSED`:
  Owner/Manager configure item/category targets, venue-timezone weekday windows, lifecycle and
  percentage through the existing promotion repositories; Bot and Mini App use one server-owned
  preview/submit calculation and immutable application ledger.
- `GIFT_WITH_ITEM` status is
  `GIFT_WITH_ITEM BOT/MINIAPP PARITY / MVP IMPLEMENTED / LOCAL VALIDATION PASSED / REVIEW REQUIRED BEFORE COMMIT`.
  It reuses the same promotion engine and current schema; no second engine or migration was added.
  Preview issues a domain-separated, server-signed 10-minute `gift_decision` scope for the
  authenticated user, venue, table session, tab, canonical cart fingerprint and promotion
  rule/version/offer. The scope carries no trusted financial amount. Submit verifies that scope,
  rejects legacy unsigned choice/skip state, then recalculates current lifecycle, venue-timezone
  schedule, trigger/options, allowlist, availability, prices, membership, winner and idempotency.
  A stale scope fails without partial persistence and returns
  `Корзина изменилась. Проверьте подарок ещё раз.`
- An active linked gift requires an active trigger. Canceling an unavailable trigger atomically
  cancels its active linked reward; excluding a trigger atomically excludes its active linked
  reward. Reward-only cancellation/exclusion remains one-way and never cancels the paid trigger.
  Promotion applications, trigger/reward links and immutable pricing/config snapshots are
  preserved for audit and History. Active trigger/reward linkage blocks manual discount on either
  line with the common no-stacking policy. STAFF cannot apply manual discounts: Telegram hides the
  action and rejects direct or stale-dialog attempts, while the shared repository enforces the same
  role boundary before opening a transaction.
- BOGO, free option/refill, promo codes, notifications and payments remain out of scope.
- `OPT_IN_NOTIFICATION`: retention/promo notifications require explicit guest opt-in, frequency limits and unsubscribe.
SHOULD:
- `PROMO_CODE` with limits/accounting, `LOYALTY_STAMP` / `LOYALTY_POINTS`, `REFERRAL`, segmentation/campaigns, paid placement/promotion boosting, flavor quiz and advanced recommendations remain future work.
- Paid placement must be labeled and depends on Platform billing, moderation and analytics.
- Cashback/points/flexible loyalty must wait for a correct financial model and discount accounting.

## Block 16 — Support (tickets + diagnostics + escalations)
MUST:
- Use the canonical Guest communication model from `docs/COMMUNICATION_MODEL.md`: `BOOKING_CHAT`, `VENUE_CHAT`, `SUPPORT_TICKET` and `STAFF_CALL` are separate scenarios.
- `BOOKING_CHAT`: booking `Открыть переписку`; Guest + Venue Owner/Manager; not a support ticket; does not post to staff-chat.
- `VENUE_CHAT`: catalog `Задать вопрос`, venue detail `💬 Задать вопрос` and manual low-feedback `Связаться с гостем`; Guest + Venue Owner/Manager; Staff denied; Platform does not see ordinary venue chats; does not post to staff-chat. Feedback follow-up opens the exact active thread with system/context message, reuses an active thread or creates a new one after a closed/resolved thread, and never auto-sends a personal Owner message.
- `SUPPORT_TICKET`: global `Помощь` -> `Сообщить о проблеме` plus table-context secondary help/problem entry; Guest own tickets, Venue Owner/Manager own venue tickets, Platform Owner support tickets, Staff denied.
- Support tickets carry verified context when available: venue, table, table session, order, booking, user, source/app metadata.
- Support routing: technical/Mini App/bot/QR/platform issue can go to Platform without venue; order/service outside table requires verified venue/order/table context; booking outside table requires booking or venue; table context attaches verified venue/table/session and order context when available.
- Venue can manually `Передать платформе` a venue support ticket; Platform can list, reply and close support tickets, including platform-only and transferred tickets.
- Support ticket creation/replies and venue chat creation/replies do not post to staff-chat. Staff-chat remains for existing operational order, booking notification and `STAFF_CALL` behavior.
- Guest support ticket creation, venue chat creation and guest support messages are rate-limited.
- M4B/M4C booking-thread inbox lifecycle remains compatibility-critical: guest `Чаты` is a list of `BOOKING_CHAT` / `VENUE_CHAT` threads, not one endless global chat, and booking resolve/reopen/message flows must not regress.
SHOULD:
- SLA automation, auto-escalation worker, diagnostic report from Mini App, attachments, macros, CSAT and support analytics.

## Block 17 — GTM (onboarding pipeline)
MUST:
- Self-apply form for venues → lead pipeline stages (lead/qualified/demo/trial/activated/paid).
- Owner invite via deep link.
- Track lead source via tokens within Telegram constraints.
SHOULD:
- Partner/referral codes for B2B.

## Block 18 — Reliability/DevOps
MUST:
- Webhook ACK fast; process async via queue/worker.
- Outbound message queue with rate limiting + retry/backoff (handle 429).
- Monitoring for webhook backlog and failures.
- Graceful degradation: fallback bot ordering if Mini App fails; Venue Mode as source-of-truth if staff chat fails.
SHOULD:
- Feature flags; safe migrations; backups + restore drills.

--- END OF SPEC ---
