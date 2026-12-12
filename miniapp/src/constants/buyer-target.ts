import site from './site.json'

declare const __BUYER_TARGET__: string

type BuyerTarget = {
  site: string
  apiBaseURL: string
  merchantNo: string
  analytics?: { endpoint: string; projectKey: string }
}

export const buyerTarget: BuyerTarget =
  typeof __BUYER_TARGET__ === 'string'
    ? JSON.parse(decodeURIComponent(__BUYER_TARGET__))
    : { site: site.id, apiBaseURL: site.apiBaseURL, merchantNo: '' }
