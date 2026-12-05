package com.hookah.platform.backend.platform

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.billing.InvoiceStatus
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import java.sql.ResultSet
import java.sql.SQLException
import javax.sql.DataSource

@Serializable
internal enum class PlatformVenueHistoryOperation {
    VENUE_CREATE,
    VENUE_OWNER_ASSIGN,
    VENUE_OWNER_REVOKE,
    VENUE_OWNER_ROLE_CHANGED,
    VENUE_OWNER_INVITE_CREATE,
    VENUE_OWNER_INVITE_ACCEPT,
    VENUE_STATUS_CHANGE,
    BILLING_INVOICE_CORRECTED,
}

@Serializable
internal enum class InviteAcceptanceOutcome {
    GRANTED,
    ROLE_CHANGED,
    UNCHANGED,
}

@Serializable
internal data class PlatformVenueHistoryEntry(
    val id: String,
    val occurredAt: String,
    val operation: PlatformVenueHistoryOperation,
    val actorUserId: String?,
    val targetUserId: String? = null,
    val fromStatus: VenueStatus? = null,
    val toStatus: VenueStatus? = null,
    val inviteOutcome: InviteAcceptanceOutcome? = null,
    val gainedOwnerAccess: Boolean? = null,
    val invoiceId: String? = null,
    val previousInvoiceStatus: InvoiceStatus? = null,
    val invoiceStatus: InvoiceStatus? = null,
    val replacementInvoiceId: String? = null,
    val replacementRecorded: Boolean? = null,
)

@Serializable
internal data class PlatformVenueHistoryResponse(
    val entries: List<PlatformVenueHistoryEntry>,
    val nextBeforeId: String?,
)

