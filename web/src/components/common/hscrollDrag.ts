/**
 * 横着滚的一排(标了 data-hscroll:搜索页的最近搜索、相册集页的相册):电脑上用鼠标按住拖动也能横着滚(手机手指、触控板本来就能滚)。
 * 拖动超过几个像素才算拖,松手后吞掉那次 click(不会误点开);松手时带一点惯性。
 * 已经在最左边还往右拖:交给右滑返回(useSwipeBack),这里不管。
 * 带滚动吸附的一排(Media Types / Utilities 的长条,scroll-snap mandatory):拖的时候先关掉吸附,不然每改一次 scrollLeft
 * 浏览器就立刻吸到最近的一列,看起来一格一格地跳、没有中间过程;松手后自己算惯性停在哪一列,平滑滚过去,停稳再把吸附打开
 */
export function installHScrollDrag() {
  let g: { el: HTMLElement; id: number; x: number; left: number; dragging: boolean; lx: number; lt: number; v: number; snap: boolean } | null = null
  let suppressClick = false
  let raf = 0

  const down = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-hscroll]')
    if (!el || el.scrollWidth <= el.clientWidth + 1) return
    cancelAnimationFrame(raf)
    g = { el, id: e.pointerId, x: e.clientX, left: el.scrollLeft, dragging: false, lx: e.clientX, lt: e.timeStamp, v: 0, snap: getComputedStyle(el).scrollSnapType !== 'none' }
  }
  const move = (e: PointerEvent) => {
    if (!g || e.pointerId !== g.id) return
    const dx = e.clientX - g.x
    if (!g.dragging) {
      if (Math.abs(dx) < 6) return
      if (dx > 0 && g.left <= 0) {
        g = null // 在最左边往右拖:是右滑返回
        return
      }
      g.dragging = true
      if (g.snap) g.el.style.scrollSnapType = 'none'
    }
    const dt = Math.max(1, e.timeStamp - g.lt)
    g.v = 0.7 * g.v + 0.3 * ((e.clientX - g.lx) / dt)
    g.lx = e.clientX
    g.lt = e.timeStamp
    g.el.scrollLeft = g.left - dx
  }
  const up = (e: PointerEvent) => {
    if (!g || e.pointerId !== g.id) return
    const { el, dragging, snap } = g
    let v = -g.v * 16 // px / 帧
    g = null
    if (!dragging) return
    suppressClick = true
    window.setTimeout(() => (suppressClick = false), 60)
    if (snap) return settle(el, el.scrollLeft + v / 0.06) // 和下面的惯性滑行走得一样远(v / (1 - 0.94))
    const glide = () => {
      if (Math.abs(v) < 0.5) return
      el.scrollLeft += v
      v *= 0.94
      raf = requestAnimationFrame(glide)
    }
    raf = requestAnimationFrame(glide)
  }
  /** 吸附的一排:停到离 target 最近的一列(列的左边减去 scroll-padding-left),平滑滚过去,停稳后恢复吸附 */
  const settle = (el: HTMLElement, target: number) => {
    const pad = parseFloat(getComputedStyle(el).scrollPaddingLeft) || 0
    const max = el.scrollWidth - el.clientWidth
    const base = el.getBoundingClientRect().left - el.scrollLeft
    const stops = new Set<number>([0, max])
    for (const c of Array.from(el.children) as HTMLElement[]) stops.add(Math.min(max, Math.max(0, c.getBoundingClientRect().left - base - pad)))
    let best = 0
    let d = Infinity
    for (const x of stops) if (Math.abs(x - target) < d) [best, d] = [x, Math.abs(x - target)]
    const restore = () => {
      window.clearTimeout(timer)
      el.removeEventListener('scrollend', restore)
      if (g?.el !== el || !g.dragging) el.style.scrollSnapType = '' // 又被按住拖起来了:等那次松手再开
    }
    const timer = window.setTimeout(restore, 700) // 不支持 scrollend 的浏览器
    el.addEventListener('scrollend', restore)
    if (Math.abs(el.scrollLeft - best) < 1) return restore()
    el.scrollTo({ left: best, behavior: 'smooth' })
  }
  const click = (e: MouseEvent) => {
    if (suppressClick) {
      e.stopPropagation()
      e.preventDefault()
    }
  }
  document.addEventListener('pointerdown', down, true)
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', up, true)
  document.addEventListener('click', click, true)
}
