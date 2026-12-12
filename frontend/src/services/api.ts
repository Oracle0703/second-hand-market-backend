import { normalizeCategory, type CategoryWire } from '../types/category'
import { assertSecureCredentialTransport, http, type APIResponse } from './http'
import type { LoginResponse, LoginType } from '../types/auth'

export type MerchantProfileResponse = {
  merchant_info?: {
    id: number
    name: string
    contact: string
    phone: string
  }
  review_status: string
  reject_reason?: string | null
}

export type AdjustProductStockPayload = {
  adjustment_type: 'INCREASE' | 'DECREASE' | 'MARK_SOLD'
  quantity?: number
  all_remaining?: boolean
  reason: string
}

export type AdjustProductStockResponse = {
  product_id: number
  movement_id: number
  adjustment_type: AdjustProductStockPayload['adjustment_type']
  quantity: number
  stock_before: number
  stock_after: number
  status_before: string
  status_after: string
  adjusted_at: string
  idempotent?: boolean
}

export const api = {
  login(payload: { login_type: LoginType; username: string; password: string }) {
    assertSecureCredentialTransport()
    return http.post<APIResponse<LoginResponse>>('/auth/login', payload)
  },
  logout() {
    return http.post<APIResponse<{ success: boolean }>>('/auth/logout')
  },
  merchantProfile() {
    return http.get<APIResponse<MerchantProfileResponse>>('/merchant/profile')
  },
  async categories(level?: 1 | 2, parentId?: number, status?: string) {
    const params: Record<string, string | number> = {}
    if (level) params.level = level
    if (parentId) params.parent_id = parentId
    if (status) params.status = status
    const response = await http.get<APIResponse<{ items: CategoryWire[] }>>('/merchant/categories', { params })
    return { ...response, data: { ...response.data, data: { items: response.data.data.items.map(normalizeCategory) } } }
  },
  createCategory(payload: { level: 1 | 2; parent_id?: number; name: string; sort?: number }) {
    return http.post('/merchant/categories', payload)
  },
  updateCategory(categoryId: string | number, payload: Partial<{ name: string; sort: number; status: string }>) {
    return http.put(`/merchant/categories/${categoryId}`, payload)
  },
  deleteCategory(categoryId: string | number) {
    return http.delete(`/merchant/categories/${categoryId}`)
  },
  presign(payload: { biz_type: string; file_name: string; file_size: number; mime_type: string }) {
    return http.post('/files/presign', payload)
  },
  uploadFile(formData: FormData) {
    return http.post('/files/upload', formData)
  },
  confirmUpload(payload: { file_id: number; object_key: string }) {
    return http.post('/files/confirm', payload)
  },
  products(params: Record<string, string | number> = {}) {
    return http.get('/merchant/products', { params })
  },
  productDetail(productId: string | number) {
    return http.get(`/merchant/products/${productId}`)
  },
  createProduct(payload: {
    title: string
    description: string
    category_id: number
    price_cent: number
    original_price_cent: number
    condition_level: 'LIKE_NEW' | 'GOOD' | 'FAIR' | 'POOR'
    stock: number
    image_file_ids: number[]
  }) {
    return http.post('/merchant/products', payload)
  },
  updateProduct(
    productId: string | number,
    payload: Partial<{
      title: string
      description: string
      category_id: number
      price_cent: number
      original_price_cent: number
      condition_level: 'LIKE_NEW' | 'GOOD' | 'FAIR' | 'POOR'
      stock: number
      expected_stock: number
      image_file_ids: number[]
    }>
  ) {
    return http.put(`/merchant/products/${productId}`, payload)
  },
  deleteProduct(productId: string | number) {
    return http.delete(`/merchant/products/${productId}`)
  },
  productOnShelf(productId: string | number) {
    return http.post(`/merchant/products/${productId}/on-shelf`, {})
  },
  productOffShelf(productId: string | number) {
    return http.post(`/merchant/products/${productId}/off-shelf`, {})
  },
  adjustProductStock(productId: string | number, payload: AdjustProductStockPayload, idempotencyKey: string) {
    return http.post<APIResponse<AdjustProductStockResponse>>(`/merchant/products/${productId}/stock-adjustments`, payload, { headers: { 'Idempotency-Key': idempotencyKey } })
  },
  orders(params: Record<string, string | number> = {}) {
    return http.get('/merchant/orders', { params })
  },
  createOrder(payload: { product_id: number; deal_price_cent: number; buyer_contact_masked?: string; remark?: string }) {
    return http.post('/merchant/orders', payload)
  },
  orderDetail(orderId: string | number) {
    return http.get(`/merchant/orders/${orderId}`)
  },
  orderComplete(orderId: string | number, note?: string) {
    return http.post(`/merchant/orders/${orderId}/complete`, note ? { note } : {})
  },
  orderClose(orderId: string | number, reason?: string) {
    return http.post(`/merchant/orders/${orderId}/close`, reason ? { reason } : {})
  },
  merchantIntents(params: Record<string, string | number> = {}) {
    return http.get('/merchant/intents', { params })
  },
  merchantIntentDetail(intentId: string | number) {
    return http.get(`/merchant/intents/${intentId}`)
  },
  merchantIntentContacted(intentId: string | number) {
    return http.post(`/merchant/intents/${intentId}/contacted`, {})
  },
  merchantIntentClose(intentId: string | number, payload: { reason?: string; merchant_note?: string } = {}) {
    return http.post(`/merchant/intents/${intentId}/close`, payload)
  },
  adminMerchantReviews(params: Record<string, string | number> = {}) {
    return http.get('/admin/merchants', { params })
  },
  adminMerchantReviewDetail(merchantId: string | number) {
    return http.get(`/admin/merchants/${merchantId}`)
  },
  adminCreateMerchant(payload: { merchant_name: string; contact_name: string; phone: string; username: string; password: string }) {
    return http.post('/admin/merchants', payload)
  },
  adminResetMerchantPassword(merchantId: string | number, password: string) {
    return http.put(`/admin/merchants/${merchantId}/password`, { password })
  },
  adminSetMerchantStatus(merchantId: string | number, status: string) {
    return http.put(`/admin/merchants/${merchantId}/status`, { status })
  },
  adminAccount() {
    return http.get<APIResponse<{ account: { id: number; username: string; display_name: string; role: string; status: string; last_login_at?: string | null } }>>('/admin/account')
  },
  adminChangePassword(payload: { old_password: string; new_password: string }) {
    assertSecureCredentialTransport()
    return http.put<APIResponse<{ success: boolean }>>('/admin/account/password', payload)
  },
  adminLogs(params: Record<string, string | number> = {}) {
    return http.get('/admin/logs', { params })
  },
  merchantLogs(params: Record<string, string | number> = {}) {
    return http.get('/merchant/logs', { params })
  },
  merchantAccount() {
    return http.get('/merchant/account')
  },
  merchantChangePassword(payload: { old_password: string; new_password: string }) {
    assertSecureCredentialTransport()
    return http.put('/merchant/account/password', payload)
  }
}
