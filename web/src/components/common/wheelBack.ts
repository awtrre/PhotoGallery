/**
 * Mac 触控板两指右滑返回:一次手势只能关一页。
 * 松手判定是"滚轮停 120ms",但之后还会有一长串惯性滚轮事件。上一页关掉以后,这些事件会落到露出来的下一页上,
 * 被它当成新的右滑,于是连着退两层。这里全局记一下:一次右滑返回结束后,直到滚轮事件真的断开(两次之间隔 250ms 以上)
 * 或者手指又放上来滑了一下(速度变大)之前,所有页面的右滑返回都不认。
 */
let spent = false
let last = -Infinity
let low = Infinity // 用过一次以后,滚轮速度(|deltaX| + |deltaY|)最慢到过多少

/**
 * 一次手势(滚轮事件之间不断开超过 150ms)整体是横着还是竖着:先攒一小段位移再定,定了这次手势就不变。
 * 斜着两指滑大多是想上下滚动,只有明显横着(横向是竖向的 2 倍以上)才算右滑返回;一旦定成竖着,后面哪个事件偏横也不再触发返回
 */
const DECIDE = 12 // 攒够这么多(|x| + |y|,px)再定方向
let ax = 0
let ay = 0
let axis: 'h' | 'v' | null = null
if (typeof window !== 'undefined')
  window.addEventListener(
    'wheel',
    (e) => {
      const mag = Math.abs(e.deltaX) + Math.abs(e.deltaY)
      const gap = e.timeStamp - last
      last = e.timeStamp
      if (gap > 150) {
        ax = 0
        ay = 0
        axis = null
      }
      if (!axis) {
        ax += e.deltaX
        ay += e.deltaY
        if (Math.abs(ax) + Math.abs(ay) >= DECIDE) axis = Math.abs(ax) > 2 * Math.abs(ay) ? 'h' : 'v'
      }
      if (!spent) return
      // 断开很久:新的一下手势
      if (gap > 250) spent = false
      // 断开一小会儿后的第一个事件:可能是松手后惯性开始的那一下(比松手前还快),从这里重新记最慢速度,不拿来比
      else if (gap > 100) low = mag
      // 连着的:惯性只会越来越慢;比最慢的时候明显快了,说明手指又放上来滑了一下
      else if (mag > low * 1.5 + 2) spent = false
      else low = Math.min(low, mag)
    },
    { capture: true, passive: true },
  )

/** 一次右滑返回松手了(不管关没关):剩下的惯性滚动不再触发任何页面的右滑 */
export function spendWheelBack() {
  spent = true
  low = Infinity
}

/** 这一串滚轮事件已经用过一次右滑返回了 */
export function wheelBackSpent() {
  return spent
}

/** 这次手势定成了往右横滑(两指往右 = deltaX 为负),可以开始右滑返回 */
export function wheelBackCanStart() {
  return axis === 'h' && ax < 0
}
