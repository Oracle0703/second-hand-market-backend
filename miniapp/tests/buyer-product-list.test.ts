// @vitest-environment jsdom

import React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@/libs/react-query'
import { fetchBuyerProducts } from '@/services/buyer'
import HomePage from '@/pages/home'
import CategoryPage from '@/pages/category'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const lifecycle = vi.hoisted(() => ({} as Record<'show' | 'hide' | 'bottom', () => void>))
vi.mock('@tarojs/taro', () => ({
  default: {},
  useDidShow: (handler: () => void) => { lifecycle.show = handler },
  useDidHide: (handler: () => void) => { lifecycle.hide = handler },
  useReachBottom: (handler: () => void) => { lifecycle.bottom = handler }
}))
vi.mock('@tarojs/components', () => ({
  Button: 'button', Image: 'img', Swiper: 'test-swiper', SwiperItem: 'test-slide', Text: 'span', View: 'div'
}))
vi.mock('@/hooks/usePageExposure', () => ({ usePageExposure: vi.fn() }))
vi.mock('@/services/analytics', () => ({ trackClick: vi.fn() }))
vi.mock('@/utils/contact', () => ({ promptAndCallStore: vi.fn() }))
vi.mock('@/services/buyer', () => ({
  fetchBuyerProducts: vi.fn(),
  fetchBuyerCategories: async ({ parent_id }: { parent_id?: number }) => ({
    items: (parent_id ? [parent_id * 10 + 1, parent_id * 10 + 2] : [1, 2])
      .map((id) => ({ id, name: `分类${id}` }))
  })
}))

let container: HTMLDivElement
let root: Root
const fetchProducts = vi.mocked(fetchBuyerProducts)

