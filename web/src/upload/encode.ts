// 生成预览图和缩略图:缩放和 WebP 编码在后台线程里做(见 encodeWorker.ts),这里只把画面交过去

import { UPLOAD } from './config'
import type { EncodeIn, EncodeOut } from './encodeWorker'

let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, { resolve: (v: { thumb: Blob; preview: Blob }) => void; reject: (e: Error) => void }>()

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./encodeWorker.ts', import.meta.url), { type: 'module', name: 'encode' })
  worker.onmessage = (e: MessageEvent<EncodeOut>) => {
    const w = waiting.get(e.data.id)
    waiting.delete(e.data.id)
    if (!w) return
    if ('error' in e.data) w.reject(new Error(e.data.error))
    else w.resolve(e.data)
  }
  // 线程本身出错(加载失败等):正在等的都失败,下次重新建
  worker.onerror = (e) => {
    e.preventDefault()
    worker?.terminate()
    worker = null
    for (const w of waiting.values()) w.reject(new Error(e.message || 'Could not make a preview'))
    waiting.clear()
  }
  return worker
}

/** 从一张完整尺寸的画面(已解码的 <img>、截下来的视频帧)生成预览图和缩略图 */
export async function makeCovers(src: ImageBitmapSource): Promise<{ thumb: Blob; preview: Blob }> {
  const bitmap = await createImageBitmap(src)
  const id = ++seq
  const { thumb, preview } = await new Promise<{ thumb: Blob; preview: Blob }>((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    getWorker().postMessage({ id, bitmap } satisfies EncodeIn, [bitmap])
  })
  if (preview.size > UPLOAD.COVER_MAX_BYTES || thumb.size > UPLOAD.COVER_MAX_BYTES) throw new Error('Preview image is too large')
  return { thumb, preview }
}
