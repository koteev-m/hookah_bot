package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.telegram.User
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.slf4j.LoggerFactory
import java.sql.Connection
import java.sql.SQLException
import javax.sql.DataSource

class IdempotencyRepository(private val dataSource: DataSource?) {
    private val logger = LoggerFactory.getLogger(IdempotencyRepository::class.java)

    suspend fun tryAcquire(
        updateId: Long,
        chatId: Long?,
        messageId: Long?,
        sender: User? = null,
    ): Boolean =
        withUpdate(updateId, chatId, messageId) { connection ->
            if (sender == null) return@withUpdate true
            sender.identity = resolveSenderOnConnection(connection, sender)
            sender.identity != null
        } ?: false

    internal suspend fun <T : Any> withUpdate(
        updateId: Long,
        chatId: Long?,
        messageId: Long?,
        process: (Connection) -> T,
    ): T? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val sql =
                            """
                            INSERT INTO telegram_processed_updates (update_id, chat_id, message_id)
                            VALUES (?, ?, ?)
                            ON CONFLICT DO NOTHING
                            """.trimIndent()
                        val acquired =
                            connection.prepareStatement(sql).use { statement ->
                                statement.setLong(1, updateId)
                                if (chatId != null) {
                                    statement.setLong(2, chatId)
                                } else {
                                    statement.setNull(2, java.sql.Types.BIGINT)
                                }
                                if (messageId != null) {
                                    statement.setLong(3, messageId)
                                } else {
                                    statement.setNull(3, java.sql.Types.BIGINT)
                                }
                                statement.executeUpdate() > 0
                            }
                        // A transient profile write failure must leave the same update retryable.
                        val accepted = if (acquired) process(connection) else null
                        connection.commit()
                        accepted
                    } catch (error: Exception) {
                        connection.rollback()
                        throw error
                    } finally {
                        connection.autoCommit = true
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logInsertFailure(e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logInsertFailure(e)
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun logInsertFailure(throwable: Throwable) {
        logger.warn(
            "Telegram idempotency operation failed operation=insert error_type={}",
            throwable::class.simpleName ?: "unknown",
        )
    }
}
