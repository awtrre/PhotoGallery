// 生成预览图和缩略图(缩放 + 压成 WebP)的后台线程:大图缩放和 WebP 编码一张要几十到几百毫秒,放在主线程上批量上传时界面会卡。
// 主线程只负责解码(<img> 能按 EXIF 转正、Safari 能直接读 HEIC;视频由 WebCodecs 截帧),把画面转成 ImageBitmap 交过来

import { offscreen } from '../lib/offscreen'
import { UPLOAD } from './config'
import { fitWidth } from './fit'

export type EncodeIn = { id: number; bitmap: ImageBitmap }
export type EncodeOut = { id: number; thumb: Blob; preview: Blob } | { id: number; error: string }

/** 缩放画到新画布上;先铺白底(透明 PNG 不会变黑) */
function drawScaled(src: CanvasImageSource, w: number, h: number) {
  const { c, ctx } = offscreen(w, h)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(src, 0, 0, w, h)
  return { c, ctx }
}

let canvasWebp: boolean | undefined

/**
 * 编码成 WebP。画布能输出 WebP 就用它(Chrome、Firefox);
 * Safari 的画布不支持(会悄悄给 PNG),这时改用 @jsquash/webp(WebAssembly 版 libwebp,按需下载),保证永远是 WebP
 */
async function encodeWebp({ c, ctx }: ReturnType<typeof drawScaled>, quality: number): Promise<Blob> {
  if (canvasWebp !== false) {
    const blob = await c.convertToBlob({ type: 'image/webp', quality })
    canvasWebp = blob.type === 'image/webp'
    if (canvasWebp) return blob
  }
  const { default: encode } = await import('@jsquash/webp/encode')
  const data = await encode(ctx.getImageData(0, 0, c.width, c.height), { quality: Math.round(quality * 100) })
  return new Blob([data], { type: 'image/webp' })
}

/** 预览图和缩略图(缩略图从预览图再缩,画质更好) */
async function makeCovers(src: ImageBitmap) {
  const [pw, ph] = fitWidth(src.width, src.height, UPLOAD.PREVIEW_WIDTH)
  const preview = drawScaled(src, pw, ph)
  src.close()
  const [tw, th] = fitWidth(pw, ph, UPLOAD.THUMB_WIDTH)
  const thumb = drawScaled(preview.c, tw, th)
  return { preview: await encodeWebp(preview, UPLOAD.PREVIEW_QUALITY), thumb: await encodeWebp(thumb, UPLOAD.THUMB_QUALITY) }
}

self.onmessage = async (e: MessageEvent<EncodeIn>) => {
  const { id, bitmap } = e.data
  let out: EncodeOut
  try {
    out = { id, ...(await makeCovers(bitmap)) }
  } catch (err) {
    bitmap.close()
    out = { id, error: err instanceof Error ? err.message : String(err) }
  }
  self.postMessage(out)
}
