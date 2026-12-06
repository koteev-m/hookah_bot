package com.hookah.platform.backend.billing.subscription

import com.hookah.platform.backend.billing.BillingAdjustmentRepository
import com.hookah.platform.backend.billing.BillingInvoice
import com.hookah.platform.backend.billing.BillingInvoiceRepository
import com.hookah.platform.backend.billing.BillingNotificationKind
import com.hookah.platform.backend.billing.BillingNotificationRepository
import com.hookah.platform.backend.billing.BillingPeriodCoveredException
import com.hookah.platform.backend.billing.BillingService
import com.hookah.platform.backend.billing.InvoiceStatus
import com.hookah.platform.backend.miniapp.subscription.SubscriptionStatus
import com.hookah.platform.backend.miniapp.subscription.SuspensionSource
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.platform.PlatformSubscriptionSettingsRepository
import com.hookah.platform.backend.telegram.sanitizeTelegramForLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.slf4j.LoggerFactory
import java.sql.SQLException
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import javax.sql.DataSource

class SubscriptionBillingEngine(
    private val dataSource: DataSource?,
    private val venueRepository: SubscriptionBillingVenueRepository,
    private val settingsRepository: PlatformSubscriptionSettingsRepository,
    private val billingService: BillingService,
    private val invoiceRepository: BillingInvoiceRepository,
    private val adjustmentRepository: BillingAdjustmentRepository = BillingAdjustmentRepository(dataSource),
    private val notificationRepository: BillingNotificationRepository,
    private val subscriptionRepository: SubscriptionRepository,
    private val auditLogRepository: AuditLogRepository,
    private val config: SubscriptionBillingConfig,
    private val platformOwnerUserId: Long?,
    private val json: Json,
    private val clock: Clock = Clock.systemUTC(),
) {
    private val logger = LoggerFactory.getLogger(SubscriptionBillingEngine::class.java)

    suspend fun tick() {
        val ds = dataSource ?: return
        val now = Instant.now(clock)
        withAdvisoryLock(ds) {
            ensureUpcomingInvoices(now)
            sendInvoiceReminders(now)
            freezeOverdue(now)
        }
    }

    private suspend fun ensureUpcomingInvoices(now: Instant) {
        val zone = config.timeZone
        val today = LocalDate.now(clock.withZone(zone))
        val venueIds = venueRepository.listVenueIds()
        for (venueId in venueIds) {
            val snapshot = settingsRepository.getSubscriptionSnapshot(venueId) ?: continue
            val anchor =
                SubscriptionBillingPeriodResolver.resolvePaidAnchor(
                    snapshot.settings.trialEndDate,
                    snapshot.settings.paidStartDate,
                )
            if (anchor == null) {
                if (snapshot.effectivePriceToday?.priceMinor != 0) {
                    subscriptionRepository.ensureRowExistsForVenue(venueId)
                }
                logger.debug("Subscription billing skipped: venueId={} not configured", venueId)
                continue
            }
            val basePaidThrough = invoiceRepository.findLatestPaidInvoicePeriodEnd(venueId)
            val latestCourtesy = adjustmentRepository.findLatestCourtesyAdjustment(venueId)
            val effectivePaidThrough =
                listOfNotNull(basePaidThrough, latestCourtesy?.newPaidThrough)
                    .maxOrNull()
            val periodStart =
                SubscriptionBillingPeriodResolver.invoicePeriodStart(anchor, effectivePaidThrough, today) { date ->
                    settingsRepository.resolveEffectivePrice(snapshot.settings, snapshot.schedule, date)?.priceMinor
                }
            val periodEnd = SubscriptionBillingPeriodResolver.resolvePeriodEnd(periodStart)
            val effectivePrice =
                settingsRepository.resolveEffectivePrice(
                    settings = snapshot.settings,
                    schedule = snapshot.schedule,
                    today = periodStart,
                )
            if (effectivePrice?.priceMinor == 0) continue
            subscriptionRepository.ensureRowExistsForVenue(venueId)
            if (today.isBefore(periodStart.minusDays(config.leadDays))) continue
            if (effectivePrice == null) {
                logger.debug("Subscription billing skipped: venueId={} no price on {}", venueId, periodStart)
                continue
            }
            val dueAt = periodStart.atStartOfDay(zone).toInstant()
            val description = SubscriptionBillingPeriodResolver.buildInvoiceDescription(periodStart, periodEnd, zone)
            try {
                billingService.createDraftOrOpenInvoice(
                    venueId = venueId,
                    amountMinor = effectivePrice.priceMinor,
                    currency = effectivePrice.currency,
                    description = description,
                    periodStart = periodStart,
                    periodEnd = periodEnd,
                    dueAt = dueAt,
                )
            } catch (_: BillingPeriodCoveredException) {
                // A courtesy adjustment changed the covered period after the worker read it.
                continue
            }
        }
    }

    private suspend fun sendInvoiceReminders(now: Instant) {
        val reminderEnd = now.plus(config.reminderDays, ChronoUnit.DAYS)
        val invoices = invoiceRepository.listOpenInvoicesDueBetween(now, reminderEnd)
        for (invoice in invoices) {
            invoiceRepository.withMutation(invoice.venueId) { connection ->
                val current = invoiceRepository.loadInvoiceById(connection, invoice.id, forUpdate = true)
                if (current?.status != InvoiceStatus.OPEN || current.dueAt < now || current.dueAt > reminderEnd) {
                    return@withMutation
                }
                val payload = buildReminderPayload(current, config.timeZone)
                val inserted =
                    notificationRepository.insertNotification(
                        connection = connection,
                        invoiceId = current.id,
                        kind = BillingNotificationKind.UPCOMING_DUE,
                        sentAt = now,
                        payloadJson = json.encodeToString(JsonObject.serializer(), payload),
                    )
                if (inserted == 0) return@withMutation
                if (platformOwnerUserId == null) {
                    logger.info(
                        "Subscription reminder stored without audit log: invoiceId={} venueId={}",
                        current.id,
                        current.venueId,
                    )
                    return@withMutation
                }
                auditLogRepository.appendJson(
                    connection = connection,
                    actorUserId = platformOwnerUserId,
                    action = "billing_invoice_reminder",
                    entityType = "billing_invoice",
                    entityId = current.id,
                    payload = payload,
                )
            }
        }
    }

    private suspend fun freezeOverdue(now: Instant) {
        val overdue = invoiceRepository.listOpenInvoicesDueBefore(now)
        for (invoice in overdue) {
            invoiceRepository.withMutation(invoice.venueId) { connection ->
                if (!invoiceRepository.markInvoicePastDue(connection, invoice.id)) return@withMutation
                subscriptionRepository.updateStatusIfCurrentIn(
                    connection = connection,
                    venueId = invoice.venueId,
                    allowedCurrentStatuses =
                        setOf(
                            SubscriptionStatus.TRIAL,
                            SubscriptionStatus.ACTIVE,
                            SubscriptionStatus.PAST_DUE,
                        ),
                    nextStatus = SubscriptionStatus.PAST_DUE,
                )
            }
        }

        val suspendBefore = now.minus(config.graceDays, ChronoUnit.DAYS)
        val overduePastDue = invoiceRepository.listPastDueInvoicesDueBefore(suspendBefore)
        for (invoice in overduePastDue) {
            invoiceRepository.withMutation(invoice.venueId) { connection ->
                val current = invoiceRepository.loadInvoiceById(connection, invoice.id, forUpdate = true)
                if (current?.status != InvoiceStatus.PAST_DUE) return@withMutation
                subscriptionRepository.updateStatusIfCurrentIn(
                    connection = connection,
                    venueId = invoice.venueId,
                    allowedCurrentStatuses = setOf(SubscriptionStatus.PAST_DUE),
                    nextStatus = SubscriptionStatus.SUSPENDED_BY_PLATFORM,
                    suspensionSource = SuspensionSource.BILLING_RULES,
                )
            }
        }
    }

    private fun buildReminderPayload(
        invoice: BillingInvoice,
        zone: ZoneId,
    ): JsonObject {
        return buildJsonObject {
            put("kind", BillingNotificationKind.UPCOMING_DUE.dbValue)
            put("invoiceId", invoice.id)
            put("venueId", invoice.venueId)
            put("periodStart", invoice.periodStart.toString())
            put("periodEnd", invoice.periodEnd.toString())
            put("dueAt", invoice.dueAt.toString())
            put("amountMinor", invoice.amountMinor)
            put("currency", invoice.currency)
            put("paymentUrl", invoice.paymentUrl)
            put("timeZone", zone.id)
        }
    }

    private suspend fun <T> withAdvisoryLock(
        dataSource: DataSource,
        block: suspend () -> T,
    ): T? {
        return withContext(Dispatchers.IO) {
            try {
                dataSource.connection.use { connection ->
                    val product = connection.metaData.databaseProductName
                    if (!product.equals("PostgreSQL", ignoreCase = true)) {
                        return@withContext block()
                    }
                    val acquired =
                        connection.prepareStatement(
                            "SELECT pg_try_advisory_lock(?)",
                        ).use { statement ->
                            statement.setLong(1, ADVISORY_LOCK_KEY)
                            statement.executeQuery().use { rs ->
                                rs.next()
                                rs.getBoolean(1)
                            }
                        }
                    if (!acquired) {
                        logger.debug("Subscription billing skipped: advisory lock not acquired")
                        return@withContext null
                    }
                    try {
                        block()
                    } finally {
                        runCatching {
                            connection.prepareStatement("SELECT pg_advisory_unlock(?)").use { statement ->
                                statement.setLong(1, ADVISORY_LOCK_KEY)
                                statement.executeQuery()
                            }
                        }.onFailure { error ->
                            logger.warn(
                                "Failed to release subscription billing advisory lock: {}",
                                sanitizeTelegramForLog(error.message),
                            )
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logger.warn("Subscription billing advisory lock failed: {}", sanitizeTelegramForLog(e.message))
                block()
            }
        }
    }

    companion object {
        private const val ADVISORY_LOCK_KEY = 918_221_045L
    }
}
