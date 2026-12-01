package com.hookah.platform.backend.miniapp.venue.promotions

import com.hookah.platform.backend.telegram.db.VenuePromotionRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionStatus
import com.hookah.platform.backend.test.PostgresTestEnv
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals

class VenuePromotionTabsPostgresTest {
    @Test
    fun `management snapshot keeps independent tab limits and one row per promotion during archive`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                ds.connection.use { connection ->
                    connection.createStatement().use { statement ->
                        statement.executeUpdate(
                            """
                            INSERT INTO venues(id, name, status) OVERRIDING SYSTEM VALUE VALUES
                                (101, 'First', 'PUBLISHED'), (102, 'Other', 'PUBLISHED');
                            INSERT INTO users(telegram_user_id) VALUES (7001);
                            INSERT INTO venue_promotions(venue_id,title,description,status,created_by_user_id,updated_at)
                            VALUES
                                (101,'Current older','Fixture','DRAFT',7001,'2030-01-01'),
                                (101,'Moving','Fixture','ACTIVE',7001,'2030-01-02'),
                                (101,'Archive older','Fixture','ARCHIVED',7001,'2030-01-01'),
                                (101,'Archive newer','Fixture','ARCHIVED',7001,'2030-01-03'),
                                (102,'Foreign','Fixture','ACTIVE',7001,'2030-01-05');
                            """.trimIndent(),
                        )
                    }
                }
                val repository = VenuePromotionRepository(ds)
                ds.connection.use { writer ->
                    writer.autoCommit = false
                    writer.createStatement().use { statement ->
                        assertEquals(
                            1,
                            statement.executeUpdate(
                                """
                                UPDATE venue_promotions SET status='ARCHIVED', updated_at='2030-01-04'
                                WHERE venue_id=101 AND title='Moving'
                                """.trimIndent(),
                            ),
                        )
                    }
                    val before = repository.listPromotionTabsForManagement(101, limitPerTab = 1)
                    assertEquals(listOf("Archive newer", "Moving"), before.map { it.title })
                    val moving = before.single { it.title == "Moving" }
                    assertEquals(VenuePromotionStatus.ACTIVE, moving.status)
                    writer.commit()
                    val after = repository.listPromotionTabsForManagement(101, limitPerTab = 1)
                    assertEquals(listOf("Moving", "Current older"), after.map { it.title })
                    assertEquals(moving.id, after.first().id)
                    assertEquals(VenuePromotionStatus.ARCHIVED, after.first().status)
                    val all = repository.listPromotionTabsForManagement(101, limitPerTab = 100)
                    assertEquals(
                        listOf("Moving", "Archive newer", "Archive older", "Current older"),
                        all.map { it.title },
                    )
                    assertEquals(1, all.count { it.id == moving.id })
                }
            }
        }
}
