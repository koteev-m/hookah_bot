package com.hookah.platform.backend.web

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.security.SecureRandom
import java.sql.Connection

internal fun Connection.addBrowserAccount(
    user: Long,
    handle: String,
) {
    write("INSERT INTO users(telegram_user_id) VALUES (?)", user)
    write("INSERT INTO browser_accounts(user_id,user_handle) VALUES (?,?)", user, handle)
}

internal fun Connection.liveBrowser(
    old: BrowserDevice,
    now: Long,
) = rows("SELECT 1 FROM browser_sessions WHERE token_hash=? AND expires_epoch>? FOR UPDATE", old.hash, now) {
    true
}.isNotEmpty()

internal fun Connection.subject(user: Long): Long? =
    rows("SELECT telegram_subject FROM users WHERE telegram_user_id=?", user) {
        val subject = it.getLong(1)
        if (it.wasNull()) null else subject
    }.singleOrNull()

internal fun Connection.allowAccount(
    user: Long,
    policy: TelegramTrafficPolicy,
) {
    if (!policy.allowsMiniAppUser(subject(user) ?: user)) throw ForbiddenException()
}

private val random = SecureRandom()
private val epoch = opaque()

internal fun accountCode(): String = random.nextInt(100000000).toString().padStart(8, '0')

private fun address(
    method: String,
    value: String,
): String {
    val target = value.trim()
    return when (method) {
        "PHONE" -> target.takeIf { Regex("[+][1-9][0-9]{7,14}").matches(it) } ?: invalid()
        "EMAIL" ->
            target.takeIf {
                it.length <= 254 && Regex("[a-zA-Z0-9_+.-]{1,64}@[a-zA-Z0-9.-]+[.][a-zA-Z]{2,63}").matches(it)
            }?.let { it.substringBefore('@') + "@" + it.substringAfter('@').lowercase() } ?: invalid()
        else -> invalid()
    }
}

