import site from './site.json'

export type StoreLocation = {
  name: string
  address: string
  latitude: number | null
  longitude: number | null
}

export type StoreGuideVideo = {
  title: string
  url: string
  poster: string
}

export const STORE_LOCATION: StoreLocation = site.location
export const STORE_TITLE = site.title || STORE_LOCATION.name

export const STORE_GUIDE_VIDEO: StoreGuideVideo = {
  title: '到店导航视频',
  url: site.videoURL,
  poster: ''
}

export function hasStoreLocation(location: StoreLocation) {
  return Boolean(
    location.address.trim() &&
    typeof location.latitude === 'number' &&
    Number.isFinite(location.latitude) &&
    typeof location.longitude === 'number' &&
    Number.isFinite(location.longitude)
  )
}

export function hasStoreGuideVideo(video: StoreGuideVideo) {
  return Boolean(video.url.trim())
}
