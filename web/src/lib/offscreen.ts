// 后台线程(Worker)里画图用的画布:上传生成预览图 / 缩略图(upload/encodeWorker)、照片分析(analysis/worker)共用

/** 一块 OffscreenCanvas,缩放用最好的画质。read = 之后要多次 getImageData(分析要读像素) */
export function offscreen(w: number, h: number, { read = false }: { read?: boolean } = {}) {
  const c = new OffscreenCanvas(w, h)
  const ctx = c.getContext('2d', read ? { willReadFrequently: true } : undefined)
  if (!ctx) throw new Error('Canvas is not available')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return { c, ctx }
}
