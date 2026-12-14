package com.hookah.platform.backend.platform

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.subscription.GuestAvailabilityDisplay
import com.hookah.platform.backend.miniapp.subscription.SubscriptionStatus
import com.hookah.platform.backend.miniapp.subscription.SuspensionSource
import com.hookah.platform.backend.miniapp.subscription.resolveGuestAvailabilityDisplay
import com.hookah.platform.backend.miniapp.venue.VenuePublicationRequirement
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import com.hookah.platform.backend.miniapp.venue.publicationGaps
import io.ktor.http.Parameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.time.LocalDateTime
import java.time.ZoneOffset
import javax.sql.DataSource

@Serializable
internal data class PipelinePage(
    val counts: Map<String, Long>,
    val rows: List<PipelineRow>,
    val beforeId: Long?,
)

@Serializable
internal data class PipelineRow(
    val id: Long,
    val application: PipelineApplication?,
    val venue: PipelineVenue?,
)

@Serializable
internal data class PipelineApplication(
    val name: String,
    val city: String,
    val status: String,
    val createdAt: String,
    val linkedVenueId: Long?,
)

@Serializable
internal data class PipelineVenue(
    val id: Long,
    val name: String,
    val city: String?,
    val owners: List<PlatformVenueOwnerDto>,
    val missing: List<VenuePublicationRequirement>,
    val publication: VenueStatus?,
    val availability: GuestAvailabilityDisplay?,
    val subscription: String?,
    val trialEnd: String?,
    val trialExpired: Boolean,
    val confirmed: Long,
    val lastPaidAt: String?,
    val overdue: Long,
    val reconcile: Long,
)

private const val PAGE_SIZE = 20

// Aggregate per invoice before joining venues. A second success or a refund needs reconciliation.
private val commercialFacts =
    """
    LEFT JOIN venue_subscriptions s ON s.venue_id = v.id
    LEFT JOIN (
        SELECT venue_id,
               COUNT(CASE WHEN proven THEN 1 END) AS confirmed,
               MAX(CASE WHEN proven THEN paid_at END) AS last_paid_at,
               COUNT(CASE WHEN NOT proven AND needs_proof THEN 1 END) AS reconcile,
               COUNT(CASE WHEN overdue THEN 1 END) AS overdue
        FROM (
            SELECT i.venue_id, i.id, i.paid_at,
                   i.status = 'PAID' AND i.paid_at IS NOT NULL AND i.paid_at <= CURRENT_TIMESTAMP
                   AND COUNT(p.id) = 1 AND COUNT(CASE WHEN p.status = 'SUCCEEDED'
                       AND p.provider = i.provider AND p.amount_minor = i.amount_minor AND p.currency = i.currency
                       AND p.occurred_at <= CURRENT_TIMESTAMP
                       AND p.provider_event_id = CONCAT('manual:', CAST(i.id AS VARCHAR)) THEN 1 END) = 1 AS proven,
                   i.status = 'PAID' OR COUNT(p.id) > 0 AS needs_proof,
                   i.status = 'PAST_DUE' OR (i.status = 'OPEN' AND i.due_at < CURRENT_TIMESTAMP) AS overdue
            FROM billing_invoices i
            LEFT JOIN billing_payments p ON p.invoice_id = i.id AND p.status IN ('SUCCEEDED', 'REFUNDED')
            GROUP BY i.venue_id, i.id, i.status, i.paid_at, i.due_at, i.provider, i.amount_minor, i.currency
        ) evidence
        GROUP BY venue_id
    ) b ON b.venue_id = v.id
    """.trimIndent()

private const val EXPIRED_TRIAL = "LOWER(s.status) = 'trial' AND s.trial_end < CURRENT_TIMESTAMP"
private val applications =
    mapOf(
        "all" to "TRUE",
        "pending" to "r.status = 'PENDING'",
        "approved" to "r.status = 'APPROVED'",
        "linked" to "v.id IS NOT NULL",
        "unlinked" to "r.status = 'APPROVED' AND r.linked_venue_id IS NULL",
        "rejected" to "r.status = 'REJECTED'",
        "cancelled" to "r.status = 'CANCELLED'",
    )
