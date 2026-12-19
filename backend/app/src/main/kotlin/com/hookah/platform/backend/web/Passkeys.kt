package com.hookah.platform.backend.web

import com.yubico.webauthn.AssertionRequest
import com.yubico.webauthn.CredentialRepository
import com.yubico.webauthn.FinishAssertionOptions
import com.yubico.webauthn.FinishRegistrationOptions
import com.yubico.webauthn.RegisteredCredential
import com.yubico.webauthn.RelyingParty
import com.yubico.webauthn.StartAssertionOptions
import com.yubico.webauthn.StartRegistrationOptions
import com.yubico.webauthn.data.AuthenticatorResponse
import com.yubico.webauthn.data.AuthenticatorSelectionCriteria
import com.yubico.webauthn.data.PublicKeyCredential
import com.yubico.webauthn.data.PublicKeyCredentialCreationOptions
import com.yubico.webauthn.data.PublicKeyCredentialDescriptor
import com.yubico.webauthn.data.RegistrationExtensionInputs
import com.yubico.webauthn.data.RelyingPartyIdentity
import com.yubico.webauthn.data.ResidentKeyRequirement
import com.yubico.webauthn.data.UserIdentity
import com.yubico.webauthn.data.UserVerificationRequirement
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import java.net.URI
import java.util.Optional
import com.yubico.webauthn.data.ByteArray as WebAuthnBytes

internal data class PasskeyCredential(
    val id: String,
    val userHandle: String,
    val publicKeyCose: String,
    val signatureCount: Long,
    val backupEligible: Boolean,
)

internal class PasskeyOptions(
    val stateJson: String,
    val publicKeyJson: String,
)

/** The caller consumes server state once and atomically enforces unique IDs and counter updates. */
internal class Passkeys(
    private val origin: String,
    private val rpId: String,
) {
    init {
        val uri = URI.create(origin)
        require(uri.host == rpId && rpId == rpId.lowercase() && !rpId.endsWith('.'))
        require(uri.port == -1 || (uri.port in 1..65535 && uri.port != 443))
        require(origin == URI("https", null, rpId, uri.port, null, null, null).toString())
    }

    private val identity = RelyingPartyIdentity.builder().id(rpId).name("Hookah Tootah").build()

    private fun relyingParty(credentials: List<PasskeyCredential> = emptyList()): RelyingParty =
        RelyingParty
            .builder()
            .identity(identity)
            .credentialRepository(CredentialSnapshot(credentials))
            .origins(setOf(origin))
            .allowOriginPort(false)
            .allowOriginSubdomain(false)
            .validateSignatureCounter(true)
            .build()

    fun beginRegistration(
        userHandle: String,
        existing: List<PasskeyCredential>,
    ): PasskeyOptions {
        val handle = WebAuthnBytes.fromBase64Url(userHandle)
        require(handle.size() == 32 && WebAuthnBytes(handle.bytes).base64Url == userHandle)
        require(existing.all { it.userHandle == userHandle })
        val user =
            UserIdentity
                .builder()
                .name(userHandle)
                .displayName("Hookah Tootah · ${userHandle.take(8)}")
                .id(handle)
                .build()
        val selection =
            AuthenticatorSelectionCriteria
                .builder()
                .residentKey(ResidentKeyRequirement.REQUIRED)
                .userVerification(UserVerificationRequirement.REQUIRED)
                .build()
        val request =
            relyingParty(existing).startRegistration(
                StartRegistrationOptions
                    .builder()
                    .user(user)
                    .authenticatorSelection(selection)
                    .extensions(RegistrationExtensionInputs.builder().credProps().build())
                    .build(),
            )
        return PasskeyOptions(request.toJson(), publicKey(request.toCredentialsCreateJson()))
    }

    // Yubico marks its WebAuthn L3 backup flag accessors as experimental via @Deprecated.
    @Suppress("DEPRECATION")
    fun finishRegistration(
        stateJson: String,
        responseJson: String,
        userHandle: String,
    ): PasskeyCredential? =
        verify {
            val request = PublicKeyCredentialCreationOptions.fromJson(stateJson)
            require(request.rp.id == rpId && request.user.id.base64Url == userHandle)
            val response = PublicKeyCredential.parseRegistrationResponseJson(responseJson)
            requireSameOrigin(response.response)
            val attested = response.response.parsedAuthenticatorData.attestedCredentialData.orElseThrow()
            require(attested.credentialId == response.id && response.id.size() in 1..1023)
            require(request.excludeCredentials.orElse(emptySet()).none { it.id == response.id })
            val result =
                relyingParty().finishRegistration(
                    FinishRegistrationOptions.builder().request(request).response(response).build(),
                )
            // credProps is optional. Reject an explicit report of a non-discoverable credential.
            require(result.isUserVerified && result.isDiscoverable.orElse(true))
            PasskeyCredential(
                id = attested.credentialId.base64Url,
                userHandle = userHandle,
                publicKeyCose = result.publicKeyCose.base64Url,
                signatureCount = result.signatureCount,
                backupEligible = result.isBackupEligible,
            )
        }

    fun beginAuthentication(): PasskeyOptions {
        val request =
            relyingParty().startAssertion(
                StartAssertionOptions.builder().userVerification(UserVerificationRequirement.REQUIRED).build(),
            )
        return PasskeyOptions(request.toJson(), publicKey(request.toCredentialsGetJson()))
    }

    /** Untrusted lookup hint only. Authentication requires the full assertion and stored credential. */
    fun credentialId(responseJson: String): String? =
        verify {
            val id = PublicKeyCredential.parseAssertionResponseJson(responseJson).id
            require(id.size() in 1..1023)
            WebAuthnBytes(id.bytes).base64Url
        }

    fun finishAuthentication(
        stateJson: String,
        responseJson: String,
        credential: PasskeyCredential,
    ): Long? =
        verify {
            val request = AssertionRequest.fromJson(stateJson)
            require(request.publicKeyCredentialRequestOptions.rpId == rpId)
            val response = PublicKeyCredential.parseAssertionResponseJson(responseJson)
            requireSameOrigin(response.response)
            val result =
                relyingParty(listOf(credential)).finishAssertion(
                    FinishAssertionOptions.builder().request(request).response(response).build(),
                )
            require(result.isSuccess && result.isUserVerified && result.isSignatureCounterValid)
            result.signatureCount
        }

    private fun publicKey(options: String): String =
        Json.parseToJsonElement(options).jsonObject.getValue("publicKey").toString()

    private fun requireSameOrigin(response: AuthenticatorResponse) {
        val data = Json.parseToJsonElement(response.clientDataJSON.bytes.decodeToString()).jsonObject
        require("crossOrigin" !in data || data["crossOrigin"] == JsonPrimitive(false))
        require("topOrigin" !in data)
    }

    private inline fun <T> verify(block: () -> T): T? =
        try {
            block()
        } catch (_: Exception) {
            // Library exceptions can include raw credential data.
            null
        }
}

