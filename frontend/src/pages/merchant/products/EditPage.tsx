import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  PageContainer,
  ProForm,
  ProFormDigit,
  ProFormSelect,
  ProFormText,
  ProFormTextArea,
  type ProFormInstance
} from '@ant-design/pro-components'
import { Alert, Button, message } from 'antd'
import { useNavigate, useParams } from 'react-router-dom'
import { getStatusText, PRODUCT_CONDITION_META, PRODUCT_STATUS_META, type ProductCondition, type ProductStatus } from '@/constants/status'
import { api } from '@/services/api'
import { centToYuanNumber, yuanToCent } from '@/utils/price'
import { resolveAssetURL } from '@/utils/url'
import { ProductImageCard, useProductImages } from './components/ProductImageCard'

const conditionOptions: ProductCondition[] = ['LIKE_NEW', 'GOOD', 'FAIR', 'POOR']

type ProductDetail = {
  id: number
  title: string
  description: string
  status: ProductStatus
  category_id: number
  price_cent: number
  original_price_cent?: number | null
  stock: number
  condition_level: ProductCondition
  images: number[]
  image_urls?: string[]
}

type ProductEditValues = {
  parent_id?: number
  title: string
  description: string
  price_yuan: number
  original_price_yuan?: number | null
  stock: number
  condition_level: (typeof conditionOptions)[number]
  category_id?: number
}

