package com.hookah.platform.backend.platform

import com.hookah.platform.backend.api.BillingOperationKeyRequiredException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.billing.BillingInvoiceCorrectionRequest
import com.hookah.platform.backend.billing.BillingInvoiceRepository
import com.hookah.platform.backend.billing.BillingOverviewService
import com.hookah.platform.backend.billing.BillingService
import com.hookah.platform.backend.billing.InvoiceStatus
import com.hookah.platform.backend.billing.appendBillingCheckoutEnsureAudit
import com.hookah.platform.backend.billing.toResponse
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.util.UUID

@Serializable
data class PlatformInvoiceDto(
    val id: Long,
    val periodStart: String,
    val periodEnd: String,
    val dueAt: String,
    val amountMinor: Int,
    val currency: String,
    val status: String,
    val paymentUrl: String? = null,
    val checkoutUrl: String? = null,
    val paidAt: String? = null,
)

@Serializable
data class PlatformInvoiceListResponse(
    val invoices: List<PlatformInvoiceDto>,
)

@Serializable
data class PlatformMarkInvoicePaidRequest(
    val occurredAt: String? = null,
)

@Serializable
data class PlatformMarkInvoicePaidResponse(
    val ok: Boolean,
    val alreadyPaid: Boolean,
)

@Serializable
data class PlatformAddCourtesyDaysRequest(
    val days: Int,
    val reason: String,
)

@Serializable
private data class ResumeSubscriptionRequest(val reason: String, val expectedUpdatedAt: String)

