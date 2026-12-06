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

/** Source recorded by the writer of the current suspension, never inferred from the status. */
enum class SuspensionSource {
    MANUAL_PLATFORM,
    BILLING_RULES,
    ;

    companion object {
        fun fromDb(value: String?): SuspensionSource? = entries.firstOrNull { it.name == value }
    }
}

@Serializable
enum class GuestAvailabilityRestriction {
    MAINTENANCE,
    VENUE_NOT_AVAILABLE,
    PUBLICATION_PLATFORM_MANUAL,
    PUBLICATION_SUSPENSION_UNKNOWN,
    SUBSCRIPTION_BLOCKED,
    SUBSCRIPTION_BILLING_RULES,
    SUBSCRIPTION_SUSPENSION_UNKNOWN,
    GUEST_ACCESS_RESTRICTED,
}

@Serializable
data class GuestAvailabilityDisplay(
    val available: Boolean,
    val reason: String? = null,
    val restrictions: List<GuestAvailabilityRestriction> = emptyList(),
)

fun resolveGuestAvailabilityDisplay(
    venueStatus: VenueStatus,
    subscriptionStatus: SubscriptionStatus?,
    includeSubscriptionReason: Boolean,
    maintenanceActive: Boolean = false,
    publicationSource: SuspensionSource? = null,
    subscriptionSource: SuspensionSource? = null,
): GuestAvailabilityDisplay? {
    // A missing subscription follows different rules for public browsing and order actions.
    if (!maintenanceActive && venueStatus == VenueStatus.PUBLISHED && subscriptionStatus == null) return null
    val restrictions =
        buildList {
            if (maintenanceActive) add(GuestAvailabilityRestriction.MAINTENANCE)
            if (venueStatus != VenueStatus.PUBLISHED) {
                add(
                    when {
                        venueStatus != VenueStatus.SUSPENDED -> GuestAvailabilityRestriction.VENUE_NOT_AVAILABLE
                        publicationSource == SuspensionSource.MANUAL_PLATFORM ->
                            GuestAvailabilityRestriction.PUBLICATION_PLATFORM_MANUAL
                        else -> GuestAvailabilityRestriction.PUBLICATION_SUSPENSION_UNKNOWN
                    },
                )
            }
            if (subscriptionStatus?.isBlockedForGuest() == true) {
                val billingSuspension = subscriptionStatus == SubscriptionStatus.SUSPENDED_BY_PLATFORM
                add(
                    when {
                        !includeSubscriptionReason -> GuestAvailabilityRestriction.GUEST_ACCESS_RESTRICTED
                        billingSuspension && subscriptionSource == SuspensionSource.BILLING_RULES ->
                            GuestAvailabilityRestriction.SUBSCRIPTION_BILLING_RULES
                        billingSuspension || subscriptionStatus == SubscriptionStatus.SUSPENDED ->
                            GuestAvailabilityRestriction.SUBSCRIPTION_SUSPENSION_UNKNOWN
                        else -> GuestAvailabilityRestriction.SUBSCRIPTION_BLOCKED
                    },
                )
            }
        }
    val reason =
        when {
            maintenanceActive -> "MAINTENANCE"
            venueStatus != VenueStatus.PUBLISHED -> "VENUE_NOT_AVAILABLE"
            restrictions.isEmpty() -> null
            includeSubscriptionReason -> "SUBSCRIPTION_BLOCKED"
            else -> "GUEST_ACCESS_RESTRICTED"
        }
    return GuestAvailabilityDisplay(available = restrictions.isEmpty(), reason = reason, restrictions = restrictions)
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
