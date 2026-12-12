import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ProCard } from '@ant-design/pro-components'
import { Button, Image, Space, Typography, message } from 'antd'
import { api } from '@/services/api'
import { normalizeImageMIME, validateImageFileForUpload } from '@/utils/imageMime'

const MAX_PRODUCT_IMAGES = 5

type ProductImage = {
  fileID: number
  fileName: string
  previewURL?: string
  file?: File
}

async function uploadProductImage(file: File, prefix: string): Promise<number> {
  const { data: { data: presign } } = await api.presign({
    biz_type: 'PRODUCT_IMAGE',
    file_name: file.name || `${prefix}-${Date.now()}.jpg`,
    file_size: file.size,
    mime_type: normalizeImageMIME(file)
  })
  const formData = new FormData()
  formData.append('file_id', String(presign.file_id))
  formData.append('object_key', String(presign.object_key))
  formData.append('file', file)
  await api.uploadFile(formData)
  return presign.file_id
}

export function useProductImages(prefix: 'product' | 'product-edit') {
  const [images, setImages] = useState<ProductImage[]>([])
  // 同一轮事件里 React 状态还没刷新，先同步拦住第二次上传或提交。
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const isBusy = () => busyRef.current
  const runExclusive = async (action: () => Promise<unknown>) => {
    if (isBusy()) return false
    busyRef.current = true
    setBusy(true)
    try {
      await action()
      return true
    } catch (error) {
      message.error(error instanceof Error ? error.message : '操作失败，请重试')
      return false
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const uploadMutation = useMutation({
    mutationFn: (file: File) => uploadProductImage(file, prefix),
    onSuccess: (fileID, file) => {
      const image = { fileID, file, fileName: file.name || `image-${fileID}` }
      setImages((prev) => prev.length >= MAX_PRODUCT_IMAGES ? prev : [...prev, image])
      message.success(`已添加图片：${file.name || `file_id=${fileID}`}`)
    }
  })

  return { images, setImages, uploadMutation, busy, isBusy, runExclusive }
}

function ImagePreview({ image }: { image: ProductImage }) {
  const [localURL, setLocalURL] = useState('')
  const { file, previewURL, fileName } = image
  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setLocalURL(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const src = file ? localURL : previewURL
  if (src) {
    return <Image width={120} height={120} src={src} alt={fileName} style={{ objectFit: 'cover', borderRadius: 8 }} />
  }
  return (
    <div style={{
      width: 120, height: 120, borderRadius: 8, border: '1px solid #eee', background: '#fafafa',
      color: '#999', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12
    }}>
      无预览
    </div>
  )
}

type ProductImageCardProps = {
  field: ReturnType<typeof useProductImages>
  editable?: boolean
}

export function ProductImageCard({ field, editable = true }: ProductImageCardProps) {
  const { images, setImages, uploadMutation, busy, isBusy, runExclusive } = field
  const fileInputRef = useRef<HTMLInputElement>(null)

  const onSelectImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!editable) {
      message.error('当前状态不可编辑图片')
      return
    }
    if (isBusy()) {
      message.info('当前有操作正在进行，请稍候')
      return
    }
    if (images.length >= MAX_PRODUCT_IMAGES) {
      message.error(`最多上传${MAX_PRODUCT_IMAGES}张图片`)
      return
    }
    const invalidReason = validateImageFileForUpload(file)
    if (invalidReason) {
      message.error(invalidReason)
      return
    }
    void runExclusive(() => uploadMutation.mutateAsync(file))
  }

  const removeImage = (fileID: number) => {
    if (!editable || isBusy()) return
    setImages((prev) => prev.filter((item) => item.fileID !== fileID))
  }

  return (
    <ProCard title="图片" style={{ marginBottom: 16 }}>
      <Space wrap>
        {images.length > 0 ? (
          images.map((item) => (
            <div key={item.fileID} style={{ width: 120 }}>
              <ImagePreview image={item} />
              <div style={{ marginTop: 6, fontSize: 12, color: '#666', wordBreak: 'break-all' }}>file_id: {item.fileID}</div>
              {editable ? (
                <Button type="link" danger size="small" style={{ padding: 0 }} disabled={busy} onClick={() => removeImage(item.fileID)}>
                  删除
                </Button>
              ) : null}
            </div>
          ))
        ) : (
          <span>暂无图片</span>
        )}
      </Space>
      <div style={{ marginTop: 12 }}>
        <input
          ref={fileInputRef}
          type="file"
          disabled={!editable || busy}
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/*"
          style={{ display: 'none' }}
          onChange={onSelectImage}
        />
        <Button
          type="dashed"
          onClick={() => fileInputRef.current?.click()}
          loading={uploadMutation.isPending}
          disabled={!editable || busy}
        >
          选择并上传图片
        </Button>
        <div style={{ marginTop: 8 }}>
          <Typography.Text type="secondary">支持 JPG、PNG、WebP、HEIC、HEIF，原图最大 40MB，服务端自动压缩。</Typography.Text>
        </div>
      </div>
    </ProCard>
  )
}
