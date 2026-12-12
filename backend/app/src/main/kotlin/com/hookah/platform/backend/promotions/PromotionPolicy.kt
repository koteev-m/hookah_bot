package com.hookah.platform.backend.promotions

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.venue.TransactionalAuditLogWriter
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.sql.SQLException
import java.util.UUID
import javax.sql.DataSource

@Serializable
internal data class PromotionPolicy(val mode: PromotionCompatibility, val revision: String)

private val legacy = PromotionPolicy(PromotionCompatibility.LEGACY, "0")
private const val FEATURE = "promotionCompatibilityV1"

// The production feature document is PostgreSQL-only. A missing key retains the old contract.
internal fun Connection.promotionPolicy(
    venueId: Long,
    update: Boolean = false,
): PromotionPolicy {
    if (metaData.databaseProductName != "PostgreSQL") return legacy
    val lock = if (update) "FOR UPDATE" else "FOR SHARE"
    return rows(
        "SELECT (features -> '$FEATURE')::text, jsonb_typeof(features) FROM venues WHERE id = ? $lock",
        venueId,
    ) { row ->
        if (row.getString(2) != "object") throw DatabaseUnavailableException()
        val raw = row.getString(1) ?: return@rows legacy
        val policy =
            try {
                Json.decodeFromString<PromotionPolicy>(raw)
            } catch (_: SerializationException) {
                throw DatabaseUnavailableException()
            }
        if (policy.mode == PromotionCompatibility.LEGACY ||
            runCatching { UUID.fromString(policy.revision).toString() }.getOrNull() != policy.revision
        ) {
            throw DatabaseUnavailableException()
        }
        policy
    }.singleOrNull() ?: throw ForbiddenException()
}

internal class PromotionPolicySettings(
    private val source: DataSource?,
    private val audit: TransactionalAuditLogWriter,
) {
    suspend fun access(
        venueId: Long,
        userId: Long,
        change: PromotionPolicy? = null,
    ): PromotionPolicy? =
        withContext(Dispatchers.IO) {
            val ds = source ?: throw DatabaseUnavailableException()
            try {
                ds.connection.use { c ->
                    if (c.metaData.databaseProductName != "PostgreSQL") throw DatabaseUnavailableException()
                    c.autoCommit = false
                    try {
                        val previous = c.promotionPolicy(venueId, update = change != null)
                        val role =
                            c.rows(
                                "SELECT m.role FROM venue_members m JOIN venues v ON v.id = m.venue_id " +
                                    "WHERE m.venue_id = ? AND m.user_id = ? AND v.status <> 'DELETED' FOR SHARE OF m",
                                venueId,
                                userId,
                            ) { VenueRoleMapping.fromDb(it.getString(1)) }.singleOrNull()
                        if (role != VenueRole.OWNER && !(role == VenueRole.MANAGER && change == null)) {
                            throw ForbiddenException()
                        }
                        if (change == null) return@withContext previous
                        if (change.mode == PromotionCompatibility.LEGACY) {
                            throw InvalidInputException("Выберите режим А или Б.")
                        }
                        if (previous.revision != change.revision) return@withContext null
                        if (previous.mode == change.mode) return@withContext previous
                        val policy = PromotionPolicy(change.mode, UUID.randomUUID().toString())
                        c.write(
                            "UPDATE venues SET features = jsonb_set(features, '{$FEATURE}', " +
                                "jsonb_build_object('mode', ?::text, 'revision', ?::text)), " +
                                "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            policy.mode.name,
                            policy.revision,
                            venueId,
                        )
                        audit.appendJson(
                            c,
                            userId,
                            "PROMOTION_COMPATIBILITY_CHANGED",
                            "VENUE",
                            venueId,
                            buildJsonObject {
                                put("venueId", venueId)
                                put("previous", previous.mode.name)
                                put("previousRevision", previous.revision)
                                put("mode", policy.mode.name)
                                put("revision", policy.revision)
                            },
                        )
                        c.commit()
                        policy
                    } finally {
                        c.rollback()
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
}
