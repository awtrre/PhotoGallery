/**
 * 右上角菜单要盖住的那个圆形按钮的位置,按排版算,不量 getBoundingClientRect:
 * 页面刚打开(相册页还在从封面放大)、正在右滑时按钮是被缩放 / 平移过的,量到的位置每次都不一样,菜单就忽高忽低。
 * top 固定在顶栏按钮那一行;right 只看按钮右边还有多宽(按钮和右边的兄弟元素 offsetWidth 加起来,不受 transform 影响)
 */
import { TOP_X } from './KeyboardSafe'

export type MenuSpot = { top: string; right: number }

export function menuSpot(btn: HTMLElement): MenuSpot {
  let right = TOP_X
  const row = btn.parentElement
  if (row) {
    const gap = parseFloat(getComputedStyle(row).columnGap) || 0
    for (let n = btn.nextElementSibling as HTMLElement | null; n; n = n.nextElementSibling as HTMLElement | null) right += n.offsetWidth + gap
  }
  return { top: 'calc(var(--k-safe-area-top) + 8px)', right }
}
