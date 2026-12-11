// 缩放尺寸:上传的预览图 / 缩略图、转码视频用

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
