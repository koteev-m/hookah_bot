package com.hookah.platform.backend.web

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class PasskeysTest {
    private val rpId = "login.example.test"
    private val origin = "https://$rpId"
    private val passkeys = Passkeys(origin, rpId)
    private val handle = ByteArray(32) { it.toByte() }.base64Url()
    private val otherHandle = ByteArray(32) { 1 }.base64Url()
    private val key = SyntheticPasskey(rpId, handle, ByteArray(16) { 2 })

    @Test
    fun `registration requires a discoverable verified key and permits other devices`() {
        val registration = passkeys.beginRegistration(handle, emptyList())
        val options = registration.options()
        val selection = options.getValue("authenticatorSelection").jsonObject
        assertEquals("required", selection.getValue("residentKey").jsonPrimitive.content)
        assertEquals("required", selection.getValue("userVerification").jsonPrimitive.content)
        assertNull(selection["authenticatorAttachment"])
        assertEquals(handle, options.getValue("user").jsonObject.getValue("id").jsonPrimitive.content)
        assertEquals(rpId, options.getValue("rp").jsonObject.getValue("id").jsonPrimitive.content)
        val first = register(registration)
        assertEquals(PasskeyCredential(key.id, handle, key.coseKey().base64Url(), 0L, true), first)

        val add = passkeys.beginRegistration(handle, listOf(first))
        val excluded = add.options().getValue("excludeCredentials").jsonArray.single().jsonObject
        assertEquals(first.id, excluded.getValue("id").jsonPrimitive.content)
        assertNull(passkeys.finishRegistration(add.stateJson, key.attestation(add.challenge()), handle))
        val second = register(add, SyntheticPasskey(rpId, handle, ByteArray(16) { 3 }))
        assertNotEquals(first.id, second.id)
        assertEquals(first.userHandle, second.userHandle)
    }

    @Test
    fun `discoverable assertion verifies the signature and enforces nonzero counters`() {
        val credential = register()
        val login = passkeys.beginAuthentication()
        val options = login.options()
        assertNull(options["allowCredentials"])
        assertEquals("required", options.getValue("userVerification").jsonPrimitive.content)
        assertEquals(rpId, options.getValue("rpId").jsonPrimitive.content)
        val response = key.assertion(login.challenge())
        assertEquals(credential.id, passkeys.credentialId(response))
        assertEquals(1L, passkeys.finishAuthentication(login.stateJson, response, credential))
        val updated = credential.copy(signatureCount = 1)
        assertNull(passkeys.finishAuthentication(login.stateJson, response, updated))
        val zero = key.assertion(login.challenge(), count = 0)
        assertNull(passkeys.finishAuthentication(login.stateJson, zero, updated))
        val next = key.assertion(login.challenge(), count = 2)
        assertEquals(2L, passkeys.finishAuthentication(login.stateJson, next, updated))
        assertEquals(0L, passkeys.finishAuthentication(login.stateJson, zero, credential))
    }

    @Test
    fun `registration rejects an invalid binding or a non-discoverable key`() {
        val registration = passkeys.beginRegistration(handle, emptyList())
        val valid = key.attestation(registration.challenge())
        assertNull(passkeys.finishRegistration(registration.stateJson, valid, otherHandle))
        val fresh = passkeys.beginRegistration(handle, emptyList())
        assertNotEquals(fresh.challenge(), registration.challenge())
        assertNull(passkeys.finishRegistration(fresh.stateJson, valid, handle))

        fun reject(response: String) = assertNull(passkeys.finishRegistration(registration.stateJson, response, handle))
        reject(key.attestation(registration.challenge(), flags = 0x49))
        reject(key.attestation(registration.challenge(), discoverable = false))
        reject(key.attestation(registration.challenge(), clientOrigin = "https://sub.$rpId"))
        reject(key.attestation(registration.challenge(), crossOrigin = true))
        reject(key.attestation(registration.challenge(), authenticatorRp = "other.example.test"))
        reject(valid.replace(key.id, "AQID"))
        reject("{}")
    }

    @Test
    fun `assertion rejects incorrect context identity and signature`() {
        val credential = register()
        val login = passkeys.beginAuthentication()
        val valid = key.assertion(login.challenge())
        val other = passkeys.beginAuthentication()
        assertNotEquals(other.challenge(), login.challenge())
        assertNull(passkeys.finishAuthentication(other.stateJson, valid, credential))
        assertNull(passkeys.finishAuthentication(login.stateJson, valid, credential.copy(id = "AQID")))
        assertNull(passkeys.finishAuthentication(login.stateJson, valid, credential.copy(userHandle = otherHandle)))

        fun reject(response: String) = assertNull(passkeys.finishAuthentication(login.stateJson, response, credential))
        reject(key.assertion(login.challenge(), flags = 0x09)) // User verification absent.
        reject(key.assertion(login.challenge(), flags = 0x0c)) // User presence absent.
        reject(key.assertion(login.challenge(), flags = 0x05)) // Backup eligibility changed.
        reject(key.assertion(login.challenge(), clientOrigin = "$origin:8443"))
        reject(key.assertion(login.challenge(), clientOrigin = "https://sub.$rpId"))
        reject(key.assertion(login.challenge(), crossOrigin = true))
        reject(key.assertion(login.challenge(), authenticatorRp = "other.example.test"))
        reject(key.assertion(login.challenge(), userHandle = otherHandle))
        reject(key.assertion(login.challenge(), userHandle = null))
        reject(key.assertion(login.challenge(), badSignature = true))
        reject("{}")
        assertNull(passkeys.credentialId("{}"))
    }

    @Test
    fun `RP is pinned to one configured HTTPS origin`() {
        Passkeys("$origin:8443", rpId)
        for (invalid in listOf("http://$rpId", "$origin/", "$origin?q", "https://guest@$rpId", "https://sub.$rpId")) {
            assertFailsWith<IllegalArgumentException> { Passkeys(invalid, rpId) }
        }
        assertFailsWith<IllegalArgumentException> { Passkeys(origin, "example.test") }
    }

    private fun register(
        registration: PasskeyOptions = passkeys.beginRegistration(handle, emptyList()),
        authenticator: SyntheticPasskey = key,
    ): PasskeyCredential {
        val response = authenticator.attestation(registration.challenge())
        return assertNotNull(passkeys.finishRegistration(registration.stateJson, response, handle))
    }

    private fun PasskeyOptions.options() = Json.parseToJsonElement(publicKeyJson).jsonObject

    private fun PasskeyOptions.challenge() = options().getValue("challenge").jsonPrimitive.content
}

