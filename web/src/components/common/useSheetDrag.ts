import { useCallback, useEffect, useRef } from 'react'
import { spendWheelBack, wheelBackSpent } from './wheelBack'
import { useLatest } from '../../hooks/useLatest'
import { fromHomeBar } from './edgeBack'
import { driveAnimations } from './driveAnimations'

const EASE = 'cubic-bezier(0.2, 0.9, 0.25, 1)'

/** 正在被触控板拉着的那一页(同一时间只让一页跟着走,叠着的 sheet 不会一起被拉) */
let wheelOwner: HTMLElement | null = null

/** 顶上这一条(叉、标题、勾那一行)按下往下拉总是拉 sheet,不管下面的内容滚到了哪里(和苹果的一样) */
const TOP_BAND = 76

/** 手指下面、在 panel 里面的第一个能竖着滚的元素(没有返回 null) */
function scrollerOf(target: EventTarget | null, panel: HTMLElement): HTMLElement | null {
  for (let n = target as HTMLElement | null; n && n !== panel; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n
  }
  return null
}

/**
 * 底部升起的页(sheet)往下拉关闭:手指往下拉,整页跟着往下走、背后的暗罩跟着变淡;
 * 松手时拉过四分之一高度或者甩得够快就滑下去关掉,否则弹回原位。
 * 里面有能滚动的内容(照片网格、相册列表)时,只有滚到最顶上再往下拉才算拉 sheet,否则照常滚动;从顶上那一条(TOP_BAND)往下拉总是拉 sheet。
 * dismiss():叉、点暗罩用,同样滑下去再关闭(和升起的动画正好相反)
 */
