package com.hookah.platform.backend.miniapp.subscription

import com.hookah.platform.backend.miniapp.venue.VenueStatus
import kotlinx.serialization.Serializable
import java.util.Locale

enum class SubscriptionStatus(val wire: String) {
    TRIAL("trial"),
    ACTIVE("active"),
    PAST_DUE("past_due"),
    CANCELED("canceled"),
    SUSPENDED("suspended"),
    SUSPENDED_BY_PLATFORM("suspended_by_platform"),
    UNKNOWN("unknown"),
    ;

    companion object {
        private val blockedForGuest =
            setOf(
                CANCELED,
                SUSPENDED,
                SUSPENDED_BY_PLATFORM,
                UNKNOWN,
            )
        val blockedDbValues: List<String> = blockedForGuest.map { it.wire }

        fun fromDb(value: String?): SubscriptionStatus {
            return when (value?.lowercase(Locale.ROOT)) {
                "trial" -> TRIAL
                "active" -> ACTIVE
                "past_due" -> PAST_DUE
                "canceled", "cancelled" -> CANCELED
                "suspended" -> SUSPENDED
                "suspended_by_platform" -> SUSPENDED_BY_PLATFORM
                else -> UNKNOWN
            }
        }
    }

    fun isBlockedForGuest(): Boolean = blockedForGuest.contains(this)
}

data class VenueAvailability(
    val venueStatus: VenueStatus,
    val subscriptionStatus: String,
    val available: Boolean,
    val reason: String?,
)

@Serializable
data class GuestAvailabilityDisplay(
    val available: Boolean,
    val reason: String? = null,
)

fun resolveGuestAvailabilityDisplay(
    venueStatus: VenueStatus,
    subscriptionStatus: SubscriptionStatus?,
    includeSubscriptionReason: Boolean,
    maintenanceActive: Boolean = false,
): GuestAvailabilityDisplay? {
    if (maintenanceActive) return GuestAvailabilityDisplay(available = false, reason = "MAINTENANCE")
    // A missing subscription follows different rules for public browsing and order actions.
    if (venueStatus == VenueStatus.PUBLISHED && subscriptionStatus == null) return null
    val availability = VenueAvailabilityResolver.resolve(venueStatus, subscriptionStatus ?: SubscriptionStatus.UNKNOWN)
    return GuestAvailabilityDisplay(
        available = availability.available,
        reason =
            if (availability.reason == "SUBSCRIPTION_BLOCKED" && !includeSubscriptionReason) {
                "GUEST_ACCESS_RESTRICTED"
            } else {
                availability.reason
            },
    )
}

object VenueAvailabilityResolver {
    fun resolve(
        venueStatus: VenueStatus,
        subscriptionStatus: SubscriptionStatus,
    ): VenueAvailability {
        if (venueStatus != VenueStatus.PUBLISHED) {
            return VenueAvailability(
                venueStatus = venueStatus,
                subscriptionStatus = subscriptionStatus.wire,
                available = false,
                reason = "VENUE_NOT_AVAILABLE",
            )
        }

        if (subscriptionStatus.isBlockedForGuest()) {
            return VenueAvailability(
                venueStatus = venueStatus,
                subscriptionStatus = subscriptionStatus.wire,
                available = false,
                reason = "SUBSCRIPTION_BLOCKED",
            )
        }

        return VenueAvailability(
            venueStatus = venueStatus,
            subscriptionStatus = subscriptionStatus.wire,
            available = true,
            reason = null,
        )
    }
}
