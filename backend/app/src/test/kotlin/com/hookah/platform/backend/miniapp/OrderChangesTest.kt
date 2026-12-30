package com.hookah.platform.backend.miniapp

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.MaintenanceUnavailableException
import com.hookah.platform.backend.api.TooManyRequestsException
import com.hookah.platform.backend.api.UnauthorizedException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withTimeout
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class OrderChangesTest {
    @Test
    fun revisionIsScopedAndSurvivesTheGapBetweenSnapshotAndWait() =
        runBlocking {
            val signals = OrderChanges()
            val before = signals.staffRevision(1)
            val other = signals.staffRevision(2)
            assertNotEquals(before, other)
            assertNotEquals(before, OrderChanges().staffRevision(1))
            signals.committed(1, orderId = 12)
            val after = signals.watch(4, 1, before, {})
            assertNotEquals(before, after)
            assertEquals(signals.staffRevision(1), after)
            assertEquals(other, signals.staffRevision(2))
            assertFailsWith<InvalidInputException> { signals.watch(4, 1, "bad", {}) }
            Unit
        }

    @Test
    fun wakeupRequiresFreshAuthorizationEvenWhenTheWaitTimesOut() =
        runBlocking {
            val signals = OrderChanges(waitMs = 200)
            for (commit in listOf(true, false)) {
                val start = signals.staffRevision(1)
                supervisorScope {
                    val wait =
                        async(start = CoroutineStart.UNDISPATCHED) {
                            signals.watch(4, 1, start, { throw UnauthorizedException() })
                        }
                    if (commit) signals.committed(1)
                    assertFailsWith<UnauthorizedException> { wait.await() }
                }
            }
        }

    @Test
    fun anotherBillOrCallCannotAdvanceTheGuestRevision() =
        runBlocking {
            val signals = OrderChanges(waitMs = 200)
            val start = signals.revision("personal")
            var projections = 0
            val wait =
                async(start = CoroutineStart.UNDISPATCHED) {
                    signals.watch(4, 1, start, {}, table = 31) {
                        projections++
                        WatchedBill(start, 41)
                    }
                }
            signals.committed(2, tableId = 31)
            signals.committed(1, orderId = 41)
            signals.committed(1, tableId = 31, callsOnly = true)
            assertEquals(start, wait.await())
            assertTrue(projections in 1..3)
        }

    @Test
    fun aCommitDuringProjectionIsRecheckedAndSurvivesCoalescing() =
        runBlocking {
            val signals = OrderChanges()
            val current = signals.revision("visible")
            val next = signals.revision("changed")
            var reads = 0
            var checked = false
            val actual =
                signals.watch(4, 1, current, { checked = true }, 11) {
                    if (++reads == 1) {
                        signals.committed(1, orderId = 2)
                        signals.committed(1, tableId = 31, callsOnly = true)
                        WatchedBill(current, 2)
                    } else {
                        WatchedBill(next, 2)
                    }
                }
            assertEquals(next, actual)
            assertTrue(checked)
            assertEquals(2, reads)
        }

    @Test
    fun anOrderWithoutATableOnlyRechecksItsOwnerAndInFlightProjections() =
        runBlocking {
            val changes = OrderChanges(waitMs = 600)
            val before = changes.revision("initial")
            val after = changes.revision("next")
            val reads = IntArray(60)
            val pending =
                reads.indices.map { index ->
                    val order = if (index == 0) 57L else null
                    async(start = CoroutineStart.UNDISPATCHED) {
                        changes.watch(10L + index, 1, before, {}, 1L + index / 2) {
                            WatchedBill(if (++reads[index] == 1) before else after, order)
                        }
                    }
                }
            val staff = changes.staffRevision(1)
            changes.committed(1, orderId = 57)
            assertNotEquals(staff, changes.staffRevision(1))
            pending.forEachIndexed { index, wait ->
                assertEquals(if (index == 0) after else before, wait.await())
                assertEquals(if (index == 0) 2 else 1, reads[index])
            }
        }

    @Test
    fun mixedBurstsAreRoutedBeforeCoalescingAndNeverReadUnrelatedTables() =
        runBlocking {
            val signals = OrderChanges(waitMs = 500)
            val before = signals.revision("before")
            val after = signals.revision("after")
            val reads = IntArray(60)
            val waiting =
                reads.indices.map { index ->
                    val id = 1L + index / 2
                    async(start = CoroutineStart.UNDISPATCHED) {
                        signals.watch(10L + index, 1, before, {}, id, calls = index % 2 == 1) {
                            WatchedBill(if (++reads[index] == 1) before else after, if (index % 2 == 0) id else null)
                        }
                    }
                }
            val staff = signals.staffRevision(1)
            signals.staffCommitted(1)
            assertNotEquals(staff, signals.staffRevision(1))
            repeat(10) {
                signals.committed(1, tableId = 1, orderId = 1)
                signals.committed(1, tableId = 1, callsOnly = true)
            }
            waiting.forEachIndexed { index, wait ->
                assertEquals(if (index < 2) after else before, wait.await())
                assertEquals(if (index < 2) 2 else 1, reads[index])
            }
        }

    @Test
    fun timeoutRechecksTheGuestScopeEvenWithoutACommitSignal() =
        runBlocking {
            val signals = OrderChanges(waitMs = 100)
            val before = signals.revision("shared")
            var projections = 0
            var checked = false
            assertFailsWith<ForbiddenException> {
                signals.watch(4, 1, before, { checked = true }, 31, checkScope = { throw ForbiddenException() }) {
                    projections++
                    WatchedBill(before, 41)
                }
            }
            assertTrue(checked)
            assertEquals(1, projections)
        }

    @Test
    fun shutdownDrainsGuestAndStaffWaitsWithoutInventingACommit() =
        runBlocking {
            val signals = OrderChanges()
            val staff = signals.staffRevision(1)
            val guest = signals.revision("bill")
            var reads = 0
            supervisorScope {
                val tasks =
                    List(8) { i ->
                        async(start = CoroutineStart.UNDISPATCHED) {
                            if (i < 4) {
                                signals.watch(4, 1, staff, {})
                            } else {
                                signals.watch(4, 1, guest, {}, 31) {
                                    reads++
                                    WatchedBill(guest, 41)
                                }
                            }
                        }
                    }
                assertTrue(tasks.all { it.isActive })
                signals.stopWaiting()
                withTimeout(2_000) {
                    tasks.forEach { assertFailsWith<MaintenanceUnavailableException> { it.await() } }
                }
                assertEquals(4, reads)
                assertEquals(staff, signals.staffRevision(1))
                assertFailsWith<MaintenanceUnavailableException> { signals.watch(4, 1, null, {}) }
            }
            Unit
        }

    @Test
    fun cancellationAndErrorsFreePerActorCapacity() =
        runBlocking {
            val signals = OrderChanges()
            val before = signals.staffRevision(1)
            val full =
                List(8) {
                    async(start = CoroutineStart.UNDISPATCHED) { signals.watch(4, 1, before, {}) }
                }
            assertTrue(full.all { it.isActive })
            assertFailsWith<TooManyRequestsException> { signals.watch(4, 1, null, {}) }
            assertEquals(before, signals.watch(5, 1, null, {}))
            full.first().cancelAndJoin()
            assertFailsWith<UnauthorizedException> {
                signals.watch(4, 1, before, {}, 31) { throw UnauthorizedException() }
            }
            assertEquals(before, signals.watch(4, 1, null, {}))
            signals.committed(1)
            full.drop(1).forEach { assertNotEquals(before, it.await()) }
            assertFalse(full.any { it.isActive })
        }
}