export function useSheetDrag(onClose: () => void, { disabled = () => false }: { disabled?: () => boolean } = {}) {
  const panel = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const leaving = useRef(false)
  const onCloseRef = useLatest(onClose)
  const disabledRef = useLatest(disabled)

  const dismiss = useCallback((fromY = 0) => {
    const el = panel.current
    if (!el || leaving.current) return
    leaving.current = true
    const H = el.offsetHeight
    el.style.transition = 'none'
    el.style.transform = ''
    const ms = Math.max(160, 300 * (1 - fromY / H))
    const anims = [el.animate([{ transform: `translateY(${fromY}px)` }, { transform: `translateY(${H}px)` }], { duration: ms, easing: 'cubic-bezier(0.3, 0.7, 0.3, 1)', fill: 'both' })]
    const b = backdrop.current
    if (b) {
      b.style.transition = 'none'
      anims.push(b.animate([{ opacity: getComputedStyle(b).opacity }, { opacity: 0 }], { duration: ms, fill: 'both' }))
    }
    // 每帧由主线程推进(和右滑返回一样):交给浏览器自己播时,松手后 sheet 会先停在原处一下才往下走
    driveAnimations(anims, ms, () => onCloseRef.current())
  }, [onCloseRef])

  useEffect(() => {
    const el = panel.current
    if (!el) return
    let g: { id: number; x: number; y: number; mode: 'none' | 'drag' | 'skip'; ly: number; lt: number; v: number; atTop: boolean } | null = null
    let suppressClick = false
    const follow = (dy: number) => {
      el.style.transition = 'none'
      el.style.transform = `translateY(${dy}px)`
      const b = backdrop.current
      if (b) {
        b.style.transition = 'none'
        b.style.opacity = String(Math.max(0, 1 - dy / el.offsetHeight))
      }
    }
    const down = (e: PointerEvent) => {
      if (g) {
        if (g.mode === 'none') g.mode = 'skip'
        return
      }
      if (leaving.current || disabledRef.current() || (e.pointerType === 'mouse' && e.button !== 0) || fromHomeBar(e)) return // Home 指示条上的上滑归系统
      // 输入框、滚动条、自己处理拖动的(列表里拖动排序的三条杠,标了 data-no-sheet-drag)不当成往下拉关闭
      if ((e.target as HTMLElement).closest('input, textarea, [role=scrollbar], [data-no-sheet-drag]')) return
      const sc = scrollerOf(e.target, el)
      const band = e.clientY - el.getBoundingClientRect().top < TOP_BAND
      g = { id: e.pointerId, x: e.clientX, y: e.clientY, mode: 'none', ly: e.clientY, lt: e.timeStamp, v: 0, atTop: band || !sc || sc.scrollTop <= 0 }
    }
    const move = (e: PointerEvent) => {
      if (!g || e.pointerId !== g.id || g.mode === 'skip') return
      const mx = e.clientX - g.x
      const my = e.clientY - g.y
      if (g.mode === 'none') {
        if (my > 10 && my > Math.abs(mx) * 1.2 && g.atTop) g.mode = 'drag'
        else if (Math.abs(my) > 10 || Math.abs(mx) > 10) g.mode = 'skip'
        else return
      }
      if (g.mode !== 'drag') return
      const dt = Math.max(1, e.timeStamp - g.lt)
      g.v = 0.7 * g.v + 0.3 * ((e.clientY - g.ly) / dt)
      g.ly = e.clientY
      g.lt = e.timeStamp
      follow(Math.max(0, my))
    }
    const up = (e: PointerEvent) => {
      if (!g || e.pointerId !== g.id) return
      const dragged = g.mode === 'drag'
      // pointercancel 的坐标常常是 (0, 0)(和右滑返回一样):用最后一次移动的位置
      const dy = Math.max(0, (e.type === 'pointercancel' ? g.ly : e.clientY) - g.y)
      const v = g.v
      g = null
      if (!dragged) return
      suppressClick = true
      window.setTimeout(() => (suppressClick = false), 60)
      if (dy > el.offsetHeight / 4 || v > 0.5) dismiss(dy)
      else {
        el.style.transform = ''
        el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0px)' }], { duration: 240, easing: EASE })
        const b = backdrop.current
        if (b) b.style.opacity = ''
        window.setTimeout(() => {
          if (!leaving.current) el.style.transition = ''
        }, 260)
      }
    }
    // 手机上:在最顶上往下拉时不让浏览器去滚动(否则它会接管这次触摸、发 pointercancel,拉不动)
    let ty = 0
    let tx = 0
    const tstart = (e: TouchEvent) => {
      ty = e.touches[0].clientY
      tx = e.touches[0].clientX
    }
    const tmove = (e: TouchEvent) => {
      if (!g || g.mode === 'skip' || !g.atTop || e.touches.length > 1) return
      const dy = e.touches[0].clientY - ty
      const dx = e.touches[0].clientX - tx
      if (g.mode === 'drag' || (dy > 0 && dy >= Math.abs(dx))) e.preventDefault()
    }
    // Mac 触控板双指往下滑(滚轮事件,deltaY < 0):这一下手势开始时已经在最顶上,就让整页跟着往下走;
    // 停下来(一小段时间没有新的滚轮事件,惯性也算在同一下里)后和松手一样:拉得够远就关掉,否则弹回去。
    // 手势开始时还没到顶就只是普通滚动,滚到顶以后的惯性不会把 sheet 拉下来。
    // 监听挂在 window 上:sheet 往下走以后指针就不在它上面了,滚轮事件会落到后面的页面,只听 sheet 自己会卡住 / 弹回去
    // 鼠标滚轮一格一格的(两格之间隔得久):停顿的判定放宽,不然每格之间都会弹回去一下;页面不是一格一跳,而是顺滑地追到目标位置
    let w: { dy: number; drag: boolean; atTop: boolean; timer: number; notched: boolean } | null = null
    let cur = 0 // 屏幕上现在的位置(追着 w.dy 走)
    let raf = 0
    const chase = () => {
      raf = 0
      if (!w || leaving.current) return
      cur += (w.dy - cur) * 0.35
      if (Math.abs(w.dy - cur) < 0.5) cur = w.dy
      follow(cur)
      if (cur !== w.dy) raf = requestAnimationFrame(chase)
    }
    const settle = () => {
      if (!w) return
      const { dy, drag } = w
      w = null
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      if (wheelOwner === el) wheelOwner = null
      if (!drag || leaving.current) return
      const from = cur
      cur = 0
      if (dy > el.offsetHeight / 5) {
        // 关掉了:剩下的惯性(还有紧接着的同一下)不再去拉下面那层(见 wheelBack)
        spendWheelBack()
        dismiss(from)
      } else {
        el.style.transform = ''
        el.animate([{ transform: `translateY(${from}px)` }, { transform: 'translateY(0px)' }], { duration: 240, easing: EASE })
        const b = backdrop.current
        if (b) b.style.opacity = ''
        window.setTimeout(() => {
          if (!leaving.current) el.style.transition = ''
        }, 260)
      }
    }
    const wheel = (e: WheelEvent) => {
      if (leaving.current || g || e.ctrlKey) return
      if (!w) {
        if (wheelOwner || !el.contains(e.target as Node) || disabledRef.current() || Math.abs(e.deltaX) > Math.abs(e.deltaY) || wheelBackSpent())
          return
        const sc = scrollerOf(e.target, el)
        // 鼠标滚轮:按行滚,或者 wheelDelta 是 120 的整数倍。只看手势的第一个事件:触控板起步都是很小的值,
        // 中途 deltaY 正好是 60 的时候 wheelDelta 也是 120,不能因为这个就当成滚轮、把松手判定放宽
        const wd = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY
        const notched = e.deltaMode !== 0 || (wd !== undefined && wd !== 0 && wd % 120 === 0)
        w = { dy: 0, drag: false, atTop: !sc || sc.scrollTop <= 0, timer: 0, notched }
        cur = 0
      }
      window.clearTimeout(w.timer)
      w.timer = window.setTimeout(settle, w.notched ? 380 : 140)
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      if (!w.drag) {
        if (!w.atTop || d >= 0) return
        w.drag = true
        wheelOwner = el
      }
      e.preventDefault()
      w.dy = Math.max(0, w.dy - d)
      // 触控板:手指离开后的惯性和紧接着的下一下会连成一串、中间不停,等"停下来"才关,这一层就会把后面几下全吃掉
      // (拉到好几屏以外还在跟着走),下面那层一点都收不到。拉过六成高度就直接关掉,不等停下来
      if (!w.notched && w.dy >= el.offsetHeight * 0.6) {
        window.clearTimeout(w.timer)
        settle()
        return
      }
      if (!raf) raf = requestAnimationFrame(chase)
    }
    const click = (e: MouseEvent) => {
      if (suppressClick) {
        e.stopPropagation()
        e.preventDefault()
      }
    }
    el.addEventListener('pointerdown', down, true)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    el.addEventListener('touchstart', tstart, { capture: true, passive: true })
    el.addEventListener('touchmove', tmove, { capture: true, passive: false })
    el.addEventListener('click', click, true)
    window.addEventListener('wheel', wheel, { capture: true, passive: false })
    return () => {
      if (w) window.clearTimeout(w.timer)
      if (raf) cancelAnimationFrame(raf)
      if (wheelOwner === el) wheelOwner = null
      window.removeEventListener('wheel', wheel, true)
      el.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      el.removeEventListener('touchstart', tstart, true)
      el.removeEventListener('touchmove', tmove, true)
      el.removeEventListener('click', click, true)
    }
  }, [dismiss, disabledRef])

  return { panel, backdrop, dismiss }
}
