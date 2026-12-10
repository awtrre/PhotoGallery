import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { spendWheelBack, wheelBackCanStart, wheelBackSpent } from './wheelBack'
import { useLatest } from '../../hooks/useLatest'

const EASE = 'cubic-bezier(0.2, 0.9, 0.25, 1)'
// 左边缘的阴影:页面开着期间一直挂着(在原位时在屏幕左边外面,看不见),不做动画、也不来回加减:
// 页面在自己的图层里,阴影一变 Safari 就要把整页(连同几百张照片)重画进图层,正好卡在开始拖 / 滑出去的那一帧
const SHADOW = '-12px 0 32px rgba(0,0,0,0.18)'

/**
 * 整页从左往右滑关闭(搜索页、所有相册集页):页面跟着手指往右平移,左边缘带一点阴影,露出下面那一页;
 * 松手时滑过三分之一宽度或者甩得够快就滑出去再关闭,否则弹回原位。Mac 触控板两指往右滑也一样。
 * exit():关闭按钮用,同样往右滑出去。打开时反过来:从右边滑进来
 */
export function useSwipeBack(onClose: () => void, blocked: () => boolean = () => false, opts: { edge?: number } = {}) {
  const edge = opts.edge
  const root = useRef<HTMLDivElement>(null)
  const leaving = useRef(false)
  const onCloseRef = useLatest(onClose)
  const blockedRef = useLatest(blocked)

  const slideOut = useCallback((fromX: number, ms = 260) => {
    const el = root.current
    if (!el || leaving.current) return
    leaving.current = true
    // 滑出去的途中不再响应点按(见下面的 click):不用 pointer-events: none,它会继承,改它要把整页几百个格子的样式重算一遍
    const W = el.offsetWidth
    el.style.transform = ''
    const a = el.animate([{ transform: `translateX(${fromX}px)` }, { transform: `translateX(${W}px)` }], {
      duration: ms,
      easing: 'cubic-bezier(0.3, 0.7, 0.3, 1)',
      fill: 'both',
    })
    // 每一帧由主线程推进(暂停的动画手动设 currentTime,和相册页缩回封面一样),不交给浏览器自己播:
    // Safari 开始播一段整页的动画时,会先把页面要露出的范围多画一大圈,网格里几百张同步解码的照片在这一刻一起解码,
    // 甩一下松手时页面停在原处两三百毫秒才走。手指拖着时(也是主线程每帧改)就没有这个问题
    a.pause()
    const t0 = performance.now()
    let done = false
    const finish = () => {
      if (done) return
      done = true
      window.clearTimeout(fallback)
      onCloseRef.current()
    }
    const step = (now: number) => {
      if (done) return
      const t = Math.min(ms, Math.max(0, now - t0))
      a.currentTime = t
      if (t >= ms) requestAnimationFrame(finish) // 最后一帧画出来以后再关
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
    const fallback = window.setTimeout(() => {
      a.currentTime = ms
      finish()
    }, ms + 600) // 页面在后台时 requestAnimationFrame 不跑
  }, [onCloseRef])

  const exit = useCallback(() => slideOut(0), [slideOut])

  // 打开:从右边滑进来(和关闭正好相反)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    for (const a of el.getAnimations()) a.cancel() // 开发模式下 effect 会跑两次
    // 整页一直放在单独的图层里(开着期间不拿掉):页面一动,Safari 要先给它建图层、把整页照片重画进去,照片多时这一下两三百毫秒,
    // 正好卡在右滑 / 滑出去的开头(甩一下马上松手时最明显);滑进来的动画放完它又会把图层丢掉,下次再动还得重建
    el.style.willChange = 'transform'
    el.style.boxShadow = SHADOW
    el.animate([{ transform: `translateX(${el.offsetWidth}px)` }, { transform: 'translateX(0px)' }], {
      duration: 300,
      easing: EASE,
    })
  }, [])

  useEffect(() => {
    const el = root.current
    if (!el) return
    const follow = (dx: number) => {
      el.style.transform = `translateX(${dx}px)`
    }
    const release = (dx: number, v: number) => {
      if (dx > el.offsetWidth / 3 || v > 0.5) slideOut(dx, Math.max(140, 260 * (1 - dx / el.offsetWidth)))
      else {
        el.style.transform = ''
        el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 240, easing: EASE })
      }
    }

    let g: { id: number; x: number; y: number; mode: 'none' | 'swipe' | 'skip'; lx: number; lt: number; v: number; hs: boolean } | null = null
    // 滑出去的途中点到的不算(代替 pointer-events: none)
    const blockWhileLeaving = (e: Event) => {
      if (leaving.current) {
        e.stopPropagation()
        e.preventDefault()
      }
    }
    let suppressClick = false
    const down = (e: PointerEvent) => {
      if (g) {
        if (g.mode === 'none') g.mode = 'skip' // 第二根手指(捏合):不是返回
        return
      }
      if (leaving.current || blockedRef.current() || (e.pointerType === 'mouse' && e.button !== 0)) return
      if (edge != null && e.clientX > edge) return // 只从左边缘开始(整页是地图:页面中间拖动是挪地图)
      // 横向滚动的一排(最近搜索):已经滚在最左边时,往右滑它自己也滚不动了,这时右滑照样是返回;没在最左边就让它自己横着滚
      const hs = (e.target as HTMLElement).closest<HTMLElement>('[data-hscroll]')
      if (hs && hs.scrollLeft > 0) return
      g = { id: e.pointerId, x: e.clientX, y: e.clientY, mode: 'none', lx: e.clientX, lt: e.timeStamp, v: 0, hs: !!hs }
    }
    const move = (e: PointerEvent) => {
      if (!g || e.pointerId !== g.id || g.mode === 'skip') return
      const mx = e.clientX - g.x
      const my = e.clientY - g.y
      if (g.mode === 'none') {
        if (mx > 12 && mx > Math.abs(my) * 1.6) g.mode = 'swipe'
        else if (Math.abs(my) > 12 || mx < -12) g.mode = 'skip'
        else return
      }
      if (g.mode !== 'swipe') return
      const dt = Math.max(1, e.timeStamp - g.lt)
      g.v = 0.7 * g.v + 0.3 * ((e.clientX - g.lx) / dt)
      g.lx = e.clientX
      g.lt = e.timeStamp
      follow(Math.max(0, mx))
    }
    const up = (e: PointerEvent) => {
      if (!g || e.pointerId !== g.id) return
      const swiped = g.mode === 'swipe'
      // pointercancel 的坐标常常是 (0, 0)(和相册页 useAlbumTransition 一样):用最后一次移动的位置
      const dx = Math.max(0, (e.type === 'pointercancel' ? g.lx : e.clientX) - g.x)
      const v = g.v
      g = null
      if (!swiped) return
      suppressClick = true
      window.setTimeout(() => (suppressClick = false), 60)
      release(dx, v)
    }
    const click = (e: MouseEvent) => {
      if (suppressClick) {
        e.stopPropagation()
        e.preventDefault()
      }
    }
    // Mac 触控板:两指往右滑 = 滚轮 deltaX 为负;滚轮停 120ms 当作松手,之后的惯性滚动不再算(见 wheelBack)
    let wx = 0
    let wv = 0
    let wActive = false
    let wTimer = 0
    const wheel = (e: WheelEvent) => {
      if (leaving.current) return e.preventDefault() // 滑出去的途中不再滚动
      if (edge != null || e.ctrlKey || (!wActive && wheelBackSpent())) return
      if (!wActive) {
        if (blockedRef.current() || !wheelBackCanStart()) return
        const hs = (e.target as HTMLElement).closest<HTMLElement>('[data-hscroll]')
        if (hs && hs.scrollLeft > 0) return
        wActive = true
        wx = 0
        wv = 0
      }
      e.preventDefault()
      wx = Math.max(0, wx - e.deltaX)
      wv = 0.6 * wv + 0.4 * (-e.deltaX / 16)
      follow(wx)
      window.clearTimeout(wTimer)
      wTimer = window.setTimeout(() => {
        wActive = false
        spendWheelBack()
        release(wx, wv)
      }, 120)
    }
    // 手机上:在横向滚动的那一排上往右滑时,不让浏览器把这次触摸当成横向滚动接管走(否则会发 pointercancel,页面拉不动)
    let t0x = 0
    let t0y = 0
    const tstart = (e: TouchEvent) => {
      t0x = e.touches[0].clientX
      t0y = e.touches[0].clientY
    }
    const tmove = (e: TouchEvent) => {
      // 已经在滑出去 / 认定是右滑以后:不让页面再上下滚(和相册页 useAlbumTransition 一样)
      if (e.cancelable && (leaving.current || g?.mode === 'swipe')) return e.preventDefault()
      if (!g || !g.hs || g.mode === 'skip' || e.touches.length > 1) return
      const dx = e.touches[0].clientX - t0x
      const dy = e.touches[0].clientY - t0y
      if (g.mode === 'swipe' || (dx > 0 && dx > Math.abs(dy))) e.preventDefault()
    }
    el.addEventListener('touchstart', tstart, { capture: true, passive: true })
    el.addEventListener('touchmove', tmove, { capture: true, passive: false })
    el.addEventListener('pointerdown', down, true)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    el.addEventListener('click', click, true)
    el.addEventListener('click', blockWhileLeaving, true)
    el.addEventListener('pointerdown', blockWhileLeaving, true)
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('click', blockWhileLeaving, true)
      el.removeEventListener('pointerdown', blockWhileLeaving, true)
      el.removeEventListener('touchstart', tstart, true)
      el.removeEventListener('touchmove', tmove, true)
      el.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      el.removeEventListener('click', click, true)
      el.removeEventListener('wheel', wheel)
      window.clearTimeout(wTimer)
    }
  }, [slideOut, edge, blockedRef])

  return { root, exit }
}
