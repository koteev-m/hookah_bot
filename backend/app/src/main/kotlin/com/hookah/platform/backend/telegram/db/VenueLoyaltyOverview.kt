package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import kotlinx.serialization.Serializable
import java.sql.Connection

@Serializable
internal data class VenueLoyaltyOverview(val venueId: Long, val programs: List<VenueLoyaltyProgram>)

@Serializable
internal data class VenueLoyaltyProgram(
    val id: Long,
    val status: String,
    val nthValue: Int,
    val earnTargets: List<String>,
    val rewardTargets: List<String>,
    val earnedFromPayments: Long,
    val available: Long,
    val reserved: Long,
    val issued: Long,
    val expenses: List<LoyaltyExpenseTotal>,
)

@Serializable
internal data class LoyaltyExpenseTotal(val currency: String?, val amountMinor: Long, val count: Long)

// All reads, including current membership, use the same snapshot. Never sum order detail
// projections: a single compensation can appear in both the earning and the reward order.
internal fun Connection.loyaltyOverview(
    venue: Long,
    actor: Long,
): VenueLoyaltyOverview {
    val role =
        lq("SELECT role FROM venue_members WHERE venue_id = ? AND user_id = ?", venue, actor) {
            VenueRoleMapping.fromDb(it.getString(1))
        }.singleOrNull()
    if (role != VenueRole.OWNER && role != VenueRole.MANAGER) throw ForbiddenException()

    val earn = programTargets(venue, "loyalty_program_earn_targets")
    val reward = programTargets(venue, "loyalty_program_reward_targets")
    val expenses =
        lq(
            """
            SELECT r.program_id, i.currency_snapshot, SUM(e.amount_minor), COUNT(*)
            FROM loyalty_correction_expenses e
            JOIN loyalty_redemptions r ON r.id = e.redemption_id AND r.venue_id = e.venue_id
            JOIN order_batch_items i ON i.id = r.order_batch_item_id
            WHERE e.venue_id = ? AND e.resolved_at IS NULL AND r.status = 'APPLIED'
              AND r.origin = 'PAYMENT_POLICY' AND e.issued_at_snapshot IS NOT NULL
              AND e.delivery_version_snapshot = r.delivery_version
            GROUP BY r.program_id, i.currency_snapshot ORDER BY r.program_id, i.currency_snapshot
            """.trimIndent(),
            venue,
        ) {
            it.getLong(1) to LoyaltyExpenseTotal(it.getString(2), it.getBigDecimal(3).longValueExact(), it.getLong(4))
        }.groupBy({ it.first }, { it.second })

    // Count only cycles fully covered by active paid units under their frozen terms.
    // A reservation, an old balance or a venue-funded promise cannot stand in for a payment.
    val earned =
        lq(
            """
            SELECT complete.program_id, COUNT(*) FROM (
                SELECT c.program_id, c.id FROM loyalty_accumulation_cycles c
                JOIN loyalty_terms_versions t ON t.id = c.terms_id AND t.program_id = c.program_id
                JOIN loyalty_paid_units u ON u.cycle_id = c.id AND u.active = TRUE
                WHERE c.venue_id = ?
                GROUP BY c.program_id, c.id, t.nth_value
                HAVING COUNT(*) >= t.nth_value - 1
            ) complete GROUP BY complete.program_id
            """.trimIndent(),
            venue,
        ) { it.getLong(1) to it.getLong(2) }.toMap()
    val programs =
        lq(
            """
            SELECT p.id, p.status, p.nth_value, COALESCE(b.available, 0), COALESCE(b.reserved, 0),
                   COALESCE(i.issued, 0)
            FROM loyalty_programs p
            LEFT JOIN (
                SELECT program_id, SUM(rewards_available) AS available, SUM(rewards_reserved) AS reserved
                FROM guest_loyalty_progress WHERE venue_id = ? GROUP BY program_id
            ) b ON b.program_id = p.id
            LEFT JOIN (
                SELECT program_id, COUNT(*) AS issued FROM loyalty_redemptions
                WHERE venue_id = ? AND status = 'APPLIED' AND origin = 'PAYMENT_POLICY' AND issued_at IS NOT NULL
                GROUP BY program_id
            ) i ON i.program_id = p.id
            WHERE p.venue_id = ? AND p.program_type = 'NTH_HOOKAH_FREE'
            ORDER BY CASE p.status WHEN 'ACTIVE' THEN 0 WHEN 'PAUSED' THEN 1 WHEN 'DRAFT' THEN 2 ELSE 3 END, p.id DESC
            """.trimIndent(),
            venue,
            venue,
            venue,
        ) {
            val id = it.getLong(1)
            VenueLoyaltyProgram(
                id, it.getString(2), it.getInt(3), earn[id].orEmpty(), reward[id].orEmpty(),
                earned[id] ?: 0L, it.getLong(4), it.getLong(5), it.getLong(6), expenses[id].orEmpty(),
            )
        }
    return VenueLoyaltyOverview(venue, programs)
}

private fun Connection.programTargets(
    venue: Long,
    table: String,
): Map<Long, List<String>> =
    lq(
        """
        SELECT t.program_id, t.target_type, t.semantic_type, i.name
        FROM $table t JOIN loyalty_programs p ON p.id = t.program_id
        LEFT JOIN menu_items i ON i.id = t.menu_item_id AND i.venue_id = p.venue_id
        WHERE p.venue_id = ? ORDER BY t.program_id, t.target_type, i.name, t.id
        """.trimIndent(),
        venue,
    ) {
        val category = it.getString(2) == "CATEGORY_TYPE" && it.getString(3) == "HOOKAH"
        it.getLong(1) to if (category) "Кальяны из меню" else it.getString(4) ?: "Позиция недоступна"
    }.groupBy({ it.first }, { it.second })
