import { buyerTarget } from './buyer-target'

// 旧的全局键无法确认来源，首次使用新版本时重新登录并生成当前站点的设备 ID。
const scope = JSON.stringify([buyerTarget.site, buyerTarget.apiBaseURL, buyerTarget.merchantNo])

function buyerStorageKey(name: string) {
  return `buyer_${name}:${scope}`
}

export const buyerStorageKeys = {
  access: buyerStorageKey('access_token'),
  refresh: buyerStorageKey('refresh_token'),
  profile: buyerStorageKey('profile'),
  deviceID: buyerStorageKey('device_id'),
  searchHistory: buyerStorageKey('search_history')
} as const
