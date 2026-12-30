package com.hookah.platform.backend.miniapp

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.MaintenanceUnavailableException
import com.hookah.platform.backend.api.TooManyRequestsException
import com.hookah.platform.backend.api.UnauthorizedException
import io.ktor.server.application.ApplicationCall
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.util.AttributeKey
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import java.security.MessageDigest
import java.util.HexFormat
import java.util.UUID

internal fun interface RecheckOrderReader {
    suspend fun verify()
}

internal val recheckOrderReader = AttributeKey<RecheckOrderReader>("order-reader")
internal const val CHANGE_HEADER = "X-Order-Revision"
internal const val TABLE_HEADER = "X-Visit-Table"

@Serializable
private data class ChangeReceipt(val revision: String)

// Route before coalescing. A busy neighbour must not cause a database read
// on every table. The per-reader channel disappears with this bounded wait.
private class GuestWait(val table: Long?, val calls: Boolean) {
    val pulse = MutableStateFlow(0L)

    @Volatile
    var projection: WatchedBill? = null

    fun matches(
        tableId: Long?,
        orderId: Long?,
        callsOnly: Boolean,
    ): Boolean {
        if (callsOnly && !calls) return false
        val watched = projection
        // An order can have moved since its original table was recorded.
        if (orderId != null && orderId == watched?.orderId) return true
        if (tableId != null) return tableId == table
        if (orderId == null) return true
        // While the first read is in flight we do not know the order yet. A completed
        // empty bill, however, cannot own an unseated walk-in's order.
        return !calls && watched == null
    }
}

internal data class WatchedBill(val revision: String, val orderId: Long? = null)

/** One bounded, lossy wake-up channel per venue. No event log, PII or open JDBC transaction. */
class OrderChanges internal constructor(private val waitMs: Long = 12_000) {
    private val boot = UUID.randomUUID().toString()
    private val venues = LinkedHashMap<Long, MutableStateFlow<Long>>(16, 0.75f, true)
    private val guests = mutableMapOf<Long, MutableSet<GuestWait>>()
    private val pending = mutableMapOf<Long, Int>()
    private var total = 0
    private var sequence = 0L
    private val stopping = MutableStateFlow(false)

    // Finish pending requests while Netty can still write a response. Stopping
    // is not an order change and must never advance a business cursor.
    internal fun stopWaiting() {
        stopping.value = true
    }

    private fun requireServing() {
        if (stopping.value) throw MaintenanceUnavailableException()
    }

    @Synchronized
    private fun channel(venue: Long): MutableStateFlow<Long> =
        venues.getOrPut(venue) {
            if (venues.size >= 2048) venues.remove(venues.keys.first())
            MutableStateFlow(++sequence)
        }

    // Invoke only after commit, before waiting for any external delivery.
    @Synchronized
    internal fun staffCommitted(venue: Long) {
        channel(venue).value = ++sequence
    }

    @Synchronized
    internal fun committed(
        venue: Long,
        tableId: Long? = null,
        orderId: Long? = null,
        callsOnly: Boolean = false,
    ) {
        staffCommitted(venue)
        guests[venue]?.forEach { reader ->
            if (reader.matches(tableId, orderId, callsOnly)) reader.pulse.value = sequence
        }
    }

    // One staff revision even for a move. Only the two ends of the move can have
    // affected guest orders or calls. No guest projection depends on party size or agreed end.
    @Synchronized
    internal fun seatingCommitted(
        venue: Long,
        tables: Set<Long>,
    ) {
        staffCommitted(venue)
        if (tables.isEmpty()) return
        guests[venue]?.forEach { reader ->
            if (reader.table in tables) reader.pulse.value = sequence
        }
    }

    internal fun revision(value: String): String =
        HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest("$boot|$value".toByteArray()))

    private fun staff(
        venue: Long,
        tick: Long,
    ) = WatchedBill(revision("$venue|$tick"))

    internal fun staffRevision(venue: Long) = staff(venue, channel(venue).value).revision

    internal suspend fun respond(
        call: ApplicationCall,
        user: Long,
        venue: Long,
        table: Long? = null,
        calls: Boolean = false,
        checkScope: suspend () -> Unit = {},
        read: (suspend () -> WatchedBill)? = null,
    ) {
        val verify = call.attributes.getOrNull(recheckOrderReader) ?: throw UnauthorizedException()
        val previous = call.request.headers[CHANGE_HEADER]
        call.response.header("Cache-Control", "private, no-store")
        val current = watch(user, venue, previous, verify::verify, table, calls, checkScope, read)
        call.respond(ChangeReceipt(current))
    }

    internal suspend fun watch(
        user: Long,
        venue: Long,
        previous: String?,
        verify: suspend () -> Unit,
        table: Long? = null,
        calls: Boolean = false,
        checkScope: suspend () -> Unit = {},
        read: (suspend () -> WatchedBill)? = null,
    ): String {
        if (previous != null && !previous.matches(Regex("[a-f0-9]{64}"))) {
            throw InvalidInputException("Invalid change cursor")
        }
        requireServing()
        val guest = if (read != null) GuestWait(table, calls) else null
        synchronized(this) {
            val used = pending[user] ?: 0
            if (total >= 512 || used >= 8) throw TooManyRequestsException()
            pending[user] = used + 1
            total++
            if (guest != null) guests.getOrPut(venue) { mutableSetOf() }.add(guest)
        }
        try {
            val flow = guest?.pulse ?: channel(venue)
            // Sample before reading. Commits concurrent with the read cannot fall into a gap.
            var seen = flow.value
            val initial = read?.invoke() ?: staff(venue, seen)
            if (previous != initial.revision) return initial.revision
            guest?.projection = initial
            val changed =
                withTimeoutOrNull(waitMs) {
                    var current = initial
                    while (current.revision == previous) {
                        flow.combine(stopping) { tick, closing -> closing || tick != seen }.first { it }
                        requireServing()
                        delay(65)
                        requireServing()
                        seen = flow.value
                        verify()
                        current = read?.invoke() ?: staff(venue, seen)
                        guest?.projection = current
                    }
                    current.revision
                }
            requireServing()
            if (changed != null) return changed
            verify()
            checkScope()
            return previous
        } finally {
            synchronized(this) {
                if (guest != null) {
                    val group = guests.getValue(venue)
                    group.remove(guest)
                    if (group.isEmpty()) guests.remove(venue)
                }
                total--
                val left = pending.getValue(user) - 1
                if (left == 0) pending.remove(user) else pending[user] = left
            }
        }
    }
}
