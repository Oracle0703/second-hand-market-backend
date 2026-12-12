import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { message } from 'antd'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/services/api'
import { CreatePage } from './CreatePage'
import { EditPage } from './EditPage'

vi.mock('@/services/api', () => ({
  api: {
    categories: vi.fn(),
    productDetail: vi.fn(),
    updateProduct: vi.fn(),
    createProduct: vi.fn(),
    presign: vi.fn(),
    uploadFile: vi.fn()
  }
}))

function renderImages(page: 'create' | 'edit', images: number[] = [], status = 'ON_SHELF') {
  vi.mocked(api.productDetail).mockResolvedValue({
    data: { data: { product: {
      id: 9, title: '商品', status, category_id: 1, price_cent: 100, images,
      image_urls: images.map((id) => `/uploads/product_image/${id}.jpg`)
    } } }
  } as never)
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/products/9']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/products/:productId" element={page === 'create' ? <CreatePage /> : <EditPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const select = (file: File) => fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [file] } })
  return { select, unmount: view.unmount }
}

describe('商品图片上传', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn(() => 'blob:local-preview')
      static revokeObjectURL = vi.fn()
    })
    vi.spyOn(message, 'info').mockImplementation(() => undefined as never)
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never)
    vi.spyOn(message, 'error').mockImplementation(() => undefined as never)
    vi.mocked(api.categories).mockResolvedValue({ data: { data: { items: [] } } } as never)
    vi.mocked(api.presign).mockResolvedValue({ data: { data: { file_id: 99, object_key: 'product/99' } } } as never)
    vi.mocked(api.uploadFile).mockResolvedValue({} as never)
  })

  afterEach(() => {
    vi.mocked(message.info).mockRestore()
    vi.mocked(message.success).mockRestore()
    vi.mocked(message.error).mockRestore()
    vi.unstubAllGlobals()
  })

  it('创建时拒绝错误格式，上传失败后可重新选择同一张图', async () => {
    const { select } = renderImages('create')
    select(new File(['bad'], 'image.txt', { type: 'text/plain' }))
    expect(api.presign).not.toHaveBeenCalled()

    const file = new File(['ok'], 'photo.HEIC', { type: '' })
    vi.mocked(api.uploadFile).mockRejectedValueOnce(new Error('上传失败'))
    select(file)
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('上传失败'))
    expect(URL.createObjectURL).not.toHaveBeenCalled()

    select(file)
    expect(await screen.findByText('file_id: 99')).toBeInTheDocument()
    expect(api.presign).toHaveBeenCalledTimes(2)
    expect(api.presign).toHaveBeenLastCalledWith({
      biz_type: 'PRODUCT_IMAGE', file_name: 'photo.HEIC', file_size: file.size, mime_type: 'image/heic'
    })
    const form = vi.mocked(api.uploadFile).mock.calls[1][0]
    expect(form.get('file_id')).toBe('99')
    expect(form.get('object_key')).toBe('product/99')
    expect(form.get('file')).toBe(file)
    fireEvent.click(screen.getByRole('button', { name: /删\s*除/ }))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-preview')
  })

  it('编辑时旧图计入五张上限，移除旧图后允许补图，卸载时仅释放本地预览', async () => {
    const { select, unmount } = renderImages('edit', [1, 2, 3, 4, 5])
    await screen.findByText('file_id: 5')
    const file = new File(['new'], 'new.jpg', { type: 'image/jpeg' })
    select(file)
    expect(message.error).toHaveBeenCalledWith('最多上传5张图片')
    expect(api.presign).not.toHaveBeenCalled()

    fireEvent.click(screen.getAllByRole('button', { name: /删\s*除/ })[0])
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    select(file)
    expect(await screen.findByText('file_id: 99')).toBeInTheDocument()
    expect(screen.getAllByText(/file_id:/)).toHaveLength(5)
    unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-preview')
  })

  it.each(['create', 'edit'] as const)('%s 上传期间拦住重复上传、提交、返回、取消和删除', async (page) => {
    const { select, unmount } = renderImages(page, [1])
    const file = new File(['new'], 'new.jpg')
    if (page === 'create') {
      vi.mocked(api.presign).mockResolvedValueOnce({ data: { data: { file_id: 1, object_key: 'product/1' } } } as never)
      select(file)
    }
    await screen.findByText('file_id: 1')
    vi.mocked(api.presign).mockClear()
    vi.mocked(api.uploadFile).mockClear()
    let complete!: () => void
    vi.mocked(api.uploadFile).mockImplementationOnce(() => new Promise((resolve) => {
      complete = () => resolve({} as never)
    }))
    act(() => { select(file); select(file) })
    await waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(1))
    expect(api.presign).toHaveBeenCalledTimes(1)
    const submit = screen.getByRole('button', { name: page === 'create' ? /创\s*建/ : /保\s*存/ })
    expect(submit).toBeDisabled()
    fireEvent.click(submit)
    const remove = screen.getByRole('button', { name: /删\s*除/ })
    expect(remove).toBeDisabled()
    fireEvent.click(remove)
    const cancel = screen.getAllByRole('button', { name: /取\s*消/ })
    expect(cancel).toHaveLength(2)
    for (const button of cancel) {
      expect(button).toBeDisabled()
      fireEvent.click(button)
    }
    fireEvent.click(screen.getByRole('button', { name: 'back' }))
    expect(screen.getByText('file_id: 1')).toBeInTheDocument()
    expect(api.createProduct).not.toHaveBeenCalled()
    expect(api.updateProduct).not.toHaveBeenCalled()
    await act(async () => complete())
    expect(await screen.findByText('file_id: 99')).toBeInTheDocument()
    expect(remove).toBeEnabled()
    unmount()
  })

  it('不可编辑状态禁止添加或删除旧图', async () => {
    const { select } = renderImages('edit', [1], 'SOLD')
    await screen.findByText('file_id: 1')
    expect(screen.getByRole('button', { name: '选择并上传图片' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /删\s*除/ })).toBeNull()
    select(new File(['new'], 'new.jpg'))
    expect(api.presign).not.toHaveBeenCalled()
  })
})
