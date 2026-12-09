import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const MIN_THUMB = 40
const HIT_W = 24 // 把手的触摸范围(比看到的竖条宽)
const EMPTY = { top: 0, h: 0, max: 0, client: 0, scroll: 0, offTop: 0, offLeft: 0, width: 0 }

/**
 * 全站统一的竖直滚动条:常驻在右边的一根细竖条,按住可以拖动(拖的时候变粗一点)。
 * 系统自带的滚动条已经全局隐藏,页面上所有竖直滚动的地方都用它,样子完全一样。
 * labelAt:拖动时把手左边显示的文字(瀑布流传进来:那个位置的年月);不传就不显示。
 * 放在和滚动容器同一个定位父元素里(覆盖在滚动容器上面);上下避开滚动容器的 padding(顶部标题栏、底部按钮)
 */
export default function ScrollBar({
  scroller: scrollerRef,
  active = true,
  labelAt,
  onDrag,
}: {
  scroller: React.RefObject<HTMLElement | null>
  active?: boolean
  labelAt?: (scrollTop: number) => string | null
  /** 开始 / 结束拖动(瀑布流拖动时少渲染一些、不预加载) */
  onDrag?: (dragging: boolean) => void
}) {
  const [m, setM] = useState(EMPTY)
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ dy: number } | null>(null)
  // 拖到一半被卸载(换栏、离开页面):告诉外面拖动结束了,瀑布流别一直停在"拖动中"的省电模式
  useEffect(
    () => () => {
      if (drag.current) onDrag?.(false)
    },
    [onDrag],
  )

  const measure = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    const cs = getComputedStyle(el)
    const padTop = parseFloat(cs.paddingTop) || 0
    const padBottom = parseFloat(cs.paddingBottom) || 0
    const next = {
      top: padTop + 6,
      h: Math.max(0, el.clientHeight - padTop - padBottom - 12),
      max: Math.max(0, el.scrollHeight - el.clientHeight),
      client: el.clientHeight,
      scroll: el.scrollTop,
      offTop: el.offsetTop,
      offLeft: el.offsetLeft,
      width: el.clientWidth,
    }
    setM((p) => (p.top === next.top && p.h === next.h && p.max === next.max && p.client === next.client && p.scroll === next.scroll && p.offTop === next.offTop && p.width === next.width ? p : next))
  }, [scrollerRef])

  // 换到这一栏(active 变成 true)时在画出来之前就量好;离开这一栏时把量过的清掉(见 cleanup):
  // 回来时还没量好就先不显示(max = 0),不会先用上次的旧位置画一下、再跳到正确位置。滚动条是浮在上面的,显不显示都不影响瀑布流的宽度
  // 滚动容器常写在 ScrollBar 后面(兄弟元素):它的 ref 比这里的 layout effect 晚挂上,第一次拿到的是 null,下一帧再试(最多几次)
  const [retry, setRetry] = useState(0)
  useLayoutEffect(() => {
    const el = scrollerRef.current
    if (!active) return
    if (!el) {
      if (retry >= 10) return
      const r = requestAnimationFrame(() => setRetry((n) => n + 1))
      return () => cancelAnimationFrame(r)
    }
    measure()
    let raf = 0
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(() => ((raf = 0), measure()))
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    // 容器或内容的大小变了(加载出更多、折叠展开、窗口缩放)都要重新量
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    for (const c of Array.from(el.children)) ro.observe(c)
    const mo = new MutationObserver(() => {
      for (const c of Array.from(el.children)) ro.observe(c)
      measure()
    })
    mo.observe(el, { childList: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
      mo.disconnect()
      cancelAnimationFrame(raf)
      setM(EMPTY)
    }
  }, [scrollerRef, active, measure, retry])

  if (!active || m.max < 1 || m.h < MIN_THUMB) return null

  const thumbH = Math.max(MIN_THUMB, Math.min(m.h, (m.h * m.client) / (m.max + m.client)))
  const span = Math.max(1, m.h - thumbH)
  const frac = Math.min(1, Math.max(0, m.scroll / m.max))
  const thumbY = m.top + frac * span
  const label = dragging && labelAt ? labelAt(m.scroll) : null

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    } catch {
      // 指针已经不在了(极少见):照样可以拖,只是手指移出把手后收不到移动
    }
    drag.current = { dy: e.clientY - thumbY }
    setDragging(true)
    onDrag?.(true)
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    const el = scrollerRef.current
    if (!d || !el) return
    e.stopPropagation()
    el.scrollTop = Math.min(1, Math.max(0, (e.clientY - d.dy - m.top) / span)) * m.max
  }
  const onUp = () => {
    drag.current = null
    setDragging(false)
    onDrag?.(false)
  }

  return (
    <div className="pointer-events-none absolute z-[6]" style={{ top: m.offTop, left: m.offLeft, width: m.width, height: m.client }}>
      <div
        role="scrollbar"
        aria-orientation="vertical"
        aria-valuenow={Math.round(frac * 100)}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        className="pointer-events-auto absolute right-0 flex justify-end pr-[3px]"
        style={{ top: thumbY, height: thumbH, width: HIT_W, touchAction: 'none' }}
      >
        <div className={`h-full rounded-full transition-[width,background-color] duration-150 ${dragging ? 'w-[7px] bg-black/55 dark:bg-white/60' : 'w-[4px] bg-black/30 dark:bg-white/35'}`} />
      </div>
      {label && (
        <div
          className="absolute -translate-y-1/2 rounded-full bg-black/80 px-3 py-1.5 text-[15px] font-semibold whitespace-nowrap text-white shadow-lg backdrop-blur-md dark:bg-white/90 dark:text-black"
          style={{ top: thumbY + thumbH / 2, right: HIT_W + 6 }}
        >
          {label}
        </div>
      )}
    </div>
  )
}