beforeEach(() => {
  fetchProducts.mockReset()
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => act(() => root.unmount()))

async function render(page: typeof HomePage) {
  const client = new QueryClient()
  const children = React.createElement(page)
  await act(async () => root.render(React.createElement(QueryClientProvider, { client, children })))
}

function click(selector: string, index = 0) {
  return act(async () => container.querySelectorAll<HTMLElement>(selector)[index].click())
}

function products(ids: number[], total = ids.length, page = 1) {
  const items = ids.map((id) => ({
    id, title: `商品${id}`, price_cent: 100, stock: 1, condition_level: 'GOOD', cover_url: '',
    status: 'ON_SHELF', merchant_id: 1, merchant_name: '门店', is_favorited: false
  }))
  return { items, total, page, page_size: 10 }
}

function deferPage() {
  let resolve!: (value: ReturnType<typeof products>) => void
  let reject!: (reason: Error) => void
  fetchProducts.mockReturnValueOnce(new Promise((ok, fail) => { resolve = ok; reject = fail }))
  return { resolve, reject }
}

test('首页按最新顺序翻页，重复触底只发一次，页内与跨页均去重', async () => {
  fetchProducts.mockResolvedValueOnce(products([10, 10, 9, 8, 7, 6, 5, 4, 3, 2], 13))
  const next = deferPage()
  await render(HomePage)
  expect(container.textContent).toContain('加载中...')
  await act(async () => lifecycle.show())
  expect(fetchProducts).toHaveBeenCalledWith({ page: 1, page_size: 10, sort: 'latest' })
  act(() => { lifecycle.bottom(); lifecycle.bottom() })
  expect(fetchProducts).toHaveBeenCalledTimes(2)
  expect(fetchProducts).toHaveBeenLastCalledWith({ page: 2, page_size: 10, sort: 'latest' })
  expect(container.textContent).toContain('正在加载更多商品...')
  await act(async () => next.resolve(products([2, 1, 1], 13, 2)))
  const titles = Array.from(container.querySelectorAll('.home-product-title'), (item) => item.textContent)
  expect(titles).toEqual(Array.from({ length: 10 }, (_, index) => `商品${10 - index}`))
  expect(container.textContent).toContain('已经到底了')
  act(lifecycle.bottom)
  expect(fetchProducts).toHaveBeenCalledTimes(2)
})

test.each([
  { name: '空页', result: products([], 30, 2) },
  { name: '重复返回前页', result: products([1], 30, 1) }
])('接口返回$name 时即使总数偏大也停止翻页，重新显示后可再次加载', async ({ result }) => {
  fetchProducts.mockResolvedValueOnce(products([1], 30))
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce(products([2], 12))
  await render(HomePage)
  await act(async () => lifecycle.show())
  await act(async () => lifecycle.bottom())
  expect(container.textContent).toContain('已经到底了')
  act(lifecycle.bottom)
  expect(fetchProducts).toHaveBeenCalledTimes(2)
  await act(async () => lifecycle.show())
  expect(container.textContent).toContain('下拉到底部继续加载')
})

test('首页连续刷新时迟到的旧结果和旧错误均不影响当前请求', async () => {
  const old = deferPage()
  const failed = deferPage()
  const current = deferPage()
  await render(HomePage)
  act(() => { lifecycle.show(); lifecycle.show(); lifecycle.show() })
  await act(async () => failed.reject(new Error('旧错误')))
  expect(container.textContent).not.toContain('旧错误')
  expect(container.textContent).toContain('加载中...')
  await act(async () => current.resolve(products([2])))
  await act(async () => old.resolve(products([1])))
  expect(container.querySelector('.home-product-title')?.textContent).toBe('商品2')
})

test('分类返回、重新选择与切换一级分类时隔离请求，未选二级分类不加载商品', async () => {
  const old = deferPage()
  const retry = deferPage()
  const switched = deferPage()
  await render(CategoryPage)
  act(lifecycle.show)
  expect(fetchProducts).not.toHaveBeenCalled()
  await click('.category-list-link')
  await click('.category-back-link')
  await click('.category-list-link')
  expect(fetchProducts).toHaveBeenCalledTimes(2)
  await act(async () => old.resolve(products([1])))
  expect(container.textContent).toContain('加载中...')
  expect(container.textContent).not.toContain('商品1')
  await click('.category-tab', 1)
  await click('.category-list-link', 1)
  expect(fetchProducts).toHaveBeenLastCalledWith({ category_id: 22, page: 1, page_size: 10, sort: 'latest' })
  await act(async () => switched.resolve(products([2])))
  await act(async () => retry.reject(new Error('已离开的分类')))
  expect(container.textContent).not.toContain('已离开的分类')
  expect(container.querySelector('.category-product-title')?.textContent).toBe('商品2')
  await click('.category-back-link')
  act(lifecycle.bottom)
  expect(fetchProducts).toHaveBeenCalledTimes(3)
})

test('分页失败保留原商品并允许重试，隐藏后丢弃在途分页，回来刷新当前分类', async () => {
  fetchProducts.mockResolvedValueOnce(products([1], 11)).mockRejectedValueOnce(new Error('翻页失败'))
  const pending = deferPage()
  const refresh = deferPage()
  await render(CategoryPage)
  act(lifecycle.show)
  await click('.category-list-link')
  await act(async () => lifecycle.bottom())
  expect(container.textContent).toContain('翻页失败')
  expect(container.textContent).toContain('商品1')
  act(lifecycle.bottom)
  expect(fetchProducts).toHaveBeenLastCalledWith({ category_id: 11, page: 2, page_size: 10, sort: 'latest' })
  act(lifecycle.hide)
  await act(async () => pending.resolve(products([2], 11, 2)))
  act(lifecycle.bottom)
  expect(fetchProducts).toHaveBeenCalledTimes(3)
  expect(container.textContent).not.toContain('商品2')
  act(lifecycle.show)
  expect(fetchProducts).toHaveBeenLastCalledWith({ category_id: 11, page: 1, page_size: 10, sort: 'latest' })
  expect(container.textContent).toContain('商品1')
  await act(async () => refresh.resolve(products([3])))
  expect(container.textContent).not.toContain('商品1')
  expect(container.textContent).toContain('商品3')
})