fun Route.platformBillingRoutes(
    platformConfig: PlatformConfig,
    billingInvoiceRepository: BillingInvoiceRepository,
    billingService: BillingService,
    billingOverviewService: BillingOverviewService,
    auditLogRepository: AuditLogRepository,
) {
    route("/platform/venues") {
        get("/{venueId}/billing") {
            call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val overview =
                billingOverviewService.readOverview(venueId, call.request.queryParameters["outstandingAfterId"])
                    ?: throw NotFoundException()
            call.respond(
                overview.toResponse(billingOverviewService).copy(
                    invoiceCorrectionAvailable = billingOverviewService.supportsInvoiceCorrection(),
                ),
            )
        }

        post("/{venueId}/billing/checkout") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val overview =
                billingOverviewService.ensureCheckout(
                    venueId = venueId,
                    allowAdvance = true,
                ) ?: throw NotFoundException()
            appendBillingCheckoutEnsureAudit(
                auditLogRepository = auditLogRepository,
                actorUserId = actorUserId,
                actorType = "platform_owner",
                overview = overview,
            )
            call.respond(
                overview.toResponse(billingOverviewService).copy(
                    invoiceCorrectionAvailable = billingOverviewService.supportsInvoiceCorrection(),
                ),
            )
        }

        post("/{venueId}/billing/resume-subscription") {
            val actor = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull() ?: throw InvalidInputException("Invalid venueId")
            val request = call.receive<ResumeSubscriptionRequest>()
            val expected = parseInstant(request.expectedUpdatedAt, "expectedUpdatedAt")
            call.respond(
                billingOverviewService.resumeSubscription(
                    venueId,
                    actor,
                    request.reason,
                    expected,
                    auditLogRepository,
                ).copy(
                    invoiceCorrectionAvailable = billingOverviewService.supportsInvoiceCorrection(),
                ),
            )
        }

        post("/{venueId}/billing/courtesy-days") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val rawKey = call.request.headers["Idempotency-Key"] ?: throw BillingOperationKeyRequiredException()
            val operation = runCatching { UUID.fromString(rawKey) }.getOrNull()
            if (operation == null || !operation.toString().equals(rawKey, ignoreCase = true)) {
                throw InvalidInputException("Idempotency-Key must be a UUID")
            }
            val request = call.receive<PlatformAddCourtesyDaysRequest>()
            call.respond(
                billingOverviewService.addCourtesyDays(
                    venueId,
                    request.days,
                    request.reason,
                    actorUserId,
                    operation,
                    auditLogRepository,
                ).copy(invoiceCorrectionAvailable = billingOverviewService.supportsInvoiceCorrection()),
            )
        }

        route("/{venueId}/billing/invoices/{invoiceId}/correction") {
            get {
                call.requirePlatformOwner(platformConfig)
                val venueId =
                    call.parameters["venueId"]?.toLongOrNull() ?: throw InvalidInputException("Invalid venueId")
                val invoiceId =
                    call.parameters["invoiceId"]?.toLongOrNull() ?: throw InvalidInputException("Invalid invoiceId")
                val rawDays = call.request.queryParameters["courtesyDays"]
                val days = rawDays?.let { it.toIntOrNull() ?: throw InvalidInputException("Invalid courtesyDays") } ?: 0
                call.respond(billingOverviewService.previewInvoiceCorrection(venueId, invoiceId, days))
            }
            post {
                val actor = call.requirePlatformOwner(platformConfig)
                val venueId =
                    call.parameters["venueId"]?.toLongOrNull() ?: throw InvalidInputException("Invalid venueId")
                val invoiceId =
                    call.parameters["invoiceId"]?.toLongOrNull() ?: throw InvalidInputException("Invalid invoiceId")
                val rawKey = call.request.headers["Idempotency-Key"] ?: throw BillingOperationKeyRequiredException()
                val key = runCatching { UUID.fromString(rawKey) }.getOrNull()
                if (key == null || !key.toString().equals(rawKey, ignoreCase = true)) {
                    throw InvalidInputException("Idempotency-Key must be a UUID")
                }
                call.respond(
                    billingOverviewService.correctInvoice(
                        venueId,
                        invoiceId,
                        actor,
                        key,
                        call.receive<BillingInvoiceCorrectionRequest>(),
                        auditLogRepository,
                    ),
                )
            }
        }

        get("/{venueId}/invoices") {
            call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val statusRaw = call.request.queryParameters["status"]
            val limit = call.request.queryParameters["limit"]?.toIntOrNull()?.coerceIn(1, 200) ?: 50
            val offset = call.request.queryParameters["offset"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0

            val statusNormalized = statusRaw?.trim()
            val status =
                when (statusNormalized?.lowercase()) {
                    null, "", "any" -> null
                    else ->
                        InvoiceStatus.fromDb(statusNormalized)
                            ?: throw InvalidInputException(
                                "status must be one of: DRAFT, OPEN, PAID, PAST_DUE, VOID, any",
                            )
                }

            val invoices =
                billingInvoiceRepository.listInvoicesByVenue(
                    venueId = venueId,
                    status = status,
                    limit = limit,
                    offset = offset,
                )
            call.respond(PlatformInvoiceListResponse(invoices = invoices.map { it.toDto(billingOverviewService) }))
        }
    }

    route("/platform/invoices") {
        post("/{invoiceId}/mark-paid") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val invoiceId =
                call.parameters["invoiceId"]?.toLongOrNull()
                    ?: throw InvalidInputException("invoiceId must be a number")
            val request = call.receive<PlatformMarkInvoicePaidRequest>()
            val invoice =
                billingInvoiceRepository.getInvoiceById(invoiceId)
                    ?: throw NotFoundException()
            if (invoice.status !in setOf(InvoiceStatus.OPEN, InvoiceStatus.PAST_DUE, InvoiceStatus.PAID)) {
                throw InvalidInputException("invoice must be OPEN or PAST_DUE to mark paid")
            }

            val occurredAt =
                if (invoice.status == InvoiceStatus.PAID) {
                    null
                } else {
                    request.occurredAt?.let { parseInstant(it, "occurredAt") } ?: Instant.now()
                }
            val previousStatus =
                occurredAt?.let {
                    billingService.applyManualPayment(invoice, it, actorUserId)
                } ?: InvoiceStatus.PAID
            val alreadyPaid = previousStatus == InvoiceStatus.PAID
            auditLogRepository.appendJson(
                actorUserId = actorUserId,
                action = "BILLING_MARK_PAID",
                entityType = "billing_invoice",
                entityId = invoice.id,
                payload =
                    buildJsonObject {
                        put("actorUserId", actorUserId)
                        put("invoiceId", invoice.id)
                        put("venueId", invoice.venueId)
                        put("amountMinor", invoice.amountMinor)
                        put("currency", invoice.currency)
                        put("previousStatus", previousStatus.dbValue)
                        put("newStatus", InvoiceStatus.PAID.dbValue)
                        put("source", "manual_platform_action")
                        put("alreadyPaid", alreadyPaid)
                        if (!alreadyPaid) put("occurredAt", occurredAt.toString())
                    },
            )
            call.respond(PlatformMarkInvoicePaidResponse(ok = true, alreadyPaid = alreadyPaid))
        }
    }
}

private fun com.hookah.platform.backend.billing.BillingInvoice.toDto(
    billingOverviewService: BillingOverviewService,
): PlatformInvoiceDto {
    val checkoutUrl = billingOverviewService.safeOwnerCheckoutUrl(this)
    return PlatformInvoiceDto(
        id = id,
        periodStart = periodStart.toString(),
        periodEnd = periodEnd.toString(),
        dueAt = dueAt.toString(),
        amountMinor = amountMinor,
        currency = currency,
        status = status.dbValue,
        paymentUrl = checkoutUrl,
        checkoutUrl = checkoutUrl,
        paidAt = paidAt?.toString(),
    )
}

private fun parseInstant(
    value: String,
    field: String,
): Instant {
    val trimmed = value.trim()
    if (trimmed.isEmpty()) {
        throw InvalidInputException("$field must not be blank")
    }
    return try {
        Instant.parse(trimmed)
    } catch (e: Exception) {
        throw InvalidInputException("$field must be a valid ISO timestamp")
    }
}
