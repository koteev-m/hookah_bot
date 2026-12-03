import { requestApi, requestBinary, type RequestDependencies } from './request'

export type BrandingAccent = 'neutral' | 'warm' | 'pine'
export type BrandingImage = 'logo' | 'cover'
export type VenueBranding = {
  revision?: number
  accent?: BrandingAccent
  cropX?: number
  cropY?: number
  logoId?: string | null
  coverId?: string | null
}

export type BrandingFile = { mime: string; base64: string }

const ownerPath = (venue: number) => `/api/venue/${venue}/branding`

export function loadVenueBranding(base: string, venue: number, deps: RequestDependencies, signal: AbortSignal) {
  return requestApi<{ branding?: VenueBranding | null }>(base, ownerPath(venue), { signal, cache: 'no-store' }, deps)
}

export function saveVenueBranding(
  base: string, venue: number, change: {
    revision: number; accent: BrandingAccent; cropX: number; cropY: number;
    logo?: BrandingFile; cover?: BrandingFile; removeLogo: boolean; removeCover: boolean
  }, deps: RequestDependencies, signal: AbortSignal
) {
  return requestApi<{ branding: VenueBranding }>(
    base, ownerPath(venue),
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change), signal },
    deps
  )
}

export function loadBrandingImage(
  base: string, venue: number, surface: 'guest' | 'owner' | 'preview',
  kind: BrandingImage, id: string, deps: RequestDependencies, signal: AbortSignal
) {
  const prefix = surface === 'guest' ? `/api/guest/venue/${venue}/branding`
    : surface === 'preview' ? `/api/venue/${venue}/guest-preview/branding` : ownerPath(venue)
  return requestBinary(base, `${prefix}/${kind}/${encodeURIComponent(id)}`, { signal, cache: 'no-store' }, deps)
}
