package com.hookah.platform.backend.telegram

import kotlinx.coroutines.Job
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/** One observer per staging application. Reading it never calls Telegram or changes the worker. */
internal class StagingPollingSignal(
    timeoutSeconds: Int,
    private val clock: TimeSource = TimeSource.Monotonic,
) {
    private val freshness = (timeoutSeconds + 15L).seconds

    @Volatile
    private var lastSuccess: TimeMark? = null

    fun observe(
        getUpdates: suspend (Long?, Int) -> List<TelegramUpdate>,
    ): suspend (Long?, Int) -> List<TelegramUpdate> =
        { offset, timeout ->
            try {
                getUpdates(offset, timeout).also { lastSuccess = clock.markNow() }
            } catch (e: Exception) {
                lastSuccess = null
                throw e
            }
        }

    fun state(worker: Job?): String {
        val success = lastSuccess ?: return "degraded"
        return if (worker?.isActive == true && success.elapsedNow() <= freshness) "running" else "degraded"
    }
}
