package com.hookah.platform.backend.miniapp.venue.accounting
import com.hookah.platform.backend.api.AccountingConflictException
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.OrderChanges
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.DutyAccess
import com.hookah.platform.backend.miniapp.venue.TransactionalAuditLogWriter
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.telegram.db.LoyaltyRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.math.BigDecimal
import java.math.RoundingMode
import java.security.MessageDigest
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.time.Clock
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import javax.sql.DataSource

class AccountingRepository(
    private val dataSource: DataSource?,
    private val audit: TransactionalAuditLogWriter = AuditLogRepository(dataSource),
    private val clock: Clock = Clock.systemUTC(),
    private val changes: OrderChanges? = null,
) {
    private val orders = VenueOrdersRepository(dataSource)
    private val loyalty = LoyaltyRepository(dataSource, audit)
    private val json = Json { encodeDefaults = true }

    suspend fun state(
        venueId: Long,
        actor: Long,
        beforeShiftId: Long? = null,
    ): AccountingState =
        transaction(venueId, actor) { c, role ->
            val current = headers(c, venueId).firstOrNull { it.status == "OPEN" }
            val history =
                if (role == "STAFF") {
                    emptyList()
                } else {
                    c.query(
                        "SELECT id, status, timezone, opened_at, closed_at FROM venue_accounting_shifts " +
                            "WHERE venue_id = ? AND status = 'CLOSED' AND id < ? ORDER BY id DESC LIMIT 51",
                        venueId,
                        beforeShiftId ?: Long.MAX_VALUE,
                    ) { it.toHeader() }
                }
            AccountingState(
                current = current?.let { report(c, venueId, it) },
                history = history.take(50),
                nextHistoryBeforeId = if (history.size > 50) history[49].id else null,
            )
        }

    suspend fun detail(
        venueId: Long,
        actor: Long,
        shiftId: Long,
    ): AccountingReport =
        transaction(venueId, actor) { c, role ->
            val shift = header(c, venueId, shiftId)
            if (shift.status == "CLOSED" && role == "STAFF") throw ForbiddenException()
            report(c, venueId, shift)
        }

    suspend fun saleHistory(
        venueId: Long,
        actor: Long,
        shiftId: Long,
        saleId: String,
        beforeId: Long?,
    ): AccountingSaleHistory =
        transaction(venueId, actor) { c, role ->
            if (role == "STAFF") throw ForbiddenException()
            header(c, venueId, shiftId)
            val events =
                c.query(
                    """
                    SELECT id, action, created_at, old_json, new_json, tab_id
                    FROM venue_accounting_events
                    WHERE shift_id = ? AND sale_id = ? AND id < ?
                      AND action IN ('CREATE', 'EDIT', 'PAY', 'PAY_SPLIT', 'VOID_PAYMENT',
                                     'CANCEL', 'DISPUTE', 'RESOLVE', 'RECONCILE_TEXT', 'FREEZE_TAB')
                    ORDER BY id DESC
                    LIMIT 21
                    """.trimIndent(),
                    shiftId,
                    saleId,
                    beforeId ?: Long.MAX_VALUE,
                ) {
                    AccountingSaleEvent(
                        it.getLong(1).toString(),
                        it.getString(2),
                        it.getTimestamp(3).toInstant().toString(),
                        eventBalance(it.getString(4), saleId),
                        eventBalance(it.getString(5), saleId),
                        (it.getObject(6) as? Number)?.toLong(),
                    )
                }
            AccountingSaleHistory(events.take(20), events.getOrNull(19)?.id?.takeIf { events.size > 20 })
        }

    private fun eventBalance(
        snapshot: String,
        saleId: String,
    ): AccountingEventBalance? {
        val sale =
            try {
                json.decodeFromString<AccountingSale?>(snapshot)
            } catch (_: IllegalArgumentException) {
                null
            }
        if (sale == null || sale.id != saleId) return null
        val accrued = sale.payable.takeIf { sale.issue == null && sale.sourceWarning == null }
        return AccountingEventBalance(accrued, sale.paid)
    }

    suspend fun execute(
        venueId: Long,
        actor: Long,
        command: AccountingCommand,
    ): AccountingReport =
        transaction(venueId, actor) { c, role ->
            if (!command.requestId.matches(Regex("[A-Za-z0-9-]{16,80}"))) invalid("Недопустимый ключ операции.")
            if (command.tabId != null && command.action !in setOf("FREEZE_TAB", "PAY", "PAY_SPLIT", "VOID_PAYMENT") ||
                command.tabId == null && (command.expectedTabVersion != null || command.expectedTabPayableMinor != null)
            ) {
                invalid("Проверьте команду расчёта и выбранный счёт.")
            }
            if (command.reason != null && command.reason.length > 500) invalid("Причина должна быть до 500 символов.")
            if (command.lines.size > 100) invalid("В продаже может быть не более 100 позиций.")
            if (command.action == "CLOSE" && role == "STAFF") throw ForbiddenException()
            if (command.action == "RECONCILE_TEXT" && role !in setOf("OWNER", "MANAGER")) throw ForbiddenException()
            if (command.action != "PAY_SPLIT" &&
                (command.paymentComponents.isNotEmpty() || command.acknowledgePartial)
            ) {
                invalid("Составляющие оплаты допустимы только для комбинированной операции.")
            }
            val fingerprint = sha256(json.encodeToString(command))
            val replay =
                c.query(
                    "SELECT actor_user_id, fingerprint, shift_id, created_sale_id FROM venue_accounting_commands " +
                        "WHERE venue_id = ? AND request_id = ?",
                    venueId,
                    command.requestId,
                ) { CommandReceipt(it.getLong(1), it.getString(2), it.getLong(3), it.getString(4)) }.singleOrNull()
            if (replay != null) {
                if (replay.actor != actor || replay.fingerprint != fingerprint) {
                    conflict(
                        "Ключ уже использован с другими данными. Обновите отчёт.",
                    )
                }
                val shift = header(c, venueId, replay.shiftId)
                if (shift.status == "CLOSED" && role == "STAFF") throw ForbiddenException()
                return@transaction report(c, venueId, shift).copy(createdSaleId = replay.createdSaleId) to false
            }
            val shift =
                if (command.action == "OPEN") {
                    open(c, venueId, actor)
                } else if (command.action == "CREATE" && command.shiftId == null) {
                    header(c, venueId, AccountingShiftOpening(clock, audit).open(c, venueId, actor, "MANUAL_SALE"))
                } else {
                    header(c, venueId, command.shiftId ?: invalid("Не указана смена.")).also {
                        if (it.status != "OPEN") {
                            conflict(
                                "Смена закрыта. Финансовые записи доступны только для чтения.",
                            )
                        }
                    }
                }
            var createdSaleId: String? = null
            if (command.action != "OPEN") {
                val before = report(c, venueId, shift)
                if (command.action == "CLOSE") {
                    close(c, actor, before, command)
                } else {
                    val changedId = mutateSale(c, actor, before, command)
                    if (command.action == "CREATE") createdSaleId = changedId
                }
            }
            c.exec(
                "INSERT INTO venue_accounting_commands (venue_id, request_id, actor_user_id, " +
                    "fingerprint, shift_id, created_sale_id) VALUES (?, ?, ?, ?, ?, ?)",
                venueId,
                command.requestId,
                actor,
                fingerprint,
                shift.id,
                createdSaleId,
            )
            report(c, venueId, header(c, venueId, shift.id)).copy(createdSaleId = createdSaleId) to true
        }.let { (result, written) ->
            val order = command.saleId?.takeIf { it.startsWith("order:") }?.substringAfter(':')?.toLongOrNull()
            if (written && order != null) {
                val table = result.sales.firstOrNull { it.id == command.saleId }?.tableId
                changes?.committed(venueId, table, order)
            } else if (written && command.action == "CLOSE") {
                changes?.staffCommitted(venueId)
            }
            result
        }

    private data class CommandReceipt(
        val actor: Long,
        val fingerprint: String,
        val shiftId: Long,
        val createdSaleId: String?,
    )

    private fun open(
        c: Connection,
        venueId: Long,
        actor: Long,
    ): AccountingShiftHeader {
        val id = AccountingShiftOpening(clock, audit).open(c, venueId, actor)
        return header(c, venueId, id)
    }

    private fun close(
        c: Connection,
        actor: Long,
        report: AccountingReport,
        command: AccountingCommand,
    ) {
        if (report.reportHash != command.expectedReportHash) {
            conflict(
                "Отчёт изменился. Проверьте новый итог и подтвердите закрытие ещё раз.",
            )
        }
        if (report.sales.any {
                !it.orderClosed
            }
        ) {
            conflict("Сначала завершите активные заказы в разделе «Заказы». Завершение заказа не означает оплату.")
        }
        if (report.sales.any {
                it.issue != null || it.sourceWarning != null
            }
        ) {
            conflict("Сначала устраните расхождения исходных счетов. Закрытие не выполнено.")
        }
        if ((report.unpaidSaleIds.isNotEmpty() || report.disputedSaleIds.isNotEmpty()) && !command.acknowledgeUnpaid) {
            conflict(
                "Подтвердите закрытие с неоплаченными или спорными записями. После закрытия " +
                    "их нельзя исправить в этой смене.",
            )
        }
        val closed = report.copy(status = "CLOSED", closedAt = now().toInstant().toString())
        val saved = json.encodeToString(closed)
        c.exec(
            "UPDATE venue_accounting_shifts SET status = 'CLOSED', open_slot = NULL, " +
                "closed_at = ?, final_report = ? WHERE id = ?",
            OffsetDateTime.parse(closed.closedAt),
            saved,
            report.shiftId,
        )
        record(c, actor, report.shiftId, null, "CLOSE", json.encodeToString(report), saved, money(report.totals))
    }

    private fun mutateSale(
        c: Connection,
        actor: Long,
        report: AccountingReport,
        command: AccountingCommand,
    ): String {
        val old =
            if (command.action == "CREATE") {
                null
            } else {
                report.sales.find {
                    it.id == command.saleId
                } ?: throw NotFoundException()
            }
        if (command.tabId == null && old?.orderId?.let { c.usesSplitBillMode(it) } == true) {
            conflict("Для раздельного расчёта выберите конкретный счёт.")
        }
        if (command.tabId == null && old != null && old.version != command.expectedVersion) {
            conflict(
                "Запись уже изменена. Обновите отчёт перед исправлением или оплатой.",
            )
        }
        if (command.tabId == null && old != null && command.action != "RECONCILE_TEXT" &&
            (!old.orderClosed || old.issue != null || old.sourceWarning != null)
        ) {
            conflict("Сначала завершите и проверьте исходный заказ. Его расчётная сумма ещё может измениться.")
        }
        val changed =
            if (command.tabId != null) {
                changeTabSettlement(c, checkNotNull(old), command, report.venueId, command.tabId)
            } else {
                when (command.action) {
                    "RECONCILE_TEXT" -> reconcileText(c, report, checkNotNull(old), actor, command)
                    "CREATE" -> {
                        val tableId =
                            command.tableId ?: throw InvalidInputException(
                                "Выберите стол.", buildJsonObject { put("field", "table") },
                            )
                        val label =
                            c.query(
                                "SELECT table_number FROM venue_tables WHERE id = ? AND venue_id = ? AND " +
                                    "is_active = TRUE",
                                tableId, report.venueId,
                            ) {
                                "Стол ${it.getInt(1)}"
                            }.singleOrNull() ?: throw NotFoundException(
                                "Стол недоступен. Выберите другой стол.", buildJsonObject { put("field", "table") },
                            )
                        AccountingSale(
                            id = "manual:${UUID.randomUUID()}",
                            tableId = tableId,
                            tableLabel = label,
                            source = "MANUAL",
                            createdAt = now().toInstant().toString(),
                            lines = lines(c, report.venueId, command, null),
                        )
                    }
                    "EDIT" -> {
                        reason(command)
                        val sale = checkNotNull(old)
                        if (sale.textReconciliation != null) {
                            conflict(
                                "Исправьте подтверждённый итог через форму сверки заказа.",
                            )
                        }
                        if (sale.cancelReason != null) {
                            conflict(
                                "Отменённая запись сохраняется в истории и не редактируется.",
                            )
                        }
                        sale.copy(lines = lines(c, report.venueId, command, sale))
                    }
                    "PAY", "PAY_SPLIT", "VOID_PAYMENT" -> changePayments(checkNotNull(old), command)
                    "CANCEL" -> checkNotNull(old).copy(cancelReason = reason(command))
                    "DISPUTE" -> checkNotNull(old).copy(disputeReason = reason(command))
                    "RESOLVE" -> {
                        if (old?.textReconciliation != null) {
                            conflict(
                                "Детализация текстового заказа остаётся неизвестной. " +
                                    "Закрытие требует подтверждения руководителя.",
                            )
                        }
                        reason(command)
                        checkNotNull(old).copy(disputeReason = null)
                    }
                    else -> invalid("Неизвестная операция учёта.")
                }.let { it.copy(version = (old?.version ?: 0) + 1) }
            }
        if (changed.paid > changed.payable) {
            conflict(
                "Исправление создаёт переплату. Сначала исправьте ошибочную запись оплаты. " +
                    "Реальные деньги не возвращаются.",
            )
        }
        if (changed.lines.sumOf { it.gross } > MAX_SALE_MINOR) invalid("Слишком большая сумма продажи.")
        val newSales = report.sales.filterNot { it.id == changed.id } + changed
        val totals = accountingTotals(newSales)
        if (totals.grossMinor > MAX_SHIFT_MINOR || totals.accruedMinor > MAX_SHIFT_MINOR) {
            invalid("Превышен допустимый объём смены.")
        }
        val saved = json.encodeToString(changed)
        val updated =
            c.exec(
                "UPDATE venue_accounting_sales SET snapshot_json = ? WHERE id = ? AND shift_id = ?",
                saved,
                changed.id,
                report.shiftId,
            )
        if (updated == 0) {
            c.exec(
                "INSERT INTO venue_accounting_sales (id, shift_id, snapshot_json) VALUES (?, ?, ?)",
                changed.id,
                report.shiftId,
                saved,
            )
        }
        record(
            c, actor, report.shiftId, changed.id, command.action,
            old?.let { json.encodeToString(it) } ?: "null", saved,
            buildJsonObject {
                put("old", money(accountingTotals(listOfNotNull(old))))
                put("new", money(accountingTotals(listOf(changed))))
                command.tabId?.let { put("tabId", it) }
            },
            command.reason?.trim(),
            command.tabId,
        )
        loyalty.reconcilePaidSale(
            c,
            report.venueId,
            changed,
            "accounting:${command.requestId}:v:${changed.version}",
            actor,
            tabId = command.tabId,
        )
        return changed.id
    }

    private fun changeTabSettlement(
        c: Connection,
        sale: AccountingSale,
        command: AccountingCommand,
        venueId: Long,
        tabId: Long,
    ): AccountingSale {
        val orderId = sale.orderId ?: throw NotFoundException()
        val locked = sale.tabSettlements.singleOrNull { it.tabId == tabId }
        if (command.expectedTabVersion != (locked?.version ?: 0L)) {
            conflict("Расчёт счёта изменился. Обновите данные.")
        }
        if (sale.cancelReason != null || sale.disputeReason != null ||
            sale.issue != null || sale.sourceWarning != null ||
            sale.textReconciliation != null || sale.payments.any { it.tabId == null } ||
            (sale.version > 0 && sale.tabSettlements.isEmpty())
        ) {
            conflict("Исходная продажа требует сверки перед раздельным расчётом.")
        }
        val current = sale
        val lines = current.lines.filter { it.tabId == tabId }
        if (command.action == "FREEZE_TAB") {
            if (locked != null || current.orderClosed) conflict("Начать расчёт этого счёта уже нельзя.")
            val batches =
                c.query(
                    """
                    SELECT b.tab_id, b.status FROM order_batches b
                    JOIN orders o ON o.id=b.order_id
                    LEFT JOIN tab t ON t.id=b.tab_id AND t.venue_id=o.venue_id AND t.table_session_id=o.table_session_id
                    WHERE o.id=? AND ((t.id IS NULL AND b.status NOT IN ('CLOSED','REJECTED'))
                                      OR (t.id=? AND t.status='ACTIVE'))
                    """.trimIndent(),
                    orderId,
                    tabId,
                ) { (it.getObject(1) as? Number)?.toLong() to it.getString(2) }
            if (batches.any { it.first != tabId } || current.lines.any { it.tabId == null } ||
                batches.none { it.first == tabId } ||
                batches.any { it.second !in setOf("DELIVERED", "REJECTED", "CLOSED") }
            ) {
                conflict("Укажите счёт для всех позиций и завершите выдачу позиций выбранного счёта.")
            }
            if (c.query(
                    "SELECT id FROM shift_extension_requests WHERE order_id=? AND tab_id=? AND status='PENDING'",
                    orderId,
                    tabId,
                ) { it.getLong(1) }.isNotEmpty()
            ) {
                conflict("Сначала примите или отклоните запрос на продление, затем проверьте сумму счёта.")
            }
            val serviceSession =
                c.query(
                    """
                    SELECT t.id FROM tab t JOIN orders o ON o.table_session_id=t.table_session_id
                    JOIN table_sessions ts ON ts.id=o.table_session_id AND ts.table_id=o.table_id AND ts.venue_id=o.venue_id
                    LEFT JOIN table_seatings s ON s.table_session_id=ts.id
                    WHERE o.id=? AND o.venue_id=? AND t.id=? AND t.venue_id=o.venue_id
                      AND o.status='ACTIVE' AND t.status='ACTIVE' AND ts.status='ACTIVE' AND ts.ended_at IS NULL
                      AND ((s.id IS NULL AND o.operational_visit_id IS NULL) OR
                           (s.venue_id=o.venue_id AND s.table_id=o.table_id AND s.released_at IS NULL
                            AND ts.expires_at > CURRENT_TIMESTAMP))
                    """.trimIndent(),
                    orderId,
                    venueId,
                    tabId,
                ) { it.getLong(1) }.singleOrNull()
            if (serviceSession == null) throw NotFoundException()
            val amount = lines.sumOf { it.payable }
            if (amount != command.expectedTabPayableMinor) {
                conflict("Сумма счёта изменилась. Проверьте итог.")
            }
            // This check follows receipt replay so an older, already committed command is recoverable.
            val expected = command.expectedTabLines ?: conflict("Обновите приложение и проверьте состав счёта заново.")
            if (expected.sortedBy { it.id } != lines.sortedBy { it.id }) {
                conflict("Состав счёта изменился. Проверьте позиции и подтвердите расчёт заново.")
            }
            val closed = amount == 0L
            c.exec(
                "INSERT INTO order_tab_settlement_locks(order_id,tab_id,fully_paid) VALUES (?,?,?)",
                orderId,
                tabId,
                closed,
            )
            if (closed) closeTab(c, tabId)
            return current.copy(
                tabSettlements =
                    current.tabSettlements +
                        AccountingTabSettlement(tabId, amount, 1, closed, lines.map { it.id }.sorted()),
            )
        }
        val frozen = locked ?: conflict("Сначала начните расчёт выбранного счёта.")
        if (lines.map { it.id }.sorted() != frozen.lineIds || lines.sumOf { it.payable } != frozen.payableMinor) {
            conflict("Состав замороженного счёта изменился. Нужна сверка.")
        }
        val targetPayments = current.payments.filter { it.tabId == tabId }
        val changed =
            changePayments(current.copy(lines = lines, payments = targetPayments), command)
                .payments.map { it.copy(tabId = tabId) }
        val changedById = changed.associateBy { it.id }
        val oldIds = targetPayments.map { it.id }.toSet()
        val paid = changed.filter { it.voidReason == null }.sumOf { it.amountMinor }
        val closed = paid == frozen.payableMinor
        if (!frozen.closed && closed) closeTab(c, tabId)
        c.exec(
            "UPDATE order_tab_settlement_locks SET fully_paid=? WHERE order_id=? AND tab_id=?",
            closed,
            orderId,
            tabId,
        )
        return current.copy(
            payments = current.payments.map { changedById[it.id] ?: it } + changed.filterNot { it.id in oldIds },
            tabSettlements =
                current.tabSettlements.map {
                    if (it.tabId == tabId) it.copy(version = it.version + 1, closed = closed, paidMinor = paid) else it
                },
        )
    }

    private fun closeTab(
        c: Connection,
        tabId: Long,
    ) {
        c.exec("UPDATE tab SET status='CLOSED' WHERE id=?", tabId)
    }

    private fun changePayments(
        sale: AccountingSale,
        command: AccountingCommand,
    ): AccountingSale =
        when (command.action) {
            "PAY" -> {
                if (sale.cancelReason != null) conflict("Нельзя оплатить отменённую запись.")
                if (command.paymentMethod !in setOf("CASH", "CARD", "TRANSFER")) {
                    invalid(
                        "Выберите наличные, карту или перевод.",
                    )
                }
                val amount = command.amountMinor ?: invalid("Введите сумму оплаты.")
                if (amount <= 0 || amount > sale.payable - sale.paid) {
                    conflict(
                        "Сумма должна быть больше нуля и не превышать неоплаченный остаток.",
                    )
                }
                sale.copy(
                    payments =
                        sale.payments +
                            AccountingPayment(
                                command.requestId,
                                checkNotNull(command.paymentMethod),
                                amount,
                                now().toInstant().toString(),
                            ),
                )
            }
            "PAY_SPLIT" -> {
                if (sale.cancelReason != null) conflict("Нельзя оплатить отменённую запись.")
                if (command.amountMinor != null || command.paymentMethod != null) {
                    invalid("Для комбинированной оплаты укажите только её составляющие.")
                }
                val components = command.paymentComponents
                if (components.size !in 2..3 || components.map { it.method }.distinct().size != components.size ||
                    components.any {
                        it.method !in setOf("CASH", "CARD", "TRANSFER") ||
                            it.amountMinor <= 0 || it.amountMinor > MAX_SALE_MINOR
                    }
                ) {
                    invalid("Укажите два или три разных способа с положительными суммами.")
                }
                val amount = components.sumOf { it.amountMinor }
                val remaining = sale.payable - sale.paid
                if (amount > remaining) conflict("Сумма оплаты превышает остаток.")
                if (amount < remaining && !command.acknowledgePartial) {
                    invalid("Подтвердите частичную оплату и оставшийся неоплаченный остаток.")
                }
                val recordedAt = now().toInstant().toString()
                sale.copy(
                    payments =
                        sale.payments +
                            components.map {
                                AccountingPayment(
                                    "${command.requestId}:${it.method}", it.method, it.amountMinor, recordedAt,
                                )
                            },
                )
            }
            "VOID_PAYMENT" -> {
                val reason = reason(command)
                if (sale.payments.none {
                        it.id == command.paymentId && it.voidReason == null
                    }
                ) {
                    conflict("Оплата уже исправлена или не найдена.")
                }
                sale.copy(
                    payments =
                        sale.payments.map {
                            if (it.id == command.paymentId) {
                                it.copy(
                                    voidReason = reason,
                                )
                            } else {
                                it
                            }
                        },
                )
            }
            else -> invalid("Неизвестная операция оплаты.")
        }

    private fun reconcileText(
        c: Connection,
        report: AccountingReport,
        old: AccountingSale,
        actor: Long,
        command: AccountingCommand,
    ): AccountingSale {
        val order = old.orderId ?: conflict("Сверка предназначена только для цифрового текстового заказа.")
        val status =
            c.query(
                "SELECT status FROM orders WHERE id=? AND venue_id=? AND accounting_shift_id=? FOR UPDATE",
                order,
                report.venueId,
                report.shiftId,
            ) { it.getString(1) }.singleOrNull()
        if (status != "CLOSED" || old.cancelReason != null) conflict("Сначала завершите исходный текстовый заказ.")
        val source = checkNotNull(orders.loadOrderDetail(c, report.venueId, order)).toAccountingSale(true)
        if (!source.textReconciliationAvailable || missingSnapshots(c, order)) {
            conflict("Этот тип расхождения нельзя устранить сверкой текстового заказа.")
        }
        if (command.lines.isNotEmpty()) invalid("Сверка не изменяет товарный состав заказа.")

        fun invalidField(
            field: String,
            message: String,
        ): Nothing =
            throw InvalidInputException(
                message,
                buildJsonObject { put("field", field) },
            )
        val amount =
            command.amountMinor?.takeIf { it in 1..MAX_SALE_MINOR }
                ?: invalidField("amount", "Укажите подтверждённую сумму больше нуля в пределах лимита учёта.")
        val confirmation =
            command.confirmationSource?.trim()?.takeIf { it.length in 1..500 }
                ?: invalidField("confirmationSource", "Укажите источник подтверждения суммы (до 500 символов).")
        val explanation = reason(command)
        return old.copy(
            issue = null,
            sourceWarning = null,
            textReconciliationAvailable = false,
            disputeReason = old.disputeReason ?: ACCOUNTING_TEXT_DETAIL_UNKNOWN,
            textReconciliation =
                AccountingTextReconciliation(
                    amount,
                    confirmation,
                    explanation,
                    actor,
                    now().toInstant().toString(),
                    old.textReconciliation?.originalIssue ?: old.issue ?: source.issue,
                    old.textReconciliation?.originalSourceWarning ?: old.sourceWarning ?: source.sourceWarning,
                ),
        )
    }

    private fun missingSnapshots(
        c: Connection,
        order: Long,
    ): Boolean =
        c.query(
            "SELECT COUNT(*) FROM order_batch_items i JOIN order_batches b ON b.id=i.order_batch_id " +
                "WHERE b.order_id=? AND (i.base_unit_price_minor_snapshot IS NULL OR " +
                "i.item_name_snapshot IS NULL OR i.currency_snapshot IS NULL)",
            order,
        ) { it.getInt(1) }.single() > 0

    private fun lines(
        c: Connection,
        venueId: Long,
        command: AccountingCommand,
        old: AccountingSale?,
    ): List<AccountingLine> {
        if (command.lines.isEmpty() || command.lines.size > 100) invalid("Добавьте от 1 до 100 позиций.")
        if (command.lines.mapNotNull {
                it.id
            }.distinct().size != command.lines.count { it.id != null }
        ) {
            invalid("Позиция указана повторно.")
        }
        if (old?.orderId != null && command.lines.map { it.id }.toSet() != old.lines.map { it.id }.toSet()) {
            invalid(
                "Состав цифрового заказа сохраняется. Для исправления используйте скидку, " +
                    "подарок или отмену учётной записи.",
            )
        }
        return command.lines.mapIndexed { index, input ->
            fun lineInvalid(
                field: String,
                message: String,
            ): Nothing =
                throw InvalidInputException(
                    message,
                    buildJsonObject {
                        put("field", field)
                        put("lineIndex", index)
                    },
                )
            val previous =
                input.id?.let {
                        id ->
                    old?.lines?.find { it.id == id } ?: invalid("Позиция не найдена в записи.")
                }
            if (input.qty !in 1..1000) lineInvalid("qty", "Количество должно быть от 1 до 1000.")
            val base =
                when {
                    old?.orderId != null -> {
                        val original = checkNotNull(previous)
                        if (
                            input.qty != original.qty ||
                            (input.unitPriceMinor != null && input.unitPriceMinor != original.unitPriceMinor)
                        ) {
                            invalid("Цену и количество цифрового заказа нельзя менять в учётном журнале.")
                        }
                        original
                    }
                    previous == null && input.menuItemId != null ->
                        c.query(
                            "SELECT m.name, m.price_minor, m.currency FROM menu_items m JOIN menu_categories cat " +
                                "ON cat.id=m.category_id AND cat.venue_id=m.venue_id WHERE m.id=? AND " +
                                "m.venue_id=? AND m.is_available=TRUE AND cat.is_active=TRUE",
                            input.menuItemId, venueId,
                        ) { rs ->
                            if (rs.getString(3).trim() != "RUB") {
                                lineInvalid("item", "MVP учитывает только рублёвые продажи.")
                            }
                            if (input.unitPriceMinor != null && input.unitPriceMinor != rs.getLong(2)) {
                                throw AccountingConflictException(
                                    "Цена меню изменилась. Проверьте новый итог перед сохранением.",
                                    buildJsonObject {
                                        put("field", "price")
                                        put("lineIndex", index)
                                        put("currentUnitPriceMinor", rs.getLong(2))
                                    },
                                )
                            }
                            AccountingLine(
                                UUID.randomUUID().toString(),
                                rs.getString(1),
                                input.qty,
                                rs.getLong(2),
                                input.menuItemId,
                            )
                        }.singleOrNull() ?: throw NotFoundException(
                            "Позиция меню недоступна. Выберите другую позицию.",
                            buildJsonObject {
                                put("field", "item")
                                put("lineIndex", index)
                            },
                        )
                    else ->
                        AccountingLine(
                            id = previous?.id ?: UUID.randomUUID().toString(),
                            name =
                                input.name?.trim()?.takeIf { it.length in 1..200 }
                                    ?: lineInvalid("name", "Введите название позиции (до 200 символов)."),
                            qty = input.qty,
                            unitPriceMinor = input.unitPriceMinor ?: lineInvalid("price", "Введите цену позиции."),
                            menuItemId = previous?.menuItemId,
                        )
                }
            if (base.unitPriceMinor !in 0..MAX_UNIT_MINOR) {
                lineInvalid("price", "Цена должна быть неотрицательной и не превышать лимит.")
            }
            val giftReason =
                input.giftReason?.let {
                    it.trim().takeIf {
                            text ->
                        text.length in 1..500
                    } ?: lineInvalid("giftReason", "Укажите причину подарка.")
                }
            val percent =
                input.discountPercent?.let { text ->
                    if (!Regex("[0-9]{1,3}([.,][0-9]{1,2})?").matches(text)) {
                        lineInvalid("discount", "Введите процент от 0 до 100, не более двух знаков после запятой.")
                    }
                    val value = text.replace(',', '.').toBigDecimal()
                    if (value > BigDecimal(100)) lineInvalid("discount", "Процент должен быть от 0 до 100.")
                    if (input.discountMinor != 0L) {
                        lineInvalid(
                            "discount",
                            "Укажите только один способ скидки: процент или сумму.",
                        )
                    }
                    if (base.baseDiscountMinor > 0 || base.baseGiftMinor > 0) {
                        lineInvalid("discount", "Процент недоступен: в исходном заказе уже есть скидка или подарок.")
                    }
                    value
                }
            val discount =
                percent?.let {
                    base.gross.toBigDecimal().multiply(it)
                        .divide(BigDecimal(100), 0, RoundingMode.HALF_UP).longValueExact()
                } ?: input.discountMinor
            if (discount < 0 || discount > base.gross - base.baseDiscountMinor - base.baseGiftMinor) {
                lineInvalid("discount", "Скидка превышает доступную сумму позиции.")
            }
            if (base.baseDiscountMinor > 0 && discount > 0) {
                lineInvalid("discount", "Ручная скидка не суммируется с действующей скидкой заказа.")
            }
            if (giftReason != null && (discount > 0 || (percent?.signum() ?: 0) > 0 || base.baseDiscountMinor > 0)) {
                lineInvalid("discount", "Подарок и скидка одной позиции не суммируются.")
            }
            if (discount > 0 || (percent?.signum() ?: 0) > 0) reason(command)
            if (base.unitPriceMinor == 0L && giftReason == null && base.baseGiftMinor == 0L) {
                invalid(
                    "Для бесплатной позиции обязательна причина.",
                )
            }
            base.copy(
                discountMinor = discount,
                giftReason = giftReason,
                discountPercent = percent?.stripTrailingZeros()?.toPlainString(),
            )
        }
    }

    // Both callers hold the venue writer lock. Check again on release because a correction,
    // a new order or a call can arrive after the order-closing transaction has committed.
    internal fun requireServiceSettled(
        c: Connection,
        venueId: Long,
        sessionId: Long,
        closingOrderId: Long? = null,
    ) {
        val linked =
            c.query(
                """
                SELECT o.id, o.status, o.accounting_shift_id FROM orders o
                JOIN table_sessions s ON s.venue_id=o.venue_id
                WHERE o.venue_id=? AND s.id=? AND s.status='ACTIVE' AND s.ended_at IS NULL
                  AND o.status IN ('ACTIVE','CLOSED')
                  AND (o.table_session_id=s.id OR (o.status='CLOSED' AND o.table_session_id IS NULL
                    AND EXISTS (SELECT 1 FROM table_seatings x WHERE x.venue_id=o.venue_id
                      AND x.table_session_id=s.id AND x.released_at IS NULL AND x.visit_id=o.operational_visit_id)))
                """.trimIndent(),
                venueId,
                sessionId,
            ) { Triple(it.getLong(1), it.getString(2), (it.getObject(3) as? Number)?.toLong()) }
        if (closingOrderId != null && linked.none { it.first == closingOrderId && it.second == "ACTIVE" }) {
            conflict("Заказ или посещение изменились. Откройте стол заново.")
        }
        if (linked.any { it.second == "ACTIVE" && it.first != closingOrderId }) {
            conflict("Появился другой активный заказ. Обновите стол и проверьте позиции.")
        }
        val unresolvedCalls =
            c.query(
                "SELECT reason, order_id FROM staff_calls WHERE venue_id=? AND table_session_id=? " +
                    "AND status IN ('NEW','ACK')",
                venueId,
                sessionId,
            ) {
                closingOrderId == null || it.getString(1) != "BILL" || it.getLong(2) != closingOrderId
            }
        if (unresolvedCalls.any { it }) {
            conflict("Есть активный вызов сотрудника. Ответьте гостям и завершите вызов.")
        }
        if (c.query(
                "SELECT id FROM shift_extension_requests WHERE venue_id=? AND table_session_id=? AND status='PENDING'",
                venueId,
                sessionId,
            ) { it.getLong(1) }.isNotEmpty()
        ) {
            conflict("Сначала примите или отклоните запрос на продление.")
        }
        if (closingOrderId != null && c.hasUnsettledSplitBill(closingOrderId, requireSettlement = true)) {
            conflict("Проверьте выдачу позиций и завершите расчёт по всем счетам заказа.")
        }
        for ((shiftId, orders) in linked.groupBy { it.third }) {
            val shift = header(c, venueId, shiftId ?: conflict("Нет смены для заказа. Нужна сверка с управляющим."))
            // A debt explicitly acknowledged on shift closure stays in its immutable report.
            if (shift.status == "CLOSED" && orders.all { it.second == "CLOSED" }) continue
            val report = readOnlyReport(c, venueId, shift)
            for ((id) in orders) {
                val sale = report.sales.singleOrNull { it.orderId == id } ?: conflict("Проверьте заказ в учёте смены.")
                if (sale.issue != null || sale.sourceWarning != null || sale.disputeReason != null) {
                    conflict("Есть расхождение по заказу. Проверьте продажу в учёте смены.")
                }
                if (sale.paid != sale.payable || sale.tabSettlements.any { !it.closed }) {
                    conflict("Остался неоплаченный счёт. Проверьте остаток и завершите расчёт.")
                }
            }
        }
    }

    internal fun readOnlyReport(
        c: Connection,
        venueId: Long,
        shift: AccountingShiftHeader,
    ): AccountingReport = report(c, venueId, shift, lockOrders = false)

    private fun report(
        c: Connection,
        venueId: Long,
        shift: AccountingShiftHeader,
        lockOrders: Boolean = true,
    ): AccountingReport {
        if (shift.status == "CLOSED") {
            return c.query(
                "SELECT final_report FROM venue_accounting_shifts WHERE id = ? AND venue_id = ?",
                shift.id,
                venueId,
            ) { json.decodeFromString<AccountingReport>(it.getString(1)) }.single()
        }
        val saved =
            c.query("SELECT snapshot_json FROM venue_accounting_sales WHERE shift_id = ? ORDER BY id", shift.id) {
                json.decodeFromString<AccountingSale>(it.getString(1))
            }.associateBy { it.id }
        val digital =
            c.query(
                "SELECT id, status FROM orders WHERE accounting_shift_id = ? AND venue_id = ? ORDER BY id" +
                    if (lockOrders) " FOR UPDATE" else "",
                shift.id,
                venueId,
            ) { it.getLong(1) to it.getString(2) }.map { (id, status) ->
                val cached = saved["order:$id"]
                if (!cached?.tabSettlements.isNullOrEmpty()) {
                    val snapshot = checkNotNull(cached)
                    val live = checkNotNull(orders.loadOrderDetail(c, venueId, id)).toAccountingSale(status == "CLOSED")
                    val frozenIds = snapshot.tabSettlements.map { it.tabId }.toSet()
                    val intact =
                        snapshot.tabSettlements.all { settlement ->
                            val frozenLines = snapshot.lines.filter { it.tabId == settlement.tabId }.sortedBy { it.id }
                            live.lines.filter { it.tabId == settlement.tabId }.sortedBy { it.id } == frozenLines &&
                                frozenLines.map { it.id } == settlement.lineIds &&
                                frozenLines.sumOf { it.payable } == settlement.payableMinor
                        }
                    return@map live.copy(
                        lines =
                            if (intact) {
                                live.lines
                            } else {
                                live.lines.filterNot { it.tabId in frozenIds } +
                                    snapshot.lines.filter { it.tabId in frozenIds }
                            },
                        payments = snapshot.payments,
                        tabSettlements = snapshot.tabSettlements,
                        version = snapshot.version,
                        issue =
                            if (intact && live.lines.none { it.tabId == null } && status != "CANCELLED") {
                                live.issue
                            } else {
                                "Состав раздельного расчёта расходится с заказом. Нужна сверка."
                            },
                    )
                }
                val textIncomplete =
                    cached != null && c.query(
                        "SELECT COUNT(*) FROM order_batches b WHERE b.order_id=? AND b.source='CHAT' " +
                            "AND b.status<>'REJECTED' AND NOT EXISTS " +
                            "(SELECT 1 FROM order_batch_items i WHERE i.order_batch_id=b.id)",
                        id,
                    ) { it.getInt(1) }.single() > 0
                cached?.let {
                    if (textIncomplete && it.textReconciliation == null) {
                        val source =
                            checkNotNull(orders.loadOrderDetail(c, venueId, id))
                                .toAccountingSale(status == "CLOSED")
                        it.copy(
                            sourceWarning = ACCOUNTING_TEXT_SOURCE_WARNING,
                            textReconciliationAvailable =
                                source.textReconciliationAvailable && !missingSnapshots(c, id),
                        )
                    } else {
                        it
                    }
                } ?: checkNotNull(
                    orders.loadOrderDetail(
                        c,
                        venueId,
                        id,
                    ),
                ).toAccountingSale(status != "ACTIVE").let {
                        sale ->
                    val missing =
                        c.query(
                            "SELECT COUNT(*) FROM order_batch_items i JOIN order_batches b ON b.id = " +
                                "i.order_batch_id " +
                                "WHERE b.order_id = ? AND (i.base_unit_price_minor_snapshot IS NULL OR " +
                                "i.item_name_snapshot IS NULL OR i.currency_snapshot IS NULL)",
                            id,
                        ) { it.getInt(1) }.single()
                    val issue =
                        if (missing > 0) {
                            "Нет неизменяемого снимка исходного счёта. Сумма не включена в итог; нужна сверка."
                        } else {
                            sale.issue
                        }
                    if (issue != null) {
                        sale.copy(
                            issue = issue,
                            lines = emptyList(),
                            originalPayableMinor = null,
                            sourceWarning = null,
                            textReconciliationAvailable = sale.textReconciliationAvailable && missing == 0,
                        )
                    } else if (status == "CANCELLED") {
                        sale.copy(cancelReason = "Исходный заказ отменён")
                    } else {
                        sale
                    }
                }
            }
        val sales = (digital + saved.values.filter { it.orderId == null }).sortedBy { it.id }
        val active = sales.filter { it.cancelReason == null }
        val allLines = active.filter { it.textReconciliation == null }.flatMap { it.lines }

        fun group(
            lines: List<AccountingLine>,
            key: (AccountingLine) -> String,
        ) = lines.groupBy(key).toSortedMap().map { (label, rows) ->
            AccountingBreakdown(label, rows.sumOf { it.qty.toLong() }, rows.sumOf { it.payable })
        }
        val report =
            AccountingReport(
                shiftId = shift.id,
                venueId = venueId,
                status = shift.status,
                timezone = shift.timezone,
                openedAt = shift.openedAt,
                sales = sales, totals = accountingTotals(sales),
                byTable =
                    active.groupBy { it.tableId }.values.map { rows ->
                        AccountingBreakdown(rows.first().tableLabel, rows.size.toLong(), rows.sumOf { it.payable })
                    }.sortedBy { it.label },
                byItem = group(allLines) { "${it.name} · ${it.unitPriceMinor} коп." },
                bySource =
                    group(allLines) { it.source } +
                        if (active.any { it.textReconciliation != null }) {
                            listOf(
                                AccountingBreakdown(
                                    "TEXT_CONFIRMED_UNALLOCATED", 0,
                                    active.filter { it.textReconciliation != null }.sumOf { it.payable },
                                ),
                            )
                        } else {
                            emptyList()
                        },
                unpaidSaleIds = sales.filter { it.payable > it.paid }.map { it.id },
                disputedSaleIds =
                    sales.filter {
                        it.disputeReason != null || it.issue != null || it.sourceWarning != null
                    }.map { it.id },
            )
        return report.copy(reportHash = sha256(json.encodeToString(report)))
    }

    private fun header(
        c: Connection,
        venueId: Long,
        id: Long,
    ): AccountingShiftHeader =
        c.query(
            "SELECT id, status, timezone, opened_at, closed_at FROM " +
                "venue_accounting_shifts WHERE venue_id = ? AND id = ?",
            venueId, id,
        ) { it.toHeader() }.singleOrNull() ?: throw NotFoundException()

    private fun headers(
        c: Connection,
        venueId: Long,
    ): List<AccountingShiftHeader> =
        c.query(
            "SELECT id, status, timezone, opened_at, closed_at FROM " +
                "venue_accounting_shifts WHERE venue_id = ? ORDER BY id DESC LIMIT 100",
            venueId,
        ) { it.toHeader() }

    private fun ResultSet.toHeader() =
        AccountingShiftHeader(
            getLong("id"),
            getString("status"),
            getString("timezone"),
            getTimestamp("opened_at").toInstant().toString(),
            getTimestamp("closed_at")?.toInstant()?.toString(),
        )

    private fun record(
        c: Connection,
        actor: Long,
        shift: Long,
        sale: String?,
        action: String,
        old: String,
        new: String,
        payload: JsonObject,
        reason: String? = null,
        tabId: Long? = null,
    ) {
        c.exec(
            "INSERT INTO venue_accounting_events (shift_id, sale_id, actor_user_id, " +
                "created_at, action, reason_text, old_json, new_json, tab_id) VALUES (?, ?, ?, ?, ?, " +
                "?, ?, ?, ?)",
            shift, sale, actor, now(), action, reason, old, new, tabId,
        )
        audit.appendJson(c, actor, "VENUE_ACCOUNTING_$action", "venue_accounting_shift", shift, payload)
    }

    private fun money(totals: AccountingTotals) =
        buildJsonObject {
            put("grossMinor", totals.grossMinor)
            put("discountMinor", totals.discountMinor)
            put("giftMinor", totals.giftMinor)
            put("accruedMinor", totals.accruedMinor)
            put("paidMinor", totals.paidMinor)
            put("cashMinor", totals.cashMinor)
            put("cardMinor", totals.cardMinor)
            put("transferMinor", totals.transferMinor)
        }

    private suspend fun <T> transaction(
        venueId: Long,
        actor: Long,
        block: (Connection, String) -> T,
    ): T {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { c ->
                    c.autoCommit = false
                    try {
                        // Same venue -> membership lock order as role removal. Recheck after waiting.
                        // Keep FK checks by order/extension writers compatible while we wait for their order lock.
                        val venueLock =
                            if (c.metaData.databaseProductName.equals("PostgreSQL", ignoreCase = true)) {
                                "FOR NO KEY UPDATE"
                            } else {
                                "FOR UPDATE"
                            }
                        if (c.query("SELECT id FROM venues WHERE id = ? $venueLock", venueId) {
                                it.getLong(1)
                            }.isEmpty()
                        ) {
                            throw ForbiddenException()
                        }
                        val role =
                            c.query(
                                "SELECT role FROM venue_members WHERE venue_id = ? AND user_id = ? FOR UPDATE",
                                venueId,
                                actor,
                            ) {
                                VenueRoleMapping.fromDb(it.getString(1))?.name
                            }.singleOrNull()
                        if (role !in setOf("OWNER", "MANAGER", "STAFF")) throw ForbiddenException()
                        DutyAccess.read(c, actor, venueId).requireOperational()
                        block(c, checkNotNull(role)).also { c.commit() }
                    } catch (e: Throwable) {
                        c.rollback()
                        throw e
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun now(): OffsetDateTime = OffsetDateTime.ofInstant(clock.instant(), ZoneOffset.UTC)

    private fun reason(command: AccountingCommand): String =
        command.reason?.trim()?.takeIf { it.length in 1..500 }
            ?: throw InvalidInputException(
                "Укажите причину (до 500 символов).", buildJsonObject { put("field", "reason") },
            )

    private fun invalid(message: String): Nothing = throw InvalidInputException(message)

    private fun conflict(message: String): Nothing = throw AccountingConflictException(message)

    companion object {
        private const val MAX_UNIT_MINOR = 1_000_000_000L
        private const val MAX_SALE_MINOR = 10_000_000_000_000L
        private const val MAX_SHIFT_MINOR = 100_000_000_000_000L
    }
}

private fun sha256(value: String): String =
    MessageDigest.getInstance(
        "SHA-256",
    ).digest(value.toByteArray()).joinToString("") {
        "%02x".format(it)
    }

private fun Connection.exec(
    sql: String,
    vararg args: Any?,
): Int =
    prepareStatement(sql).use { s ->
        args.forEachIndexed { index, value -> s.setObject(index + 1, value) }
        s.executeUpdate()
    }

private fun <T> Connection.query(
    sql: String,
    vararg args: Any?,
    map: (ResultSet) -> T,
): List<T> =
    prepareStatement(sql).use { s ->
        args.forEachIndexed { index, value -> s.setObject(index + 1, value) }
        s.executeQuery().use { rs -> buildList { while (rs.next()) add(map(rs)) } }
    }
