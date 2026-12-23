package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.identity.BROWSER_USER_ID_BASE
import com.hookah.platform.backend.identity.TelegramIdentity
import com.hookah.platform.backend.identity.TelegramUserId
import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.telegram.User
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Timestamp
import java.time.DateTimeException
import java.time.Instant
import java.time.MonthDay
import javax.sql.DataSource

data class GuestProfile(
    val telegramUserId: Long,
    val guestDisplayName: String?,
    val birthdayMonth: Int?,
    val birthdayDay: Int?,
    val birthdaySetAt: Instant?,
)

data class TelegramUserContact(
    val telegramUserId: Long,
    val username: String?,
    val firstName: String?,
    val lastName: String?,
)

class UserRepository(private val dataSource: DataSource?) {
    /** A collision with an internal account is never a request to link it. */
    internal suspend fun upsert(user: User): TelegramIdentity? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        if (user.id !in 1 until BROWSER_USER_ID_BASE) return null
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                resolveSenderOnConnection(connection, user)
            }
        }
    }

    internal suspend fun resolveTelegram(subject: TelegramUserId): TelegramIdentity? =
        identity("SELECT telegram_user_id, telegram_subject FROM users WHERE telegram_subject = ?", subject.value)

    internal suspend fun telegramIdentity(userId: UserId): TelegramIdentity? =
        identity("SELECT telegram_user_id, telegram_subject FROM users WHERE telegram_user_id = ?", userId.value)

    private suspend fun identity(
        sql: String,
        key: Long,
    ): TelegramIdentity? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(sql).use { query ->
                        query.setLong(1, key)
                        query.executeQuery().use { rows ->
                            if (!rows.next()) return@withContext null
                            val subject = rows.getLong(2)
                            if (rows.wasNull()) return@withContext null
                            TelegramIdentity.linked(UserId(rows.getLong(1)), TelegramUserId(subject))
                        }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun findGuestProfile(telegramUserId: Long): GuestProfile? {
        val ds = dataSource ?: return null
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                val sql =
                    """
                    SELECT telegram_user_id, guest_display_name, birthday_month, birthday_day, birthday_set_at
                    FROM users
                    WHERE telegram_user_id = ?
                    """.trimIndent()
                connection.prepareStatement(sql).use { statement ->
                    statement.setLong(1, telegramUserId)
                    statement.executeQuery().use { rs ->
                        if (rs.next()) rs.toGuestProfile() else null
                    }
                }
            }
        }
    }

    suspend fun findTelegramUserContact(telegramUserId: Long): TelegramUserContact? {
        val ds = dataSource ?: return null
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                connection.prepareStatement(
                    """
                    SELECT telegram_subject AS telegram_user_id, username, first_name, last_name
                    FROM users
                    WHERE telegram_user_id = ? AND telegram_subject IS NOT NULL
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, telegramUserId)
                    statement.executeQuery().use { rs ->
                        if (rs.next()) {
                            TelegramUserContact(
                                telegramUserId = rs.getLong("telegram_user_id"),
                                username = rs.getString("username"),
                                firstName = rs.getString("first_name"),
                                lastName = rs.getString("last_name"),
                            )
                        } else {
                            null
                        }
                    }
                }
            }
        }
    }

    suspend fun saveGuestDisplayName(
        telegramUserId: Long,
        displayName: String,
    ): GuestProfile? {
        val ds = dataSource ?: return null
        val normalized = normalizeGuestDisplayName(displayName)
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                val sql =
                    """
                    UPDATE users
                    SET guest_display_name = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE telegram_user_id = ?
                    """.trimIndent()
                connection.prepareStatement(sql).use { statement ->
                    statement.setString(1, normalized)
                    statement.setLong(2, telegramUserId)
                    statement.executeUpdate()
                }
            }
            findGuestProfile(telegramUserId)
        }
    }

    suspend fun saveBirthdayOnce(
        telegramUserId: Long,
        month: Int,
        day: Int,
    ): GuestProfile? {
        require(month in 1..12) { "birthday month must be between 1 and 12" }
        require(day in 1..31) { "birthday day must be between 1 and 31" }
        val ds = dataSource ?: return null
        return withContext(Dispatchers.IO) {
            var updated = false
            ds.connection.use { connection ->
                val sql =
                    """
                    UPDATE users
                    SET birthday_month = ?,
                        birthday_day = ?,
                        birthday_set_at = CURRENT_TIMESTAMP,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE telegram_user_id = ?
                        AND birthday_month IS NULL
                        AND birthday_day IS NULL
                    """.trimIndent()
                connection.prepareStatement(sql).use { statement ->
                    statement.setInt(1, month)
                    statement.setInt(2, day)
                    statement.setLong(3, telegramUserId)
                    updated = statement.executeUpdate() > 0
                }
            }
            if (updated) findGuestProfile(telegramUserId) else null
        }
    }

    companion object {
        const val GUEST_DISPLAY_NAME_MAX_LENGTH = 40

        fun parseGuestBirthday(value: String): MonthDay? {
            val match = Regex("""^\s*(\d{2})\.(\d{2})\s*$""").matchEntire(value) ?: return null
            val day = match.groupValues[1].toIntOrNull() ?: return null
            val month = match.groupValues[2].toIntOrNull() ?: return null
            return try {
                MonthDay.of(month, day)
            } catch (_: DateTimeException) {
                null
            }
        }

        fun normalizeGuestDisplayName(value: String): String {
            require(!value.contains('\n') && !value.contains('\r')) { "guest display name must be single-line" }
            val normalized = value.trim().replace(Regex("[\\t ]+"), " ")
            require(normalized.isNotBlank()) { "guest display name must not be blank" }
            require(normalized.length <= GUEST_DISPLAY_NAME_MAX_LENGTH) {
                "guest display name length must be <= $GUEST_DISPLAY_NAME_MAX_LENGTH"
            }
            return normalized
        }
    }
}

private fun ResultSet.toGuestProfile(): GuestProfile =
    GuestProfile(
        telegramUserId = getLong("telegram_user_id"),
        guestDisplayName = getString("guest_display_name"),
        birthdayMonth = getNullableInt("birthday_month"),
        birthdayDay = getNullableInt("birthday_day"),
        birthdaySetAt = getTimestamp("birthday_set_at")?.toInstantCompat(),
    )

private fun ResultSet.getNullableInt(column: String): Int? {
    val value = getInt(column)
    return if (wasNull()) null else value
}

private fun Timestamp.toInstantCompat(): Instant = toInstant()

private fun isH2(databaseProductName: String?): Boolean = databaseProductName?.equals("H2", ignoreCase = true) == true

internal fun resolveSenderOnConnection(
    connection: Connection,
    user: User,
): TelegramIdentity? {
    if (user.id !in 1 until BROWSER_USER_ID_BASE) return null
    val h2 = isH2(connection.metaData.databaseProductName)
    val mutation =
        if (h2) {
            """
            MERGE INTO users u
            USING (VALUES (CAST(? AS BIGINT), CAST(? AS VARCHAR), CAST(? AS VARCHAR), CAST(? AS VARCHAR)))
                AS incoming(id, username, first_name, last_name)
            ON u.telegram_subject = incoming.id OR u.telegram_user_id = incoming.id
            WHEN MATCHED AND u.telegram_subject = incoming.id THEN UPDATE SET
                username = incoming.username, first_name = incoming.first_name,
                last_name = incoming.last_name, updated_at = CURRENT_TIMESTAMP
            WHEN NOT MATCHED THEN INSERT (telegram_user_id, telegram_subject, username, first_name, last_name)
                VALUES (incoming.id, incoming.id, incoming.username, incoming.first_name, incoming.last_name)
            """.trimIndent()
        } else {
            """
            INSERT INTO users (telegram_user_id, telegram_subject, username, first_name, last_name)
            SELECT ?, ?, ?, ?, ?
            WHERE NOT EXISTS (
                SELECT 1 FROM users WHERE telegram_user_id = ? AND telegram_subject IS NULL
            )
            ON CONFLICT (telegram_subject) DO UPDATE SET
                username = EXCLUDED.username, first_name = EXCLUDED.first_name,
                last_name = EXCLUDED.last_name, updated_at = CURRENT_TIMESTAMP
            """.trimIndent()
        }
    val sql =
        if (h2) {
            "SELECT telegram_user_id, telegram_subject FROM FINAL TABLE ($mutation)"
        } else {
            "$mutation RETURNING telegram_user_id, telegram_subject"
        }
    return connection.prepareStatement(sql).use { statement ->
        statement.setLong(1, user.id)
        if (!h2) statement.setLong(2, user.id)
        val start = if (h2) 2 else 3
        statement.setString(start, user.username)
        statement.setString(start + 1, user.firstName)
        statement.setString(start + 2, user.lastName)
        if (!h2) statement.setLong(6, user.id)
        statement.executeQuery().use { rows ->
            if (!rows.next()) return null
            TelegramIdentity.linked(UserId(rows.getLong(1)), TelegramUserId(rows.getLong(2)))
                ?.takeIf { it.telegramId.value == user.id }
        }
    }
}

// Non-product policies may explicitly permit raw test chat addresses. A domain
// record without Telegram must never implicitly occupy such an address.
internal fun Connection.permitsTelegramAddress(chatId: Long): Boolean {
    if (chatId <= 0) return true
    return prepareStatement("SELECT telegram_subject FROM users WHERE telegram_user_id = ?").use { statement ->
        statement.setLong(1, chatId)
        statement.executeQuery().use { rows -> !rows.next() || rows.getLong(1) == chatId }
    }
}
