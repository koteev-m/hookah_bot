#!/usr/bin/env python3
"""Run and verify freshly executed release-critical route/security suites."""
import argparse
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree


GROUPS = ("billing", "venue", "guest-telegram")
MINIMUM_SUITES = 117
REPORT_DIR = Path("backend/app/build/test-results/test")
MARKER_PATH = Path("backend/app/build/analytics-billing-ci-run.json")


def route_group(class_name):
    package = class_name.removeprefix("com.hookah.platform.backend.")
    if package.startswith(("analytics.", "miniapp.venue.accounting.")):
        return "billing"
    if package.startswith(("miniapp.venue.", "platform.", "venue.", "ai.VenueAssistant")):
        return "venue"
    return "guest-telegram"


def prepare():
    identity = {key: os.environ[key] for key in ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_SHA")}
    if not all(identity.values()):
        raise SystemExit("missing billing CI run identity")
    MARKER_PATH.parent.mkdir(parents=True, exist_ok=True)
    MARKER_PATH.write_text(json.dumps({**identity, "startedAt": datetime.now(timezone.utc).isoformat()}))


expected_classes = [
    "com.hookah.platform.backend.ai.VenueAssistantPostgresHttpTest",
    "com.hookah.platform.backend.miniapp.venue.BookingReminderSettingsHttpTest",
    "com.hookah.platform.backend.miniapp.venue.StaffCallFactsPostgresTest",
    "com.hookah.platform.backend.platform.PlatformPipelineTest",
    "com.hookah.platform.backend.promotions.PromotionRuleEngineTest",
    "com.hookah.platform.backend.analytics.VenueProductsCategoryPostgresHttpTest",
    "com.hookah.platform.backend.analytics.PlatformBillingKpiH2Test",
    "com.hookah.platform.backend.analytics.PlatformBillingKpiPostgresTest",
    "com.hookah.platform.backend.analytics.KpiReadModelsH2Test",
    "com.hookah.platform.backend.analytics.KpiReadModelsPostgresTest",
    "com.hookah.platform.backend.analytics.VenueOperationsPostgresHttpTest",
    "com.hookah.platform.backend.analytics.VenueBookingAttentionPostgresHttpTest",
    "com.hookah.platform.backend.analytics.KpiRoutesTest",
    "com.hookah.platform.backend.analytics.VenueStatsUiContractTest",
    "com.hookah.platform.backend.analytics.PlatformAnalyticsUiContractTest",
    "com.hookah.platform.backend.miniapp.guest.GuestVenueRoutesTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingAutoOpenH2Test",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingAutoOpenPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCheckoutConcurrencyPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingExtensionConcurrencyPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingHttpContractTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingMigrationTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingOrderProjectionTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationH2Test",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationPostgresHttpTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingPercentChannelsPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepositoryH2Test",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepositoryPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRoutesTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentH2Test",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresHttpTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultH2Test",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateReplayPostgresHttpTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingMediaTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingRepositoryTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingLifecycleTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingHttpContractTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingMigrationTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingConcurrencyPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingFixRegressionTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingFixConcurrencyPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingReviewFixRegressionTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingReviewFixHttpTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingReviewFixPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingCheckoutConcurrencyPostgresTest",
    "com.hookah.platform.backend.telegram.TelegramQuickOrderConcurrencyPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingCheckoutFixHttpTest",
    "com.hookah.platform.backend.miniapp.venue.seating.SeatingCheckoutFixTest",
    "com.hookah.platform.backend.venue.links.VenuePublicLinksTest",
    "com.hookah.platform.backend.venue.links.VenuePublicLinksRoutesTest",
    "com.hookah.platform.backend.venue.links.VenuePublicLinksPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.VenuePublicationRoutesTest",
    "com.hookah.platform.backend.miniapp.venue.VenuePublicationPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaLifecycleH2Test",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaLifecyclePostgresTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaMigrationPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaRoutesPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaStorageTest",
    "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoStorageTest",
    "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoRoutesPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaValidationTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaConcurrencyPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaPdfSecurityTest",
    "com.hookah.platform.backend.miniapp.venue.media.VenueInfoPdfClientTest",
    "com.hookah.platform.backend.miniapp.guest.GuestOrderRoutesTest",
    "com.hookah.platform.backend.telegram.db.GuestOrderIdempotencyFingerprintTest",
    "com.hookah.platform.backend.miniapp.guest.GuestVisitRoutesTest",
    "com.hookah.platform.backend.miniapp.guest.GuestTableResolveRoutesTest",
    "com.hookah.platform.backend.miniapp.guest.GuestTableResolveAvailabilityTest",
    "com.hookah.platform.backend.miniapp.guest.GuestTableResolveAvailabilityPostgresTest",
    "com.hookah.platform.backend.miniapp.guest.db.GuestTableContextActivationRepositoryTest",
    "com.hookah.platform.backend.miniapp.guest.db.GuestTableContextTeardownRepositoryTest",
    "com.hookah.platform.backend.miniapp.guest.db.PlatformGuestTableMutationCoordinatorTest",
    "com.hookah.platform.backend.telegram.PlatformGuestQrPendingConfirmationStoreTest",
    "com.hookah.platform.backend.miniapp.guest.GuestTabsRoutesTest",
    "com.hookah.platform.backend.miniapp.guest.GuestStaffCallRoutesTest",
    "com.hookah.platform.backend.miniapp.shift.ShiftExtensionRoutesTest",
    "com.hookah.platform.backend.support.SupportTicketRoutesTest",
    "com.hookah.platform.backend.support.SupportThreadReadRepositoryTest",
    "com.hookah.platform.backend.telegram.BookingMessageStaffChatNotifierTest",
    "com.hookah.platform.backend.telegram.StaffChatNotifierTest",
    "com.hookah.platform.backend.telegram.TelegramOutboxVenueAuthorityTest",
    "com.hookah.platform.backend.telegram.TelegramOutboxWorkerTest",
    "com.hookah.platform.backend.miniapp.venue.VenueOrderRoutesTest",
    "com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardRoutesTest",
    "com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardCapacityPostgresTest",
    "com.hookah.platform.backend.miniapp.venue.promotions.VenuePromotionRoutesTest",
    "com.hookah.platform.backend.telegram.db.VenuePromotionRepositoryTest",
    "com.hookah.platform.backend.miniapp.venue.menu.VenueMenuRepositoryTest",
    "com.hookah.platform.backend.miniapp.venue.menu.MenuContentH2Test",
    "com.hookah.platform.backend.miniapp.venue.menu.MenuContentPostgresTest",
    "com.hookah.platform.backend.telegram.db.LoyaltyLifecycleH2Test",
    "com.hookah.platform.backend.telegram.db.LoyaltyLifecyclePostgresTest",
    "com.hookah.platform.backend.telegram.db.LoyaltyPaidMigrationTest",
    "com.hookah.platform.backend.telegram.MenuPresentationTest",
    "com.hookah.platform.backend.miniapp.venue.VenueMenuRoutesTest",
    "com.hookah.platform.backend.miniapp.venue.AuditLogRepositoryTest",
    "com.hookah.platform.backend.miniapp.venue.VenueStaffRoutesTest",
    "com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepositoryTest",
    "com.hookah.platform.backend.miniapp.venue.staff.VenueStaffRepositoryTest",
    "com.hookah.platform.backend.platform.PlatformVenueRoutesTest",
    "com.hookah.platform.backend.platform.PlatformVenueHistoryPostgresTest",
    "com.hookah.platform.backend.platform.PlatformRoutesTest",
    "com.hookah.platform.backend.platform.PlatformVenueRepositoryTest",
    "com.hookah.platform.backend.platform.PlatformVenueMemberRepositoryTest",
    "com.hookah.platform.backend.platform.VenueOwnerAccountRepositoryTest",
    "com.hookah.platform.backend.telegram.db.VenueConnectionRequestRepositoryTest",
    "com.hookah.platform.backend.telegram.db.VenueRepositoryTest",
    "com.hookah.platform.backend.miniapp.venue.VenueOnboardingRoutesTest",
    "com.hookah.platform.backend.platform.PlatformOnboardingRoutesTest",
    "com.hookah.platform.backend.telegram.TelegramBotRouterVenueConnectionRequestFlowTest",
    "com.hookah.platform.backend.telegram.TelegramBotRouterTableTokenTest",
    "com.hookah.platform.backend.telegram.TelegramKeyboardsTest",
]


def run(group, extra_selectors, *, offline=False):
    prepare()
    classes = [name for name in expected_classes if route_group(name) == group]
    if not classes or set(classes) & set(extra_selectors) or len(extra_selectors) != len(set(extra_selectors)):
        raise SystemExit("empty or overlapping route/security selections")
    command = ["./gradlew", "--no-daemon", "--no-build-cache", "--max-workers=1"]
    if offline:
        command.append("--offline")
    command.extend((":backend:app:test", "--rerun", "--console=plain"))
    for name in [*classes, *extra_selectors]:
        command.extend(("--tests", name))
    os.execvpe(command[0], command, {
        **os.environ, "JAVA_TOOL_OPTIONS": "-Dapi.version=1.44", "_JAVA_OPTIONS": "-Xmx4g", "TZ": "UTC",
    })


def verify(group=None):
    marker = json.loads(MARKER_PATH.read_text())
    for key in ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_SHA"):
        if not os.environ.get(key) or marker.get(key) != os.environ[key]:
            raise SystemExit(f"billing CI run identity mismatch: {key}")
    started = datetime.fromisoformat(marker["startedAt"])
    now = datetime.now(timezone.utc)
    if started.utcoffset() != timezone.utc.utcoffset(started) or started > now:
        raise SystemExit("invalid billing CI start time")
    billing_classes = {
        "com.hookah.platform.backend.analytics.PlatformBillingKpiH2Test",
        "com.hookah.platform.backend.analytics.PlatformBillingKpiPostgresTest",
    }
    strict_classes = billing_classes | {"com.hookah.platform.backend.analytics.VenueProductsCategoryPostgresHttpTest", "com.hookah.platform.backend.analytics.VenueOperationsPostgresHttpTest", "com.hookah.platform.backend.analytics.VenueBookingAttentionPostgresHttpTest"}
    strict_classes |= {"com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultH2Test", "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultPostgresTest", "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateReplayPostgresHttpTest", "com.hookah.platform.backend.miniapp.venue.accounting.AccountingMigrationTest", "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentH2Test", "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresTest", "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresHttpTest"}
    strict_classes |= {
        "com.hookah.platform.backend.ai.VenueAssistantPostgresHttpTest",
        "com.hookah.platform.backend.miniapp.venue.BookingReminderSettingsHttpTest",
        "com.hookah.platform.backend.miniapp.venue.StaffCallFactsPostgresTest",
        "com.hookah.platform.backend.platform.PlatformPipelineTest",
        "com.hookah.platform.backend.promotions.PromotionRuleEngineTest",
        "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoStorageTest",
        "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoRoutesPostgresTest",
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaStorageTest",
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaLifecyclePostgresTest",
    }
    required_minimums = {
        "com.hookah.platform.backend.ai.VenueAssistantPostgresHttpTest": 2,
        "com.hookah.platform.backend.miniapp.venue.BookingReminderSettingsHttpTest": 2,
        "com.hookah.platform.backend.miniapp.venue.StaffCallFactsPostgresTest": 2,
        "com.hookah.platform.backend.platform.PlatformPipelineTest": 2,
        "com.hookah.platform.backend.promotions.PromotionRuleEngineTest": 42,
        "com.hookah.platform.backend.analytics.VenueProductsCategoryPostgresHttpTest": 1,
        "com.hookah.platform.backend.analytics.VenueOperationsPostgresHttpTest": 1,
        "com.hookah.platform.backend.analytics.VenueBookingAttentionPostgresHttpTest": 1,
        "com.hookah.platform.backend.analytics.PlatformBillingKpiH2Test": 5,
        "com.hookah.platform.backend.analytics.PlatformBillingKpiPostgresTest": 6,
        "com.hookah.platform.backend.analytics.KpiReadModelsH2Test": 30,
        "com.hookah.platform.backend.analytics.KpiReadModelsPostgresTest": 32,
        "com.hookah.platform.backend.analytics.KpiRoutesTest": 1,
        "com.hookah.platform.backend.analytics.VenueStatsUiContractTest": 2,
        "com.hookah.platform.backend.analytics.PlatformAnalyticsUiContractTest": 1,
        "com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardRoutesTest": 3,
        "com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardPostgresTest": 1,
        "com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardCapacityPostgresTest": 1,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingAutoOpenH2Test": 7,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingAutoOpenPostgresTest": 11,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCheckoutConcurrencyPostgresTest": 8,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingExtensionConcurrencyPostgresTest": 7,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingHttpContractTest": 1,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingMigrationTest": 4,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingOrderProjectionTest": 1,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationH2Test": 4,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationPostgresTest": 5,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationPostgresHttpTest": 1,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingPercentChannelsPostgresTest": 1,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepositoryH2Test": 18,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepositoryPostgresTest": 19,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRoutesTest": 1,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentH2Test": 5,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresTest": 7,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresHttpTest": 1,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultH2Test": 4,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultPostgresTest": 5,
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateReplayPostgresHttpTest": 1,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingMediaTest": 2,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingRepositoryTest": 5,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingLifecycleTest": 6,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingHttpContractTest": 1,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingMigrationTest": 2,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingConcurrencyPostgresTest": 5,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingFixRegressionTest": 8,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingFixConcurrencyPostgresTest": 4,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingReviewFixRegressionTest": 4,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingReviewFixHttpTest": 2,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingReviewFixPostgresTest": 3,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingCheckoutConcurrencyPostgresTest": 5,
        "com.hookah.platform.backend.telegram.TelegramQuickOrderConcurrencyPostgresTest": 6,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingCheckoutFixHttpTest": 1,
        "com.hookah.platform.backend.miniapp.venue.seating.SeatingCheckoutFixTest": 3,
        "com.hookah.platform.backend.venue.links.VenuePublicLinksTest": 8,
        "com.hookah.platform.backend.venue.links.VenuePublicLinksRoutesTest": 4,
        "com.hookah.platform.backend.venue.links.VenuePublicLinksPostgresTest": 3,
        "com.hookah.platform.backend.miniapp.venue.VenuePublicationRoutesTest": 1,
        "com.hookah.platform.backend.miniapp.venue.VenuePublicationPostgresTest": 3,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaLifecycleH2Test": 12,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaLifecyclePostgresTest": 14,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaMigrationPostgresTest": 1,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaRoutesPostgresTest": 3,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaStorageTest": 4,
        "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoStorageTest": 4,
        "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoRoutesPostgresTest": 2,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaValidationTest": 4,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaConcurrencyPostgresTest": 1,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaPdfSecurityTest": 1,
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoPdfClientTest": 3,
        "com.hookah.platform.backend.miniapp.guest.GuestTableResolveAvailabilityTest": 20,
        "com.hookah.platform.backend.miniapp.guest.GuestTableResolveAvailabilityPostgresTest": 20,
        "com.hookah.platform.backend.support.SupportTicketRoutesTest": 15,
        "com.hookah.platform.backend.support.SupportThreadReadRepositoryTest": 21,
        "com.hookah.platform.backend.telegram.BookingMessageStaffChatNotifierTest": 8,
        "com.hookah.platform.backend.telegram.StaffChatNotifierTest": 40,
        "com.hookah.platform.backend.telegram.TelegramOutboxVenueAuthorityTest": 3,
        "com.hookah.platform.backend.telegram.TelegramOutboxWorkerTest": 19,
        "com.hookah.platform.backend.miniapp.guest.GuestOrderRoutesTest": 61,
        "com.hookah.platform.backend.telegram.db.GuestOrderIdempotencyFingerprintTest": 7,
        "com.hookah.platform.backend.miniapp.venue.menu.VenueMenuRepositoryTest": 54,
        "com.hookah.platform.backend.miniapp.venue.menu.MenuContentH2Test": 15,
        "com.hookah.platform.backend.miniapp.venue.menu.MenuContentPostgresTest": 15,
        "com.hookah.platform.backend.miniapp.venue.VenueOrderRoutesTest": 29,
        "com.hookah.platform.backend.telegram.db.LoyaltyLifecycleH2Test": 44,
        "com.hookah.platform.backend.telegram.db.LoyaltyLifecyclePostgresTest": 45,
        "com.hookah.platform.backend.telegram.db.LoyaltyPaidMigrationTest": 4,
        "com.hookah.platform.backend.telegram.MenuPresentationTest": 2,
        "com.hookah.platform.backend.miniapp.venue.VenueMenuRoutesTest": 48,
        "com.hookah.platform.backend.miniapp.venue.VenueStaffRoutesTest": 34,
        "com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepositoryTest": 11,
        "com.hookah.platform.backend.platform.PlatformVenueRoutesTest": 16,
        "com.hookah.platform.backend.platform.PlatformVenueHistoryPostgresTest": 1,
        "com.hookah.platform.backend.platform.PlatformRoutesTest": 9,
        "com.hookah.platform.backend.platform.PlatformVenueRepositoryTest": 1,
        "com.hookah.platform.backend.platform.PlatformVenueMemberRepositoryTest": 1,
        "com.hookah.platform.backend.platform.VenueOwnerAccountRepositoryTest": 9,
        "com.hookah.platform.backend.telegram.db.VenueConnectionRequestRepositoryTest": 11,
        "com.hookah.platform.backend.telegram.db.VenueRepositoryTest": 7,
        "com.hookah.platform.backend.miniapp.venue.VenueOnboardingRoutesTest": 8,
        "com.hookah.platform.backend.platform.PlatformOnboardingRoutesTest": 15,
        "com.hookah.platform.backend.telegram.TelegramBotRouterVenueConnectionRequestFlowTest": 18,
        "com.hookah.platform.backend.telegram.TelegramBotRouterTableTokenTest": 562,
        "com.hookah.platform.backend.telegram.TelegramKeyboardsTest": 169,
    }
    required_test_names = {
        "com.hookah.platform.backend.miniapp.guest.GuestTableResolveAvailabilityTest": {
            "two confirmed browser guests order independently on Chromium",
            "two confirmed browser guests order independently on WebKit",
            "table QR web preview stays separate from two authenticated guests and the operational queue",
        },
        "com.hookah.platform.backend.miniapp.guest.GuestTableResolveAvailabilityPostgresTest": {
            "two confirmed browser guests order independently on Chromium",
            "two confirmed browser guests order independently on WebKit",
            "table QR web preview stays separate from two authenticated guests and the operational queue",
        },
        "com.hookah.platform.backend.ai.VenueAssistantPostgresHttpTest": {
            "disabled assistant is closed even on direct calls",
            "assistant uses current venue membership and never returns foreign data",
        },
        "com.hookah.platform.backend.miniapp.venue.BookingReminderSettingsHttpTest": {
            "venue preferences are owner controlled scoped audited and independent from worker configuration",
            "manager membership stays locked until the recent reminder read finishes",
        },
        "com.hookah.platform.backend.miniapp.venue.StaffCallFactsPostgresTest": {
            "active and exact reads share actual transitions and never infer an ambiguous actor",
            "active queue keeps tied calls beyond the first page when an earlier row leaves the queue",
        },
        "com.hookah.platform.backend.platform.PlatformPipelineTest": {"h2", "postgres"},
        "com.hookah.platform.backend.promotions.PromotionRuleEngineTest": {
            "historical conflict metadata cannot displace a discount on another line under the new policy",
            "same basket always picks the least costly eligible trigger and skip restores both discounts",
        },
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaRoutesPostgresTest": {
            "recovery blocks all media surfaces and requires new authority upload and explicit publication(Path)",
        },
        "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoRoutesPostgresTest": {
            "authenticated direct photo API visibility privacy and safe failures",
        },
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaStorageTest": {
            "[1] hookah-tootah-media-staging-eu", "[2] hookah-tootah-media-production-eu",
        },
        "com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaLifecyclePostgresTest": {
            "production backup inventory observes visibility and keeps deleted bytes out of recovery",
            "production recovery filters hall section and venue access changes independently",
        },
        "com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoStorageTest": {
            "[1] hookah-tootah-media-staging-eu", "[2] hookah-tootah-media-production-eu",
            "explicit staging config fails closed on missing foreign public or production settings",
            "upload exhaustion does not consume privacy withdrawal quota",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultH2Test": {
            "CREATE identity survives reload and identical concurrent sale",
            "CREATE receipt is actor payload and venue bound with fresh access check and no duplicate",
            "legacy identity stays unknown and receipt preserves frozen report and fingerprint",
            "CREATE audit failure rolls back identity sale shift and history",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateResultPostgresTest": {
            "concurrent CREATE receipts remain distinct and ledger failure rolls back",
            "CREATE identity survives reload and identical concurrent sale",
            "CREATE receipt is actor payload and venue bound with fresh access check and no duplicate",
            "legacy identity stays unknown and receipt preserves frozen report and fingerprint",
            "CREATE audit failure rolls back identity sale shift and history",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingCreateReplayPostgresHttpTest": {
            "CREATE across separate JVMs pays original and preserves identical concurrent sale",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingMigrationTest": {
            "H2 forward migration preserves old history and order snapshots",
            "PostgreSQL forward migration preserves old history and order snapshots",
            "H2 CREATE receipt upgrade preserves legacy rows without backfill",
            "PostgreSQL CREATE receipt upgrade preserves legacy rows without backfill",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentH2Test": {
            "atomic split pays 990 once stable component identities durable replay and single correction",
            "split validates every component and explicit partial acknowledgment before any write",
            "split audit failure rolls back both receipts and retry commits exactly one operation",
            "split cannot cross tenant revoked closed canceled active or unknown sale boundaries",
            "financial totals denominator ignores payment components and GET writes nothing",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresTest": {
            "split versus PAY EDIT CLOSE and replay serialize with actual PostgreSQL blocking",
            "failure after writing both split components restores snapshot event command and audit",
            "atomic split pays 990 once stable component identities durable replay and single correction",
            "split validates every component and explicit partial acknowledgment before any write",
            "split audit failure rolls back both receipts and retry commits exactly one operation",
            "split cannot cross tenant revoked closed canceled active or unknown sale boundaries",
            "financial totals denominator ignores payment components and GET writes nothing",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingSplitPaymentPostgresHttpTest": {
            "payment UI HTTP PostgreSQL restart replay list and KPI share authoritative totals",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationH2Test": {
            "completed text reconciliation confirms only unallocated net and permits acknowledged frozen close",
            "unknown zero unverified currency corrupt snapshots active and foreign sources cannot reconcile",
            "reconciliation audit failure rolls back snapshot command history and money atomically",
            "mixed text confirmed total is never allocated to guessed goods discounts or gifts",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationPostgresTest": {
            "completed text reconciliation confirms only unallocated net and permits acknowledged frozen close",
            "unknown zero unverified currency corrupt snapshots active and foreign sources cannot reconcile",
            "reconciliation audit failure rolls back snapshot command history and money atomically",
            "mixed text confirmed total is never allocated to guessed goods discounts or gifts",
            "concurrent text reconciliation preserves CAS and one existing digital identity",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingChatReconciliationPostgresHttpTest": {
            "completed CHAT webhook order has a guarded financial reconciliation and close path",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingPercentChannelsPostgresTest": {
            "Bot Mini App fallback percent accounting and analytics preserve one source per purchase over HTTP",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepositoryH2Test": {
            "percent discount is exact once per line retains mode and replays without payment",
            "percent rejects invalid dual gifted and unreasoned input atomically and never creates overpayment",
            "menu price conflict requires confirmation and hidden category cannot create a manual sale",
            "percent corrections preserve digital source discounts and atomic audit failure leaves no purchase",
            "text fallback without snapshots requires reconciliation instead of a confirmed zero bill",
            "legacy command fingerprint and frozen snapshots omit new percent defaults",
        },
        "com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepositoryPostgresTest": {
            "percent discount is exact once per line retains mode and replays without payment",
            "percent rejects invalid dual gifted and unreasoned input atomically and never creates overpayment",
            "menu price conflict requires confirmation and hidden category cannot create a manual sale",
            "percent corrections preserve digital source discounts and atomic audit failure leaves no purchase",
            "text fallback without snapshots requires reconciliation instead of a confirmed zero bill",
            "legacy command fingerprint and frozen snapshots omit new percent defaults",
        },
        "com.hookah.platform.backend.analytics.VenueProductsCategoryPostgresHttpTest": {
            "product categories complete range HTTP preserves RBAC read only and real click contract",
        },
        "com.hookah.platform.backend.analytics.KpiReadModelsH2Test": {
            "product search retains every source and currency of matching stable identities before pagination",
            "product currency filters preserve scoped unknown currency without assigning its units or money",
            "product category totals precede pagination and retain stable duplicate identities",
            "product grouped currencies sources gifts and missing price never claim complete money",
            "product category filters reject foreign keys without losing unknown historical rows",
            "tab scoped completed additions and complete product quantity do not merge personal bills",
            "complete product source includes unsold identities and pagination independent search",
            "legacy missing time and missing tab remain unknown instead of zero repeat share",
            "product filters are strict scoped and money sort needs currency",
            "gift quantity and historical manual lines remain separate from digital accounting projection",
            "accounting EDIT gifts preserve exact delivered identity without duplicating quantities",
            "ambiguous accounting gift amounts remain unknown and canonical gifts never double count",
            "completed additions require CLOSED tab while ACTIVE tabs remain a separate snapshot",
            "booking attention follows committed guest conversation not booking status or closed thread",
        },
        "com.hookah.platform.backend.analytics.KpiReadModelsPostgresTest": {
            "product search retains every source and currency of matching stable identities before pagination",
            "product currency filters preserve scoped unknown currency without assigning its units or money",
            "product category totals precede pagination and retain stable duplicate identities",
            "product grouped currencies sources gifts and missing price never claim complete money",
            "product category filters reject foreign keys without losing unknown historical rows",
            "tab scoped completed additions and complete product quantity do not merge personal bills",
            "complete product source includes unsold identities and pagination independent search",
            "legacy missing time and missing tab remain unknown instead of zero repeat share",
            "product filters are strict scoped and money sort needs currency",
            "gift quantity and historical manual lines remain separate from digital accounting projection",
            "accounting EDIT gifts preserve exact delivered identity without duplicating quantities",
            "ambiguous accounting gift amounts remain unknown and canonical gifts never double count",
            "completed additions require CLOSED tab while ACTIVE tabs remain a separate snapshot",
            "booking attention follows committed guest conversation not booking status or closed thread",
        },
        "com.hookah.platform.backend.analytics.VenueOperationsPostgresHttpTest": {
            "committed PostgreSQL writers reach authenticated HTTP and real browser adapter without read writes",
        },
        "com.hookah.platform.backend.analytics.VenueBookingAttentionPostgresHttpTest": {
            "booking attention exact thread HTTP preserves isolation read markers and unseen new messages",
        },

        "com.hookah.platform.backend.analytics.PlatformBillingKpiPostgresTest": {
            "dense PostgreSQL snapshot preserves results without a payment scan per invoice",
        },
        "com.hookah.platform.backend.support.SupportTicketRoutesTest": {
            "allowed generic guest notifications persist replies with queued true",
            "denied generic guest notifications persist replies with queued false",
            "confirmed Platform Guest surface contract rejects cross inbox opens without raw marker mutation or facts",
        },
        "com.hookah.platform.backend.support.SupportThreadReadRepositoryTest": {
            "NULL author venue chat participates in every unread projection and clears on exact open",
            "NULL author support and unrelated threads stay excluded and unauthorized actors get no count facts",
        },
        "com.hookah.platform.backend.telegram.BookingMessageStaffChatNotifierTest": {
            "traffic policy rejects an unlisted staff chat without creating outbox state",
            "product linked allowed staff group enqueues once during v126 smoke",
            "product linked maintenance denied staff group creates zero outbox state",
        },
        "com.hookah.platform.backend.telegram.StaffChatNotifierTest": {
            "disallowed staff chat is skipped before notification state or outbox",
        },
        "com.hookah.platform.backend.telegram.TelegramOutboxWorkerTest": {
            "maintenance claim leaves denied rows byte identical and reaches later allowed rows",
            "claim skips disallowed rows without mutation and does not starve allowed rows",
            "disallowed producers create no outbox or staff notification state",
            "malformed payload is terminal local validation without transport fallback or metrics",
            "maintenance staff notifications require the exact reviewed and product linked venue staff chat",
            "product worker rechecks staff chat authority immediately before dispatch",
        },
        "com.hookah.platform.backend.telegram.TelegramOutboxVenueAuthorityTest": {
            "new send radar and activity edit share one claim rollback and PostgreSQL concurrent retry",
            "product venue enqueue rejects stale staff chat after relink",
        },
        "com.hookah.platform.backend.miniapp.venue.VenueStaffRoutesTest": {
            "audit failure returns safe error and rolls back role change and removal",
        },
        "com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepositoryTest": {
            "staff manager and owner acceptance write one exact safe targeted audit each",
            "accept audit failure rolls back membership and invite use",
            "concurrent double accept commits one staff membership and one invite use",
            "accept versus revoke race has exactly one winner without partial membership",
        },
        "com.hookah.platform.backend.platform.PlatformVenueHistoryPostgresTest": {
            "platform history scopes evidence by venue and continues by audit id after a new write",
        },
        "com.hookah.platform.backend.platform.PlatformVenueRoutesTest": {
            "owner invite acceptance audit failure rolls back owner assignment and invite use",
            "second operational owner invite preserves existing commercial owner across audit rollback and retry",
            "product admission supports platform owner to new venue owner to external staff and manager",
        },
        "com.hookah.platform.backend.telegram.db.LoyaltyLifecycleH2Test": {
            "atomic split reconciles loyalty only after full result and exact replay earns nothing twice",
            "confirm history original sequence is exactly CONFIRM CORRECT CANCEL",
        },
        "com.hookah.platform.backend.telegram.db.LoyaltyLifecyclePostgresTest": {
            "atomic split reconciles loyalty only after full result and exact replay earns nothing twice",
            "confirm history original sequence is exactly CONFIRM CORRECT CANCEL",
        },
        "com.hookah.platform.backend.telegram.TelegramBotRouterTableTokenTest": {
            "review P2 guest bot shows applied only history and makes cancellation conditional",
            "bot booking create uses zone A once when resolver would next return zone B",
            "product mode gives a brand new private identity the normal guest menu",
            "product mode lets unknown identities preview and accept staff manager and owner invites",
            "product mode rejects a staff callback copied into another group before idempotency",
            "product mode callback answer is enqueued only with exact venue group authority",
        },
        "com.hookah.platform.backend.telegram.TelegramQuickOrderConcurrencyPostgresTest": {
            "rejected request cannot execute from an older callback after MOVE back or RELEASE and new seating",
            "parallel confirms replay one batch while another guest and venue progress",
            "confirm and cancel or edit serialize on the durable request in both operation orders",
            "lost commit response refuses cancellation and editing while precommit error retains safe retry",
            "both writer overloads enforce request identity and terminal denial without a router cleanup",
            "failed Telegram refusal notification cannot reopen a terminal request",
        },
    }
    suite_names = set(expected_classes)
    if (len(suite_names) < MINIMUM_SUITES or len(suite_names) != len(expected_classes)
            or not (strict_classes | required_minimums.keys() | required_test_names.keys()) <= suite_names):
        raise SystemExit("incomplete or duplicate route/security suite inventory")
    totals = {key: 0 for key in ("tests", "skipped", "failures", "errors")}
    problems = []
    for class_name in expected_classes:
        if group is not None and route_group(class_name) != group:
            continue
        report = REPORT_DIR / f"TEST-{class_name}.xml"
        if not report.is_file():
            problems.append(f"missing JUnit XML: {report}")
            continue
        if report.stat().st_mtime < started.timestamp():
            problems.append(f"stale XML file: {class_name}")
        suite = ElementTree.parse(report).getroot()
        counts = {key: int(suite.attrib.get(key, "0")) for key in totals}
        for key, value in counts.items():
            totals[key] += value
        minimum_tests = required_minimums.get(class_name, 1)
        if class_name in strict_classes:
            cases = suite.findall("testcase")
            if suite.tag != "testsuite" or suite.attrib.get("name") != class_name:
                problems.append(f"billing suite identity mismatch: {class_name}")
            if not {"tests", "skipped", "failures", "errors", "time", "timestamp"} <= suite.attrib.keys():
                problems.append(f"incomplete billing suite metadata: {class_name}")
            if len(cases) != counts["tests"] or len(cases) < minimum_tests:
                problems.append(f"incomplete executed billing cases: {class_name} actual={len(cases)}")
            if len(cases) != len(list(suite.iter("testcase"))):
                problems.append(f"nested billing cases: {class_name}")
            names = [(case.attrib.get("name") or "").removesuffix("()") for case in cases]
            if not all(names) or len(names) != len(set(names)):
                problems.append(f"missing or duplicate billing case names: {class_name}")
            for case in cases:
                if case.attrib.get("classname") != class_name:
                    problems.append(f"billing testcase identity mismatch: {class_name}")
                if any(case.find(f".//{status}") is not None for status in ("skipped", "failure", "error")):
                    problems.append(f"non-passing billing testcase: {class_name} {case.attrib.get('name')}")
                if case.attrib.get("status", "run") not in ("run", "passed"):
                    problems.append(f"unexecuted billing testcase: {class_name}")
            try:
                durations = [float(node.attrib["time"]) for node in [suite, *cases]]
                timestamp = datetime.fromisoformat(suite.attrib["timestamp"])
                if not all(math.isfinite(value) and value >= 0 for value in durations):
                    raise ValueError("invalid duration")
                if timestamp.utcoffset() != timezone.utc.utcoffset(timestamp) or not started <= timestamp <= now:
                    raise ValueError("stale or future suite timestamp")
            except (KeyError, TypeError, ValueError) as error:
                problems.append(f"invalid or stale billing evidence: {class_name}: {error}")
        if counts["tests"] < minimum_tests:
            problems.append(
                f"incomplete suite: {class_name} "
                f"required={minimum_tests} actual={counts['tests']}"
            )
        if any(counts[key] for key in ("skipped", "failures", "errors")):
            problems.append(f"non-passing suite {class_name}: {counts}")
        actual_names = [
            (case.attrib.get("name") or "").removesuffix("()")
            for case in suite.iter("testcase")
        ]
        if ".accounting.AccountingSplitPayment" in class_name:
            cases = suite.findall("testcase")
            if len(cases) != counts["tests"] or len(cases) != len(list(suite.iter("testcase"))):
                problems.append(f"incomplete split-payment cases: {class_name}")
            for case in cases:
                if any(case.find(f".//{state}") is not None for state in ("skipped", "failure", "error")):
                    problems.append(f"non-passing split-payment testcase: {class_name}")
                if case.attrib.get("status", "run") not in ("run", "passed"):
                    problems.append(f"unexecuted split-payment testcase: {class_name}")
        for required_name in required_test_names.get(class_name, set()):
            occurrences = actual_names.count(required_name)
            if occurrences != 1:
                problems.append(
                    f"missing or duplicate mandatory testcase: {class_name} "
                    f"name={required_name!r} actual={occurrences}"
                )

    executed = totals["tests"] - totals["skipped"]
    print(
        "Route/security JUnit: "
        f"discovered={totals['tests']} executed={executed} "
        f"skipped={totals['skipped']} failures={totals['failures']} errors={totals['errors']}"
    )
    if problems:
        raise SystemExit("\n".join(problems))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("run", "verify"))
    parser.add_argument("group", choices=GROUPS)
    parser.add_argument("selectors", nargs="*")
    parser.add_argument("--offline", action="store_true", help="use the already warmed Gradle dependency cache")
    args = parser.parse_args()
    if args.action == "run":
        run(args.group, args.selectors, offline=args.offline)
    elif args.selectors or args.offline:
        parser.error("verify does not accept extra selectors or Gradle options")
    else:
        verify(args.group)
