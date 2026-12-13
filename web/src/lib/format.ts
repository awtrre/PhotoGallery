/** 按 UTC 格式化日期(英文)。格式器按选项存起来重复用:每次 toLocaleDateString 都要新建一个,Safari 上很慢
 *  (Collections 页每次渲染要格式化几十个日期,录制里占了 Safari 主线程脚本时间的五分之一) */
const fmts = new Map<string, Intl.DateTimeFormat>()
export function utcDate(d: Date | number, o: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify(o)
  let f = fmts.get(key)
  if (!f) fmts.set(key, (f = new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'UTC' })))
  return f.format(d)
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 日期范围,按 UTC 显示(和 types.ts 里 takenAt 的约定一致):Oct 12–17, 2026 / Oct 30 – Nov 2, 2026 / Dec 30, 2025 – Jan 2, 2026 */
export function formatRange(a: number, b: number) {
  const [lo, hi] = a <= b ? [new Date(a), new Date(b)] : [new Date(b), new Date(a)]
  const [y1, m1, d1] = [lo.getUTCFullYear(), lo.getUTCMonth(), lo.getUTCDate()]
  const [y2, m2, d2] = [hi.getUTCFullYear(), hi.getUTCMonth(), hi.getUTCDate()]
  if (y1 === y2 && m1 === m2 && d1 === d2) return `${MON[m1]} ${d1}, ${y1}`
  if (y1 === y2 && m1 === m2) return `${MON[m1]} ${d1}–${d2}, ${y1}`
  if (y1 === y2) return `${MON[m1]} ${d1} – ${MON[m2]} ${d2}, ${y1}`
  return `${MON[m1]} ${d1}, ${y1} – ${MON[m2]} ${d2}, ${y2}`
}

export const itemsLabel = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'Item' : 'Items'}`

const DAY_MS = 86_400_000
const DAY_START_MS = 4 * 3_600_000
/** 现在是哪个逻辑日(手机的时区;凌晨 4 点前算前一天),和后端 asset_derived.day 同一个编号 */
export const logicalToday = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000 - DAY_START_MS) / DAY_MS)
/** Recent Days 的标题:Today、Yesterday、一周内是星期几,再早是 November 18(不是今年的带年份) */
export function dayTitle(day: number, today: number) {
  if (day === today) return 'Today'
  if (day === today - 1) return 'Yesterday'
  const d = new Date(day * DAY_MS)
  if (today - day < 7) return utcDate(d, { weekday: 'long' })
  return utcDate(d, { month: 'short', day: 'numeric', year: 'numeric' }) // Nov 26, 2026(和苹果的 Days 一样)
}

/** 一次旅行的日期范围(和苹果相册一样):Jul 14 – 20, 2024;跨月 Jul 30 – Aug 2, 2024;跨年 Dec 30, 2024 – Jan 2, 2025;一天 Jul 14, 2024 */
export function tripRange(start: number, end: number) {
  const a = new Date(start * DAY_MS)
  const b = new Date(end * DAY_MS)
  const fmt = utcDate
  if (start === end) return fmt(a, { month: 'short', day: 'numeric', year: 'numeric' })
  const y = a.getUTCFullYear() === b.getUTCFullYear()
  if (!y) return `${fmt(a, { month: 'short', day: 'numeric', year: 'numeric' })} – ${fmt(b, { month: 'short', day: 'numeric', year: 'numeric' })}`
  if (a.getUTCMonth() === b.getUTCMonth()) return `${fmt(a, { month: 'short', day: 'numeric' })} – ${b.getUTCDate()}, ${b.getUTCFullYear()}`
  return `${fmt(a, { month: 'short', day: 'numeric' })} – ${fmt(b, { month: 'short', day: 'numeric' })}, ${b.getUTCFullYear()}`
}
