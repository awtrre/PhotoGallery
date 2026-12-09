// 查看器用到的动画、几何和格式化小工具(不依赖 React)

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** 橡皮筋:越过边界后只跟手一部分,越拉越费劲(d = 越界距离,max = 能拉出的最大距离) */
export const rubberBand = (d: number, max: number) => (max * d) / (max + d)

export type Box = { x: number; y: number; w: number; h: number; r: number }
export const lerpBox = (a: Box, b: Box, t: number): Box => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t), r: lerp(a.r, b.r, t) })

/** 照片在 W×H 的屏幕里完整显示(contain)时的位置,居中 */
export function fitBox(ratio: number, W: number, H: number, top = 0, bottom = 0): Box {
  // ratio = 宽 / 高。top / bottom:上下要给按钮留出的高度,照片在剩下的区域里居中
  const A = Math.max(1, H - top - bottom)
  let w = W
  let h = W / ratio
  if (h > A) {
    h = A
    w = A * ratio
  }
  return { x: (W - w) / 2, y: top + (A - h) / 2, w, h, r: 0 }
}

/** 详情栏打开后照片所在的区域:顶到屏幕边、铺满宽度(裁成 cover),高度不超过屏幕的 40%,留够地方让下面的信息完整显示 */
export function detailBox(W: number, H: number): Box {
  return { x: 0, y: 0, w: W, h: Math.min(W * 0.9, H * 0.4), r: 0 }
}

/** 开 / 关照片时的曲线:临界阻尼弹簧的位移(没有回弹)。起步很快、尾巴短,配合 300ms 左右的时长,利落不拖沓。t 是 0..1 的进度 */
export function springCurve(t: number): number {
  const x = 6.5 * t
  return t >= 1 ? 1 : 1 - (1 + x) * Math.exp(-x)
}
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3)

/** 干脆的弹簧(接近临界阻尼,几乎不回弹):松手回弹、详情栏展开收起用 */
export const SNAP = { stiffness: 700, damping: 52 }

/** 有速度的弹簧:翻页、回弹、滚回上一张用。damping 小一点会有一点回弹("弹性") */
export type SpringOpts = { stiffness?: number; damping?: number; velocity?: number; precision?: number }
export function runSpring(from: number, to: number, onUpdate: (v: number) => void, onDone: () => void, opts: SpringOpts = {}): () => void {
  const k = opts.stiffness ?? 260
  const c = opts.damping ?? 26
  const eps = opts.precision ?? 0.001
  let x = from
  let v = opts.velocity ?? 0
  let last = performance.now()
  let raf = 0
  let stopped = false
  const tick = (now: number) => {
    if (stopped) return
    // 固定小步长积分,掉帧时也稳定
    let dt = Math.min(0.064, (now - last) / 1000)
    last = now
    while (dt > 0) {
      const h = Math.min(dt, 1 / 240)
      const a = -k * (x - to) - c * v
      v += a * h
      x += v * h
      dt -= h
    }
    if (Math.abs(x - to) < eps && Math.abs(v) < eps * 20) {
      onUpdate(to)
      onDone()
      return
    }
    onUpdate(x)
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
  }
}

/** 按时间走的补间,进度 0..1 */
export function runTween(duration: number, onUpdate: (t: number) => void, onDone: () => void): () => void {
  const start = performance.now()
  let raf = 0
  let stopped = false
  const tick = (now: number) => {
    if (stopped) return
    // rAF 给的时间戳是这一帧开始的时刻,可能比 start(调用时的 performance.now())还早,第一帧会算出负的进度;必须夹在 0..1
    const t = Math.min(1, Math.max(0, (now - start) / duration))
    onUpdate(t)
    if (t >= 1) onDone()
    else raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
  }
}

// ---------------- 日期 / 格式化(takenAt 是"墙上时间按 UTC 记",一律用 getUTC*)----------------

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const weekdayName = (ms: number) => WEEKDAYS[new Date(ms).getUTCDay()]
export const monthName = (m: number) => MONTHS[m]

export function timeText(ms: number): string {
  const d = new Date(ms)
  const h = d.getUTCHours()
  return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
export function dateText(ms: number): string {
  const d = new Date(ms)
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
}

/** 顶部胶囊的标题:Today / Yesterday / 星期几(一周内)/ 日期。"现在"用设备本地墙上时间,和 takenAt 的记法对齐 */
export function dayTitle(ms: number): string {
  const nowWall = Date.now() - new Date().getTimezoneOffset() * 60000
  const dayDiff = Math.floor(nowWall / 86400000) - Math.floor(ms / 86400000)
  if (dayDiff === 0) return 'Today'
  if (dayDiff === 1) return 'Yesterday'
  if (dayDiff > 1 && dayDiff < 7) return weekdayName(ms)
  // 月份写全称(December 5);今年的不带年份
  const thisYear = new Date(ms).getUTCFullYear() === new Date(nowWall).getUTCFullYear()
  return new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }), timeZone: 'UTC' })
}

export const formatBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)

export const formatDuration = (ms: number) => {
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 原文件的文件名(含后缀),取自原文件地址最后一段 */
export function fileNameOf(url: string): string {
  const last = url.split('?')[0].split('/').pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

/** 视频分辨率的叫法:4K / 1080p / 720p ... */
export function resolutionLabel(w: number, h: number): string {
  const m = Math.max(w, h)
  if (m >= 3800) return '4K'
  if (m >= 2500) return '2.7K'
  if (m >= 1900) return '1080p'
  if (m >= 1200) return '720p'
  return `${Math.min(w, h)}p`
}

/** 查看器的照片真正开始飞(缩略图解码好了)时在 window 上发的事件 */
export const VIEWER_START = 'viewer-start'
/** 查看器打开的动画走完(背景已经完全盖住后面)时发的事件 */
export const VIEWER_OPENED = 'viewer-opened'
