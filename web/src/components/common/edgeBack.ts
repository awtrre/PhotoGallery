const EDGE = 28 // 离屏幕左 / 右边多少 px 以内按下算"边缘"

/**
 * iOS Safari 从屏幕左边缘往右滑会触发浏览器自己的"返回上一页"(右边缘往左滑是"前进"),和页面里的右滑返回抢手势。
 * 全站都拦(App 启动时挂在 document 上):这是一个 App 式的界面,不需要浏览器的前进后退。
 * 做法:边缘按下时对 touchstart 调 preventDefault。Safari 只等主线程很短一段时间(模拟器实测主线程卡 100ms 就会漏),
 * 等不到就自己返回了,所以这里不能有任何重活,页面也要避免长时间占着主线程(见 PhotoGrid 的 ramp)。
 * 试过在两边盖 touch-action: none 的透明窄条(cybersemics/em#6162 的做法),模拟器里实测一次都拦不住,已去掉。
 * preventDefault 之后浏览器不会再补 click,所以在边缘轻点(几乎没动)时这里自己补一个 click。
 * iOS Chrome 的边缘返回是 Chrome 自己界面上的手势,网页拦不住。返回取消函数
 */
export function blockEdgeBack(el: HTMLElement | Document): () => void {
  let start: { x: number; y: number; target: HTMLElement } | null = null
  const onStart = (e: Event) => {
    if (!(e instanceof TouchEvent)) return
    const t = e.touches[0]
    if (e.touches.length !== 1 || (t.clientX > EDGE && t.clientX < window.innerWidth - EDGE)) {
      start = null
      return
    }
    const target = e.target as HTMLElement
    // 输入框要能正常聚焦、弹键盘,不拦
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return
    e.preventDefault() // 越早越好:这之前不能有任何重活
    start = { x: t.clientX, y: t.clientY, target }
  }
  const onEnd = (e: Event) => {
    if (!(e instanceof TouchEvent)) return
    const s = start
    start = null
    if (!s) return
    const t = e.changedTouches[0]
    if (Math.hypot(t.clientX - s.x, t.clientY - s.y) >= 10) return
    s.target.click()
  }
  el.addEventListener('touchstart', onStart, { capture: true, passive: false })
  el.addEventListener('touchend', onEnd, { capture: true, passive: true })
  return () => {
    el.removeEventListener('touchstart', onStart, true)
    el.removeEventListener('touchend', onEnd, true)
  }
}

const HOME_BAR = 34 // 添加到主屏的 Web App:屏幕最下面这一条是系统的上滑回主屏 / 切换 App

/**
 * 从屏幕最下面那条(Home 指示条)按下的手指:交给系统的上滑退出,页面自己的拖动(查看器上滑看详情、下拉关闭)不接。
 * 网页拦不住系统手势,两个会一起动;大部分时候在那里上滑是想退出。只在添加到主屏的 Web App 里(Safari 里底下是浏览器的工具栏,没有这个冲突)
 */
export function fromHomeBar(e: PointerEvent) {
  if (e.pointerType !== 'touch' || !STANDALONE) return false
  return e.clientY > Math.max(window.innerHeight, document.documentElement.clientHeight) - HOME_BAR
}
const STANDALONE = typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)