private class CredentialSnapshot(
    private val credentials: List<PasskeyCredential>,
) : CredentialRepository {
    override fun getCredentialIdsForUsername(username: String): Set<PublicKeyCredentialDescriptor> =
        credentials.filter { it.userHandle == username }.mapTo(mutableSetOf()) {
            PublicKeyCredentialDescriptor.builder().id(WebAuthnBytes.fromBase64Url(it.id)).build()
        }

    override fun getUserHandleForUsername(username: String): Optional<WebAuthnBytes> =
        Optional.ofNullable(credentials.find { it.userHandle == username }).map {
            WebAuthnBytes.fromBase64Url(it.userHandle)
        }

    override fun getUsernameForUserHandle(userHandle: WebAuthnBytes): Optional<String> =
        Optional.ofNullable(credentials.find { it.userHandle == userHandle.base64Url }?.userHandle)

    override fun lookup(
        credentialId: WebAuthnBytes,
        userHandle: WebAuthnBytes,
    ): Optional<RegisteredCredential> =
        Optional.ofNullable(lookupAll(credentialId).singleOrNull { it.userHandle == userHandle })

    @Suppress("DEPRECATION")
    override fun lookupAll(credentialId: WebAuthnBytes): Set<RegisteredCredential> =
        credentials.filter { it.id == credentialId.base64Url }.mapTo(mutableSetOf()) {
            RegisteredCredential
                .builder()
                .credentialId(credentialId)
                .userHandle(WebAuthnBytes.fromBase64Url(it.userHandle))
                .publicKeyCose(WebAuthnBytes.fromBase64Url(it.publicKeyCose))
                .signatureCount(it.signatureCount)
                .backupEligible(it.backupEligible)
                .build()
        }
}