private val venues =
    mapOf(
        "all" to "TRUE",
        "attention" to
            """(b.overdue > 0 OR b.reconcile > 0 OR s.status IS NULL OR LOWER(s.status) NOT IN ('active', 'trial')
                OR ($EXPIRED_TRIAL) OR (LOWER(s.status) = 'trial' AND s.trial_end IS NULL)
                OR v.status = 'SUSPENDED'
                OR NOT EXISTS (SELECT 1 FROM venue_members m WHERE m.venue_id = v.id AND UPPER(m.role) = 'OWNER'))""",
        "draft" to "v.status = 'DRAFT'",
        "published" to "v.status = 'PUBLISHED'",
        "trial" to "LOWER(s.status) = 'trial' AND s.trial_end >= CURRENT_TIMESTAMP",
        "paid" to "b.confirmed > 0",
    )

private class PipelineQuery(params: Parameters) {
    init {
        if (params.names().any { it !in setOf("section", "filter", "q", "beforeId") || params.getAll(it)?.size != 1 }) {
            throw InvalidInputException("Invalid pipeline parameters")
        }
    }

    val requests =
        when (params["section"]) {
            "applications" -> true
            "venues" -> false
            else -> throw InvalidInputException("Invalid section")
        }
    val filters = if (requests) applications else venues
    val filter = filters[params["filter"] ?: "all"] ?: throw InvalidInputException("Invalid filter")
    val beforeId =
        params["beforeId"]?.let {
            it.toLongOrNull()?.takeIf { id -> id > 0 } ?: throw InvalidInputException("Invalid beforeId")
        }
    val id = if (requests) "r.id" else "v.id"
    val from =
        if (requests) {
            "venue_connection_requests r LEFT JOIN venues v ON v.id = r.linked_venue_id AND v.status <> 'DELETED'"
        } else {
            "venues v"
        }
    val term = params["q"].orEmpty().trim().also { if (it.length > 100) throw InvalidInputException("Query too long") }
    val where =
        buildList {
            if (!requests) add("v.status <> 'DELETED'")
            if (term.isNotEmpty()) {
                val fields = if (requests) "r.venue_name, ' ', r.city, ' ', " else ""
                add(
                    "(LOWER(CONCAT(${fields}v.name, ' ', v.city)) LIKE LOWER(?) ESCAPE '!' " +
                        "OR CAST($id AS VARCHAR) = ? OR CAST(v.id AS VARCHAR) = ?)",
                )
            }
        }.joinToString(" AND ").ifEmpty { "TRUE" }
}

