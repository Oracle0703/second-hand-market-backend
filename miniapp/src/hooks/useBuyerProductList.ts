import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useDidHide, useDidShow, useReachBottom } from '@tarojs/taro'
import { fetchBuyerProducts, type BuyerProduct } from '@/services/buyer'

const PAGE_SIZE = 10
const EMPTY_LIST = { items: [] as BuyerProduct[], page: 1, total: 0, hasMore: false }

function mergeProducts(current: BuyerProduct[], incoming: BuyerProduct[]) {
  const seen = new Set(current.map((item) => item.id))
  const merged = [...current]
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id)
      merged.push(item)
    }
  }
  return merged
}

// 首页传 'all'，分类页未选中二级分类时不请求商品。
export function useBuyerProductList(scope: 'all' | number | undefined) {
  const [list, setList] = useState(EMPTY_LIST)
  const [phase, setPhase] = useState<'refresh' | 'more' | 'idle'>(scope === 'all' ? 'refresh' : 'idle')
  const [error, setError] = useState('')
  const visible = useRef(true)
  const pending = useRef<symbol | null>(null)

  const load = useCallback(async (page: number) => {
    if (!visible.current || !scope || (page > 1 && pending.current)) {
      return
    }

    // 同一分类连续刷新也要区分先后，旧请求不能清除新请求的加载状态。
    const request = Symbol()
    pending.current = request
    setError('')
    setPhase(page === 1 ? 'refresh' : 'more')
    try {
      const result = await fetchBuyerProducts({
        page,
        page_size: PAGE_SIZE,
        sort: 'latest',
        ...(scope === 'all' ? {} : { category_id: scope })
      })
      if (pending.current !== request) return

      const incoming = result.items || []
      const currentPage = result.page || page
      const total = result.total || 0
      // 服务器按原始记录分页，去重后的商品数可能始终小于 total。
      const nextOffset = currentPage * (result.page_size || PAGE_SIZE)
      setList((prev) => ({
        items: mergeProducts(page === 1 ? [] : prev.items, incoming),
        page: currentPage,
        total,
        hasMore: incoming.length > 0 && currentPage >= page && nextOffset < total
      }))
    } catch (err) {
      if (pending.current === request) {
        setError(err instanceof Error ? err.message : '商品加载失败')
      }
    } finally {
      if (pending.current === request) {
        pending.current = null
        setPhase('idle')
      }
    }
  }, [scope])

  // 切换分类时在页面显示前清掉旧列表，避免短暂显示旧商品或空状态。
  useLayoutEffect(() => {
    if (scope !== 'all') {
      setList(EMPTY_LIST)
      if (scope) {
        void load(1)
      } else {
        setError('')
        setPhase('idle')
      }
    }
    return () => { pending.current = null }
  }, [scope, load])

  useDidHide(() => {
    visible.current = false
    pending.current = null
  })

  useDidShow(() => {
    visible.current = true
    void load(1)
  })

  useReachBottom(() => {
    if (list.hasMore) void load(list.page + 1)
  })

  return {
    items: list.items,
    total: list.total,
    loading: phase === 'refresh',
    loadingMore: phase === 'more',
    error,
    hasMore: list.hasMore
  }
}
