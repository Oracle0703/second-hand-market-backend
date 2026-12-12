import { buyerTarget } from '../constants/buyer-target'

function httpOrigin(rawURL: string): string {
  const match = rawURL.trim().match(/^(https?:\/\/[^/?#]+)/i)
  return match?.[1] ?? ''
}

export function resolveAssetURL(rawURL?: string | null, apiBaseURL = buyerTarget.apiBaseURL): string {
  const url = String(rawURL ?? '').trim()
  if (!url) return ''
  if (/^(?:https?:\/\/|data:image\/|blob:|wxfile:\/\/|ttfile:\/\/|\/\/)/i.test(url)) return url
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return ''

  const uploadPath = url === '/uploads' || url.startsWith('/uploads/')
    ? url
    : url.startsWith('uploads/')
      ? `/${url}`
      : ''
  if (!uploadPath) return url

  const origin = httpOrigin(apiBaseURL)
  return origin ? `${origin}${uploadPath}` : url
}
