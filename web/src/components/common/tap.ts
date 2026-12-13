import type React from 'react'

const SLOP = 10
const TAP_MS = 500 // 按住超过这么久再松手不算点(手指只是搁在上面)

/** 菜单按钮:手指抬起(touchend)就执行,不等浏览器补的 click。
 *  iOS Safari 有时按钮已经显示按下了、松手后却不发 click(刚弹出来的菜单、按下时页面在重绘),看起来就是"点了没反应"。
 *  手指按下、抬起都在这个按钮上、没怎么动、也没按太久就算点了,同时取消浏览器之后要补的 click(不然菜单关掉后,click 会落到下面的格子上)。
 *  鼠标、键盘回车还是走 click */
export function tapProps(onTap: () => void) {
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      const d = e.currentTarget.dataset
      delete d.tapOk
      delete d.tapDone
      if (e.pointerType !== 'touch') return
      d.tapId = String(e.pointerId)
      d.tapX = String(e.clientX)
      d.tapY = String(e.clientY)
      d.tapAt = String(e.timeStamp)
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      const d = e.currentTarget.dataset
      if (d.tapId !== String(e.pointerId)) return
      delete d.tapId
      if (Math.hypot(e.clientX - Number(d.tapX), e.clientY - Number(d.tapY)) <= SLOP && e.timeStamp - Number(d.tapAt) < TAP_MS) d.tapOk = '1'
    },
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => {
      delete e.currentTarget.dataset.tapId
    },
    onTouchEnd: (e: React.TouchEvent<HTMLElement>) => {
      const d = e.currentTarget.dataset
      if (!d.tapOk) return
      delete d.tapOk
      if (e.cancelable) e.preventDefault() // 不要浏览器补的 click
      d.tapDone = '1'
      onTap()
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      const d = e.currentTarget.dataset
      if (d.tapDone) {
        delete d.tapDone // touchend 已经执行过(取消不掉 click 时)
        return
      }
      onTap()
    },
  }
}
