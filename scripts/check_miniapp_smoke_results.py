#!/usr/bin/env python3
"""Check the full Playwright inventory and fresh execution of one CI shard."""
from collections import Counter
import json
from pathlib import Path
import sys


MINIMUM_EXECUTED = 1025
REQUIRED_SPECS = {
    ("venue-stats.spec.ts", "stats overview panel full shell 390x844 light"): 1,
    ("venue-stats.spec.ts", "stats overview panel full shell 390x844 dark"): 1,
    ("venue-stats.spec.ts", "stats overview panel full shell 360x780 light"): 1,
    ("venue-stats.spec.ts", "stats overview panel full shell 360x780 dark"): 1,
    ("venue-stats.spec.ts", "stats overview panel full shell 390x650 light"): 1,
    ("venue-stats.spec.ts", "stats overview panel full shell 390x650 dark"): 1,
    ("venue-stats.spec.ts", "stats overview panel periods and detail navigation preserve independent definitions"): 1,
    ("venue-stats.spec.ts", "stats overview panel empty partial unknown and multiple currencies remain truthful"): 1,
    ("venue-stats.spec.ts", "stats overview panel background late context and denied navigation clear private data"): 1,
    ("venue-stats.spec.ts", "stats shell first viewport receipts 390x844 light"): 1,
    ("venue-stats.spec.ts", "stats shell first viewport receipts 390x844 dark"): 1,
    ("venue-stats.spec.ts", "stats shell first viewport receipts 360x780 light"): 1,
    ("venue-stats.spec.ts", "stats shell first viewport receipts 360x780 dark"): 1,
    ("venue-stats.spec.ts", "stats shell short viewport scroll warnings currencies and navigation light"): 1,
    ("venue-stats.spec.ts", "stats shell short viewport scroll warnings currencies and navigation dark"): 1,
    ("venue-stats.spec.ts", "stats financial redesign full screens and context 360 dark"): 1,
    ("venue-stats.spec.ts", "stats financial redesign full screens and context 390 dark"): 1,
    ("venue-stats.spec.ts", "stats financial redesign full screens and context 1440 light"): 1,
    ("venue-stats.spec.ts", "stats financial redesign keeps receipt methods visible in overview and closed finance"): 1,
    ("venue-stats.spec.ts", "stats financial redesign defaults to closed week and keeps thirty days separate from the whole open shift"): 1,
    ("venue-stats.spec.ts", "stats financial redesign selected coverage and unavailable methods remain visible without false zeros"): 1,
    ("venue-stats.spec.ts", "stats financial redesign keeps incomplete methods and hidden detail warnings visible without false zero"): 1,
    ("venue-stats.spec.ts", "stats financial redesign explains empty closed period with open shift and disclosures make no requests"): 1,
    ("venue-stats.spec.ts", "stats financial redesign native mode keyboard short viewport and focus stay usable"): 1,
    ("venue-accounting.spec.ts", "legacy CREATE explicit sales choice overrides restored payments and hidden filters"): 1,
    ("venue-accounting.spec.ts", "legacy sales choice survives history Telegram Back reload and resume"): 1,
    ("venue-accounting.spec.ts", "legacy sales choice clears hidden search when URL already targets sales"): 1,
    ("venue-accounting.spec.ts", "ordinary CREATE authoritative identity bypasses restored list without guessing"): 1,
    ("venue-accounting.spec.ts", "legacy choice scope and ordinary tab restoration remain isolated"): 1,
    ("venue-accounting.spec.ts", "legacy choice after uncertain CREATE preserves exact pending replay and no payment"): 1,
    ("accounting-sections.spec.ts", "shift sections ordered disclosures and zero mutation on keyboard toggles"): 1,
    ("accounting-sections.spec.ts", "shift sections bounded DOM and full report 0"): 1,
    ("accounting-sections.spec.ts", "shift sections bounded DOM and full report 1"): 1,
    ("accounting-sections.spec.ts", "shift sections bounded DOM and full report 20"): 1,
    ("accounting-sections.spec.ts", "shift sections bounded DOM and full report 21"): 1,
    ("accounting-sections.spec.ts", "shift sections bounded DOM and full report 100"): 1,
    ("accounting-sections.spec.ts", "shift sections bounded DOM and full report 500"): 1,
    ("accounting-sections.spec.ts", "shift sections date groups full search filter and Back 360"): 1,
    ("accounting-sections.spec.ts", "shift sections date groups full search filter and Back 390"): 1,
    ("accounting-sections.spec.ts", "shift sections old dates collapsed but review filter exposes records"): 1,
    ("accounting-sections.spec.ts", "shift sections split operations bounded independent of sales and preserved corrections"): 1,
    ("accounting-sections.spec.ts", "shift sections archive pages preserve current UI and open exact frozen report"): 1,
    ("accounting-sections.spec.ts", "shift sections scope revoke and private filters remain isolated"): 1,
    ("accounting-sections.spec.ts", "shift sections failed refresh discloses stale data without false success"): 1,
    ("accounting-sections.spec.ts", "shift sections STAFF has current entries without archive or close"): 1,
    ("accounting-sections.spec.ts", "shift sections desktop light layout and empty shift guidance"): 1,
    ("accounting-sections.spec.ts", "shift sections search caret disclosures and scroll survive non destructive actions"): 1,
    ("accounting-midnight.spec.ts", "midnight full mountVenueApp updates counters labels and old shift without requests"): 1,
    ("accounting-midnight.spec.ts", "midnight background return via visibilitychange updates without refresh"): 1,
    ("accounting-midnight.spec.ts", "midnight background return via pageshow updates without refresh"): 1,
    ("accounting-midnight.spec.ts", "midnight background return via activated updates without refresh"): 1,
    ("accounting-midnight.spec.ts", "midnight sale draft focus selection scroll and Back survive rollover"): 1,
    ("accounting-midnight.spec.ts", "midnight payment draft focus and uncertain pending request remain exact"): 1,
    ("accounting-midnight.spec.ts", "midnight venue timezone DST spring23h differs from device"): 1,
    ("accounting-midnight.spec.ts", "midnight venue timezone DST autumn25h differs from device"): 1,
    ("accounting-midnight.spec.ts", "midnight venue switch late response and disposal remove scoped lifecycle handlers"): 1,
    ("accounting-midnight.spec.ts", "midnight filters corrections and explicit report refresh retain financial scope"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity dates counters and compact rows 360"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity payment operations preserve components corrections and sale scope 360"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity close preview and keyboard access 360"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity closed empty report explains current shift 360"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity venue timezone DST and unknown dates 360"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity dates counters and compact rows 390"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity payment operations preserve components corrections and sale scope 390"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity close preview and keyboard access 390"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity closed empty report explains current shift 390"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity venue timezone DST and unknown dates 390"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity STAFF cannot close or read closed history"): 1,
    ("accounting-shift-clarity.spec.ts", "shift clarity presentation never mutates reports or guesses legacy payment groups"): 1,
    ("accounting-payments-finalize.spec.ts", "payment total validation follows every component and submits once 390"): 1,
    ("accounting-payments-finalize.spec.ts", "payment total validation preserves independent errors draft and pending 390"): 1,
    ("accounting-payments-finalize.spec.ts", "payment total validation follows every component and submits once 1440"): 1,
    ("accounting-payments-finalize.spec.ts", "payment total validation preserves independent errors draft and pending 1440"): 1,
    ("accounting-payments-finalize.spec.ts", "review F1 CREATE replay identifies its original sale among identical concurrent sales and payment targets it"): 1,
    ("accounting-payments-finalize.spec.ts", "review F3 partial acknowledgment owns and clears only its validation error without submitting"): 1,
    ("accounting-payments-finalize.spec.ts", "review F3 acknowledgment preserves amount and server errors through drafts and payment modes"): 1,
    ("accounting-payments-finalize.spec.ts", "review F1 legacy and missing limited result never substitute a different sale"): 1,
    ("venue-stats.spec.ts", "review F2 current shift loads and refreshes independently of invalid closed draft and preserves it on return"): 1,
    ("venue-stats.spec.ts", "review F2 empty invalid and oversized drafts never gate current refresh and apply only after correction"): 1,
    ("venue-stats.spec.ts", "review F2 late closed response cannot replace current refresh and failed refresh exposes no old KPI"): 1,
    ("accounting-payments-finalize.spec.ts", "native item controls retain identity without focus restoration through selection discount gift and second row"): 1,
    ("accounting-payments-finalize.spec.ts", "ordinary partial split payment explicit states and accessible result 390 dark"): 1,
    ("accounting-payments-finalize.spec.ts", "ordinary partial split payment explicit states and accessible result 360 dark"): 1,
    ("accounting-payments-finalize.spec.ts", "ordinary partial split payment explicit states and accessible result 1440 light"): 1,
    ("accounting-payments-finalize.spec.ts", "payment refusal or uncertain outcome 400 preserves draft and original request"): 1,
    ("accounting-payments-finalize.spec.ts", "payment refusal or uncertain outcome 409 preserves draft and original request"): 1,
    ("accounting-payments-finalize.spec.ts", "payment refusal or uncertain outcome 408 preserves draft and original request"): 1,
    ("accounting-payments-finalize.spec.ts", "payment refusal or uncertain outcome 500 preserves draft and original request"): 1,
    ("accounting-payments-finalize.spec.ts", "payment refusal or uncertain outcome -1 preserves draft and original request"): 1,
    ("accounting-payments-finalize.spec.ts", "free canceled unknown and reconciliation remain honest in every sales filter"): 1,
    ("accounting-payments-finalize.spec.ts", "payment PostgreSQL UI POST restart exact replay accounting list current and closed finance DOM"): 1,
    ("accounting-chat-reconciliation.spec.ts", "closed text order reconciliation validation success and honest totals 360 light"): 1,
    ("accounting-chat-reconciliation.spec.ts", "closed text order reconciliation validation success and honest totals 360 dark"): 1,
    ("accounting-chat-reconciliation.spec.ts", "closed text order reconciliation validation success and honest totals 390 light"): 1,
    ("accounting-chat-reconciliation.spec.ts", "closed text order reconciliation validation success and honest totals 390 dark"): 1,
    ("accounting-chat-reconciliation.spec.ts", "closed text order reconciliation validation success and honest totals 1440 light"): 1,
    ("accounting-chat-reconciliation.spec.ts", "closed text order reconciliation validation success and honest totals 1440 dark"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation error 400 preserves draft or exact uncertain pending command"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation error 409 preserves draft or exact uncertain pending command"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation error 500 preserves draft or exact uncertain pending command"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation error 408 preserves draft or exact uncertain pending command"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation error -1 preserves draft or exact uncertain pending command"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation refuses unknown zero malformed and over-limit amounts without a write"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation staff and direct form URL cannot expose a privileged editor"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation revoked access closes private form and never reports success"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation late success after account switch cannot expose former account data"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation venue switch preserves the own draft and hides foreign order"): 1,
    ("accounting-chat-reconciliation.spec.ts", "text reconciliation stale version keeps draft and requires explicit current-state review"): 1,
    ("accounting-chat-reconciliation.spec.ts", "closed CHAT PostgreSQL Ktor adapter DOM reconciles once across lost response restart and closes the shift"): 1,
    ("accounting-percent.spec.ts", "manual accounting mixed text source retains known totals warns and blocks settlement"): 1,
    ("accounting-percent.spec.ts", "manual percent accessible menu validation and compact draft 360 light"): 1,
    ("accounting-percent.spec.ts", "manual percent accessible menu validation and compact draft 360 dark"): 1,
    ("accounting-percent.spec.ts", "manual percent accessible menu validation and compact draft 390 light"): 1,
    ("accounting-percent.spec.ts", "manual percent accessible menu validation and compact draft 390 dark"): 1,
    ("accounting-percent.spec.ts", "manual percent accessible menu validation and compact draft 1440 light"): 1,
    ("accounting-percent.spec.ts", "manual percent accessible menu validation and compact draft 1440 dark"): 1,
    ("accounting-percent.spec.ts", "manual percent global search preserves stable IDs and excludes hidden foreign currency unavailable items"): 1,
    ("accounting-percent.spec.ts", "manual percent exact line rounding comma bounds gift and explicit mode reset preserve input"): 1,
    ("accounting-percent.spec.ts", "manual percent price conflict requires explicit recalculation and double click creates one command"): 1,
    ("accounting-percent.spec.ts", "manual percent account switch closes private form without late success"): 1,
    ("accounting-percent.spec.ts", "manual percent required table name quantity and price errors focus the first field without losing draft"): 1,
    ("accounting-percent.spec.ts", "real Bot Mini App PostgreSQL HTTP accounting and product adapters render discounts without double counting"): 1,
    ("accounting-percent.spec.ts", "manual percent failed submit 400 keeps draft focus and exact pending payload"): 1,
    ("accounting-percent.spec.ts", "manual percent failed submit 409 keeps draft focus and exact pending payload"): 1,
    ("accounting-percent.spec.ts", "manual percent failed submit 500 keeps draft focus and exact pending payload"): 1,
    ("accounting-percent.spec.ts", "manual percent failed submit 408 keeps draft focus and exact pending payload"): 1,
    ("accounting-percent.spec.ts", "manual percent failed submit -1 keeps draft focus and exact pending payload"): 1,
    ("accounting-percent.spec.ts", "manual percent revoked access 401 closes private form and preserves pending safety"): 1,
    ("accounting-percent.spec.ts", "manual percent revoked access 403 closes private form and preserves pending safety"): 1,
    ("venue-products-category.spec.ts", "product categories compact hierarchy 360 light"): 1,
    ("venue-products-category.spec.ts", "product categories compact hierarchy 360 dark"): 1,
    ("venue-products-category.spec.ts", "product categories compact hierarchy 390 light"): 1,
    ("venue-products-category.spec.ts", "product categories compact hierarchy 390 dark"): 1,
    ("venue-products-category.spec.ts", "product categories compact hierarchy 1440 light"): 1,
    ("venue-products-category.spec.ts", "product categories compact hierarchy 1440 dark"): 1,
    ("venue-products-category.spec.ts", "product category empty error search and retry retain honest scope"): 1,
    ("venue-products-category.spec.ts", "product category stale period account venue and revoked access close private details"): 1,
    ("venue-products-category.spec.ts", "product categories real PostgreSQL Ktor adapter click through full range"): 1,
    ("venue-products-category.spec.ts", "product category exact large amounts unknown gifts and long names stay compact"): 1,
    ("venue-products-category.spec.ts", "product category invalid sort keeps DOM disclosure and first keyboard click 360"): 1,
    ("venue-products-category.spec.ts", "product category failed filter preserves last DOM and recovers 400 360"): 1,
    ("venue-products-category.spec.ts", "product category failed filter preserves last DOM and recovers 500 360"): 1,
    ("venue-products-category.spec.ts", "product category failed filter preserves last DOM and recovers timeout 360"): 1,
    ("venue-products-category.spec.ts", "product category invalid sort keeps DOM disclosure and first keyboard click 390"): 1,
    ("venue-products-category.spec.ts", "product category failed filter preserves last DOM and recovers 400 390"): 1,
    ("venue-products-category.spec.ts", "product category failed filter preserves last DOM and recovers 500 390"): 1,
    ("venue-products-category.spec.ts", "product category failed filter preserves last DOM and recovers timeout 390"): 1,
    ("venue-products-category.spec.ts", "product merged search and scoped unknown currencies retain honest HTTP totals"): 1,
    ("venue-booking-attention.spec.ts", "booking attention click selects exact conversation outside inventory 360"): 1,
    ("venue-booking-attention.spec.ts", "booking attention click selects exact conversation outside inventory 390"): 1,
    ("venue-booking-attention.spec.ts", "booking attention click selects exact conversation outside inventory 1440"): 1,
    ("venue-booking-attention.spec.ts", "booking attention exact failures and revoke never substitute or retain another conversation"): 1,
    ("venue-booking-attention.spec.ts", "PostgreSQL booking writer dashboard attention click opens exact Messages and preserves unread boundary"): 1,
    ("venue-stats.spec.ts", "operations stats focused overview and product read model 360 light"): 1,
    ("venue-stats.spec.ts", "operations stats focused overview and product read model 360 dark"): 1,
    ("venue-dashboard-alerts.spec.ts", "operations compact alerts and single task surface 360"): 1,
    ("venue-stats.spec.ts", "operations stats focused overview and product read model 390 light"): 1,
    ("venue-stats.spec.ts", "operations stats focused overview and product read model 390 dark"): 1,
    ("venue-dashboard-alerts.spec.ts", "operations compact alerts and single task surface 390"): 1,
    ("venue-stats.spec.ts", "operations stats focused overview and product read model 1440 light"): 1,
    ("venue-stats.spec.ts", "operations stats focused overview and product read model 1440 dark"): 1,
    ("venue-dashboard-alerts.spec.ts", "operations compact alerts and single task surface 1440"): 1,
    ("venue-stats.spec.ts", "operations PostgreSQL HTTP response passes the real adapter and merchandise DOM"): 1,
    ("venue-operations-review.spec.ts", "review F4 real AudioContext status recovers only after successful Web Lock coordination"): 1,
    ("venue-operations-review.spec.ts", "review F5 booking target stays highlighted after reconciliation without repeated scroll or focus"): 1,
    ("venue-stats.spec.ts", "review F1 unknown gift allocation retains units and money without inventing ordinary units"): 1,

    ('platform-analytics.spec.ts', 'platform analytics real Ktor H2 JSON passes the adapter and screen without write operations'): 1,
    ('platform-analytics.spec.ts', 'platform analytics samples real HTTP counts keep unknown without a default sample size'): 1,
    ('platform-analytics.spec.ts', 'platform analytics samples COUNT defaults stay absent across zero null period reload and reentry'): 1,
    ('platform-analytics.spec.ts', 'platform analytics samples measured WAAV age and TTFR preserve real positive zero and unknown counts'): 1,
    ('platform-analytics.spec.ts', 'platform analytics existing owner navigation opens the real dashboard and returns to venues'): 1,
    ('platform-analytics.spec.ts', 'platform analytics denies OWNER before loading aggregates'): 1,
    ('platform-analytics.spec.ts', 'platform analytics denies MANAGER before loading aggregates'): 1,
    ('platform-analytics.spec.ts', 'platform analytics denies STAFF before loading aggregates'): 1,
    ('platform-analytics.spec.ts', 'platform analytics denies GUEST before loading aggregates'): 1,
    ('platform-analytics.spec.ts', 'platform analytics overview is compact and all five thematic sections use real metrics'): 1,
    ('platform-analytics.spec.ts', 'platform analytics presets use server UTC dates and keep rolling WAAV independent'): 1,
    ('platform-analytics.spec.ts', 'platform analytics custom dates use exclusive UTC end even on a venue DST day'): 1,
    ('platform-analytics.spec.ts', 'platform analytics invalid ranges clear results and never query the API'): 1,
    ('platform-analytics.spec.ts', 'platform analytics section filter requests only supported aggregates and does not infer chat links'): 1,
    ('platform-analytics.spec.ts', 'platform analytics lifecycle availability and legacy activity remain distinct'): 1,
    ('platform-analytics.spec.ts', 'platform analytics subscriptions distinguish missing rows paid period and courtesy selector'): 1,
    ('platform-analytics.spec.ts', 'platform analytics paid invoices manual confirmations warnings and currencies do not become settlement'): 1,
    ('platform-analytics.spec.ts', 'platform analytics support excludes SYSTEM GUEST booking and venue conversations from human TTFR'): 1,
    ('platform-analytics.spec.ts', 'platform analytics active support queue exposes measured age separately from resolution'): 1,
    ('platform-analytics.spec.ts', 'platform analytics partial human reply samples remain partial instead of an overall average'): 1,
    ('platform-analytics.spec.ts', 'platform analytics complete zero and unavailable mean are distinct in an empty platform'): 1,
    ('platform-analytics.spec.ts', 'platform analytics 400 error clears data and offers a safe retry'): 1,
    ('platform-analytics.spec.ts', 'platform analytics 500 error clears data and offers a safe retry'): 1,
    ('platform-analytics.spec.ts', 'platform analytics 401 revocation erases data and blocks stale permission reuse'): 1,
    ('platform-analytics.spec.ts', 'platform analytics 403 revocation erases data and blocks stale permission reuse'): 1,
    ('platform-analytics.spec.ts', 'platform analytics ignored-abort stale period response cannot replace the latest result'): 1,
    ('platform-analytics.spec.ts', 'platform analytics account switch clears before paint and cannot restore an old response'): 1,
    ('platform-analytics.spec.ts', 'platform analytics logout erases loaded values without waiting for another API call'): 1,
    ('platform-analytics.spec.ts', 'platform analytics reload return and Telegram reactivation read fresh data'): 1,
    ('platform-analytics.spec.ts', 'platform analytics slow request timeout remains recoverable and late success stays hidden'): 1,
    ('platform-analytics.spec.ts', 'platform analytics missing KPI and unknown capability do not become fake zeros'): 1,
    ('platform-analytics.spec.ts', 'platform analytics rejects null response without leaking previous data'): 1,
    ('platform-analytics.spec.ts', 'platform analytics rejects foreign response without leaking previous data'): 1,
    ('platform-analytics.spec.ts', 'platform analytics rejects wrongTimezone response without leaking previous data'): 1,
    ('platform-analytics.spec.ts', 'platform analytics rejects wrongPeriod response without leaking previous data'): 1,
    ('platform-analytics.spec.ts', 'platform analytics rejects wrongVersion response without leaking previous data'): 1,
    ('platform-analytics.spec.ts', 'platform analytics rejects malformedMetric response without leaking previous data'): 1,
    ('platform-analytics.spec.ts', 'platform analytics adapter rejects unsupported filters before issuing a request'): 1,
    ('platform-analytics.spec.ts', 'platform analytics 360px dark is accessible and preserves exact large currency amounts'): 1,
    ('platform-analytics.spec.ts', 'platform analytics 1440px light is accessible and preserves exact large currency amounts'): 1,
    ('platform-analytics.spec.ts', 'platform analytics DOM excludes confidential data and drilldown uses existing screens without filters'): 1,
    ('venue-money-format.spec.ts', 'money ISO IQD preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO MGA preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO RUB preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO EUR preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO USD preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO JPY preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO KRW preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO KWD preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO BHD preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO CLF preserves the numeric value of 12345 minor units'): 1,
    ('venue-money-format.spec.ts', 'money ISO zero one negative and Long boundaries remain exact for every supported exponent'): 1,
    ('venue-money-format.spec.ts', 'money ISO unknown invalid and nonapplicable currency or amount never guesses a scale'): 1,
    ('venue-money-format.spec.ts', 'money ISO scale ignores Intl defaults and resolved options in ru-RU'): 1,
    ('venue-money-format.spec.ts', 'money ISO scale ignores Intl defaults and resolved options in en-US'): 1,
    ('venue-money-format.spec.ts', 'money ISO scale ignores Intl defaults and resolved options in de-DE'): 1,
    ('venue-money-format.spec.ts', 'money ISO checked-in exponents exactly match the pinned SIX source including NA entries'): 1,
    ('venue-stats.spec.ts', 'stats money real Ktor H2 IQD response passes adapter and renders ISO minor units'): 1,
    ('venue-stats.spec.ts', 'stats money real Ktor H2 MGA response passes adapter and renders ISO minor units'): 1,
    ('venue-stats.spec.ts', 'stats money mixed ISO currencies and Long maximum fit 1440px light'): 1,
    ('venue-stats.spec.ts', 'stats money mixed ISO currencies and Long maximum fit 360px dark'): 1,
    ("venue-stats.spec.ts", 'stats calendar arithmetic validates actual dates and 370-day inclusive ceiling without 24-hour venue arithmetic'): 1,
    ("venue-stats.spec.ts", 'stats money retains exact integer minor units beyond Number precision and ISO fraction digits'): 1,
    ("venue-stats.spec.ts", 'stats real HTTP capture renders orders batches financial shifts bookings visits and operator versus automatic calls'): 1,
    ("venue-stats.spec.ts", 'stats presets include venue today and send 7 or 30 calendar dates in its timezone'): 1,
    ("venue-stats.spec.ts", 'stats custom 2026-03-29 preserves the 23-hour Berlin day'): 1,
    ("venue-stats.spec.ts", 'stats custom 2026-10-25 preserves the 25-hour Berlin day'): 1,
    ("venue-stats.spec.ts", 'stats invalid custom dates do not issue API queries and clear old results'): 1,
    ("venue-stats.spec.ts", 'stats closed frozen finances retain exact currencies and never combine the provisional open shift'): 1,
    ("venue-stats.spec.ts", 'stats complete empty counters differ from unavailable attendance and mean without inventing currency totals'): 1,
    ("venue-stats.spec.ts", 'stats partial history exposes observed subset samples and unknown without displaying raw technical codes'): 1,
    ("venue-stats.spec.ts", 'stats API error clears previously visible money and supports a safe retry'): 1,
    ("venue-stats.spec.ts", 'stats slow response shows progress and timeout permits retry without stale numbers'): 1,
    ("venue-stats.spec.ts", 'stats delayed old period cannot overwrite a newer result even if cancellation is ignored'): 1,
    ("venue-stats.spec.ts", 'stats venue switch disposes old request and never renders foreign financial data'): 1,
    ("venue-stats.spec.ts", 'stats account switch immediately clears sensitive state and rejects a late result'): 1,
    ("venue-stats.spec.ts", 'stats access loss 401 clears data and disables historical controls'): 1,
    ("venue-stats.spec.ts", 'stats access loss 403 clears data and disables historical controls'): 1,
    ("venue-stats.spec.ts", 'stats OWNER can read management data without mutations'): 1,
    ("venue-stats.spec.ts", 'stats MANAGER can read management data without mutations'): 1,
    ("venue-stats.spec.ts", 'stats STAFF has no frontend grant and issues no analytics request'): 1,
    ("venue-stats.spec.ts", 'stats GUEST has no frontend grant and issues no analytics request'): 1,
    ("venue-stats.spec.ts", 'stats PLATFORM_OWNER has no frontend grant and issues no analytics request'): 1,
    ("venue-stats.spec.ts", 'stats filters apply table only within an operational section and preserve finance scope'): 1,
    ("venue-stats.spec.ts", 'stats missing table capability keeps unfiltered results and explains the unavailable filter'): 1,
    ("venue-stats.spec.ts", 'stats unsupported contract and foreign response fail closed without displaying data'): 1,
    ("venue-stats.spec.ts", 'stats unknown KPI capability stays unavailable and never becomes a fabricated zero'): 1,
    ("venue-stats.spec.ts", 'stats keyboard opens explanations and applies custom dates using native controls'): 1,
    ("venue-stats.spec.ts", 'stats shell retains navigation venue switch reload and closes revoked membership'): 1,
    ("venue-stats.spec.ts", 'stats Telegram deactivate hides private data and activated reloads a current snapshot'): 1,
    ("venue-stats.spec.ts", 'stats 1440px light layout is readable without horizontal overflow'): 1,
    ("venue-stats.spec.ts", 'stats 360px dark layout is readable without horizontal overflow'): 1,
    ("guest-smoke.spec.ts", 'loyalty venue delivery correction preserves draft and operation id after lost response'): 1,
    ("guest-smoke.spec.ts", 'loyalty staff can confirm fulfillment but cannot administer correction'): 1,
    ("guest-smoke.spec.ts", 'loyalty guest sees frozen cycles legacy origin and paused reward restrictions after reload'): 1,
    ("guest-smoke.spec.ts", 'loyalty confirm history OWNER shows CONFIRM CORRECT CANCEL after reload'): 1,
    ("guest-smoke.spec.ts", 'loyalty confirm history MANAGER shows CONFIRM CORRECT CANCEL after reload'): 1,
    ("guest-smoke.spec.ts", 'loyalty review P2 staff has operational reward facts without financial history'): 1,
    ("guest-smoke.spec.ts", 'loyalty review P2 applied only guest program stays visible after reload and next earn'): 1,
    ("guest-smoke.spec.ts", 'loyalty review P2 guest cancellation earned promises only conditional reuse'): 1,
    ("guest-smoke.spec.ts", 'loyalty review P2 guest cancellation compensation promises only conditional reuse'): 1,
    ("guest-smoke.spec.ts", 'loyalty003 manager corrects one explicit unit with reason confirmation and unchanged closed bill'): 1,
    ("guest-smoke.spec.ts", 'loyalty003 unknown correction retains operation and input across reload and explicit retry'): 1,
    ("guest-smoke.spec.ts", 'loyalty003 conflict denied and Unicode errors preserve reason without false success'): 1,
    ("guest-smoke.spec.ts", 'loyalty003 staff sees safe sponsored states and must confirm physical issue without financial controls'): 1,
    ("guest-smoke.spec.ts", 'loyalty003 manager cancels only unissued compensation and preserves closed bill on retry'): 1,
    ("guest-smoke.spec.ts", 'loyalty003 correction drafts stay scoped to account and venue and late response cannot replace another venue'): 1,
    ("guest-smoke.spec.ts", 'menu P2-2 missing version blocks featured writes without a fallback'): 1,
    ("guest-smoke.spec.ts", 'menu P2-3 featured controls remain functional after category back'): 1,
    ("guest-smoke.spec.ts", 'menu P2-1 editing only price preserves another editor description'): 1,
    ("guest-smoke.spec.ts", 'menu P2-1 untouched description survives a concurrent update empty'): 1,
    ("guest-smoke.spec.ts", 'menu P2-1 untouched description survives a concurrent update existing'): 1,
    ("guest-smoke.spec.ts", 'menu P2-1 explicit clear is sent even when the stale editor was empty'): 1,
    ("guest-smoke.spec.ts", 'menu P2-1 failed save retries the explicitly edited description and keeps its draft'): 1,
    ("guest-smoke.spec.ts", 'menu P2-1 restoring an untouched description draft does not mark it as a user edit'): 1,
    ("guest-smoke.spec.ts", 'menu P2-2 lost successful response reuses operation id after ABA and renders current server state'): 1,
    ("guest-smoke.spec.ts", 'menu P2-2 unknown unapplied request keeps its id and stale same ids require refresh'): 1,
    ("guest-smoke.spec.ts", 'menu P2-3 repeated category back binds an ordinary featured add exactly once'): 1,
    ("guest-smoke.spec.ts", 'menu P2-3 venue change discards old featured closures and keeps the active visit scope'): 1,
    ("guest-smoke.spec.ts", 'menu content deleting a pinned item explains removal and clears the saved selection'): 1,
    ("guest-smoke.spec.ts", 'menu content authoring unicode draft and clear light'): 1,
    ("guest-smoke.spec.ts", 'menu content authoring unicode draft and clear dark'): 1,
    ("guest-smoke.spec.ts", 'menu content failed description edit keeps the entered text'): 1,
    ("guest-smoke.spec.ts", 'menu content featured ordering conflict refresh preview and reload'): 1,
    ("guest-smoke.spec.ts", 'menu content guest featured item options plain text and mobile light'): 1,
    ("guest-smoke.spec.ts", 'menu content guest featured item options plain text and mobile dark'): 1,
    ("guest-smoke.spec.ts", 'menu content staff has no description or featured management'): 1,
    ("guest-smoke.spec.ts", 'menu content caps featured at six and preserves keyboard reorder focus'): 1,
    ("guest-smoke.spec.ts", 'menu content browse full description without ordering context and no empty featured block'): 1,
    ("guest-smoke.spec.ts", 'menu content stale removed options never add a replacement as an ordinary described item'): 1,
    ("venue-dashboard-alerts.spec.ts", 'first connection is silent, first batch and append of one order plus calls coalesce and replay is silent'): 1,
    ("venue-dashboard-alerts.spec.ts", 'offline recovery catches lower delayed IDs and already handled creations without a sound storm'): 1,
    ("venue-dashboard-alerts.spec.ts", 'bounded repeats and local mute do not ACK, toggle and volume are device only'): 1,
    ("venue-dashboard-alerts.spec.ts", 'autoplay rejection and unavailable storage fail safely with visual alerts'): 1,
    ("venue-dashboard-alerts.spec.ts", 'venue and role switches discard late responses and denied access clears the snapshot'): 1,
    ("venue-dashboard-alerts.spec.ts", 'real HTTP capture renders all cockpit cards and retained first batch plus append'): 1,
    ("venue-dashboard-alerts.spec.ts", 'visibility pause, timeout, offline and account switch discard stale private state'): 1,
    ("venue-dashboard-alerts.spec.ts", 'unsupported Web Locks keeps visual detection and explicitly disables automatic sound'): 1,
    ("venue-dashboard-alerts.spec.ts", 'Web Locks rejection falls back to visual updates without automatic signals'): 1,
    ("venue-dashboard-alerts.spec.ts", '401 clears facts and stops polling until explicit access recovery'): 1,
    ("venue-dashboard-alerts.spec.ts", 'repeat mount and competing windows reserve each new event once, notifications contain no customer data'): 1,
    ("venue-dashboard-alerts.spec.ts", '403 unmounts private calls before delayed me and rejects late private 200 and stale access'): 1,
    ("venue-dashboard-alerts.spec.ts", 'late dashboard 200 cannot restore a context cleared by another venue 403'): 1,
    ("venue-dashboard-alerts.spec.ts", 'stale me actor after account change stays invalid until matching access is obtained'): 1,
    ("venue-dashboard-alerts.spec.ts", 'confirmed role change cannot reenter the old role from stale me or start a revalidation loop'): 1,
    ("venue-dashboard-alerts.spec.ts", 'silent tab discovering first leaves audio pending for enabled tab'): 1,
    ("venue-dashboard-alerts.spec.ts", 'two enabled tabs concurrently deliver one successful audio receipt'): 1,
    ("venue-dashboard-alerts.spec.ts", 'closed delivery owner leaves an expiring lease and another enabled tab recovers'): 1,
    ("venue-dashboard-alerts.spec.ts", 'stalled Web Lock has a bounded wait and recovers after its tab closes'): 1,
    ("venue-dashboard-alerts.spec.ts", 'failed automatic playback is not a receipt and manual enable retries pending audio'): 1,
    ("venue-dashboard-alerts.spec.ts", 'capacity sentinel and oversized responses explicitly limit monitoring without empty success'): 1,
    ("venue-dashboard-alerts.spec.ts", 'rapid receipt capacity preserves enabled preference and resumes pending delivery after grace'): 1,
    ("venue-dashboard-alerts.spec.ts", '200000 and 400000 legacy IDs never accumulate in bounded ledger and new batches still sound'): 1,
    ("venue-dashboard-alerts.spec.ts", 'origin ledger enforces byte context and receipt limits without silent rapid-history eviction'): 1,
    ("halls-seating.spec.ts", "real wire defaults show unknown values and separate future reserve from occupied state"): 1,
    ("halls-seating.spec.ts", "manual booking keeps input and uses one key after lost response and reload"): 1,
    ("halls-seating.spec.ts", "table basics preserve saved geometry and leave an unplaced table unplaced"): 1,
    ("halls-seating.spec.ts", "rule guidance false zero and staff boundary"): 1,
    ("halls-seating.spec.ts", "upload previews before explicit confirmation and preserves old plan on upload failure"): 1,
    ("halls-seating.spec.ts", "revoked access clears persisted drafts and ignores a disposed venue response"): 1,
    ("halls-seating.spec.ts", "guest selection does not reserve and conflict preserves inputs and permits another table"): 1,
    ("halls-seating.spec.ts", "unknown guest submit locks inputs and repeats original operation after reload even when feature was disabled"): 1,
    ("halls-seating.spec.ts", "late response from disposed venue cannot restore another venues content"): 1,
    ("halls-seating.spec.ts", "touch placement, shapes, zoomed drag and reopening use actual image coordinates and physical identity"): 1,
    ("halls-seating.spec.ts", "walk in draft stays separate from booking with the same numeric id after reload"): 1,
    ("halls-seating.spec.ts", "denied command wins over a late successful private hall refresh"): 1,
    ("halls-seating.spec.ts", "guest denied access clears its draft and cannot fall back to ordinary submission"): 1,
    ("halls-seating.spec.ts", "mobile light table operation conflict retains agreed end and release guidance"): 1,
    ("halls-seating.spec.ts", "mobile dark table operation conflict retains agreed end and release guidance"): 1,
    ("halls-seating.spec.ts", "booking conflict between two clients refreshes revision preserves draft and requires explicit new attempt"): 1,
    ("halls-seating.spec.ts", "manual conflict keeps name phone comment and scoped draft across return and account switch"): 1,
    ("halls-seating.spec.ts", "inline table conflict preserves the draft and resubmits only against an acknowledged fresh revision"): 1,
    ("halls-seating.spec.ts", "late conflict refresh cannot restore disposed account and revoked refresh clears conflict draft"): 1,
    ("halls-seating.spec.ts", "hall conflict draft survives real Venue router Telegram BackButton and reload"): 1,
    ("halls-seating.spec.ts", "stale STAFF booking SEAT preserves draft and requires explicit revision confirmation"): 1,
    ("halls-seating.spec.ts", "stale GUEST booking SEAT preserves draft and requires explicit revision confirmation"): 1,
    ("halls-seating.spec.ts", "booking SEAT shows authoritative read only terms and STAFF cannot change the agreement"): 1,
    ("halls-seating.spec.ts", "walk in SEAT keeps editable terms and manager changes booking through assignment"): 1,
    ("halls-seating.spec.ts", "hall settings recovers unknown writes and a failed read without issuing a fresh command"): 1,
    ("halls-seating.spec.ts", "manager manages inline cards in a long list and must acknowledge discarding a draft"): 1,
    ("halls-settings-ux.spec.ts", "built Venue hall settings exposes list, inline forms, upload and visual placement in dark"): 1,
    ("halls-settings-ux.spec.ts", "built Venue hall settings exposes list, inline forms, upload and visual placement in light"): 1,
    ("halls-settings-ux.spec.ts", "scheme has a list return without halls, and exposes a retry after image read failure"): 1,
    ("halls-settings-ux.spec.ts", "staff cannot open hall settings and a denied venue does not display its hall data"): 1,
    (
        "booking-label-parity.spec.ts",
        "shared booking label fixture stays aligned with the production TypeScript helper",
    ): 1,
    (
        "booking-label-parity.spec.ts",
        "authoritative booking labels do not change with the browser timezone",
    ): 1,
    (
        "guest-smoke.spec.ts",
        "guest booking message keeps its client message id for unchanged manual retry after a lost response",
    ): 1,
    (
        "guest-smoke.spec.ts",
        "guest booking message skips the staff alert when staff chat is not configured",
    ): 1,
    (
        "guest-smoke.spec.ts",
        "guest conversation deep link rejects support ticket without clearing unread marker",
    ): 1,
    (
        "guest-smoke.spec.ts",
        "guest support deep links reject booking and venue chats without clearing unread markers",
    ): 1,
    (
        "guest-smoke.spec.ts",
        "guest exact surface deep links clear only the opened thread unread marker",
    ): 1,
    (
        "guest-smoke.spec.ts",
        "guest ignores a late detail response from the previous surface",
    ): 1,
}


def report(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data["suites"], list) or data["errors"] != []:
        raise SystemExit(f"invalid Playwright suites or runner errors: {path}")
    return data


def cases(suites, inherited_file=None):
    for suite in suites:
        suite_file = suite.get("file", inherited_file)
        for spec in suite.get("specs", []):
            for test in spec["tests"]:
                identity = (spec["id"], test["projectName"])
                yield identity, (spec.get("file", suite_file), spec["title"]), test
        yield from cases(suite.get("suites", []), suite_file)


def index(data):
    by_id = {}
    for identity, label, test in cases(data["suites"]):
        if not all(identity) or identity in by_id:
            raise SystemExit(f"duplicate or missing Playwright identity: {identity}")
        by_id[identity] = (label, test)
    return by_id


def listing(path, shard=None):
    data = report(path)
    if data["config"].get("shard") != shard:
        raise SystemExit(f"incorrect Playwright discovery shard: {path}")
    listed = index(data)
    if not listed or any(test["expectedStatus"] != "passed" or test["results"]
                         for _, test in listed.values()):
        raise SystemExit(f"empty or invalid Playwright discovery: {path}")
    return {identity: label for identity, (label, _) in listed.items()}


def verify(directory, shard):
    full = listing(directory / "list-all.json")
    selections = [listing(directory / f"list-{i}.json", {"current": i, "total": 2})
                  for i in (1, 2)]
    first, second = selections
    if first.keys() & second.keys() or first | second != full:
        raise SystemExit("Playwright shards do not partition the full discovery inventory")
    if len(full) < MINIMUM_EXECUTED:
        raise SystemExit(f"incomplete Mini App smoke inventory: {len(full)}/{MINIMUM_EXECUTED}")
    counts = Counter(full.values())
    missing = [label for label, required in REQUIRED_SPECS.items() if counts[label] != required]
    if missing:
        raise SystemExit(f"missing or duplicate mandatory Playwright specs: {missing}")

    actual = report(directory / "results.json")
    if actual["config"].get("shard") != {"current": shard, "total": 2}:
        raise SystemExit("incorrect Playwright execution shard")
    executed = index(actual)
    expected = selections[shard - 1]
    if {identity: label for identity, (label, _) in executed.items()} != expected:
        raise SystemExit("Playwright execution inventory differs from shard discovery")
    for key, count in dict(expected=len(expected), unexpected=0, flaky=0, skipped=0).items():
        value = actual["stats"][key]
        if type(value) is not int or value != count:
            raise SystemExit(f"Playwright {key} count: expected {count}, got {value!r}")
    for label, test in executed.values():
        attempts = test["results"]
        if (test["status"] != "expected" or test["expectedStatus"] != "passed"
                or len(attempts) != 1 or attempts[0]["status"] != "passed"
                or type(attempts[0]["retry"]) is not int or attempts[0]["retry"] != 0
                or attempts[0]["errors"] != []):
            raise SystemExit(f"missing, retried, or non-passing Playwright result: {label}")
    print(f"Playwright shard {shard}/2: {len(executed)} passed, full inventory {len(full)}")


if __name__ == "__main__":
    directory, shard = sys.argv[1:]
    if shard not in {"1", "2"}:
        raise SystemExit("expected Playwright shard 1 or 2")
    verify(Path(directory), int(shard))
