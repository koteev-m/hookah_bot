import { WebFailure } from './webDevice'

export type Creation = { challenge: string; publicKey: PublicKeyCredentialCreationOptionsJSON }
type Login = { challenge: string; publicKey: PublicKeyCredentialRequestOptionsJSON }

function decode(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
}
export function encode(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function descriptor(item: PublicKeyCredentialDescriptorJSON): PublicKeyCredentialDescriptor {
  return { ...item, id: decode(item.id), type: 'public-key', transports: item.transports as AuthenticatorTransport[] }
}

function registration(input: PublicKeyCredentialCreationOptionsJSON) {
  if (PublicKeyCredential.parseCreationOptionsFromJSON) return PublicKeyCredential.parseCreationOptionsFromJSON(input)
  return { ...input, challenge: decode(input.challenge), user: { ...input.user, id: decode(input.user.id) },
    excludeCredentials: input.excludeCredentials?.map(descriptor) } as PublicKeyCredentialCreationOptions
}

function authentication(input: PublicKeyCredentialRequestOptionsJSON) {
  if (PublicKeyCredential.parseRequestOptionsFromJSON) return PublicKeyCredential.parseRequestOptionsFromJSON(input)
  return { ...input, challenge: decode(input.challenge), allowCredentials: input.allowCredentials?.map(descriptor) } as PublicKeyCredentialRequestOptions
}

export function supportsKey() {
  return window.top === window && window.isSecureContext && !!window.PublicKeyCredential && !!navigator.credentials
}

export async function usePasskey(options: Login | Creation, signal: AbortSignal) {
  if (!supportsKey()) throw new WebFailure(0, 'KEY_UNAVAILABLE')
  const pk = options.publicKey
  const credential = 'user' in pk
    ? await navigator.credentials.create({ publicKey: registration(pk), signal })
    : await navigator.credentials.get({ publicKey: authentication(pk), signal })
  if (!(credential instanceof PublicKeyCredential)) throw new WebFailure(0, 'KEY_CANCELLED')
  if (credential.toJSON) return credential.toJSON()
  const response = credential.response
  const data = 'attestationObject' in response
    ? { attestationObject: encode((response as AuthenticatorAttestationResponse).attestationObject),
        transports: (response as AuthenticatorAttestationResponse).getTransports?.() }
    : assertion(response as AuthenticatorAssertionResponse)
  return {
    type: credential.type, rawId: encode(credential.rawId), id: credential.id,
    clientExtensionResults: credential.getClientExtensionResults(), authenticatorAttachment: credential.authenticatorAttachment,
    response: { ...data, clientDataJSON: encode(response.clientDataJSON) }
  }
}
function assertion(response: AuthenticatorAssertionResponse) {
  return { authenticatorData: encode(response.authenticatorData), signature: encode(response.signature),
    userHandle: response.userHandle ? encode(response.userHandle) : null }
}
export type PasskeyLogin = Login
