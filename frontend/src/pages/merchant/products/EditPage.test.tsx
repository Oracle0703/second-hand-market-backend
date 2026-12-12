import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/services/api'
import { EditPage } from './EditPage'

vi.mock('@/services/api', () => ({
  api: {
    categories: vi.fn(),
    productDetail: vi.fn(),
    updateProduct: vi.fn(),
    presign: vi.fn(),
    uploadFile: vi.fn()
  }
}))

const baseProduct = {
  id: 9,
  title: '旧空调',
  description: '九成新',
  status: 'DRAFT' as const,
  category_id: 21,
  price_cent: 120000,
  stock: 1,
  condition_level: 'GOOD' as const,
  images: [101],
  image_urls: ['/uploads/product_image/a.jpg']
}

function renderEditPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/merchant/products/9/edit']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/merchant/products/:productId/edit" element={<EditPage />} />
          <Route path="/merchant/products/:productId" element={<p>详情页</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

async function submitAndGetPayload() {
  await waitFor(() => expect(screen.getByLabelText('标题')).toHaveValue('旧空调'))
  fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }))
  await waitFor(() => expect(api.updateProduct).toHaveBeenCalledTimes(1))
  return vi.mocked(api.updateProduct).mock.calls[0][1] as Record<string, unknown>
}

describe('商家商品编辑页', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.categories).mockImplementation(async (level?: number) => ({
      data: {
        data: {
          items: level === 1 ? [{ id: 2, name: '家电' }] : [{ id: 21, name: '空调', parent_id: 2 }]
        }
      }
    }) as never)
    vi.mocked(api.updateProduct).mockResolvedValue({ data: { data: {} } } as never)
  })

  it.each([5, 0])('库存为 %i 时只改描述，保存不写入库存', async (stock) => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, status: 'OFF_SHELF', stock } } }
    } as never)

    renderEditPage()
    await waitFor(() => expect(screen.getByLabelText('库存数量')).toHaveValue(String(stock)))
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: '修改后的描述' } })

    const payload = await submitAndGetPayload()
    expect(payload.description).toBe('修改后的描述')
    expect(payload).not.toHaveProperty('stock')
    expect(payload).not.toHaveProperty('expected_stock')
    expect(payload).not.toHaveProperty('image_file_ids')
  })

  it('删除首张图片后只提交剩余图片 ID', async () => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, images: [101, 102], image_urls: ['', '/uploads/product_image/detail-v1/b.jpg'] } } }
    } as never)
    renderEditPage()
    const buttons = await screen.findAllByRole('button', { name: /删\s*除/ })
    fireEvent.click(buttons[0])
    expect((await submitAndGetPayload()).image_file_ids).toEqual([102])
  })

  it.each([5, 0])('库存从 %i 修改为 8 时一并提交原库存', async (stock) => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, stock } } }
    } as never)

    renderEditPage()
    await waitFor(() => expect(screen.getByLabelText('库存数量')).toHaveValue(String(stock)))
    const stockInput = screen.getByLabelText('库存数量')
    fireEvent.change(stockInput, { target: { value: '8' } })
    fireEvent.blur(stockInput)

    const payload = await submitAndGetPayload()
    expect(payload).toMatchObject({ stock: 8, expected_stock: stock })
  })

  it('上架商品仅允许修改描述和图片，不附带其它字段', async () => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, status: 'ON_SHELF', stock: 9 } } }
    } as never)
    renderEditPage()
    await waitFor(() => expect(screen.getByLabelText('标题')).toHaveValue('旧空调'))
    expect(screen.getByLabelText('库存数量')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: '新描述' } })
    expect(await submitAndGetPayload()).toEqual({ description: '新描述' })
  })

  it('切回窗口、网络重连不会覆盖编辑草稿，库存冲突后可以核对重试', async () => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, stock: 5 } } }
    } as never)
    const conflict = '库存已发生变化，请刷新页面核对后再保存'
    vi.mocked(api.updateProduct).mockRejectedValueOnce(new Error(conflict))
    renderEditPage()
    await waitFor(() => expect(screen.getByLabelText('库存数量')).toHaveValue('5'))
    const input = screen.getByLabelText('库存数量')
    fireEvent.change(input, { target: { value: '8' } })
    fireEvent.blur(input)
    await act(async () => {
      focusManager.setFocused(false)
      onlineManager.setOnline(false)
      focusManager.setFocused(true)
      onlineManager.setOnline(true)
      focusManager.setFocused(undefined)
    })
    expect(api.productDetail).toHaveBeenCalledTimes(1)
    const payload = await submitAndGetPayload()
    expect(payload).toMatchObject({ stock: 8, expected_stock: 5 })
    expect(await screen.findByText(conflict)).toBeInTheDocument()
    expect(input).toHaveValue('8')
    expect(screen.getByRole('button', { name: /保\s*存/ })).toBeEnabled()
  })

  it('原价为空时不回填现价，保存时也不提交 original_price_cent', async () => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, original_price_cent: null } } }
    } as never)

    renderEditPage()

    await waitFor(() => expect(screen.getByLabelText('价格(元)')).toHaveValue('1200.00'))
    expect(screen.getByLabelText('原价(元)')).toHaveValue('')

    const payload = await submitAndGetPayload()
    expect(payload).not.toHaveProperty('original_price_cent')
    expect(payload).toMatchObject({ title: '旧空调', price_cent: 120000 })
  })

  it('原价为空时用户填写原价才提交 original_price_cent', async () => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, original_price_cent: null } } }
    } as never)

    renderEditPage()

    await waitFor(() => expect(screen.getByLabelText('价格(元)')).toHaveValue('1200.00'))
    const originalInput = screen.getByLabelText('原价(元)')
    fireEvent.change(originalInput, { target: { value: '1500' } })
    fireEvent.blur(originalInput)

    const payload = await submitAndGetPayload()
    expect(payload.original_price_cent).toBe(150000)
  })

  it('已有原价且未修改时不重复提交 original_price_cent', async () => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, original_price_cent: 200000 } } }
    } as never)

    renderEditPage()

    await waitFor(() => expect(screen.getByLabelText('原价(元)')).toHaveValue('2000.00'))

    const payload = await submitAndGetPayload()
    expect(payload).not.toHaveProperty('original_price_cent')
  })

  it('已有原价且用户修改后提交新的 original_price_cent', async () => {
    vi.mocked(api.productDetail).mockResolvedValue({
      data: { data: { product: { ...baseProduct, original_price_cent: 200000 } } }
    } as never)

    renderEditPage()

    await waitFor(() => expect(screen.getByLabelText('原价(元)')).toHaveValue('2000.00'))
    const originalInput = screen.getByLabelText('原价(元)')
    fireEvent.change(originalInput, { target: { value: '1800' } })
    fireEvent.blur(originalInput)

    const payload = await submitAndGetPayload()
    expect(payload.original_price_cent).toBe(180000)
  })
})
