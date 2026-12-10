import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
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

/** 网格小图的宽(和上传、后端一致:只限宽 400,不放大) */
const THUMB_W = 400

/**
 * 小图裁出来的那一块够不够清楚:方块在屏幕上的物理像素(最多按 2 倍屏算)不超过裁出来那块在小图里的像素就够了,不用再挂预览图。
 * 预览图 1600 宽,解码后一张十几 MB;人物封面、Review Photos 的格子一屏能有十几二十个,能省就省(添加到主屏的 Web App 内存上限低,超了整页被杀)
 */
function thumbEnough(c: FaceCrop, boxW: number) {
  if (!boxW) return false
  const need = boxW * Math.min(2, window.devicePixelRatio || 1)
  const { width: W, height: H, box } = c
  if (!W || !H) return Math.min(THUMB_W, W || THUMB_W) >= need
  const side = Math.min(W, H, Math.max(box[2] * W, box[3] * H) * SCALE)
  return side * Math.min(1, THUMB_W / W) >= need
}

/**
 * 只有露在可视区里的封面才挂预览图(格子在会滚动的面板里时,面板的裁切也算,所以实际就是面板里看得见的那些;
 * 直接在页面上时提前一屏半),离开了就卸掉,下面一直垫着小图。一长串脸(Review Photos 一个人可能有两三百张)、
 * 叠在下面的页里的封面都靠它:不然每格一张 1600 宽的预览图同时解码,添加到主屏的 Web App(内存上限比 Safari 低)会被系统杀掉。
 * 一个观察器给所有格子共用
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

const sizers = new Map<Element, (w: number) => void>()
let ro: ResizeObserver | null = null
function watchSize(el: Element, cb: (w: number) => void) {
  ro ??= new ResizeObserver((es) => es.forEach((e) => sizers.get(e.target)?.(e.contentRect.width)))
  sizers.set(el, cb)
  ro.observe(el)
  return () => {
    sizers.delete(el)
    ro?.unobserve(el)
  }
}

/** 盖满最近的定位祖先(方块):底下是小图,预览图到了盖在上面(没到时藏着,不会出现半张图)。paint = 底下再垫一张立刻有画面的(见 PaintedThumb)。
 *  方块小到小图就够清楚时不挂预览图(见 thumbEnough);离开屏幕的卸掉预览图(见 watchNear)。
 *  lazy = 长列表里用:小图也懒加载,预览图等确认靠近屏幕了才挂(不是长列表的一挂上就先挂着,不用等观察器回调) */
export default function FaceCover({ crop, paint = false, lazy = false }: { crop: FaceCrop; paint?: boolean; lazy?: boolean }) {
  const [got, setGot] = useState<string | null>(null)
  const [near, setNear] = useState(!lazy)
  // 按方块的布局宽度(不含 transform)定要不要预览图;大小变了(封面放大的动画、换栏)再算。量好之前不挂(在画出来之前就量好,不耽误)
  const [enough, setEnough] = useState<boolean | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setEnough(thumbEnough(crop, el.offsetWidth))
    return watchSize(el, (w) => setEnough(thumbEnough(crop, w)))
  }, [crop])
  useEffect(() => {
    if (!ref.current) return
    return watchNear(ref.current, (n) => {
      setNear(n)
      if (!n) setGot(null)
    })
  }, [])
  const st = cropStyle(crop)
  const cls = st ? 'pointer-events-none' : FULL
  return (
    <span ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden">
      {paint && <PaintedThumb src={crop.thumb} className={cls} style={st ?? undefined} />}
      <img src={crop.thumb} alt="" draggable={false} decoding={lazy ? 'async' : 'sync'} loading={lazy ? 'lazy' : undefined} className={cls} style={st ?? undefined} />
      {near && enough === false && (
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