internal class AccountIdentities(
    private val store: BrowserStore,
    private val policy: TelegramTrafficPolicy,
) {
    private val providers = store.providers
    private val config = store.config
    private val now get() = store.now

    fun options() =
        buildJsonObject {
            put("methods", buildJsonArray { providers.methods.forEach { add(JsonPrimitive(it)) } })
        }

    suspend fun profile(device: BrowserDevice?) =
        store.transaction { c ->
            val row = c.personal(device, now, allowGuest = true)
            val user = row.user
            c.allowAccount(user, policy)
            val linked =
                c.rows("SELECT provider FROM browser_identities WHERE user_id=? ORDER BY provider", user) {
                    it.getString(1)
                }
            val telegram = c.subject(user) != null
            val bookings =
                c.rows(
                    "SELECT v.name, b.scheduled_at FROM bookings b JOIN venues v ON v.id=b.venue_id " +
                        "WHERE b.user_id=? ORDER BY b.scheduled_at DESC, b.id DESC LIMIT 10",
                    user,
                ) { it.getString(1) to it.getTimestamp(2).toInstant().epochSecond }
            // A saved visit is a read-only association, never a change of order author or bill owner.
            val visits =
                c.rows(
                    "SELECT v.name, s.started_at FROM table_browser_visits p " +
                        "JOIN table_seatings s ON s.id=p.seating_id AND s.table_session_id=p.table_session_id " +
                        "JOIN venues v ON v.id=s.venue_id WHERE p.owner_id=? " +
                        "GROUP BY s.id,v.name,s.started_at ORDER BY s.started_at DESC, s.id DESC LIMIT 10",
                    user,
                ) { it.getString(1) to it.getTimestamp(2).toInstant().epochSecond }
            val orders =
                c.rows(
                    // The Mini App writer records authorship in the committed command, not necessarily in the batch.
                    """
                    SELECT v.name, MAX(b.created_at)
                    FROM order_batches b
                    JOIN orders o ON b.order_id=o.id
                    JOIN venues v ON v.id=o.venue_id
                    LEFT JOIN (
                        SELECT venue_id, table_session_id, order_id, batch_id, MIN(user_id) AS actor_id
                        FROM guest_batch_idempotency WHERE batch_id IS NOT NULL
                        GROUP BY venue_id, table_session_id, order_id, batch_id
                        HAVING MIN(user_id)=MAX(user_id)
                    ) g ON b.author_user_id IS NULL AND b.source='MINIAPP' AND g.batch_id=b.id
                        AND g.order_id=o.id AND g.table_session_id=o.table_session_id AND g.venue_id=o.venue_id
                    WHERE b.source IN ('MINIAPP','CHAT') AND (COALESCE(b.author_user_id,g.actor_id)=? OR EXISTS (
                        SELECT 1 FROM table_browser_visits p JOIN table_seatings s ON s.id=p.seating_id
                        WHERE p.owner_id=? AND p.actor_id=COALESCE(b.author_user_id,g.actor_id)
                            AND p.table_session_id=o.table_session_id AND s.table_session_id=p.table_session_id
                            AND s.venue_id=o.venue_id
                    ))
                    GROUP BY o.id,v.name ORDER BY MAX(b.created_at) DESC, o.id DESC LIMIT 10
                    """.trimIndent(),
                    user,
                    user,
                ) { it.getString(1) to it.getTimestamp(2).toInstant().epochSecond }
            buildJsonObject {
                put("userId", user)
                put("guestOnly", row.guestOnly)
                put("canEnroll", row.guestOnly && c.canEnrollGuest(row, now))
                if (!row.guestOnly) {
                    put("connected", buildJsonArray { linked.forEach { add(JsonPrimitive(it)) } })
                    put("telegram", telegram)
                    put("canBind", store.botName != null && !telegram && user in (1L shl 52) until (1L shl 53))
                }
                for ((name, entries) in listOf("bookings" to bookings, "visits" to visits, "orders" to orders)) {
                    put(
                        name,
                        buildJsonArray {
                            entries.forEach { (venue, stamp) ->
                                add(
                                    buildJsonObject {
                                        put("venue", venue)
                                        put("time", stamp)
                                    },
                                )
                            }
                        },
                    )
                }
            }
        }

    private fun Connection.manager(device: BrowserDevice?): PersonalSession {
        val row = personal(device, now, lock = true)
        allowAccount(row.user, policy)
        row.requireRecent(now)
        return row
    }

    suspend fun start(
        request: BrowserRequest,
        device: BrowserDevice?,
        old: BrowserDevice?,
    ): JsonObject {
        val method = request.method
        if (method !in providers.methods || request.via !in setOf("LINK", "LOGIN", "REGISTER")) invalid()
        if (method == "TELEGRAM" && request.via == "LINK") invalid()
        val delivery = method == "PHONE" || method == "EMAIL"
        val recipient = if (delivery) address(method, request.destination) else null
        val digest = recipient?.let { config.digest("identity:$method", it) }
        val code = if (delivery) accountCode() else null
        val proof = proof(request)
        val challenge =
            store.transaction { c ->
                val row = if (request.via == "LINK") c.manager(device) else null
                if (row == null && old != null && c.liveBrowser(old, now)) conflict()
                if (digest != null) {
                    // A durable, address-specific send cooldown. Only a keyed digest survives.
                    val slot = config.digest("send", digest)
                    c.write("DELETE FROM browser_challenges WHERE challenge_hash=? AND expires_epoch<=?", slot, now)
                    if (c.rows("SELECT 1 FROM browser_challenges WHERE challenge_hash=?", slot) { true }.isNotEmpty()) {
                        throw WebDenied("DELIVERY_LIMIT", 429)
                    }
                    c.write(
                        "INSERT INTO browser_challenges(challenge_hash,expires_epoch,state_json) VALUES (?,?,'{}')",
                        slot,
                        now + 60,
                    )
                }
                // A detached contact must not turn an already sent OTP into a proof for its new owner.
                val generation =
                    digest?.let {
                        c.rows(
                            "SELECT link_id FROM browser_identities WHERE provider=? AND subject_hash=?",
                            method,
                            it,
                        ) {
                                r ->
                            r.getString(1)
                        }.singleOrNull()
                    }
                store.issueChallenge(
                    c,
                    Ceremony(
                        "EXTERNAL_" + request.via,
                        method,
                        row?.user ?: 0,
                        row?.verification.orEmpty(),
                        proof,
                        login = digest,
                        state = generation,
                        secret = code?.let { config.digest("otp:$proof", it) },
                    ),
                )
            }
        if (code != null) providers.deliver(method, checkNotNull(recipient), code)
        return buildJsonObject {
            put("challenge", challenge)
            if (!delivery) {
                put(
                    "redirect",
                    providers.authorize(method, challenge, verifier(challenge), nonce(challenge)),
                )
            }
        }
    }

    private fun verifier(challenge: String) = config.digest("pkce", challenge)

    private fun nonce(challenge: String) = config.digest("oidc", challenge)

    private fun proof(request: BrowserRequest): String {
        if (!Regex("[A-Za-z0-9_-]{43}").matches(request.initialProof)) invalid()
        return config.digest("external:$epoch", request.initialProof)
    }

    suspend fun finish(
        request: BrowserRequest,
        device: BrowserDevice?,
        old: BrowserDevice?,
    ): Pair<PersonalSession, String>? {
        val state = store.consume(request.challenge)
        val method = state.method
        if (!state.via.startsWith("EXTERNAL_") || method !in providers.methods) reject()
        if (state.binding != proof(request)) reject()
        val key =
            if (state.secret != null) {
                val actual = config.digest("otp:" + state.binding, request.code)
                if (!MessageDigest.isEqual(state.secret.toByteArray(), actual.toByteArray())) reject()
                state.login ?: reject()
            } else {
                if (request.code.length !in 1..2048) invalid()
                val subject =
                    providers.exchange(
                        method,
                        request.code,
                        verifier(request.challenge),
                        nonce(request.challenge),
                    )
                if (method == "TELEGRAM") subject else config.digest("identity:$method", subject)
            }
        return store.transaction { c ->
            val linked =
                if (method == "TELEGRAM") {
                    c.rows("SELECT telegram_user_id FROM users WHERE telegram_subject=? FOR UPDATE", key.toLong()) {
                        it.getLong(1)
                    }.singleOrNull()
                } else {
                    val link =
                        c.rows(
                            "SELECT user_id,link_id FROM browser_identities " +
                                "WHERE provider=? AND subject_hash=? FOR UPDATE",
                            method,
                            key,
                        ) { it.getLong(1) to it.getString(2) }.singleOrNull()
                    if (state.secret != null && state.state != link?.second) reject()
                    link?.first
                }
            if (state.via == "EXTERNAL_LINK") {
                if (method == "TELEGRAM") reject()
                val owner = c.manager(device)
                if (owner.user != state.user || owner.verification != state.handle) reject()
                if (linked != null && linked != owner.user) throw WebDenied("PROFILES_SEPARATE", 409)
                if (linked == null) c.link(method, key, owner.user)
                return@transaction null
            }
            if (old != null && c.liveBrowser(old, now)) conflict()
            val user =
                linked ?: run {
                    if (state.via != "EXTERNAL_REGISTER") throw WebDenied("NEW_PROFILE_REQUIRED", 409)
                    if (method == "TELEGRAM") {
                        val id = key.toLong()
                        if (id == store.reservedOwner) reject()
                        c.write("INSERT INTO users(telegram_user_id,telegram_subject) VALUES (?,?)", id, id)
                        id
                    } else {
                        val id = newBrowserUserId()
                        c.addBrowserAccount(id, opaque())
                        c.link(method, key, id)
                        id
                    }
                }
            c.allowAccount(user, policy)
            val account = "SELECT 1 FROM browser_accounts WHERE user_id=?"
            if (method == "TELEGRAM" && c.rows(account, user) { true }.isEmpty()) {
                c.write("INSERT INTO browser_accounts(user_id,user_handle) VALUES (?,?)", user, opaque())
            }
            store.createSession(c, user, false, null, guestOnly = true)
        }
    }

    private fun Connection.link(
        method: String,
        key: String,
        user: Long,
    ) {
        write(
            "INSERT INTO browser_identities(provider,subject_hash,user_id,created_epoch,link_id) VALUES (?,?,?,?,?)",
            method,
            key,
            user,
            now,
            opaque(),
        )
    }

    suspend fun remove(
        device: BrowserDevice?,
        request: BrowserRequest,
    ): JsonObject =
        store.transaction { c ->
            val row = c.manager(device)
            val user = row.user
            val password = "SELECT 1 FROM browser_accounts WHERE user_id=? AND login_name IS NOT NULL"
            if (c.subject(user) == null && c.passkeys(user).isEmpty() &&
                c.rows(password, user) { true }.isEmpty()
            ) {
                throw WebDenied("LAST_METHOD", 409)
            }
            val delete = "DELETE FROM browser_identities WHERE user_id=? AND provider=?"
            if (c.write(delete, user, request.method) != 1) invalid()
            c.write("DELETE FROM browser_sessions WHERE user_id=? AND guest_only=TRUE", user)
            ok()
        }

    suspend fun telegram(device: BrowserDevice?): JsonObject =
        store.transaction { c ->
            val row = c.manager(device)
            store.startBinding(c, row)
        }

    suspend fun bind(
        device: BrowserDevice?,
        request: BrowserRequest,
    ): JsonObject {
        val result =
            store.transaction { c ->
                val row = c.manager(device)
                store.finishBinding(c, row, request, policy)
            }
        if (result != null) throw WebDenied(result, 409)
        return ok()
    }
}

// A fresh external guest may set up a first strong method, never replace an existing one.
internal fun Connection.canEnrollGuest(
    row: PersonalSession,
    now: Long,
): Boolean =
    row.guestOnly &&
        rows(
            "SELECT 1 FROM browser_sessions s JOIN browser_accounts a ON s.user_id=a.user_id " +
                "JOIN users u ON u.telegram_user_id=a.user_id WHERE s.device_id=? AND s.created_epoch>? " +
                "AND a.login_name IS NULL AND u.telegram_subject IS NULL " +
                "AND EXISTS (SELECT 1 FROM browser_identities WHERE user_id=a.user_id) " +
                "AND NOT EXISTS (SELECT 1 FROM browser_passkeys WHERE user_id=a.user_id) " +
                "AND NOT EXISTS (SELECT 1 FROM browser_recovery_codes WHERE user_id=a.user_id) " +
                "AND NOT EXISTS (SELECT 1 FROM venue_members WHERE user_id=a.user_id)",
            row.id, now - CHALLENGE_SECONDS,
        ) { true }.isNotEmpty()
