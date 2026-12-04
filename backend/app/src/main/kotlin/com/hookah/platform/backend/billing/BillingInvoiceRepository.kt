package com.hookah.platform.backend.billing

import com.hookah.platform.backend.api.DatabaseUnavailableException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.sql.Types
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import javax.sql.DataSource

internal class BillingPeriodCoveredException : RuntimeException()

class BillingInvoiceRepository(private val dataSource: DataSource?) {
    suspend fun createInvoice(
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
        dueAt: Instant,
        amountMinor: Int,
        currency: String,
        description: String,
        provider: String,
        providerInvoiceId: String?,
        paymentUrl: String?,
        providerRawPayload: String?,
        status: InvoiceStatus,
        paidAt: Instant?,
        actorUserId: Long?,
    ): BillingInvoice {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val initialAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        lockBillingVenue(connection, venueId)
                        val exact = loadInvoiceByPeriod(connection, venueId, periodStart, periodEnd)
                        val existing =
                            exact ?: findActiveInvoiceOverlapping(connection, venueId, periodStart, periodEnd)
                        if (existing != null) {
                            connection.commit()
                            return@withContext existing
                        }
                        if (coveredByCourtesy(connection, venueId, periodStart, periodEnd)) {
                            throw BillingPeriodCoveredException()
                        }
                        val insertedId =
                            insertInvoice(
                                connection = connection,
                                venueId = venueId,
                                periodStart = periodStart,
                                periodEnd = periodEnd,
                                dueAt = dueAt,
                                amountMinor = amountMinor,
                                currency = currency,
                                description = description,
                                provider = provider,
                                providerInvoiceId = providerInvoiceId,
                                paymentUrl = paymentUrl,
                                providerRawPayload = providerRawPayload,
                                status = status,
                                paidAt = paidAt,
                                actorUserId = actorUserId,
                            )
                        val invoice =
                            if (insertedId != null) {
                                loadInvoiceById(connection, insertedId)
                            } else {
                                loadInvoiceByPeriod(connection, venueId, periodStart, periodEnd)
                            } ?: throw SQLException("Invoice not found after upsert")
                        connection.commit()
                        invoice
                    } catch (e: CancellationException) {
                        rollbackBestEffort(connection)
                        throw e
                    } catch (e: Throwable) {
                        rollbackBestEffort(connection)
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = initialAutoCommit }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal suspend fun <T> withMutation(
        venueId: Long,
        block: (Connection) -> T,
    ): T = BillingAdjustmentRepository(dataSource).withVenueTransaction(venueId, block)

    suspend fun markInvoicePastDue(invoiceId: Long): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    markInvoicePastDue(connection, invoiceId)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal fun markInvoicePastDue(
        connection: Connection,
        invoiceId: Long,
    ): Boolean =
        connection.prepareStatement(
            """
            UPDATE billing_invoices
            SET status = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND status = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, InvoiceStatus.PAST_DUE.dbValue)
            statement.setLong(2, invoiceId)
            statement.setString(3, InvoiceStatus.OPEN.dbValue)
            statement.executeUpdate() > 0
        }

    suspend fun markInvoicePaid(
        invoiceId: Long,
        paidAt: Instant,
        actorUserId: Long?,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    markInvoicePaid(connection, invoiceId, paidAt, actorUserId)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal fun markInvoicePaid(
        connection: Connection,
        invoiceId: Long,
        paidAt: Instant,
        actorUserId: Long?,
    ): Boolean =
        connection.prepareStatement(
            """
            UPDATE billing_invoices
            SET status = ?,
                paid_at = ?,
                updated_at = CURRENT_TIMESTAMP,
                updated_by_user_id = ?
            WHERE id = ?
              AND status IN (?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, InvoiceStatus.PAID.dbValue)
            statement.setObject(2, LocalDateTime.ofInstant(paidAt, ZoneOffset.UTC))
            setLongOrNull(statement, 3, actorUserId)
            statement.setLong(4, invoiceId)
            statement.setString(5, InvoiceStatus.OPEN.dbValue)
            statement.setString(6, InvoiceStatus.PAST_DUE.dbValue)
            statement.executeUpdate() > 0
        }

