import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { FaceCrop } from '../../api/types'
import PaintedThumb from './PaintedThumb'

// 人物封面 / 头像(6.9):直接用网格的小图和查看器的预览图(同一个地址,浏览器有缓存),按人脸框用 CSS 裁,不另外下载、不画 canvas。
// 裁的范围是人脸框较长那边的 2.4 倍(带上头发和一点肩膀),人脸在正中;靠边时整体往里挪,不出画面。
// 位置都用百分比,所以放在任意大小的方块里都行(封面放大缩回的动画里也一样)
const SCALE = 2.4

/** 图片在方块里的位置(百分比);照片尺寸不知道时 null(整张 object-cover) */
function cropStyle(c: FaceCrop): CSSProperties | null {
  const { width: W, height: H, box } = c
  if (!W || !H) return null
  const [x, y, w, h] = box
  const side = Math.min(W, H, Math.max(w * W, h * H) * SCALE)
  const sx = Math.max(0, Math.min(W - side, (x + w / 2) * W - side / 2))
  const sy = Math.max(0, Math.min(H - side, (y + h / 2) * H - side / 2))
  const pct = (v: number) => `${(v / side) * 100}%`
  return { position: 'absolute', width: pct(W), height: pct(H), left: pct(-sx), top: pct(-sy), maxWidth: 'none' }
}

const FULL = 'pointer-events-none absolute inset-0 h-full w-full object-cover'

/**
 * 一长串脸(Review Photos 一个人可能有两三百张)用:只有露在可视区里的格子才挂预览图(格子在会滚动的面板里时,面板的裁切也算,
 * 所以实际就是面板里看得见的那些;直接在页面上时提前一屏半),离开了就卸掉,下面一直垫着小图。
 * 不然每格一张 1600 宽的预览图同时解码,添加到主屏的 Web App(内存上限比 Safari 低)会被系统杀掉。一个观察器给所有格子共用
 */
const watchers = new Map<Element, (near: boolean) => void>()
let io: IntersectionObserver | null = null
function watchNear(el: Element, cb: (near: boolean) => void) {
  io ??= new IntersectionObserver((es) => es.forEach((e) => watchers.get(e.target)?.(e.isIntersecting)), { rootMargin: '150% 0px' })
  watchers.set(el, cb)
  io.observe(el)
  return () => {
    watchers.delete(el)
    io?.unobserve(el)
  }
}

/** 盖满最近的定位祖先(方块):底下是小图,预览图到了盖在上面(没到时藏着,不会出现半张图)。paint = 底下再垫一张立刻有画面的(见 PaintedThumb)。
 *  lazy = 长列表里用:小图懒加载,预览图只在格子靠近屏幕时才挂上(见 watchNear) */
export default function FaceCover({ crop, paint = false, lazy = false }: { crop: FaceCrop; paint?: boolean; lazy?: boolean }) {
  const [got, setGot] = useState<string | null>(null)
  const [near, setNear] = useState(!lazy)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!lazy || !ref.current) return
    return watchNear(ref.current, (n) => {
      setNear(n)
      if (!n) setGot(null)
    })
  }, [lazy])
  const st = cropStyle(crop)
  const cls = st ? 'pointer-events-none' : FULL
  return (
    <span ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden">
      {paint && <PaintedThumb src={crop.thumb} className={cls} style={st ?? undefined} />}
      <img src={crop.thumb} alt="" draggable={false} decoding={lazy ? 'async' : 'sync'} loading={lazy ? 'lazy' : undefined} className={cls} style={st ?? undefined} />
      {near && (
        <img
          src={crop.preview}
          alt=""
          draggable={false}
          decoding="async"
          onLoad={() => setGot(crop.preview)}
          className={cls}
          style={{ ...st, opacity: got === crop.preview ? 1 : 0 }}
        />
      )}
    </span>
  )
}
