import { useRef } from 'react'

const HOLD_MS = 420
const MOVE_TOLERANCE = 8

/** 长按触发后到这根手指抬起之前,不让页面跟着手指滚动:手指还按在格子上,不拦的话弹出预览后上下一划,
 *  后面的瀑布流 / 横条会跟着动,照片缩回去时就落到错误的位置 */
function holdScroll() {
  const stop = (e: TouchEvent) => {
    if (e.cancelable) e.preventDefault()
  }
  const end = (e: TouchEvent) => {
    if (e.touches.length) return
    window.removeEventListener('touchmove', stop, true)
    window.removeEventListener('touchend', end, true)
    window.removeEventListener('touchcancel', end, true)
  }
  window.addEventListener('touchmove', stop, { capture: true, passive: false })
  window.addEventListener('touchend', end, true)
  window.addEventListener('touchcancel', end, true)
}

/** 点一下 onTap;按住不动 0.4 秒 onLong(收到被按的元素)。手指一动(要滚动了)就取消长按。
 *  长按触发时清掉浏览器可能已经选中的文字(iOS 长按会出蓝色高亮);长按松手后浏览器还会补一个 click,这里吞掉。把返回值展开到按钮上用 */
export function useLongPress(onLong: (el: HTMLElement) => void, onTap: (el: HTMLElement) => void) {
  const timer = useRef<number | undefined>(undefined)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const clear = () => {
    window.clearTimeout(timer.current)
    start.current = null
  }
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      fired.current = false
      start.current = { x: e.clientX, y: e.clientY }
      const el = e.currentTarget
      timer.current = window.setTimeout(() => {
        fired.current = true
        start.current = null
        window.getSelection()?.removeAllRanges()
        navigator.vibrate?.(8)
        if (e.pointerType === 'touch') holdScroll()
        onLong(el)
      }, HOLD_MS)
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const o = start.current
      if (o && Math.hypot(e.clientX - o.x, e.clientY - o.y) > MOVE_TOLERANCE) clear()
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      if (fired.current) {
        fired.current = false
        return
      }
      onTap(e.currentTarget)
    },
  }
}