export function EditPage() {
  const { productId = '' } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const formRef = useRef<ProFormInstance<ProductEditValues>>()
  const imageField = useProductImages('product-edit')
  const { images: imageItems, setImages: setImageItems } = imageField
  const [parentId, setParentID] = useState<number | ''>('')

  const detail = useQuery({
    // 编辑页独立获取原始版本，离开即丢弃，避免详情缓存或后台刷新覆盖草稿。
    queryKey: ['product-edit', productId],
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () => (await api.productDetail(productId)).data.data.product as ProductDetail
  })

  const level1 = useQuery({
    queryKey: ['categories', 'level1'],
    queryFn: async () => (await api.categories(1)).data.data.items,
    staleTime: 5 * 60 * 1000,
    retry: 1
  })
  const level2All = useQuery({
    queryKey: ['categories', 'level2-all'],
    queryFn: async () => (await api.categories(2)).data.data.items,
    staleTime: 5 * 60 * 1000,
    retry: 1
  })

  useEffect(() => {
    if (!detail.data) return
    const selectedCategoryID = Number(detail.data.category_id)
    formRef.current?.setFieldsValue({
      title: detail.data.title,
      description: detail.data.description ?? '',
      price_yuan: centToYuanNumber(detail.data.price_cent),
      original_price_yuan: detail.data.original_price_cent == null ? undefined : centToYuanNumber(detail.data.original_price_cent),
      stock: Number(detail.data.stock ?? 1),
      condition_level: detail.data.condition_level,
      category_id: selectedCategoryID
    })
    const remoteImages = (detail.data.images ?? []).map((fileID, index) => ({
      fileID,
      previewURL: resolveAssetURL(detail.data.image_urls?.[index]),
      fileName: `image-${fileID}`
    }))
    setImageItems(remoteImages)
  }, [detail.data, setImageItems])

  useEffect(() => {
    if (!detail.data) return
    const selectedCategoryID = Number(detail.data.category_id)
    const matchedLevel2 = (level2All.data ?? []).find((item) => item.id === selectedCategoryID)
    const pid = matchedLevel2 ? Number(matchedLevel2.parent_id ?? 0) : ''
    setParentID(pid)
    formRef.current?.setFieldValue('parent_id', pid || undefined)
  }, [detail.data, level2All.data])

  const status = detail.data?.status
  const canEditAll = status === 'DRAFT' || status === 'OFF_SHELF'
  const canEditDescImages = canEditAll || status === 'ON_SHELF'
  const hasOriginalPrice = detail.data?.original_price_cent != null

  const updateMutation = useMutation({
    mutationFn: async (values: ProductEditValues) => {
      if (!canEditDescImages) {
        throw new Error('当前状态不可编辑')
      }
      if (imageItems.length === 0) {
        throw new Error('至少保留一张图片')
      }
      const imageIDs = imageItems.map((item) => item.fileID)
      const originalImages = detail.data?.images ?? []
      const imagesChanged = imageIDs.length !== originalImages.length ||
        imageIDs.some((id, index) => id !== originalImages[index])
      const imageUpdate = imagesChanged ? { image_file_ids: imageIDs } : {}
      if (canEditAll) {
        if (!values.category_id) {
          throw new Error('请选择二级分类')
        }
        const hasOriginalPriceInput = values.original_price_yuan != null
        if (hasOriginalPrice && !hasOriginalPriceInput) {
          throw new Error('请输入原价')
        }
        if (hasOriginalPriceInput && Number(values.original_price_yuan) < Number(values.price_yuan)) {
          throw new Error('原价不能低于价格')
        }
        const originalPriceCent = hasOriginalPriceInput ? yuanToCent(values.original_price_yuan) : undefined
        const originalPriceChanged = originalPriceCent !== undefined && originalPriceCent !== detail.data?.original_price_cent
        const stock = Number(values.stock)
        const originalStock = detail.data?.stock
        const stockChanged = stock !== (originalStock ?? 1)
        if (stockChanged && originalStock == null) {
          throw new Error('未获取到原库存，请刷新页面核对后再保存')
        }
        if (stockChanged && (!Number.isInteger(stock) || stock <= 0)) {
          throw new Error('库存数量必须大于0')
        }
        return api.updateProduct(productId, {
          title: values.title,
          description: values.description,
          category_id: values.category_id,
          price_cent: yuanToCent(values.price_yuan),
          ...(originalPriceChanged ? { original_price_cent: originalPriceCent } : {}),
          ...(stockChanged ? { stock, expected_stock: originalStock } : {}),
          condition_level: values.condition_level,
          ...imageUpdate
        })
      }
      return api.updateProduct(productId, {
        description: values.description,
        ...imageUpdate
      })
    },
    onSuccess: async () => {
      message.success('保存成功')
      await queryClient.invalidateQueries({ queryKey: ['product-detail', productId] })
      await queryClient.invalidateQueries({ queryKey: ['merchant-products'] })
      navigate(`/merchant/products/${productId}`)
    }
  })

  const onFinish = async (values: ProductEditValues) => {
    return imageField.runExclusive(() => updateMutation.mutateAsync(values))
  }

  const level2Options = useMemo(() => {
    const pid = Number(parentId)
    if (!pid) return []
    return (level2All.data ?? []).filter((item) => Number(item.parent_id ?? 0) === pid)
  }, [parentId, level2All.data])

  if (detail.isLoading) return <p>加载中...</p>
  if (detail.error) return <p className="error">{(detail.error as Error).message}</p>
  const backToDetail = () => {
    if (imageField.isBusy()) {
      message.info('当前有操作正在进行，请稍候')
      return
    }
    navigate(`/merchant/products/${productId}`)
  }

  return (
    <PageContainer
      title="编辑商品"
      subTitle={`当前状态: ${getStatusText(PRODUCT_STATUS_META, status)}`}
      onBack={backToDetail}
      extra={[
        <Button key="cancel-top" disabled={imageField.busy} onClick={backToDetail}>
          取消
        </Button>
      ]}
    >
      {!canEditDescImages ? <Alert type="warning" showIcon message="该状态下不可编辑商品" style={{ marginBottom: 16 }} /> : null}

      <ProductImageCard field={imageField} editable={canEditDescImages} />

      <ProForm<ProductEditValues>
        formRef={formRef}
        layout="vertical"
        onFinish={onFinish}
        submitter={{
          searchConfig: {
            submitText: '保存'
          },
          resetButtonProps: { disabled: imageField.busy },
          submitButtonProps: {
            loading: updateMutation.isPending,
            disabled: imageField.busy || !canEditDescImages || imageItems.length === 0
          },
          render: (_, dom) => [
            <Button key="cancel-bottom" disabled={imageField.busy} onClick={backToDetail}>
              取消
            </Button>,
            ...dom
          ]
        }}
      >
        <ProFormText name="title" label="标题" disabled={!canEditAll} rules={[{ required: true, message: '请输入标题' }]} />
        <ProFormTextArea name="description" label="描述" disabled={!canEditDescImages} rules={[{ required: true, message: '请输入描述' }]} />
        <ProFormDigit
          name="price_yuan"
          label="价格(元)"
          min={0.01}
          disabled={!canEditAll}
          fieldProps={{ precision: 2, step: 0.01 }}
          rules={[{ required: true, message: '请输入价格' }]}
        />
        <ProFormDigit
          name="original_price_yuan"
          label="原价(元)"
          min={0.01}
          disabled={!canEditAll}
          fieldProps={{ precision: 2, step: 0.01 }}
          rules={hasOriginalPrice ? [{ required: true, message: '请输入原价' }] : []}
        />
        <ProFormDigit
          name="stock"
          label="库存数量"
          min={detail.data?.stock === 0 ? 0 : 1}
          disabled={!canEditAll}
          fieldProps={{ precision: 0, step: 1 }}
          rules={[{ required: true, message: '请输入库存数量' }]}
        />
        <ProFormSelect
          name="condition_level"
          label="成色"
          disabled={!canEditAll}
          options={conditionOptions.map((item) => ({ label: PRODUCT_CONDITION_META[item].text, value: item }))}
          rules={[{ required: true, message: '请选择成色' }]}
        />
        <ProFormSelect
          name="parent_id"
          label="一级分类"
          disabled={!canEditAll}
          options={(level1.data ?? []).map((item) => ({ value: item.id, label: item.name }))}
          fieldProps={{
            value: parentId || undefined,
            loading: level1.isLoading,
            onChange: (value) => {
              const nextParentID = value ? Number(value) : ''
              setParentID(nextParentID)
              const currentCategoryID = Number(formRef.current?.getFieldValue('category_id') ?? 0)
              const stillValid = (level2All.data ?? []).some(
                (item) =>
                  Number(item.parent_id ?? 0) === Number(nextParentID) && item.id === currentCategoryID
              )
              if (!stillValid) {
                formRef.current?.setFieldValue('category_id', undefined)
              }
            }
          }}
          rules={canEditAll ? [{ required: true, message: '请选择一级分类' }] : []}
        />
        <ProFormSelect
          name="category_id"
          label="二级分类"
          disabled={!canEditAll}
          options={level2Options.map((item) => ({ value: item.id, label: item.name }))}
          fieldProps={{ loading: level2All.isLoading }}
          rules={canEditAll ? [{ required: true, message: '请选择二级分类' }] : []}
        />
      </ProForm>
    </PageContainer>
  )
}
