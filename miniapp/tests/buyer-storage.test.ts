// @vitest-environment jsdom
import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/hooks/usePageExposure', () => ({ usePageExposure: vi.fn() }))
vi.mock('@tarojs/components', () => ({
  Button: 'button', Text: 'span', View: 'div',
  Input: ({ onInput }: { onInput: (event: { detail: { value: string } }) => void }) =>
    React.createElement('input', {
      onInput: (event: React.FormEvent<HTMLInputElement>) => onInput({ detail: { value: event.currentTarget.value } })
    })
}))

const target = { site: 'furniture', apiBaseURL: 'https://buyer.example.com/api/v1', merchantNo: 'M1' }
const profile = { id: 1, buyer_no: 'B1' }
const query = { method: 'GET', path: '/buyer/favorites' } as const
const storage = new Map<string, unknown>()
const request = vi.fn(async (_input: { url: string; header: Record<string, string> }) => ({
  statusCode: 200, data: { code: 0 }
}))

beforeEach(() => {
  storage.clear()
  request.mockClear()
  vi.stubGlobal('__DEV_MODE__', false)
  vi.doMock('@tarojs/taro', () => ({
    default: {
      request, navigateTo: vi.fn(),
      getStorageSync: (key: string) => storage.get(key) ?? '',
      setStorageSync: (key: string, value: unknown) => { storage.set(key, value) },
      removeStorageSync: (key: string) => storage.delete(key)
    }
  }))
})

afterEach(() => {
  vi.resetModules()
  vi.doUnmock('@tarojs/taro')
  vi.unstubAllGlobals()
})

// 模拟同一个小程序安装切换构建包，重启内存状态并保留本地存储。
async function launch(config = target) {
  vi.resetModules()
  vi.stubGlobal('__BUYER_TARGET__', encodeURIComponent(JSON.stringify(config)))
  const { apiRequest } = await import('../src/services/request')
  const { ensureDeviceID, useSessionStore } = await import('../src/stores/session')
  return { apiRequest, ensureDeviceID, state: useSessionStore.getState }
}

test('旧缓存无来源时以游客身份启动，401 不使用旧刷新令牌，也不删除旧包数据', async () => {
  const old = {
    buyer_access_token: 'legacy-access', buyer_refresh_token: 'legacy-refresh',
    buyer_profile: profile, buyer_device_id: 'legacy-device'
  }
  for (const [key, value] of Object.entries(old)) storage.set(key, value)
  const session = await launch()
  request.mockResolvedValueOnce({ statusCode: 401, data: { code: 10002 } })
  await expect(session.apiRequest(query)).rejects.toThrow('登录已过期')
  expect(request).toHaveBeenCalledTimes(1)
  const { header } = request.mock.calls[0][0]
  expect(header.Authorization).toBeUndefined()
  expect(header['X-Device-Id']).toMatch(/^dev_/)
  expect(session.state()).toMatchObject({ accessToken: '', refreshToken: '', profile: undefined })
  expect(Object.fromEntries(storage)).toMatchObject(old)
})

test.each([
  { site: 'aircon' },
  { apiBaseURL: 'https://staging.example.com/api/v1' },
  { apiBaseURL: 'https://buyer.example.com/api/v2' },
  { merchantNo: 'M2' }
])('切换目标 %j 后独立登录、退出与冷启动，原目标可恢复', async (change) => {
  const original = await launch()
  const device = original.ensureDeviceID()
  original.state().setSession('access-A', 'refresh-A', profile)

  const otherTarget = { ...target, ...change }
  const other = await launch(otherTarget)
  await other.apiRequest(query)
  const otherDevice = other.ensureDeviceID()
  expect(otherDevice).not.toBe(device)
  expect(other.state()).toMatchObject({ accessToken: '', refreshToken: '', profile: undefined })
  expect(request.mock.calls[0][0].url).toBe(otherTarget.apiBaseURL + query.path)
  expect(request.mock.calls[0][0].header.Authorization).toBeUndefined()
  expect(request.mock.calls[0][0].header['X-Device-Id']).toBe(otherDevice)

  other.state().setSession('access-B', 'refresh-B', { id: 2, buyer_no: 'B2' })
  const restarted = await launch(otherTarget)
  await restarted.apiRequest(query)
  expect(request.mock.calls[1][0].header.Authorization).toBe('Bearer access-B')
  expect(restarted.ensureDeviceID()).toBe(otherDevice)
  restarted.state().clearSession()
  const loggedOut = await launch(otherTarget)
  expect(loggedOut.ensureDeviceID()).toBe(otherDevice)
  expect(loggedOut.state()).toMatchObject({ accessToken: '', refreshToken: '', profile: undefined })

  const restored = await launch()
  await restored.apiRequest(query)
  expect(restored.state()).toMatchObject({ accessToken: 'access-A', refreshToken: 'refresh-A', profile, deviceID: device })
  expect(request.mock.calls[2][0].header.Authorization).toBe('Bearer access-A')
  expect(request.mock.calls[2][0].header['X-Device-Id']).toBe(device)
})

async function search(config: typeof target, keyword?: string) {
  await launch(config)
  const { default: SearchPage } = await import('../src/pages/search')
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    act(() => root.render(React.createElement(SearchPage)))
    if (keyword) {
      const input = container.querySelector('input')!
      input.value = keyword
      act(() => { input.dispatchEvent(new Event('input', { bubbles: true })) })
      act(() => container.querySelector('button')!.click())
    }
    return Array.from(container.querySelectorAll('.list-item'), (row) => row.textContent)
  } finally {
    act(() => root.unmount())
  }
}

test('最近搜索只恢复当前目标的记录，不读旧全局关键词', async () => {
  storage.set('buyer_search_history', ['旧搜索'])
  expect(await search(target, '书桌')).toEqual(['书桌'])
  expect(await search({ ...target, merchantNo: 'M2' }, '空调')).toEqual(['空调'])
  expect(await search({ ...target, site: 'aircon' })).toEqual([])
  expect(await search({ ...target, apiBaseURL: 'https://staging.example.com/api/v1' })).toEqual([])
  expect(await search(target)).toEqual(['书桌'])
  expect(storage.get('buyer_search_history')).toEqual(['旧搜索'])
})
