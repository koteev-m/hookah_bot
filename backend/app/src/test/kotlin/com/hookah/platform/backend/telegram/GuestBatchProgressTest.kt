package com.hookah.platform.backend.telegram

import kotlin.test.Test
import kotlin.test.assertEquals

class GuestBatchProgressTest {
    @Test
    fun onlyCurrentVisibleBatchesContributeToGuestProgress() {
        assertEquals(GuestBatchProgress("Ожидает подтверждения", true), guestBatchProgress(listOf("NEW", "REJECTED")))
        assertEquals(GuestBatchProgress("Принят"), guestBatchProgress(listOf("ACCEPTED")))
        assertEquals(GuestBatchProgress("Частично принят", true), guestBatchProgress(listOf("DELIVERED", "NEW")))
        assertEquals(GuestBatchProgress("Готовится"), guestBatchProgress(listOf("COOKING", "ACCEPTED")))
        assertEquals(GuestBatchProgress("Частично выдан"), guestBatchProgress(listOf("DELIVERED", "DELIVERING")))
        assertEquals(GuestBatchProgress("Выдан"), guestBatchProgress(listOf("DELIVERED", "CLOSED", "DELIVERED")))
        assertEquals(GuestBatchProgress("Нет активных позиций"), guestBatchProgress(listOf("REJECTED")))
    }
}
