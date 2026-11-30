package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.miniapp.subscription.SubscriptionStatus
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Timestamp
import java.time.Instant
import javax.sql.DataSource

class GuestFavoritesRepository(private val dataSource: DataSource?) {
    suspend fun addVenueFavorite(
        userId: Long,
        venueId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    if (!isVenueVisibleForGuest(connection, venueId)) {
                        return@withContext false
                    }
                    upsertVenueFavorite(connection, userId, venueId)
                    true
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun removeVenueFavorite(
        userId: Long,
        venueId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        DELETE FROM guest_favorite_venues
                        WHERE user_id = ? AND venue_id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        statement.setLong(2, venueId)
                        statement.executeUpdate() > 0
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun isVenueFavorite(
        userId: Long,
        venueId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT 1
                        FROM guest_favorite_venues
                        WHERE user_id = ? AND venue_id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        statement.setLong(2, venueId)
                        statement.executeQuery().use { rs -> rs.next() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun findFavoriteVenueIds(
        userId: Long,
        venueIds: Collection<Long>,
    ): Set<Long> {
        val ids = venueIds.distinct()
        if (ids.isEmpty()) {
            return emptySet()
        }
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val placeholders = ids.joinToString(",") { "?" }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT venue_id
                        FROM guest_favorite_venues
                        WHERE user_id = ?
                          AND venue_id IN ($placeholders)
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        ids.forEachIndexed { index, venueId ->
                            statement.setLong(index + 2, venueId)
                        }
                        statement.executeQuery().use { rs ->
                            buildSet {
                                while (rs.next()) {
                                    add(rs.getLong("venue_id"))
                                }
                            }
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listFavoriteVenues(
        userId: Long,
        limit: Int = 50,
        before: FavoriteVenueCursor? = null,
    ): List<FavoriteVenue> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        val cursorCondition = if (before == null) "" else "AND (fv.created_at, v.id) < (?, ?)"
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT v.id, v.name, v.city, v.address, fv.created_at
                        FROM guest_favorite_venues fv
                        JOIN venues v ON v.id = fv.venue_id
                        LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
                        WHERE fv.user_id = ?
                          AND v.status = ?
                          AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
                          $cursorCondition
                        ORDER BY fv.created_at DESC, v.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        statement.setString(2, VenueStatus.PUBLISHED.dbValue)
                        blockedStatuses.forEachIndexed { index, status ->
                            statement.setString(index + 3, status)
                        }
                        var index = blockedStatuses.size + 3
                        if (before != null) {
                            statement.setTimestamp(index++, Timestamp.from(before.createdAt))
                            statement.setLong(index++, before.venueId)
                        }
                        statement.setInt(index, limit.coerceIn(1, 50))
                        statement.executeQuery().use { rs ->
                            val result = mutableListOf<FavoriteVenue>()
                            while (rs.next()) {
                                result.add(rs.toFavoriteVenue())
                            }
                            result
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun addItemFavorite(
        userId: Long,
        venueId: Long,
        menuItemId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    if (!isItemVisibleForGuest(connection, venueId, menuItemId)) {
                        return@withContext false
                    }
                    upsertItemFavorite(connection, userId, venueId, menuItemId)
                    true
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun removeItemFavorite(
        userId: Long,
        menuItemId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        DELETE FROM guest_favorite_items
                        WHERE user_id = ? AND menu_item_id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        statement.setLong(2, menuItemId)
                        statement.executeUpdate() > 0
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun isItemFavorite(
        userId: Long,
        menuItemId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT 1
                        FROM guest_favorite_items
                        WHERE user_id = ? AND menu_item_id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        statement.setLong(2, menuItemId)
                        statement.executeQuery().use { rs -> rs.next() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listFavoriteItemsForVenue(
        userId: Long,
        venueId: Long,
        limit: Int = 20,
    ): List<FavoriteMenuItem> = listFavoriteItems(userId, venueId, limit.coerceIn(1, 50))

    internal suspend fun listFavoriteItems(
        userId: Long,
        venueId: Long?,
        limit: Int,
        before: FavoriteItemCursor? = null,
    ): List<FavoriteMenuItem> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val venueFilter = if (venueId == null) "" else "AND fi.venue_id = ?"
        val beforeFilter = if (before == null) "" else "AND (fi.created_at, fi.menu_item_id) < (?, ?)"
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT mi.id, mi.venue_id, mi.category_id, mi.name, mi.price_minor, mi.currency,
                               fi.created_at, v.name AS venue_name
                        FROM guest_favorite_items fi
                        JOIN menu_items mi ON mi.id = fi.menu_item_id AND mi.venue_id = fi.venue_id
                        $FAVORITE_ITEM_VISIBILITY_JOINS
                        WHERE fi.user_id = ?
                          $venueFilter
                          $beforeFilter
                          AND $FAVORITE_ITEM_VISIBILITY_FILTER
                        ORDER BY fi.created_at DESC, fi.menu_item_id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setLong(index++, userId)
                        if (venueId != null) statement.setLong(index++, venueId)
                        if (before != null) {
                            statement.setTimestamp(index++, Timestamp.from(before.createdAt))
                            statement.setLong(index++, before.itemId)
                        }
                        statement.setInt(index, limit.coerceIn(1, 51))
                        statement.executeQuery().use { rows ->
                            buildList { while (rows.next()) add(rows.toFavoriteMenuItem()) }
                        }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun isVenueVisibleForGuest(
        connection: Connection,
        venueId: Long,
    ): Boolean {
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        connection.prepareStatement(
            """
            SELECT 1
            FROM venues v
            LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
            WHERE v.id = ?
              AND v.status = ?
              AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, VenueStatus.PUBLISHED.dbValue)
            blockedStatuses.forEachIndexed { index, status ->
                statement.setString(index + 3, status)
            }
            statement.executeQuery().use { rs -> return rs.next() }
        }
    }

    private fun isItemVisibleForGuest(
        connection: Connection,
        venueId: Long,
        menuItemId: Long,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT 1
            FROM menu_items mi
            $FAVORITE_ITEM_VISIBILITY_JOINS
            WHERE mi.id = ? AND mi.venue_id = ?
              AND $FAVORITE_ITEM_VISIBILITY_FILTER
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, menuItemId)
            statement.setLong(2, venueId)
            statement.executeQuery().use { it.next() }
        }

    private fun upsertVenueFavorite(
        connection: Connection,
        userId: Long,
        venueId: Long,
    ) {
        if (isH2(connection)) {
            connection.prepareStatement(
                """
                MERGE INTO guest_favorite_venues (user_id, venue_id)
                KEY (user_id, venue_id)
                VALUES (?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, venueId)
                statement.executeUpdate()
            }
        } else {
            connection.prepareStatement(
                """
                INSERT INTO guest_favorite_venues (user_id, venue_id)
                VALUES (?, ?)
                ON CONFLICT (user_id, venue_id) DO NOTHING
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, venueId)
                statement.executeUpdate()
            }
        }
    }

    private fun upsertItemFavorite(
        connection: Connection,
        userId: Long,
        venueId: Long,
        menuItemId: Long,
    ) {
        if (isH2(connection)) {
            connection.prepareStatement(
                """
                MERGE INTO guest_favorite_items (user_id, venue_id, menu_item_id)
                KEY (user_id, menu_item_id)
                VALUES (?, ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, venueId)
                statement.setLong(3, menuItemId)
                statement.executeUpdate()
            }
        } else {
            connection.prepareStatement(
                """
                INSERT INTO guest_favorite_items (user_id, venue_id, menu_item_id)
                VALUES (?, ?, ?)
                ON CONFLICT (user_id, menu_item_id) DO NOTHING
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, venueId)
                statement.setLong(3, menuItemId)
                statement.executeUpdate()
            }
        }
    }

    private fun isH2(connection: Connection): Boolean =
        connection.metaData.databaseProductName.equals("H2", ignoreCase = true)
}

data class FavoriteVenueCursor(
    val createdAt: Instant,
    val venueId: Long,
)

data class FavoriteVenue(
    val venueId: Long,
    val name: String,
    val city: String?,
    val address: String?,
    val createdAt: Instant? = null,
)

internal data class FavoriteItemCursor(
    val createdAt: Instant,
    val itemId: Long,
)

private val openSubscriptionStatuses =
    SubscriptionStatus.entries.filterNot(SubscriptionStatus::isBlockedForGuest).joinToString(", ") { "'${it.wire}'" }

private const val FAVORITE_ITEM_VISIBILITY_JOINS = """
    $GUEST_MENU_ITEM_CATEGORY_JOIN
    JOIN venues v ON v.id = mi.venue_id
    LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
"""

private val FAVORITE_ITEM_VISIBILITY_FILTER =
    """
    $GUEST_MENU_ITEM_AVAILABILITY
    AND v.status = '${VenueStatus.PUBLISHED.dbValue}'
    AND (vs.venue_id IS NULL OR LOWER(vs.status) IN ($openSubscriptionStatuses))
    """.trimIndent()

data class FavoriteMenuItem(
    val itemId: Long,
    val venueId: Long,
    val categoryId: Long,
    val name: String,
    val priceMinor: Long,
    val currency: String,
    val venueName: String,
    val createdAt: Instant,
)

private fun ResultSet.toFavoriteVenue(): FavoriteVenue =
    FavoriteVenue(
        venueId = getLong("id"),
        name = getString("name"),
        city = getString("city"),
        address = getString("address"),
        createdAt = getTimestamp("created_at").toInstant(),
    )

private fun ResultSet.toFavoriteMenuItem(): FavoriteMenuItem =
    FavoriteMenuItem(
        itemId = getLong("id"),
        venueId = getLong("venue_id"),
        categoryId = getLong("category_id"),
        name = getString("name"),
        priceMinor = getLong("price_minor"),
        currency = getString("currency"),
        venueName = getString("venue_name"),
        createdAt = getTimestamp("created_at").toInstant(),
    )