internal class SyntheticPasskey(
    private val rpId: String,
    private val handle: String,
    private val keyId: ByteArray,
) {
    val id = keyId.base64Url()
    private val origin = "https://$rpId"
    private val keyPair =
        KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

    fun attestation(
        challenge: String,
        flags: Int = 0x4d,
        clientOrigin: String = origin,
        crossOrigin: Boolean = false,
        authenticatorRp: String = rpId,
        discoverable: Boolean = true,
    ): String {
        val client = clientData("webauthn.create", challenge, clientOrigin, crossOrigin)
        val keyData = byteArrayOf(0, keyId.size.toByte()) + keyId + coseKey()
        val data = authData(authenticatorRp, flags, 0) + ByteArray(16) + keyData
        // CBOR { "fmt": "none", "attStmt": {}, "authData": bstr }.
        val attestation =
            "a363666d74646e6f6e656761747453746d74a068617574684461746158".hexToByteArray() + data.size.toByte() + data
        return buildJsonObject {
            put("type", "public-key")
            put("id", id)
            put("rawId", id)
            put("authenticatorAttachment", "cross-platform")
            putJsonObject("clientExtensionResults") { putJsonObject("credProps") { put("rk", discoverable) } }
            putJsonObject("response") {
                put("clientDataJSON", client.base64Url())
                put("attestationObject", attestation.base64Url())
            }
        }.toString()
    }

    fun assertion(
        challenge: String,
        flags: Int = 0x0d,
        count: Int = 1,
        clientOrigin: String = origin,
        crossOrigin: Boolean = false,
        authenticatorRp: String = rpId,
        userHandle: String? = handle,
        badSignature: Boolean = false,
    ): String {
        val client = clientData("webauthn.get", challenge, clientOrigin, crossOrigin)
        val data = authData(authenticatorRp, flags, count)
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(keyPair.private)
        signer.update(data + sha256(client))
        if (badSignature) signer.update(1.toByte())
        return buildJsonObject {
            put("type", "public-key")
            put("id", id)
            put("rawId", id)
            putJsonObject("clientExtensionResults") {}
            putJsonObject("response") {
                put("userHandle", userHandle)
                put("clientDataJSON", client.base64Url())
                put("authenticatorData", data.base64Url())
                put("signature", signer.sign().base64Url())
            }
        }.toString()
    }

    private fun clientData(
        type: String,
        challenge: String,
        clientOrigin: String,
        crossOrigin: Boolean,
    ) = buildJsonObject {
        put("type", type)
        put("origin", clientOrigin)
        put("challenge", challenge)
        put("crossOrigin", crossOrigin)
    }.toString().encodeToByteArray()

    private fun authData(
        rp: String,
        flags: Int,
        count: Int,
    ) = sha256(rp.encodeToByteArray()) + flags.toByte() + ByteBuffer.allocate(4).putInt(count).array()

    fun coseKey(): ByteArray {
        // CBOR COSE_Key for EC2, ES256, P-256 with two 32-byte coordinates.
        val point = (keyPair.public as ECPublicKey).w

        fun BigInteger.coordinate() = (ByteArray(32) + toByteArray()).takeLast(32).toByteArray()
        return "a5010203262001215820".hexToByteArray() + point.affineX.coordinate() +
            "225820".hexToByteArray() + point.affineY.coordinate()
    }

    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
}

private fun ByteArray.base64Url(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(this)