internal class PlatformPipeline(
    private val dataSource: DataSource?,
    private val repository: PlatformVenueRepository,
) {
    suspend fun read(
        params: Parameters,
        maintenance: Boolean,
    ): PipelinePage =
        withContext(Dispatchers.IO) {
            val query = PipelineQuery(params)
            val db = dataSource ?: throw DatabaseUnavailableException()
            try {
                db.connection.use { connection ->
                    connection.isReadOnly = true
                    connection.transactionIsolation = Connection.TRANSACTION_REPEATABLE_READ
                    connection.autoCommit = false
                    try {
                        // Match the KPI snapshot for legacy UTC billing timestamps without a zone.
                        if (connection.metaData.databaseProductName == "PostgreSQL") {
                            connection.createStatement().use { it.execute("SET LOCAL TIME ZONE 'UTC'") }
                        }
                        snapshot(connection, query, maintenance)
                    } finally {
                        connection.rollback()
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }

    private fun snapshot(
        connection: Connection,
        query: PipelineQuery,
        maintenance: Boolean,
    ): PipelinePage {
        val columns = query.filters.values.joinToString(", ") { "COUNT(CASE WHEN $it THEN 1 END)" }
        val joins = if (query.requests) "" else commercialFacts
        val counts =
            query.select(connection, "SELECT $columns FROM ${query.from} $joins WHERE ${query.where}") { rs ->
                check(rs.next())
                query.filters.keys.mapIndexed { i, key -> key to rs.getLong(i + 1) }.toMap()
            }
        val application =
            if (query.requests) {
                """r.venue_name, r.city AS requested_city, r.created_at, r.status AS decision, r.linked_venue_id,"""
            } else {
                ""
            }
        val cursor = if (query.beforeId != null) "AND ${query.id} < ?" else ""
        val sql =
            """
            SELECT ${query.id} AS row_id, $application
                   v.id, v.name, v.city, v.address, v.card_description, v.status, v.suspension_source,
                   s.status AS subscription, s.suspension_source AS sub_source, s.trial_end,
                   settings.trial_end_date, ($EXPIRED_TRIAL) AS expired,
                   b.confirmed, b.last_paid_at, b.overdue, b.reconcile,
                   (SELECT COUNT(DISTINCT weekday) FROM venue_booking_hours WHERE venue_id = v.id) = 7 AS hours_ready,
                   EXISTS (SELECT 1 FROM menu_items mi JOIN menu_categories mc
                           ON mc.id = mi.category_id AND mc.venue_id = mi.venue_id
                           WHERE mi.venue_id = v.id AND mi.is_available = true AND mc.is_active = true) AS menu_ready
            FROM ${query.from} $commercialFacts
            LEFT JOIN venue_subscription_settings settings ON settings.venue_id = v.id
            WHERE ${query.where} AND ${query.filter} $cursor
            ORDER BY ${query.id} DESC LIMIT ${PAGE_SIZE + 1}
            """.trimIndent()
        val results =
            query.select(connection, sql, query.beforeId) { rs ->
                buildList {
                    while (rs.next()) add(rs.row(query.requests, maintenance))
                }
            }
        val page = results.take(PAGE_SIZE)
        val owners = repository.listOwnersForVenues(connection, page.mapNotNull { it.venue?.id }.distinct())
        val rows =
            page.map { row ->
                val venue = row.venue ?: return@map row
                row.copy(venue = venue.copy(owners = owners.getValue(venue.id).map { it.toOwnerDto() }))
            }
        return PipelinePage(counts, rows, if (results.size > PAGE_SIZE) rows.last().id else null)
    }

    private fun <T> PipelineQuery.select(
        connection: Connection,
        sql: String,
        cursor: Long? = null,
        read: (ResultSet) -> T,
    ): T =
        connection.prepareStatement(sql).use { statement ->
            var index = 1
            if (term.isNotEmpty()) {
                val escaped = term.replace("!", "!!").replace("%", "!%").replace("_", "!_")
                statement.setString(index++, "%$escaped%")
                statement.setString(index++, term)
                statement.setString(index++, term)
            }
            cursor?.let { statement.setLong(index, it) }
            statement.executeQuery().use(read)
        }

    private fun ResultSet.row(
        requests: Boolean,
        maintenance: Boolean,
    ): PipelineRow {
        val application =
            if (requests) {
                PipelineApplication(
                    getString("venue_name"),
                    getString("requested_city"),
                    getString("decision"),
                    getTimestamp("created_at").toInstant().toString(),
                    getLong("linked_venue_id").takeUnless { wasNull() },
                )
            } else {
                null
            }
        val venueId = getLong("id").takeUnless { wasNull() }
        return PipelineRow(getLong("row_id"), application, venueId?.let { venue(it, maintenance) })
    }

    private fun ResultSet.venue(
        id: Long,
        maintenance: Boolean,
    ): PipelineVenue {
        val publication = VenueStatus.fromDb(getString("status"))
        val subscription = getString("subscription")?.let { SubscriptionStatus.fromDb(it) }
        val trialEnd = getTimestamp("trial_end")?.toInstant()
        return PipelineVenue(
            id = id,
            name = getString("name"),
            city = getString("city"),
            owners = emptyList(),
            missing =
                publicationGaps(
                    getString("name"),
                    getString("address"),
                    getString("card_description"),
                    getBoolean("hours_ready"),
                    getBoolean("menu_ready"),
                ),
            publication = publication,
            availability =
                publication?.let {
                    resolveGuestAvailabilityDisplay(
                        it,
                        subscription,
                        includeSubscriptionReason = true,
                        maintenanceActive = maintenance,
                        publicationSource = SuspensionSource.fromDb(getString("suspension_source")),
                        subscriptionSource = SuspensionSource.fromDb(getString("sub_source")),
                    )
                },
            subscription = subscription?.wire,
            trialEnd = trialEnd?.let { getDate("trial_end_date")?.toLocalDate()?.toString() ?: it.toString() },
            trialExpired = getBoolean("expired"),
            confirmed = getLong("confirmed"),
            lastPaidAt = getObject("last_paid_at", LocalDateTime::class.java)?.toInstant(ZoneOffset.UTC)?.toString(),
            overdue = getLong("overdue"),
            reconcile = getLong("reconcile"),
        )
    }
}