internal class PlatformVenueHistoryRepository(private val dataSource: DataSource?) {
    suspend fun list(
        venueId: Long,
        beforeId: Long?,
    ): PlatformVenueHistoryResponse {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT event.*, (
                            SELECT CASE WHEN COUNT(correction.replacement_invoice_id) = 0 THEN 0 ELSE MIN(replacement.id) END
                            FROM billing_invoice_corrections correction
                            LEFT JOIN billing_invoices replacement
                              ON replacement.id = correction.replacement_invoice_id AND replacement.venue_id = ?
                            WHERE event.action = 'BILLING_INVOICE_CORRECTED'
                              AND correction.invoice_id = event.entity_id
                              AND correction.actor_user_id = event.actor_user_id
                            HAVING COUNT(*) = 1
                        ) AS verified_replacement
                        FROM (
                            SELECT a.id, a.created_at, a.actor_user_id, a.target_user_id, a.action, a.entity_id, a.payload_json
                            FROM audit_log a
                            WHERE a.entity_type = 'venue' AND a.entity_id = ? AND a.id <= ?
                              AND (a.action IN (
                                  'VENUE_CREATE', 'VENUE_OWNER_ASSIGN', 'VENUE_OWNER_REVOKE',
                                  'VENUE_OWNER_INVITE_CREATE', 'VENUE_OWNER_INVITE_ACCEPT', 'VENUE_STATUS_CHANGE'
                              ) OR (
                                  a.action IN ('VENUE_STAFF_ROLE_CHANGED', 'VENUE_STAFF_MEMBER_REMOVED')
                                  AND a.payload_json LIKE '%"OWNER"%'
                              ))
                            UNION ALL
                            SELECT a.id, a.created_at, a.actor_user_id, a.target_user_id, a.action, a.entity_id, a.payload_json
                            FROM billing_invoices invoice
                            JOIN audit_log a ON a.entity_type = 'billing_invoice' AND a.entity_id = invoice.id
                            WHERE invoice.venue_id = ? AND a.id <= ? AND a.action = 'BILLING_INVOICE_CORRECTED'
                        ) event
                        ORDER BY event.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        val entries = mutableListOf<PlatformVenueHistoryEntry>()
                        var scanBefore = beforeId
                        statement.setLong(1, venueId)
                        statement.setLong(2, venueId)
                        statement.setLong(4, venueId)
                        statement.setInt(6, PAGE_SIZE + 1)
                        do {
                            val lastAllowedId = scanBefore?.minus(1) ?: Long.MAX_VALUE
                            statement.setLong(3, lastAllowedId)
                            statement.setLong(5, lastAllowedId)
                            var scanned = 0
                            statement.executeQuery().use { rows ->
                                while (entries.size <= PAGE_SIZE && rows.next()) {
                                    scanBefore = rows.getLong("id")
                                    scanned++
                                    rows.project(venueId)?.let(entries::add)
                                }
                            }
                        } while (entries.size <= PAGE_SIZE && scanned == PAGE_SIZE + 1)
                        val page = entries.take(PAGE_SIZE)
                        PlatformVenueHistoryResponse(page, page.lastOrNull()?.id.takeIf { entries.size > PAGE_SIZE })
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun ResultSet.project(venueId: Long): PlatformVenueHistoryEntry? {
        val action = getString("action")
        val parsed = runCatching { Json.parseToJsonElement(getString("payload_json")) as? JsonObject }.getOrNull()
        // The scope comes from the row or invoice FK. A conflicting payload cannot supply any details.
        val payload = parsed?.takeIf { !it.containsKey("venueId") || it.positiveId("venueId") == venueId }
        val oldOwner = payload?.stringValue("oldRole") == "OWNER"
        val newOwner = payload?.stringValue("newRole") == "OWNER"
        val operation =
            when (action) {
                "VENUE_STAFF_ROLE_CHANGED" -> {
                    val roles = setOf("OWNER", "MANAGER", "STAFF", "ADMIN")
                    if (
                        payload?.stringValue("oldRole") !in roles ||
                        payload?.stringValue("newRole") !in roles ||
                        oldOwner == newOwner
                    ) {
                        return null
                    }
                    PlatformVenueHistoryOperation.VENUE_OWNER_ROLE_CHANGED
                }
                "VENUE_STAFF_MEMBER_REMOVED" -> {
                    if (!oldOwner) return null
                    PlatformVenueHistoryOperation.VENUE_OWNER_REVOKE
                }
                else -> PlatformVenueHistoryOperation.valueOf(action)
            }
        val target =
            when (action) {
                "VENUE_OWNER_ASSIGN" -> payload?.positiveId("userId")
                "VENUE_OWNER_REVOKE" -> payload?.positiveId("revokedUserId")
                "VENUE_OWNER_INVITE_ACCEPT", "VENUE_STAFF_ROLE_CHANGED", "VENUE_STAFF_MEMBER_REMOVED" ->
                    positiveColumn("target_user_id")
                else -> null
            }
        val isCorrection = operation == PlatformVenueHistoryOperation.BILLING_INVOICE_CORRECTED
        // Zero confirms a unique operation without a replacement. SQL NULL leaves the outcome unknown.
        val verifiedReplacement = getLong("verified_replacement").takeUnless { wasNull() }
        val replacement = verifiedReplacement?.takeIf { it == payload?.positiveId("replacementInvoiceId") }
        val isStatusChange = operation == PlatformVenueHistoryOperation.VENUE_STATUS_CHANGE
        val isInviteAccept = operation == PlatformVenueHistoryOperation.VENUE_OWNER_INVITE_ACCEPT
        return PlatformVenueHistoryEntry(
            id = getLong("id").toString(),
            occurredAt = getTimestamp("created_at").toInstant().toString(),
            operation = operation,
            actorUserId = positiveColumn("actor_user_id")?.toString(),
            targetUserId = target?.toString(),
            fromStatus = payload?.venueStatus("fromStatus").takeIf { isStatusChange },
            toStatus =
                when (operation) {
                    PlatformVenueHistoryOperation.VENUE_CREATE -> payload?.venueStatus("status")
                    PlatformVenueHistoryOperation.VENUE_STATUS_CHANGE -> payload?.venueStatus("toStatus")
                    else -> null
                },
            inviteOutcome = payload?.inviteOutcome().takeIf { isInviteAccept },
            gainedOwnerAccess = newOwner.takeIf { operation == PlatformVenueHistoryOperation.VENUE_OWNER_ROLE_CHANGED },
            invoiceId = positiveColumn("entity_id")?.toString().takeIf { isCorrection },
            previousInvoiceStatus =
                listOf(InvoiceStatus.OPEN, InvoiceStatus.PAST_DUE)
                    .firstOrNull { isCorrection && it.dbValue == payload?.stringValue("previousStatus") },
            invoiceStatus =
                InvoiceStatus.VOID.takeIf { isCorrection && payload?.stringValue("newStatus") == it.dbValue },
            replacementInvoiceId = replacement?.toString(),
            replacementRecorded =
                when {
                    replacement != null -> true
                    verifiedReplacement == 0L && payload?.get("replacementInvoiceId") == JsonNull -> false
                    else -> null
                },
        )
    }

    private fun JsonObject.inviteOutcome(): InviteAcceptanceOutcome? {
        val alreadyMember = booleanValue("alreadyMember") ?: return null
        val roleChanged = booleanValue("roleChanged") ?: return null
        return when {
            alreadyMember && roleChanged -> InviteAcceptanceOutcome.ROLE_CHANGED
            alreadyMember -> InviteAcceptanceOutcome.UNCHANGED
            !roleChanged -> InviteAcceptanceOutcome.GRANTED
            else -> null
        }
    }

    private fun JsonObject.booleanValue(key: String): Boolean? =
        (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull

    private fun JsonObject.positiveId(key: String): Long? =
        (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull?.takeIf { it > 0 }

    private fun JsonObject.stringValue(key: String): String? =
        (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonObject.venueStatus(key: String): VenueStatus? =
        VenueStatus.entries.firstOrNull { it.dbValue == stringValue(key) }

    private fun ResultSet.positiveColumn(name: String): Long? = getLong(name).takeIf { it > 0 }

    private companion object {
        const val PAGE_SIZE = 20
    }
}
