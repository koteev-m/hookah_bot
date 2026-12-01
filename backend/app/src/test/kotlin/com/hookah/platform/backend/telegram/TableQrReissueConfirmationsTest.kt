package com.hookah.platform.backend.telegram

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class TableQrReissueConfirmationsTest {
    @Test
    fun `expired reference cannot act on its table and cannot consume a newer prompt`() {
        val prompts = TableQrReissueConfirmations()
        val now = Instant.parse("2026-12-01T12:00:00Z")
        val expired = prompts.offer(1, 10, 100, 200, "old-test-token", now)
        val deadline = now.plusSeconds(300)
        assertNull(prompts.consume(1, 10, expired, deadline))
        val fresh = prompts.offer(1, 10, 101, 201, null, deadline)
        assertNull(prompts.consume(1, 10, expired, deadline))
        assertEquals(201L, prompts.consume(1, 10, fresh, deadline)?.tableId)
        assertNull(prompts.consume(1, 10, fresh, deadline))
    }
}