    suspend fun updateProviderDetails(
        invoiceId: Long,
        providerInvoiceId: String?,
        paymentUrl: String?,
        providerRawPayload: String?,
    ): BillingInvoice {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        UPDATE billing_invoices
                        SET provider_invoice_id = ?,
                            payment_url = ?,
                            provider_raw_payload = ?,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = ? AND status <> 'VOID'
                        """.trimIndent(),
                    ).use { statement ->
                        setStringOrNull(statement, 1, providerInvoiceId)
                        setStringOrNull(statement, 2, paymentUrl)
                        setStringOrNull(statement, 3, providerRawPayload)
                        statement.setLong(4, invoiceId)
                        statement.executeUpdate()
                    }
                    loadInvoiceById(connection, invoiceId) ?: throw SQLException("Invoice not found")
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun findInvoiceByProviderInvoiceId(
        provider: String,
        providerInvoiceId: String,
    ): BillingInvoice? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT *
                        FROM billing_invoices
                        WHERE provider = ?
                          AND provider_invoice_id = ?
                        ORDER BY id DESC
                        LIMIT 1
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, provider)
                        statement.setString(2, providerInvoiceId)
                        statement.executeQuery().use { rs ->
                            if (!rs.next()) {
                                return@withContext null
                            }
                            mapInvoice(rs)
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listOpenInvoicesDueBefore(now: Instant): List<BillingInvoice> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT *
                        FROM billing_invoices
                        WHERE status = ?
                          AND due_at < ?
                        ORDER BY due_at ASC, id ASC
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, InvoiceStatus.OPEN.dbValue)
                        statement.setTimestamp(2, Timestamp.from(now))
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) {
                                    add(mapInvoice(rs))
                                }
                            }
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listPastDueInvoicesDueBefore(now: Instant): List<BillingInvoice> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT *
                        FROM billing_invoices
                        WHERE status = ?
                          AND due_at < ?
                        ORDER BY due_at ASC, id ASC
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, InvoiceStatus.PAST_DUE.dbValue)
                        statement.setTimestamp(2, Timestamp.from(now))
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) {
                                    add(mapInvoice(rs))
                                }
                            }
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listOpenInvoicesDueBetween(
        start: Instant,
        end: Instant,
    ): List<BillingInvoice> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT *
                        FROM billing_invoices
                        WHERE status = ?
                          AND due_at >= ?
                          AND due_at <= ?
                        ORDER BY due_at ASC, id ASC
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, InvoiceStatus.OPEN.dbValue)
                        statement.setTimestamp(2, Timestamp.from(start))
                        statement.setTimestamp(3, Timestamp.from(end))
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) {
                                    add(mapInvoice(rs))
                                }
                            }
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun getInvoiceById(invoiceId: Long): BillingInvoice? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    loadInvoiceById(connection, invoiceId)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun getInvoiceByPeriod(
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
    ): BillingInvoice? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    loadInvoiceByPeriod(connection, venueId, periodStart, periodEnd)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun findLatestPaidInvoicePeriodEnd(venueId: Long): LocalDate? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    findLatestPaidInvoicePeriodEnd(connection, venueId)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal fun findLatestPaidInvoicePeriodEnd(
        connection: Connection,
        venueId: Long,
    ): LocalDate? {
        return connection.prepareStatement(
            """
            SELECT MAX(period_end)
            FROM billing_invoices
            WHERE venue_id = ?
              AND status = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, InvoiceStatus.PAID.dbValue)
            statement.executeQuery().use { rs ->
                rs.next()
                rs.getDate(1)?.toLocalDate()
            }
        }
    }

    suspend fun findOpenOrPastDueInvoiceOverlapping(
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
    ): BillingInvoice? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    findOpenOrPastDueInvoiceOverlapping(connection, venueId, periodStart, periodEnd)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal fun findOpenOrPastDueInvoiceOverlapping(
        connection: Connection,
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
    ): BillingInvoice? {
        return connection.prepareStatement(
            """
            SELECT *
            FROM billing_invoices
            WHERE venue_id = ?
              AND status IN (?, ?)
              AND period_start <= ?
              AND period_end >= ?
            ORDER BY period_start ASC, id ASC
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, InvoiceStatus.OPEN.dbValue)
            statement.setString(3, InvoiceStatus.PAST_DUE.dbValue)
            statement.setDate(4, java.sql.Date.valueOf(periodEnd))
            statement.setDate(5, java.sql.Date.valueOf(periodStart))
            statement.executeQuery().use { rs ->
                if (rs.next()) mapInvoice(rs) else null
            }
        }
    }

    private fun coveredByCourtesy(
        connection: Connection,
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT 1 FROM billing_adjustments
            WHERE venue_id = ? AND kind = 'COURTESY_DAYS'
              AND new_paid_through >= ? AND previous_paid_through < ?
            """.trimIndent(),
        ).use { query ->
            query.setLong(1, venueId)
            query.setObject(2, periodStart)
            query.setObject(3, periodEnd)
            query.executeQuery().use { it.next() }
        }

    private fun findActiveInvoiceOverlapping(
        connection: Connection,
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
    ): BillingInvoice? =
        connection.prepareStatement(
            """
            SELECT * FROM billing_invoices
            WHERE venue_id = ? AND active_period_slot = 1 AND period_start <= ? AND period_end >= ?
            ORDER BY period_start, id
            LIMIT 1
            """.trimIndent(),
        ).use { query ->
            query.setLong(1, venueId)
            query.setObject(2, periodEnd)
            query.setObject(3, periodStart)
            query.executeQuery().use { if (it.next()) mapInvoice(it) else null }
        }

    suspend fun listInvoicesByVenue(
        venueId: Long,
        status: InvoiceStatus?,
        limit: Int,
        offset: Int,
    ): List<BillingInvoice> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    listInvoicesByVenue(connection, venueId, status, limit, offset)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal fun listOutstandingAfter(
        connection: Connection,
        venueId: Long,
        afterId: Long,
        limit: Int,
    ): List<BillingInvoice> {
        val sql =
            """
            SELECT * FROM billing_invoices
            WHERE venue_id = ? AND status IN ('OPEN', 'PAST_DUE') AND id > ?
            ORDER BY id ASC
            LIMIT ?
            """.trimIndent()
        return connection.prepareStatement(sql).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, afterId)
            statement.setInt(3, limit)
            statement.executeQuery().use { rows ->
                buildList { while (rows.next()) add(mapInvoice(rows)) }
            }
        }
    }

    internal fun listInvoicesByVenue(
        connection: Connection,
        venueId: Long,
        status: InvoiceStatus?,
        limit: Int,
        offset: Int,
    ): List<BillingInvoice> {
        val sql =
            if (status == null) {
                """
                SELECT *
                FROM billing_invoices
                WHERE venue_id = ?
                ORDER BY period_start DESC, id DESC
                LIMIT ?
                OFFSET ?
                """.trimIndent()
            } else {
                """
                SELECT *
                FROM billing_invoices
                WHERE venue_id = ?
                  AND status = ?
                ORDER BY period_start DESC, id DESC
                LIMIT ?
                OFFSET ?
                """.trimIndent()
            }
        return connection.prepareStatement(sql).use { statement ->
            statement.setLong(1, venueId)
            if (status == null) {
                statement.setInt(2, limit)
                statement.setInt(3, offset)
            } else {
                statement.setString(2, status.dbValue)
                statement.setInt(3, limit)
                statement.setInt(4, offset)
            }
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        add(mapInvoice(rs))
                    }
                }
            }
        }
    }

    internal fun insertInvoice(
        connection: Connection,
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
        dueAt: Instant,
        amountMinor: Int,
        currency: String,
        description: String,
        provider: String,
        providerInvoiceId: String?,
        paymentUrl: String?,
        providerRawPayload: String?,
        status: InvoiceStatus,
        paidAt: Instant?,
        actorUserId: Long?,
    ): Long? {
        val isH2 = connection.metaData.databaseProductName.equals("H2", ignoreCase = true)
        val sql =
            if (isH2) {
                """
                INSERT INTO billing_invoices (
                    venue_id,
                    period_start,
                    period_end,
                    due_at,
                    amount_minor,
                    currency,
                    description,
                    provider,
                    provider_invoice_id,
                    payment_url,
                    provider_raw_payload,
                    status,
                    paid_at,
                    updated_by_user_id
                )
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                WHERE NOT EXISTS (
                    SELECT 1
                    FROM billing_invoices
                    WHERE venue_id = ?
                      AND period_start = ?
                      AND period_end = ?
                      AND active_period_slot = 1
                )
                """.trimIndent()
            } else {
                """
                INSERT INTO billing_invoices (
                    venue_id,
                    period_start,
                    period_end,
                    due_at,
                    amount_minor,
                    currency,
                    description,
                    provider,
                    provider_invoice_id,
                    payment_url,
                    provider_raw_payload,
                    status,
                    paid_at,
                    updated_by_user_id
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT ON CONSTRAINT uq_billing_invoices_active_period DO NOTHING
                """.trimIndent()
            }
        connection.prepareStatement(sql, Statement.RETURN_GENERATED_KEYS).use { statement ->
            statement.setLong(1, venueId)
            statement.setDate(2, java.sql.Date.valueOf(periodStart))
            statement.setDate(3, java.sql.Date.valueOf(periodEnd))
            statement.setTimestamp(4, Timestamp.from(dueAt))
            statement.setInt(5, amountMinor)
            statement.setString(6, currency)
            statement.setString(7, description)
            statement.setString(8, provider)
            setStringOrNull(statement, 9, providerInvoiceId)
            setStringOrNull(statement, 10, paymentUrl)
            setStringOrNull(statement, 11, providerRawPayload)
            statement.setString(12, status.dbValue)
            setUtcPaidAt(statement, 13, paidAt)
            setLongOrNull(statement, 14, actorUserId)
            if (isH2) {
                statement.setLong(15, venueId)
                statement.setDate(16, java.sql.Date.valueOf(periodStart))
                statement.setDate(17, java.sql.Date.valueOf(periodEnd))
            }
            val updated = statement.executeUpdate()
            if (updated == 0) {
                return null
            }
            statement.generatedKeys.use { keys ->
                return if (keys.next()) keys.getLong(1) else null
            }
        }
    }

    internal fun loadInvoiceById(
        connection: Connection,
        invoiceId: Long,
        forUpdate: Boolean = false,
    ): BillingInvoice? {
        connection.prepareStatement(
            """
            SELECT *
            FROM billing_invoices
            WHERE id = ?
            """.trimIndent() + if (forUpdate) " FOR UPDATE" else "",
        ).use { statement ->
            statement.setLong(1, invoiceId)
            statement.executeQuery().use { rs ->
                if (!rs.next()) {
                    return null
                }
                return mapInvoice(rs)
            }
        }
    }

    internal fun loadInvoiceByPeriod(
        connection: Connection,
        venueId: Long,
        periodStart: LocalDate,
        periodEnd: LocalDate,
    ): BillingInvoice? {
        connection.prepareStatement(
            """
            SELECT *
            FROM billing_invoices
            WHERE venue_id = ?
              AND period_start = ?
              AND period_end = ?
            ORDER BY CASE WHEN active_period_slot = 1 THEN 0 ELSE 1 END, id DESC
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setDate(2, java.sql.Date.valueOf(periodStart))
            statement.setDate(3, java.sql.Date.valueOf(periodEnd))
            statement.executeQuery().use { rs ->
                if (!rs.next()) {
                    return null
                }
                return mapInvoice(rs)
            }
        }
    }

    private fun mapInvoice(rs: ResultSet): BillingInvoice {
        val status =
            InvoiceStatus.fromDb(rs.getString("status"))
                ?: throw SQLException("Unknown invoice status")
        return BillingInvoice(
            id = rs.getLong("id"),
            venueId = rs.getLong("venue_id"),
            periodStart = rs.getDate("period_start").toLocalDate(),
            periodEnd = rs.getDate("period_end").toLocalDate(),
            dueAt = rs.getTimestamp("due_at").toInstant(),
            amountMinor = rs.getInt("amount_minor"),
            currency = rs.getString("currency"),
            description = rs.getString("description"),
            provider = rs.getString("provider"),
            providerInvoiceId = rs.getString("provider_invoice_id"),
            paymentUrl = rs.getString("payment_url"),
            providerRawPayload = rs.getString("provider_raw_payload"),
            status = status,
            createdAt = rs.getTimestamp("created_at").toInstant(),
            updatedAt = rs.getTimestamp("updated_at").toInstant(),
            paidAt = rs.getObject("paid_at", LocalDateTime::class.java)?.toInstant(ZoneOffset.UTC),
            updatedByUserId = rs.getLongOrNull("updated_by_user_id"),
        )
    }

    private fun ResultSet.getLongOrNull(column: String): Long? {
        val value = getLong(column)
        return if (wasNull()) null else value
    }

    private fun setStringOrNull(
        statement: java.sql.PreparedStatement,
        index: Int,
        value: String?,
    ) {
        if (value == null) {
            statement.setNull(index, Types.VARCHAR)
        } else {
            statement.setString(index, value)
        }
    }

    private fun setLongOrNull(
        statement: java.sql.PreparedStatement,
        index: Int,
        value: Long?,
    ) {
        if (value == null) {
            statement.setNull(index, Types.BIGINT)
        } else {
            statement.setLong(index, value)
        }
    }

    private fun setUtcPaidAt(
        statement: java.sql.PreparedStatement,
        index: Int,
        value: Instant?,
    ) {
        if (value == null) {
            statement.setNull(index, Types.TIMESTAMP)
        } else {
            statement.setObject(index, LocalDateTime.ofInstant(value, ZoneOffset.UTC))
        }
    }

    private fun rollbackBestEffort(connection: Connection) {
        runCatching { connection.rollback() }
    }
}
