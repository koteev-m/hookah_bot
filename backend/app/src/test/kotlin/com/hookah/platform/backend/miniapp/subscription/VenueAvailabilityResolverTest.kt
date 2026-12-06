package com.hookah.platform.backend.miniapp.subscription

import com.hookah.platform.backend.miniapp.venue.VenueStatus
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VenueAvailabilityResolverTest {
    @Test
    fun `management display shows maintenance even when the venue would otherwise be available`() {
        val availability =
            resolveGuestAvailabilityDisplay(
                VenueStatus.PUBLISHED,
                SubscriptionStatus.PAST_DUE,
                includeSubscriptionReason = false,
                maintenanceActive = true,
            )
        assertEquals(
            GuestAvailabilityDisplay(false, "MAINTENANCE", listOf(GuestAvailabilityRestriction.MAINTENANCE)),
            availability,
        )
    }

    @Test
    fun `management displays coexistence and leaves unproven causes unknown`() {
        fun state(includeSubscription: Boolean) =
            resolveGuestAvailabilityDisplay(
                VenueStatus.SUSPENDED,
                SubscriptionStatus.SUSPENDED_BY_PLATFORM,
                includeSubscriptionReason = includeSubscription,
                maintenanceActive = true,
                subscriptionSource = SuspensionSource.BILLING_RULES,
            )

        val operational = state(false)
        assertEquals(
            listOf(
                GuestAvailabilityRestriction.MAINTENANCE,
                GuestAvailabilityRestriction.PUBLICATION_SUSPENSION_UNKNOWN,
                GuestAvailabilityRestriction.GUEST_ACCESS_RESTRICTED,
            ),
            operational?.restrictions,
        )
        assertEquals(GuestAvailabilityRestriction.SUBSCRIPTION_BILLING_RULES, state(true)?.restrictions?.last())
    }

    @Test
    fun `trial subscription with active venue is available`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.PUBLISHED,
                subscriptionStatus = SubscriptionStatus.TRIAL,
            )

        assertTrue(availability.available)
        assertNull(availability.reason)
        assertEquals("trial", availability.subscriptionStatus)
    }

    @Test
    fun `active subscription with active venue is available`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.PUBLISHED,
                subscriptionStatus = SubscriptionStatus.ACTIVE,
            )

        assertTrue(availability.available)
        assertNull(availability.reason)
        assertEquals("active", availability.subscriptionStatus)
    }

    @Test
    fun `past due subscription keeps active venue available`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.PUBLISHED,
                subscriptionStatus = SubscriptionStatus.PAST_DUE,
            )

        assertTrue(availability.available)
        assertNull(availability.reason)
        assertEquals("past_due", availability.subscriptionStatus)
    }

    @Test
    fun `canceled subscription blocks active venue`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.PUBLISHED,
                subscriptionStatus = SubscriptionStatus.CANCELED,
            )

        assertFalse(availability.available)
        assertEquals("SUBSCRIPTION_BLOCKED", availability.reason)
        assertEquals("canceled", availability.subscriptionStatus)
    }

    @Test
    fun `suspended by platform blocks active venue`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.PUBLISHED,
                subscriptionStatus = SubscriptionStatus.SUSPENDED_BY_PLATFORM,
            )

        assertFalse(availability.available)
        assertEquals("SUBSCRIPTION_BLOCKED", availability.reason)
        assertEquals("suspended_by_platform", availability.subscriptionStatus)
    }

    @Test
    fun `suspended subscription blocks active venue`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.PUBLISHED,
                subscriptionStatus = SubscriptionStatus.SUSPENDED,
            )

        assertFalse(availability.available)
        assertEquals("SUBSCRIPTION_BLOCKED", availability.reason)
        assertEquals("suspended", availability.subscriptionStatus)
    }

    @Test
    fun `unknown subscription blocks active venue`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.PUBLISHED,
                subscriptionStatus = SubscriptionStatus.UNKNOWN,
            )

        assertFalse(availability.available)
        assertEquals("SUBSCRIPTION_BLOCKED", availability.reason)
        assertEquals("unknown", availability.subscriptionStatus)
    }

    @Test
    fun `suspended venue is not available even with active subscription`() {
        val availability =
            VenueAvailabilityResolver.resolve(
                venueStatus = VenueStatus.SUSPENDED,
                subscriptionStatus = SubscriptionStatus.ACTIVE,
            )

        assertFalse(availability.available)
        assertEquals("VENUE_NOT_AVAILABLE", availability.reason)
        assertEquals("active", availability.subscriptionStatus)
    }
}
