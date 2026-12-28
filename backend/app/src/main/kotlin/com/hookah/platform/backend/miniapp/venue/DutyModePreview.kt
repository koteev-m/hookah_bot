package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.web.accountName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.sql.Connection
import java.time.Instant
import java.util.UUID

@Serializable
internal data class DutyModePerson(
    val userId: Long,
    val name: String,
    val role: VenueRole,
    val policy: String,
    val linked: Boolean,
    val before: String,
    val after: String,
    val alertsBefore: Boolean,
    val alertsAfter: Boolean,
    val nextStart: String?,
    val until: String?,
)

@Serializable
internal data class DutyModePreview(
    val mode: String,
    val version: String,
    val losingAccess: Int,
    val people: List<DutyModePerson>,
)

internal data class DutyRoster(val members: List<DutyMember>, val preview: DutyModePreview?)

// Schedule, profile and membership writers take the venue lock. Also protect changes to
// account names and settings, which can be written independently of a duty command.
internal fun lockModeInputs(
    c: Connection,
    venue: Long,
) {
    c.rows("SELECT venue_id FROM venue_settings WHERE venue_id=? FOR UPDATE", venue) { it.getLong(1) }
    c.rows("SELECT user_id FROM venue_members WHERE venue_id=? ORDER BY user_id FOR UPDATE", venue) { it.getLong(1) }
    c.rows(
        "SELECT telegram_user_id FROM users WHERE telegram_user_id IN " +
            "(SELECT user_id FROM venue_members WHERE venue_id=?) ORDER BY telegram_user_id FOR UPDATE",
        venue,
    ) { it.getLong(1) }
}

internal fun dutyRoster(
    c: Connection,
    actor: DutyAccess,
    now: Instant,
): DutyRoster {
    val venue = actor.venueId
    val owner = actor.actorRole == VenueRole.OWNER
    val team = actor.canApprove
    val profiles =
        if (owner) {
            c.rows(
                "SELECT linked_user_id,id FROM staff_profiles WHERE venue_id=? " +
                    "AND linked_user_id IS NOT NULL ORDER BY linked_user_id,id",
                venue,
            ) { it.getLong(1) to it.getLong(2) }.groupBy({ it.first }, { it.second })
        } else {
            emptyMap()
        }
    val people = mutableListOf<DutyModePerson>()
    val revisions = mutableListOf<String>()
    val members =
        c.rows(
            "SELECT $DUTY_COLUMNS,u.first_name,u.last_name,u.guest_display_name, " +
                "(SELECT MIN(display_name) FROM staff_profiles p WHERE p.venue_id=m.venue_id " +
                "AND p.linked_user_id=m.user_id AND p.disabled_at IS NULL HAVING COUNT(*)=1) " +
                "AS profile_name $DUTY_FROM " +
                "AND m.venue_id=? ${if (team) "" else "AND m.user_id=?"} ORDER BY m.user_id",
            *if (team) arrayOf(venue) else arrayOf(venue, actor.userId),
        ) { r ->
            val access = DutyAccess.from(r, now)
            val ownName = r.getString("guest_display_name").takeIf { actor.userId == access.userId }
            val name =
                accountName(listOfNotNull(r.getString("profile_name")))
                    ?: accountName(listOfNotNull(r.getString("first_name"), r.getString("last_name")))
                    ?: accountName(listOfNotNull(ownName))
                    ?: "Сотрудник"
            val role = access.actorRole ?: throw ForbiddenException()
            if (owner) {
                val scheduled = if (actor.shifted) access else DutyAccess.from(r, now, previewShift = true)
                val level =
                    when {
                        scheduled.canWork -> "WORK"
                        scheduled.canRead -> "VIEW"
                        else -> "OFF"
                    }
                val links = profiles[access.userId].orEmpty()
                people +=
                    DutyModePerson(
                        access.userId, name, role, access.policy, links.isNotEmpty(),
                        if (actor.shifted) level else "WORK",
                        if (actor.shifted) "WORK" else level,
                        !actor.shifted || scheduled.alerts,
                        actor.shifted || scheduled.alerts,
                        scheduled.nextPlan?.startsAt?.toString(), scheduled.until?.toString(),
                    )
                revisions += "${scheduled.version}/$links/${scheduled.nextPlan?.endsAt}"
            }
            DutyMember(
                access.userId, name, role, access.policy, access.version,
                access.until?.toString(), access.since?.toString(),
                access.nextPlan?.startsAt?.toString(), access.nextPlan?.endsAt?.toString(),
            )
        }
    if (!owner) return DutyRoster(members, null)
    val mode = if (actor.shifted) "FREE" else "SHIFT"
    // Bind the exact ordered decisions, including link identities even if labels and counts coincide.
    val key =
        "${actor.version}/$mode/${actor.before}/${actor.after}/${Json.encodeToString(revisions)}/" +
            Json.encodeToString(people)
    val version = UUID.nameUUIDFromBytes(key.toByteArray()).toString()
    val losing = people.count { it.before == "WORK" && it.after != "WORK" }
    return DutyRoster(members, DutyModePreview(mode, version, losing, people))
}
