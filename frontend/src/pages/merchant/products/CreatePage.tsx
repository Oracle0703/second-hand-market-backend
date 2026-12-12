import { useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  PageContainer,
  ProForm,
  ProFormDigit,
  ProFormSelect,
  ProFormText,
  ProFormTextArea,
  type ProFormInstance
} from '@ant-design/pro-components'
import { Button, message } from 'antd'
import { useNavigate } from 'react-router-dom'
import { PRODUCT_CONDITION_META, type ProductCondition } from '@/constants/status'
import { api } from '@/services/api'
import { yuanToCent } from '@/utils/price'
import { ProductImageCard, useProductImages } from './components/ProductImageCard'

const conditionOptions: ProductCondition[] = ['LIKE_NEW', 'GOOD', 'FAIR', 'POOR']

type ProductCreateValues = {
  parent_id?: number
  category_id?: number
  title: string
  description: string
  price_yuan: number
  original_price_yuan: number
  stock: number
  condition_level: ProductCondition
}

export function CreatePage() {
  const navigate = useNavigate()
  const formRef = useRef<ProFormInstance>()
  const imageField = useProductImages('product')
  const { images: uploadedImages } = imageField
  const [parentId, setParentID] = useState<number | ''>('')
  const [categoryID, setCategoryID] = useState<number | ''>('')

  const level1 = useQuery({
    queryKey: ['categories', 'level1'],
    queryFn: async () => (await api.categories(1)).data.data.items
  })
  const level2 = useQuery({
    queryKey: ['categories', 'level2', parentId],
    enabled: !!parentId,
    queryFn: async () => (await api.categories(2, Number(parentId))).data.data.items
  })

  const selectedLevel2 = useMemo(() => level2.data ?? [], [level2.data])

  const createMutation = useMutation({
    mutationFn: async (payload: ProductCreateValues) =>
      api.createProduct({
        title: payload.title,
        description: payload.description,
        category_id: Number(categoryID),
        price_cent: yuanToCent(payload.price_yuan),
        original_price_cent: yuanToCent(payload.original_price_yuan),
        condition_level: payload.condition_level,
        stock: Math.max(1, Math.floor(Number(payload.stock))),
        image_file_ids: uploadedImages.map((item) => item.fileID)
      }),
    onSuccess: (res) => {
      message.success('商品创建成功，当前为草稿状态，请点击上架后在售')
      navigate(`/merchant/products/${res.data.data.product_id}`)
    }
  })

  const onFinish = async (values: ProductCreateValues) => {
    if (imageField.isBusy()) return false
    if (!categoryID) {
      message.error('请选择二级分类')
      return false
    }
    if (uploadedImages.length === 0) {
      message.error('请先添加至少一张图片')
      return false
    }
    if (Number(values.original_price_yuan) < Number(values.price_yuan)) {
      message.error('原价不能低于价格')
      return false
    }
    if (Number(values.stock) <= 0) {
      message.error('库存数量必须大于0')
      return false
    }
    return imageField.runExclusive(() => createMutation.mutateAsync(values))
  }

  const backToList = () => {
    if (imageField.isBusy()) {
      message.info('当前有操作正在进行，请稍候')
      return
    }
    navigate('/merchant/products')
  }

  return (
    <PageContainer
      title="新建商品"
      onBack={backToList}
      extra={[
        <Button key="cancel" disabled={imageField.busy} onClick={backToList}>
          取消
        </Button>
      ]}
    >
      <ProductImageCard field={imageField} />

      <ProForm<ProductCreateValues>
        formRef={formRef}
        layout="vertical"
        initialValues={{
          title: '',
          description: '',
          price_yuan: 1,
          original_price_yuan: 1,
          stock: 1,
          condition_level: 'GOOD'
        }}
        onFinish={onFinish}
        submitter={{
          searchConfig: {
            submitText: '创建'
          },
          resetButtonProps: { disabled: imageField.busy },
          submitButtonProps: {
            loading: createMutation.isPending,
            disabled: imageField.busy || !categoryID || uploadedImages.length === 0
          },
          render: (_, dom) => [
            <Button key="form-cancel" disabled={imageField.busy} onClick={backToList}>
              取消
            </Button>,
            ...dom
          ]
        }}
      >
        <ProFormText name="title" label="标题" rules={[{ required: true, message: '请输入标题' }]} />
        <ProFormTextArea name="description" label="描述" rules={[{ required: true, message: '请输入描述' }]} />
        <ProFormDigit
          name="price_yuan"
          label="价格(元)"
          min={0.01}
          rules={[{ required: true, message: '请输入价格' }]}
          fieldProps={{ precision: 2, step: 0.01 }}
        />
        <ProFormDigit
          name="original_price_yuan"
          label="原价(元)"
          min={0.01}
          rules={[{ required: true, message: '请输入原价' }]}
          fieldProps={{ precision: 2, step: 0.01 }}
        />
        <ProFormDigit
          name="stock"
          label="库存数量"
          min={1}
          rules={[{ required: true, message: '请输入库存数量' }]}
          fieldProps={{ precision: 0, step: 1 }}
        />
        <ProFormSelect
          name="condition_level"
          label="成色"
          options={conditionOptions.map((item) => ({ label: PRODUCT_CONDITION_META[item].text, value: item }))}
          rules={[{ required: true, message: '请选择成色' }]}
        />
        <ProFormSelect
          name="parent_id"
          label="一级分类"
          options={(level1.data ?? []).map((item) => ({ value: item.id, label: item.name }))}
          fieldProps={{
            value: parentId || undefined,
            loading: level1.isLoading,
            onChange: (value) => {
              const nextParentID = value ? Number(value) : ''
              setParentID(nextParentID)
              setCategoryID('')
              formRef.current?.setFieldValue('category_id', undefined)
            }
          }}
          rules={[{ required: true, message: '请选择一级分类' }]}
        />
        <ProFormSelect
          name="category_id"
          label="二级分类"
          options={selectedLevel2.map((item) => ({ value: item.id, label: item.name }))}
          fieldProps={{
            value: categoryID || undefined,
            loading: level2.isLoading,
            onChange: (value) => setCategoryID(value ? Number(value) : '')
          }}
          rules={[{ required: true, message: '请选择二级分类' }]}
        />
      </ProForm>
    </PageContainer>
  )
}
