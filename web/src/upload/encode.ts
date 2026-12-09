// 画布缩放和 WebP 编码的小工具:缩略图、预览图都用它

import { UPLOAD } from './config'

/** 长边不超过 max,不放大 */
export function fitEdge(w: number, h: number, max: number): [number, number] {
  const k = Math.min(1, max / Math.max(w, h))
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]
}

/** 宽度不超过 max,不放大 */
export function fitWidth(w: number, h: number, max: number): [number, number] {
  const k = Math.min(1, max / w)
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]
}

/** 缩放画到新画布上;先铺白底(透明 PNG 不会变黑) */
export function drawScaled(src: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, w, h)
  return canvas
}

let canvasWebp: boolean | undefined

/**
 * 编码成 WebP。浏览器画布能输出 WebP 就用它(Chrome、Firefox);
 * Safari 的画布不支持(会悄悄给 PNG),这时改用 @jsquash/webp(WebAssembly 版 libwebp,按需下载),保证永远是 WebP
 */
export async function encodeWebp(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  if (canvasWebp !== false) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality))
    canvasWebp = blob?.type === 'image/webp'
    if (blob && canvasWebp) return blob
  }
  const { default: encode } = await import('@jsquash/webp/encode')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available')
  const data = await encode(ctx.getImageData(0, 0, canvas.width, canvas.height), { quality: Math.round(quality * 100) })
  return new Blob([data], { type: 'image/webp' })
}

/** 从一张完整尺寸的画面生成预览图和缩略图(缩略图从预览画布再缩,画质更好) */
export async function makeCovers(src: CanvasImageSource, width: number, height: number): Promise<{ thumb: Blob; preview: Blob }> {
  const [pw, ph] = fitWidth(width, height, UPLOAD.PREVIEW_WIDTH)
  const previewCanvas = drawScaled(src, pw, ph)
  const [tw, th] = fitWidth(pw, ph, UPLOAD.THUMB_WIDTH)
  const thumbCanvas = drawScaled(previewCanvas, tw, th)
  const preview = await encodeWebp(previewCanvas, UPLOAD.PREVIEW_QUALITY)
  const thumb = await encodeWebp(thumbCanvas, UPLOAD.THUMB_QUALITY)
  if (preview.size > UPLOAD.COVER_MAX_BYTES || thumb.size > UPLOAD.COVER_MAX_BYTES) throw new Error('Preview image is too large')
  return { thumb, preview }
}
