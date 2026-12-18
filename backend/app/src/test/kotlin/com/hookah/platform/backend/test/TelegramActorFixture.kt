package com.hookah.platform.backend.test

import io.ktor.server.config.ApplicationConfig
import java.sql.DriverManager

/** Model a pre-existing Telegram account for HTTP tests that used to issue a JWT without a user. */
internal fun seedH2TelegramActor(
    config: ApplicationConfig,
    id: Long,
) {
    val url = config.property("db.jdbcUrl").getString()
    if (url.isEmpty()) return // Offline 503 tests intentionally have no database.
    require(url.startsWith("jdbc:h2:mem:"))
    DriverManager.getConnection(url, "sa", "").use { connection ->
        connection.prepareStatement(
            "MERGE INTO users (telegram_user_id, telegram_subject) KEY (telegram_user_id) VALUES (?, ?)",
        ).use {
            it.setLong(1, id)
            it.setLong(2, id)
            it.executeUpdate()
        }
    }
}
