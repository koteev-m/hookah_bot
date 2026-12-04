package com.hookah.platform.backend.billing

import com.hookah.platform.backend.api.BillingInvoiceCorrectionConflict
import com.hookah.platform.backend.api.BillingOperationConflictException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.MessageDigest
import java.sql.Connection
import java.sql.SQLException
import java.util.HexFormat
import java.util.UUID

@Serializable
data class BillingInvoiceCorrectionTerms(
    val periodStart: String,
    val periodEnd: String,
    val amountMinor: Int,
    val currency: String,
)

@Serializable
data class BillingInvoiceCorrectionPreview(
    val invoiceId: Long,
    val invoiceStatus: String,
    val original: BillingInvoiceCorrectionTerms,
    val replacement: BillingInvoiceCorrectionTerms?,
    val courtesyUntil: String? = null,
)

@Serializable
data class BillingInvoiceCorrectionResult(
    val voidedInvoiceId: Long,
    val replacementInvoiceId: Long?,
)

@Serializable
data class BillingInvoiceCorrectionRequest(
    val reason: String,
    val expected: BillingInvoiceCorrectionPreview,
    val courtesyDays: Int = 0,
)

internal fun BillingInvoice.correctionTerms() =
    BillingInvoiceCorrectionTerms(periodStart.toString(), periodEnd.toString(), amountMinor, currency)

internal fun loadCorrectableInvoice(
    connection: Connection,
    repository: BillingInvoiceRepository,
    venueId: Long,
    invoiceId: Long,
): BillingInvoice {
    val invoice =
        repository.loadInvoiceById(connection, invoiceId, forUpdate = true)
            ?.takeIf { it.venueId == venueId } ?: throw NotFoundException()
    if (invoice.status !in setOf(InvoiceStatus.OPEN, InvoiceStatus.PAST_DUE) ||
        !invoice.provider.equals("FAKE", ignoreCase = true) || invoice.paidAt != null ||
        invoice.paymentUrl?.startsWith("fake://invoice/") == false ||
        invoice.providerRawPayload != null
    ) {
        throw BillingInvoiceCorrectionConflict("Исправление доступно только для неоплаченного ручного счёта.")
    }
    val paymentExists =
        connection.prepareStatement("SELECT 1 FROM billing_payments WHERE invoice_id = ?").use { query ->
            query.setLong(1, invoice.id)
            query.executeQuery().use { it.next() }
        }
    if (paymentExists) throw BillingInvoiceCorrectionConflict("У счёта уже есть запись об оплате.")
    return invoice
}

internal fun BillingInvoiceCorrectionRequest.validated(): BillingInvoiceCorrectionRequest {
    val explanation = reason.trim()
    if (explanation.isEmpty() || explanation.codePointCount(0, explanation.length) > 500) {
        throw InvalidInputException("Укажите причину исправления длиной до 500 символов.")
    }
    return copy(reason = explanation)
}

internal fun BillingInvoiceCorrectionRequest.fingerprint(): String =
    HexFormat.of().formatHex(
        MessageDigest.getInstance(
            "SHA-256",
        ).digest(Json.encodeToString(BillingInvoiceCorrectionRequest.serializer(), this).toByteArray()),
    )

internal fun replayInvoiceCorrection(
    connection: Connection,
    key: UUID,
    invoiceId: Long,
    actor: Long,
    fingerprint: String,
): BillingInvoiceCorrectionResult? =
    connection.prepareStatement(
        "SELECT invoice_id, actor_user_id, request_fingerprint, replacement_invoice_id " +
            "FROM billing_invoice_corrections WHERE operation_key = ?",
    ).use { query ->
        query.setObject(1, key)
        query.executeQuery().use { rows ->
            if (!rows.next()) return null
            if (rows.getLong(1) != invoiceId || rows.getLong(2) != actor || rows.getString(3) != fingerprint) {
                throw BillingOperationConflictException()
            }
            BillingInvoiceCorrectionResult(invoiceId, rows.getObject(4, java.lang.Long::class.java)?.toLong())
        }
    }

internal fun recordInvoiceCorrection(
    connection: Connection,
    key: UUID,
    actor: Long,
    fingerprint: String,
    result: BillingInvoiceCorrectionResult,
) {
    connection.prepareStatement(
        "INSERT INTO billing_invoice_corrections " +
            "(operation_key, invoice_id, actor_user_id, request_fingerprint, replacement_invoice_id) " +
            "VALUES (?, ?, ?, ?, ?)",
    ).use { insert ->
        insert.setObject(1, key)
        insert.setLong(2, result.voidedInvoiceId)
        insert.setLong(3, actor)
        insert.setString(4, fingerprint)
        insert.setObject(5, result.replacementInvoiceId)
        try {
            insert.executeUpdate()
        } catch (error: SQLException) {
            if (error.sqlState == "23505") throw BillingOperationConflictException()
            throw error
        }
    }
}
