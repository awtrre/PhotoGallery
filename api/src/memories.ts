// Memories(README「算法」):纯计算,不碰 D1。
// 每个逻辑日一份摘要(summarizeDay:张数、分、瞬间、城市、照片里的人、最像的主题),只在这天变了时重算;
// buildSpecs 只看摘要列出各类型的候选(id 稳定,重算不会"变成另一条")和它用到的日子;用到的日子指纹都没变的沿用上次选的照片,
// 变了的才读这几天(或这个人)的照片 → poolFor → plan → 读图片向量 mmrPick → statsOf 存打分材料;scoreAll 每天给全部候选重新打分。
// 上架(至少隔 2 天上 1 条、冷却、和最近展示的不能太像)在 shelve() 里决定。宠物不出回忆(没有合适的模型分辨宠物)。

export const M = {
  // 10.4 节奏
  SHELF_DAYS: 30, // 上架后在 Collections 里留 30 天
  GAP_DAYS: 2, // 两条新回忆之间至少隔 2 天(每周约 3 条;不设在架上限,在架的数量由这个节奏和 30 天决定,稳定在 15 条左右)
  SEED: 6, // 第一次(从来没上架过)一次上几条,shown_at 往前错开几天
  TYPE_COOLDOWN_DAYS: 7,
  PERSON_COOLDOWN_DAYS: 14,
  RESHOW_DAYS: 180,
  OVERLAP_DAYS: 60,
  OVERLAP_MAX: 0.3, // 和近 60 天展示过的回忆照片 Jaccard 超过就跳过
  MIN_SCORE: 0.3,
  HIDE_WEIGHT: 0.7, // 删掉一条回忆:同一个人 / 主题 / 类型以后的回忆分 ×0.7(Show Fewer Like This 是 ×0.5,而且那条留着)
  // 10.1 各类型的条件
  TRIP_MIN: 12,
  OTD_MIN: 6,
  OTD_YEARS: 5,
  PERSON_GROUPS: 15,
  PERSON_DAYS: 4,
  WITH_GROUPS: 8,
  EVENT_GROUPS: 15,
  EVENT_MS: 2 * 3_600_000,
  EVENT_PCT: 0.9,
  EVENT_THEME_SHARE: 0.4, // 一个瞬间里 ≥ 40% 的照片是同一个"事件"主题(生日、演唱会……)也算大事件
  EVENT_THEME_MIN: 8,
  THEME_PCT: 0.97,
  THEME_MIN: 12,
  THEME_DAYS: 6,
  SEASON_MIN: 40,
  MONTH_MIN: 20,
  MONTH_FIRST_DAYS: 7, // "上个月"只在每月头 7 天出
  RECENT_MIN_DAYS: 21, // Recent Highlights:从上一条的结束到现在满 3 周才出新的
  RECENT_MAX_DAYS: 42, // 最多往回 6 周
  RECENT_PHOTOS: 20,
  RECENT_DAYS: 7, // 结束不满 7 天的不出(Recent Days 里还看得到)
  HOLIDAY_MIN: 8, // 节日:某一年的节日里 ≥ 8 张(只有一天的节日 ≥ 6 张)
  HOLIDAY_DAY_MIN: 6,
  HOLIDAY_YEAR_MIN: 4, // 历年的节日:≥ 2 年各 ≥ 4 张、一共 ≥ 12 张
  HOLIDAY_YEARS_MIN: 12,
  HOLIDAY_BEFORE: 7, // 今年的这个节日前 7 天到过完 3 天内,时令记 1
  HOLIDAY_AFTER: 3,
  GROUP_MIN: 12, // 常一起出现的 2~3 个人:同框 ≥ 12 张、≥ 3 天
  GROUP_DAYS: 3,
  GROUP_MAX: 8,
  WEEKEND_MIN: 15, // 周末:周六日两天都有(各 ≥ 3 张)、一共 ≥ 15 张,不在旅行里;只留最好的 8 个
  WEEKEND_DAY_MIN: 3,
  WEEKEND_TOP: 8,
  WEEKEND_THEME_SHARE: 0.4, // 标题:一个主题占 ≥ 40% 就叫 Weekend at the Beach 这种;否则用拍得最多的城市(有地点的照片 ≥ 30%);再不行主题占 ≥ 20% 也用
  WEEKEND_CITY_SHARE: 0.3,
  WEEKEND_THEME_WEAK: 0.2,
  YEAR_MIN: 80, // 年度回顾:这一年 ≥ 80 张;今年的 12 月 15 日以后才出
  PLACE_VISITS: 3, // 常去的地方:常住地以外的城市去过 ≥ 3 次(隔开的几段日子)、≥ 20 张
  PLACE_MIN: 20,
  NOVEL_MIN: 6, // 打破日常:≥ 6 张的瞬间里(不在旅行里、不是大事件)新鲜度前 10% 的,只留最新鲜的 10 个
  NOVEL_PCT: 0.9,
  NOVEL_TOP: 10,
  /** 类型先验(10.1 的生成优先级):季节、上个月是补位,主题、事件次之 */
  PRIOR: {
    trip: 1, otd: 1, person: 1, with: 1, holiday: 1, novel: 1, group: 0.95, event: 0.9, place: 0.9, year: 0.85,
    recent: 0.85, theme: 0.85, weekend: 0.8, season: 0.75, month: 0.8,
  } as Record<string, number>,
  // 10.3 选片
  N_MIN: 8,
  N_MAX: 40,
  TRIP_N_MAX: 60,
  VIDEO_MAX: 3,
  GAP_MS: 10 * 60_000,
  LAMBDA: 0.7,
}

const DAY_MS = 86_400_000

/** sims:和各主题原型的相似度(× 10000,顺序同 BuildInput.themeKeys,派生计算存的);还没算的为 null */
export type MPhoto = { id: string; at: number; day: number; moment: string; score: number; video: boolean; city: string | null; faces: number; sims: Int16Array | null }
export type MMoment = { id: string; day: number; start: number; end: number; groups: number; score: number; city: string | null; novelty: number | null }
export type MPerson = { id: number; kind: string; name: string | null; isMe: boolean }
export type MFace = { asset: string; person: number; area: number }
export type MTrip = { id: string; start: number; end: number; title: string; excluded: string[]; ongoing: boolean }

export type Candidate = {
  id: string
  type: string
  ref: string | null // 人物 id / 旅行 id / 主题,冷却和"同一个人 14 天内最多 1 次"用
  title: string
  subtitle: string | null
  start: number // 逻辑日
  end: number
  score: number
  cover: string
  assets: string[] // 按时间排好
}

// ---------- 日期(taken_at 是墙上时间按 UTC 编码,逻辑日 × 1 天 = 那天 0 点) ----------

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const dateOf = (day: number) => new Date(day * DAY_MS)
const yearOf = (day: number) => dateOf(day).getUTCFullYear()
const dayOfDate = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m, d) / DAY_MS)

/** 和前端 tripRange 一样:Jul 14 – 20, 2024 / Jul 30 – Aug 2, 2024 / Dec 30, 2024 – Jan 2, 2025 / Jul 14, 2024 */
export function rangeLabel(start: number, end: number) {
  const a = dateOf(start)
  const b = dateOf(end)
  const md = (d: Date) => `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`
  if (start === end) return `${md(a)}, ${a.getUTCFullYear()}`
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${md(a)}, ${a.getUTCFullYear()} – ${md(b)}, ${b.getUTCFullYear()}`
  if (a.getUTCMonth() === b.getUTCMonth()) return `${md(a)} – ${b.getUTCDate()}, ${b.getUTCFullYear()}`
  return `${md(a)} – ${md(b)}, ${b.getUTCFullYear()}`
}
const yearsLabel = (start: number, end: number) => (yearOf(start) === yearOf(end) ? String(yearOf(start)) : `${yearOf(start)} – ${yearOf(end)}`)

/** 季节:春 3–5 月、夏 6–8、秋 9–11、冬 12–2(冬天算在 12 月那一年) */
const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'] as const
function seasonOf(day: number): { year: number; s: number } {
  const d = dateOf(day)
  const m = d.getUTCMonth()
  if (m <= 1) return { year: d.getUTCFullYear() - 1, s: 3 }
  return { year: d.getUTCFullYear(), s: m === 11 ? 3 : Math.floor((m - 2) / 3) }
}
function seasonRange(year: number, s: number): [number, number] {
  const from = dayOfDate(year, 2 + s * 3, 1)
  const to = dayOfDate(year, 5 + s * 3, 1) - 1
  return [from, to]
}

/** 时令(10.2):周年(往年同一天前后 7 天)1;同一个季节 0.4 */
export function timeliness(start: number, end: number, today: number): number {
  const t = dateOf(today)
  const a = dateOf(start)
  if (today - start > 300) {
    for (const y of [t.getUTCFullYear() - 1, t.getUTCFullYear(), t.getUTCFullYear() + 1]) if (Math.abs(dayOfDate(y, a.getUTCMonth(), a.getUTCDate()) - today) <= 7) return 1
  }
  const now = seasonOf(today)
  const mid = seasonOf(Math.round((start + end) / 2))
  if (mid.s === now.s && mid.year !== now.year) return 0.4
  return 0
}

// ---------- 节日 ----------

const lunarFmt = (() => {
  try {
    return new Intl.DateTimeFormat('en-u-ca-chinese', { timeZone: 'UTC', month: 'numeric', day: 'numeric' })
  } catch {
    return null
  }
})()
const lunarCache = new Map<string, number | null>()
/** 公历 y 年里农历 m 月 d 日(不是闰月)是哪一天(逻辑日),在公历 from ~ to 月里找;算不了返回 null */
function lunarDay(y: number, m: number, d: number, from: number, to: number): number | null {
  const k = `${y}-${m}-${d}`
  if (lunarCache.has(k)) return lunarCache.get(k)!
  let out: number | null = null
  if (lunarFmt) {
    for (let day = dayOfDate(y, from, 1); day < dayOfDate(y, to + 1, 1); day++) {
      const parts = lunarFmt.formatToParts(dateOf(day))
      if (parts.find((p) => p.type === 'month')?.value === String(m) && parts.find((p) => p.type === 'day')?.value === String(d)) {
        out = day
        break
      }
    }
  }
  lunarCache.set(k, out)
  return out
}
const spanAround = (d: number | null, before: number, after: number): [number, number] | null => (d === null ? null : [d - before, d + after])
/** 节日:y 年的那一次从哪天到哪天。春节 = 除夕到初六;元宵、端午、中秋当天;国庆 10/1–7;圣诞 12/24–25;新年 = 前一年 12/31 到 1/1 */
const HOLIDAYS: { key: string; title: string; span: (y: number) => [number, number] | null }[] = [
  { key: 'springfestival', title: 'Spring Festival', span: (y) => spanAround(lunarDay(y, 1, 1, 0, 1), 1, 5) },
  { key: 'lantern', title: 'Lantern Festival', span: (y) => spanAround(lunarDay(y, 1, 15, 1, 2), 0, 0) },
  { key: 'dragonboat', title: 'Dragon Boat Festival', span: (y) => spanAround(lunarDay(y, 5, 5, 4, 6), 0, 0) },
  { key: 'midautumn', title: 'Mid-Autumn Festival', span: (y) => spanAround(lunarDay(y, 8, 15, 8, 9), 0, 0) },
  { key: 'nationalday', title: 'National Day Holiday', span: (y) => [dayOfDate(y, 9, 1), dayOfDate(y, 9, 7)] },
  { key: 'christmas', title: 'Christmas', span: (y) => [dayOfDate(y, 11, 24), dayOfDate(y, 11, 25)] },
  { key: 'newyear', title: 'New Year', span: (y) => [dayOfDate(y, 0, 1) - 1, dayOfDate(y, 0, 1)] },
]

// ---------- 主题 ----------

/** 主题回忆的标题;没列的不单独出回忆:自拍、合影(人物回忆管),天空、街景、建筑(太泛),春节、圣诞(按日期的节日回忆管) */
const THEME_TITLE: Record<string, string> = {
  'theme:sunset': 'Sunsets',
  'theme:beach': 'Beach Days',
  'theme:snow': 'Snow Days',
  'theme:flowers': 'Flowers',
  'theme:cherry': 'Cherry Blossoms',
  'theme:autumn': 'Autumn Colors',
  'theme:mountain': 'Mountains',
  'theme:lake': 'By the Water',
  'theme:forest': 'Into the Woods',
  'theme:nightcity': 'City Nights',
  'theme:food': 'Good Eats',
  'theme:dessert': 'Sweet Treats',
  'theme:coffee': 'Coffee Time',
  'theme:hotpot': 'Hot Pot',
  'theme:cat': 'Cats',
  'theme:dog': 'Dogs',
  'theme:concert': 'Concerts',
  'theme:birthday': 'Birthdays',
  'theme:graduation': 'Graduation',
  'theme:party': 'Parties',
  'theme:hiking': 'Hiking',
  'theme:sports': 'Sports',
  'theme:museum': 'Museums',
  'theme:temple': 'Temples',
  'theme:campus': 'Campus Life',
  'theme:fireworks': 'Fireworks',
  'theme:amusement': 'Theme Parks',
  'theme:aquarium': 'Aquarium',
  'theme:zoo': 'At the Zoo',
  'theme:baby': 'Little Ones',
}
/** 大事件的标题(一个瞬间里多数照片是这个主题) */
const EVENT_TITLE: Record<string, string> = {
  'theme:concert': 'Concert',
  'theme:birthday': 'Birthday',
  'theme:graduation': 'Graduation',
  'theme:party': 'Party',
  'theme:fireworks': 'Fireworks',
  'theme:amusement': 'Theme Park',
  'theme:aquarium': 'Aquarium',
  'theme:zoo': 'Zoo Day',
  'theme:hiking': 'Hiking',
  'theme:sports': 'Game Day',
  'theme:museum': 'Museum',
}

/** 周末回忆标题里 Weekend 后面接的(这个主题占了这个周末的不少照片时) */
const WEEKEND_THEME: Record<string, string> = {
  'theme:beach': 'at the Beach',
  'theme:snow': 'in the Snow',
  'theme:mountain': 'in the Mountains',
  'theme:lake': 'by the Water',
  'theme:forest': 'in the Woods',
  'theme:hiking': 'Hiking',
  'theme:flowers': 'Among Flowers',
  'theme:cherry': 'of Cherry Blossoms',
  'theme:autumn': 'of Autumn Colors',
  'theme:nightcity': 'of City Nights',
  'theme:food': 'of Good Eats',
  'theme:dessert': 'of Sweet Treats',
  'theme:hotpot': 'of Hot Pot',
  'theme:concert': 'at a Concert',
  'theme:party': 'of Parties',
  'theme:sports': 'of Sports',
  'theme:museum': 'at the Museum',
  'theme:temple': 'at the Temple',
  'theme:campus': 'on Campus',
  'theme:amusement': 'at the Theme Park',
  'theme:aquarium': 'at the Aquarium',
  'theme:zoo': 'at the Zoo',
}

const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}
function centered(v: Float32Array, mu: Float32Array): Float32Array {
  const out = new Float32Array(v.length)
  let n = 0
  for (let i = 0; i < v.length; i++) {
    out[i] = v[i] - mu[i]
    n += out[i] * out[i]
  }
  n = Math.sqrt(n) || 1
  for (let i = 0; i < v.length; i++) out[i] /= n
  return out
}

/** 一张照片和各主题原型(已归一化)的相似度 → int16 小端(× 10000),存进 asset_derived.theme_sims */
export function encodeSims(vec: Float32Array, protos: Float32Array[]): Uint8Array {
  const out = new Uint8Array(protos.length * 2)
  const dv = new DataView(out.buffer)
  protos.forEach((t, k) => dv.setInt16(k * 2, Math.max(-32767, Math.min(32767, Math.round(dot(vec, t) * 10000))), true))
  return out
}
export function decodeSims(b: Uint8Array): Int16Array {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  return Int16Array.from({ length: b.byteLength >> 1 }, (_, k) => dv.getInt16(k * 2, true))
}

// ---------- 选片(10.3) ----------

/** 选片的计划(不用图片向量):张数、每张的分、用到的瞬间和名额、MMR 只会看的那些照片 */
export type Plan = { n: number; val: Map<string, number>; used: MPhoto[][]; quota: number[]; extra: MPhoto[] }

/**
 * 张数 N = clamp(round(4·√可用), 8, max);名额按瞬间分(正比于 √瞬间里的张数,每个瞬间至少 1 张,瞬间比名额多时取最好的那些)。
 * MMR 在每个瞬间里只会挑排在前面的,所以每个瞬间只留前 2·名额 + 4 张,补位只看全部里的前 3·N_MIN 张:
 * 只有这些照片要读图片向量,签名也只看它们。bonus:人物回忆里脸大、人少的加分
 */
export function plan<P extends MPhoto>(photos: P[], max: number, bonus?: (p: P) => number): Plan | null {
  if (!photos.length) return null
  const n = Math.min(photos.length, Math.max(M.N_MIN, Math.min(max, Math.round(4 * Math.sqrt(photos.length)))))
  const val = new Map(photos.map((p) => [p.id, p.score + (bonus?.(p) ?? 0)]))
  const byMoment = new Map<string, MPhoto[]>()
  for (const p of photos) {
    if (!byMoment.has(p.moment)) byMoment.set(p.moment, [])
    byMoment.get(p.moment)!.push(p)
  }
  const groups = [...byMoment.values()].map((ps) => ps.sort((a, b) => val.get(b.id)! - val.get(a.id)! || a.at - b.at)).sort((a, b) => val.get(b[0].id)! - val.get(a[0].id)!)
  const used = groups.slice(0, n)
  // 名额:先每个 1 张,剩下的按 √张数 分(最大余数),不超过这个瞬间的张数
  const quota = used.map(() => 1)
  let left = n - used.length
  const w = used.map((g) => Math.sqrt(g.length))
  while (left > 0) {
    let best = -1
    let bestGap = -Infinity
    const wsum = used.reduce((s, g, i) => s + (quota[i] < g.length ? w[i] : 0), 0)
    if (wsum <= 0) break
    for (let i = 0; i < used.length; i++) {
      if (quota[i] >= used[i].length) continue
      const gap = (w[i] / wsum) * n - quota[i]
      if (gap > bestGap) {
        bestGap = gap
        best = i
      }
    }
    if (best < 0) break
    quota[best]++
    left--
  }
  const extra = [...photos].sort((a, b) => val.get(b.id)! - val.get(a.id)! || a.at - b.at).slice(0, 3 * M.N_MIN)
  return { n, val, used: used.map((g, i) => g.slice(0, 2 * quota[i] + 4)), quota, extra }
}

/** MMR 会看的照片(要读图片向量的) */
export const examined = (pl: Plan): MPhoto[] => [...new Map([...pl.used.flat(), ...pl.extra].map((p) => [p.id, p])).values()]

/**
 * 瞬间里按"分数 − 和已选的相似度"(MMR,λ = 0.7)挑,同一个瞬间里两张至少隔 10 分钟;最多 3 段视频;凑不够 8 张不管间隔补;最后按时间排。
 * 没有向量的照片不选
 */
export function mmrPick(pl: Plan, vecs: Map<string, Float32Array>, mu: Float32Array): string[] {
  const photos = examined(pl).filter((p) => vecs.has(p.id))
  if (!photos.length) return []
  const { val } = pl
  const cv = new Map(photos.map((p) => [p.id, centered(vecs.get(p.id)!, mu)]))
  const maxSim = new Map(photos.map((p) => [p.id, 0]))
  const chosen: MPhoto[] = []
  let videos = 0
  const take = (p: MPhoto) => {
    chosen.push(p)
    if (p.video) videos++
    const v = cv.get(p.id)!
    for (const q of photos) {
      const s = dot(cv.get(q.id)!, v)
      if (s > maxSim.get(q.id)!) maxSim.set(q.id, s)
    }
  }
  const mmr = (p: MPhoto) => M.LAMBDA * val.get(p.id)! - (1 - M.LAMBDA) * Math.max(0, maxSim.get(p.id)!)
  const isChosen = new Set<string>()
  pl.used.forEach((g, i) => {
    const mine: MPhoto[] = []
    for (let k = 0; k < pl.quota[i]; k++) {
      let best: MPhoto | null = null
      for (const p of g) {
        if (!cv.has(p.id) || isChosen.has(p.id) || (p.video && videos >= M.VIDEO_MAX)) continue
        if (mine.some((q) => Math.abs(q.at - p.at) < M.GAP_MS)) continue
        if (!best || mmr(p) > mmr(best)) best = p
      }
      if (!best) break
      mine.push(best)
      isChosen.add(best.id)
      take(best)
    }
  })
  while (chosen.length < Math.min(M.N_MIN, photos.length)) {
    let best: MPhoto | null = null
    for (const p of photos) if (!isChosen.has(p.id) && !(p.video && videos >= M.VIDEO_MAX) && (!best || mmr(p) > mmr(best))) best = p
    if (!best) break
    isChosen.add(best.id)
    take(best)
  }
  return chosen.sort((a, b) => a.at - b.at).map((p) => p.id)
}

/** 64 位 FNV-1a(两个 32 位种子),签名用 */
function hash(str: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193 ^ 0x9e3779b9
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x01000193 ^ 0x5bd1e995)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

// ---------- 每天的摘要(增量,迁移 0051) ----------
// 每个逻辑日一行摘要(memory_days),只在这天的照片、瞬间、人脸变了时重算;找候选只看摘要,
// 候选用到的那几天指纹都没变就沿用上次选的照片,变了的才按这几天(或这个人)读照片重新选。

/** 主题相似度分布的格子宽度(× 10000 的相似度,20 = 0.002):全库分布 = 各天的格子数加起来,前 3% / 前 10% 的门槛从这里取 */
export const THEME_W = 20
/** 候选或选片的算法改了就换一个:所有候选重新选一次片 */
const SIG_V = 'v1'

/** 读进来的一张参与照片:persons 照片里有脸的人(按 id 从小到大),area 每个人的脸面积,best / sim 最像的主题和相似度(没有相似度的 best = -1) */
export type SPhoto = MPhoto & { persons: number[]; area: Map<number, number>; best: number; sim: number }

/** 最像的主题:相似度最大的,一样大取靠前的;相似度个数和主题数对不上的不算 */
export function bestTheme(sims: Int16Array | null, n: number): [number, number] {
  if (!sims || !n || sims.length !== n) return [-1, 0]
  let best = 0
  for (let k = 1; k < n; k++) if (sims[k] > sims[best]) best = k
  return [best, sims[best]]
}

/** 一天里的一个瞬间:id、参与照片张数、这些照片的分之和、显著性、重复组数、开始、结束、城市、新鲜度 */
export type DayMoment = [string, number, number, number, number, number, number, string | null, number | null]
/** 一天的摘要(memory_days.data):找候选只看这个 */
export type DaySum = {
  n: number // 参与照片张数
  s: number // 它们的分之和
  top: number[] // 最好的 10 张的分
  m: DayMoment[] // 这天的全部瞬间(没有参与照片的也在:显著性的中位数、前 10% 在全部瞬间里算)
  t: [number, number, number][] // 有主题相似度的照片:[瞬间(m 里的下标,-1 = 不在),最像的主题,相似度]
  c: Record<string, number> // 城市 → 张数
  f: Record<string, number> // 照片里的人("3,12",按 id 从小到大)→ 张数
}
/** 一天对主题相似度分布的贡献(memory_days.hist):n 张;主题 → 格子 → 张数 */
export type DayHist = { n: number; h: Record<string, Record<string, number>> }
/** 全库的主题相似度分布 = 各天之和(app_state('memory_themes'));keys 和 theme_keys 对不上时全部重算 */
export type ThemeTotals = { keys: string[]; n: number; h: Record<string, Record<string, number>> }

const r4 = (x: number) => Math.round(x * 1e4) / 1e4

/** 一天的参与照片和瞬间 → 摘要、主题分布的贡献、指纹(指纹包括选片会用到的一切:照片、分、时间、瞬间、城市、人、主题) */
export function summarizeDay(photos: SPhoto[], moments: MMoment[], nThemes: number): { sum: DaySum; hist: DayHist; fp: string } {
  const ms = [...moments].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const idx = new Map(ms.map((m, i) => [m.id, i]))
  const cnt = ms.map(() => 0)
  const sums = ms.map(() => 0)
  const sum: DaySum = { n: photos.length, s: 0, top: [], m: [], t: [], c: {}, f: {} }
  const hist: DayHist = { n: 0, h: {} }
  let s = 0
  for (const p of photos) {
    const i = idx.get(p.moment) ?? -1
    if (i >= 0) {
      cnt[i]++
      sums[i] += p.score
    }
    s += p.score
    if (p.city) sum.c[p.city] = (sum.c[p.city] ?? 0) + 1
    if (p.persons.length) {
      const k = p.persons.join(',')
      sum.f[k] = (sum.f[k] ?? 0) + 1
    }
    if (p.best >= 0) sum.t.push([i, p.best, p.sim])
    if (p.sims && p.sims.length === nThemes) {
      hist.n++
      for (let k = 0; k < nThemes; k++) {
        const h = (hist.h[k] ??= {})
        const b = Math.floor(p.sims[k] / THEME_W)
        h[b] = (h[b] ?? 0) + 1
      }
    }
  }
  sum.s = r4(s)
  sum.top = photos.map((p) => r4(p.score)).sort((a, b) => b - a).slice(0, 10)
  sum.m = ms.map((m, i) => [m.id, cnt[i], r4(sums[i]), m.score, m.groups, m.start, m.end, m.city, m.novelty])
  sum.t.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
  const line = (p: SPhoto) => [p.id, p.at, p.score, p.video ? 1 : 0, p.moment, p.city ?? '', p.faces, p.persons.join('.'), p.best, p.sim].join(':')
  const fp = hash([...photos].sort((a, b) => (a.id < b.id ? -1 : 1)).map(line).join(';') + '#' + JSON.stringify(sum.m))
  return { sum, hist, fp }
}

/** 全库分布加上(w = 1)或减去(w = -1)一天的贡献 */
export function addHist(t: ThemeTotals, d: DayHist, w: 1 | -1) {
  t.n += w * d.n
  for (const [k, h] of Object.entries(d.h)) {
    const th = (t.h[k] ??= {})
    for (const [b, c] of Object.entries(h)) {
      const x = (th[b] ?? 0) + w * c
      if (x) th[b] = x
      else delete th[b]
    }
  }
}

/**
 * 每个主题的门槛:相似度 ≥ 它的照片在这个主题上的百分位 ≥ pct(在全部有相似度的照片里排)。
 * 只知道每个格子里有几张,跨过 pct 的那个格子里按均匀分布插值
 */
export function themeCuts(t: ThemeTotals, pct: number): number[] {
  const want = pct * t.n
  return t.keys.map((_, k) => {
    const h = t.h[k] ?? {}
    let below = 0
    for (const b of Object.keys(h).map(Number).sort((x, y) => x - y)) {
      if (below >= want) return b * THEME_W
      if (below + h[b] > want) return b * THEME_W + (THEME_W * (want - below)) / h[b]
      below += h[b]
    }
    return Infinity
  })
}

// ---------- 候选 ----------

/**
 * 一条候选(从摘要里找出来的,还没读照片):days 用到的日子(签名看这几天的指纹;按日子读照片时读这几天),person 有的话按这个人读照片(比按日子读少);
 * keep 读进来的照片里哪些算;check 读完照片后才能定的条件(不够返回 null,也可以换成一部分照片、改副标题);
 * key 签名里还要算上的(门槛、旅行里移出的照片……);est 大概要读多少张(分批用);time 固定的时令(没有就按起止日算)
 */
export type Spec = {
  id: string
  type: string
  ref: string | null
  title: string
  subtitle: string | null
  time?: number
  days: number[]
  person?: number
  keep: (p: SPhoto) => boolean
  check?: (ps: SPhoto[]) => { ps: SPhoto[]; subtitle?: string } | null
  max: number
  bonus?: (p: SPhoto) => number
  key: string
  est: number
}

export type SpecInput = {
  today: number
  days: Map<number, DaySum>
  people: MPerson[]
  trips: MTrip[]
  /** 主题的顺序(DaySum.t 里的主题下标按这个) */
  themeKeys: string[]
  /** 各主题前 10% / 前 3% 的门槛(themeCuts) */
  cut90: number[]
  cut97: number[]
  /** 上一条 Recent Highlights 到哪一天(逻辑日);没有为 null */
  recentEnd: number | null
  /** 近 60 天上过架的回忆用过的照片:Recent Highlights 尽量不用(否则和"上个月"重合太多,上不了架) */
  recentlyUsed: Set<string>
}

/**
 * "少显示这样的"记在哪个键上(删除只删那一条,不影响别的):人物和"你和 TA"记在这个人身上(person:12,两种都少出),主题和带主题的大事件记在这个主题上(theme:theme:food),
 * 节日、常一起的人、常去的地方记在这个节日 / 这群人 / 这座城市上;其余(旅行、往年今日、季节、上个月、周末、年度、打破日常、没有主题的大事件)记在整个类型上
 */
export function feedbackKey(type: string, ref: string | null): string {
  if ((type === 'person' || type === 'with') && ref) return `person:${ref}`
  if ((type === 'theme' || type === 'event') && ref) return `theme:${ref}`
  if ((type === 'holiday' || type === 'group' || type === 'place') && ref) return `${type}:${ref}`
  return type
}

/** 从摘要里列出所有候选(不读照片) */
export function buildSpecs(inp: SpecInput): Spec[] {
  const { today, days } = inp
  const ready = today - M.RECENT_DAYS
  const t = dateOf(today)
  const tYear = t.getUTCFullYear()
  const dayNums = [...days.keys()].sort((a, b) => a - b)
  const nOf = (d: number) => days.get(d)?.n ?? 0
  const daysIn = (a: number, b: number) => dayNums.filter((d) => d >= a && d <= b && nOf(d) > 0)
  const total = (ds: number[]) => ds.reduce((s, d) => s + nOf(d), 0)
  const themeKey = (k: number) => inp.themeKeys[k] ?? ''
  const specs: Spec[] = []
  const add = (s: Omit<Spec, 'max' | 'key' | 'keep' | 'est'> & Partial<Pick<Spec, 'max' | 'key' | 'keep' | 'est'>>) =>
    specs.push({ max: M.N_MAX, key: '', keep: () => true, est: total(s.days), ...s })
  const bump = <K>(m: Map<K, Map<number, number>>, k: K, d: number, c: number) => {
    let x = m.get(k)
    if (!x) m.set(k, (x = new Map()))
    x.set(d, (x.get(d) ?? 0) + c)
  }
  const sumOf = (m: Map<number, number>) => [...m.values()].reduce((s, x) => s + x, 0)
  const sortedDays = (m: Map<number, number>) => [...m.keys()].sort((a, b) => a - b)

  type Mo = { id: string; day: number; n: number; sum: number; score: number; groups: number; start: number; end: number; city: string | null; novelty: number | null }
  const moments: Mo[] = []
  for (const d of dayNums)
    for (const m of days.get(d)!.m) moments.push({ id: m[0], day: d, n: m[1], sum: m[2], score: m[3], groups: m[4], start: m[5], end: m[6], city: m[7], novelty: m[8] })
  const momentById = new Map(moments.map((m) => [m.id, m]))

  // 旅行:已经结束的,≥ 12 张;标题沿用旅行的
  const tripDays = new Set<number>()
  for (const tr of inp.trips) {
    for (let d = tr.start; d <= tr.end; d++) tripDays.add(d)
    if (tr.ongoing || tr.end > ready) continue
    const ds = daysIn(tr.start, tr.end)
    if (total(ds) < M.TRIP_MIN) continue
    const ex = new Set(tr.excluded)
    add({
      id: `trip:${tr.id}`, type: 'trip', ref: tr.id, title: tr.title, subtitle: rangeLabel(tr.start, tr.end), days: ds, max: M.TRIP_N_MAX,
      keep: (p) => !ex.has(p.id), check: (ps) => (ps.length >= M.TRIP_MIN ? { ps } : null), key: [...ex].sort().join(','),
    })
  }

  // 往年今日:都只取过去某一年(不把几年拼在一起)。先找那年的这一天(只这一天)≥ 6 张、当天有显著性高于中位数的瞬间;
  // 不够再退到那年的这一周(前后 3 天,共 7 天)、这个月,这两种只取显著性高于中位数的瞬间。同一档几年都够就挑照片分总和最高的那年
  const scores = moments.map((m) => m.score).sort((a, b) => a - b)
  const median = scores.length ? scores[Math.floor(scores.length / 2)] : 0
  /** 过去几年里这个时间窗照片分总和最高的那一年(用到的日子);salient = 只取显著的瞬间里的照片;不够 6 张的年份不算 */
  const bestYear = (span: (y: number) => [number, number], salient: boolean): { ds: number[]; year: number } | null => {
    let best: { ds: number[]; year: number } | null = null
    let bestScore = -1
    for (let k = 1; k <= M.OTD_YEARS; k++) {
      const used: number[] = []
      let n = 0
      let sc = 0
      let any = false
      for (const d of daysIn(...span(tYear - k))) {
        const sm = days.get(d)!
        const sal = sm.m.filter((m) => m[3] > median && m[1] > 0)
        if (salient) {
          for (const m of sal) (n += m[1]), (sc += m[2])
          if (sal.length) used.push(d)
        } else {
          n += sm.n
          sc += sm.s
          any ||= sal.length > 0
          used.push(d)
        }
      }
      if ((!salient && !any) || n < M.OTD_MIN) continue
      if (sc > bestScore) (best = { ds: used, year: tYear - k }), (bestScore = sc)
    }
    return best
  }
  const around = (r: number) => (y: number): [number, number] => {
    const c = dayOfDate(y, t.getUTCMonth(), t.getUTCDate())
    return [c - r, c + r]
  }
  const stamp = `${tYear}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
  for (const w of ['d', 'w', 'm'] as const) {
    const hit = w === 'd' ? bestYear(around(0), false) : w === 'w' ? bestYear(around(3), true) : bestYear((y) => [dayOfDate(y, t.getUTCMonth(), 1), dayOfDate(y, t.getUTCMonth() + 1, 1) - 1], true)
    if (!hit) continue
    const { ds, year } = hit // 往回看的那一年(这一周跨了年也按这一年,不按第一张照片)
    const start = ds[0]
    const end = ds[ds.length - 1]
    const ago = tYear - year === 1 ? 'One Year Ago' : `${tYear - year} Years Ago`
    const title = w === 'd' ? 'On This Day' : w === 'w' ? `This Week in ${year}` : `${MONTH[t.getUTCMonth()]} ${year}`
    add({
      id: `otd:${stamp}`, type: 'otd', ref: null, title, subtitle: w === 'd' ? `${ago} · ${rangeLabel(start, end)}` : rangeLabel(start, end), days: ds, time: 1,
      keep: w === 'd' ? () => true : (p) => (momentById.get(p.moment)?.score ?? 0) > median, key: `${w}:${median}`,
    })
    break
  }

  // 人物 / 你和 TA / 常一起出现的人:按每天的"照片里有谁"数(只数已经过了 7 天的)
  const visible = new Set(inp.people.map((p) => p.id))
  const me = inp.people.find((p) => p.isMe)
  const named = new Set(inp.people.filter((p) => !p.isMe && p.name).map((p) => p.id))
  const perDay = new Map<number, Map<number, number>>() // 人 → 天 → 张数
  const withDay = new Map<number, Map<number, number>>() // 人 → 天 → 和你同框的张数
  const comboDay = new Map<string, Map<number, number>>() // "1,5" → 天 → 张数
  const firstNamed = (ids: number[]) => ids.filter((id) => named.has(id)).slice(0, 6)
  for (const d of dayNums) {
    if (d > ready) break
    for (const [key, c] of Object.entries(days.get(d)!.f)) {
      const ids = key.split(',').map(Number)
      for (const id of ids) if (visible.has(id)) bump(perDay, id, d, c)
      if (me && ids.includes(me.id)) for (const id of ids) if (id !== me.id && visible.has(id)) bump(withDay, id, d, c)
      const xs = firstNamed(ids)
      for (let i = 0; i < xs.length; i++)
        for (let j = i + 1; j < xs.length; j++) {
          bump(comboDay, `${xs[i]},${xs[j]}`, d, c)
          for (let l = j + 1; l < xs.length; l++) bump(comboDay, `${xs[i]},${xs[j]},${xs[l]}`, d, c)
        }
    }
  }
  for (const person of inp.people) {
    if (person.isMe) continue
    const id = person.id
    const name = person.name ?? 'Unnamed'
    const keep = (p: SPhoto) => p.day <= ready && p.persons.includes(id)
    const bonus = (p: SPhoto) => 0.2 * Math.min(1, (p.area.get(id) ?? 0) / 0.05) - 0.05 * Math.min(4, Math.max(0, p.faces - 1))
    const dm = perDay.get(id)
    if (dm) {
      const ds = sortedDays(dm)
      const n = sumOf(dm)
      if (n >= M.PERSON_GROUPS && ds.length >= M.PERSON_DAYS) {
        const start = ds[0]
        const end = ds[ds.length - 1]
        add({ id: `person:${id}`, type: 'person', ref: String(id), title: name, subtitle: yearOf(start) === yearOf(end) ? String(yearOf(start)) : 'Over the Years', days: ds, person: id, keep, bonus, est: n })
        // 第二条:照片最多的那一年(跨了几年才有)
        if (yearOf(start) !== yearOf(end)) {
          const byYear = new Map<number, number[]>()
          for (const d of ds) byYear.set(yearOf(d), [...(byYear.get(yearOf(d)) ?? []), d])
          let year = 0
          let yn = -1
          for (const [y, yds] of byYear) {
            const c = yds.reduce((s, d) => s + dm.get(d)!, 0)
            if (c > yn) (year = y), (yn = c)
          }
          const yds = byYear.get(year)!
          if (yn >= M.PERSON_GROUPS && yds.length >= M.PERSON_DAYS)
            add({ id: `person:${id}:${year}`, type: 'person', ref: String(id), title: name, subtitle: String(year), days: yds, person: id, keep: (p) => keep(p) && yearOf(p.day) === year, bonus, est: yn })
        }
      }
    }
    const wm = me ? withDay.get(id) : undefined
    if (me && wm && sumOf(wm) >= M.WITH_GROUPS) {
      const ds = sortedDays(wm)
      add({
        id: `with:${id}`, type: 'with', ref: String(id), title: `You and ${name}`, subtitle: yearsLabel(ds[0], ds[ds.length - 1]), days: ds, person: id,
        keep: (p) => keep(p) && p.persons.includes(me.id), bonus, est: sumOf(dm ?? wm), key: `me:${me.id}`,
      })
    }
  }
  // 常一起出现的人:有名字的 2~3 个人(不算你)同框 ≥ 12 张、≥ 3 天;三个人的够多(≥ 两人的 60%)就不再单出这两个人的;最多 8 组
  {
    const ok = [...comboDay].map(([k, dm]) => ({ k, ids: k.split(','), n: sumOf(dm), ds: sortedDays(dm) })).filter((g) => g.n >= M.GROUP_MIN && g.ds.length >= M.GROUP_DAYS)
    const groups = ok
      .filter((g) => g.ids.length === 3 || !ok.some((h) => h.ids.length === 3 && g.ids.every((x) => h.ids.includes(x)) && h.n >= g.n * 0.6))
      .sort((a, b) => b.n - a.n || (a.k < b.k ? -1 : 1))
      .slice(0, M.GROUP_MAX)
    const nameOf = new Map(inp.people.map((p) => [String(p.id), p.name ?? '']))
    for (const g of groups) {
      const ids = g.ids.map(Number)
      const names = g.ids.map((x) => nameOf.get(x)!)
      add({
        id: `group:${g.k}`, type: 'group', ref: g.k, title: names.length === 2 ? `${names[0]} & ${names[1]}` : `${names[0]}, ${names[1]} & ${names[2]}`,
        subtitle: yearsLabel(g.ds[0], g.ds[g.ds.length - 1]), days: g.ds, person: ids[0], est: sumOf(perDay.get(ids[0]) ?? new Map()),
        keep: (p) => {
          if (p.day > ready) return false
          const xs = firstNamed(p.persons)
          return ids.every((id) => xs.includes(id))
        },
        bonus: (p) => -0.05 * Math.min(4, Math.max(0, p.faces - names.length)),
      })
    }
  }

  // 大事件:单个瞬间 ≥ 15 个重复组、≥ 2 小时、显著性前 10%;或者瞬间里多数照片是生日、演唱会这类主题。旅行里的不单独出(旅行回忆管)
  const p90 = scores.length ? scores[Math.min(scores.length - 1, Math.floor(scores.length * M.EVENT_PCT))] : 1
  const eventMoments = new Set<string>()
  for (const d of dayNums) {
    if (d > ready || tripDays.has(d)) continue
    const sm = days.get(d)!
    const counts = sm.m.map(() => new Map<number, number>())
    for (const [i, k, sim] of sm.t) if (i >= 0 && EVENT_TITLE[themeKey(k)] && sim >= inp.cut90[k]) counts[i].set(k, (counts[i].get(k) ?? 0) + 1)
    sm.m.forEach(([mid, n, , score, groups, start, end, city], i) => {
      let theme = -1
      let kc = 0
      for (const [k, c] of counts[i]) if (c > kc || (c === kc && k < theme)) (theme = k), (kc = c)
      const themed = theme >= 0 && n >= M.EVENT_THEME_MIN && kc >= n * M.EVENT_THEME_SHARE
      const big = groups >= M.EVENT_GROUPS && end - start >= M.EVENT_MS && score >= p90
      if ((!themed && !big) || n < M.N_MIN) return
      const tk = themed ? themeKey(theme) : null
      const title = tk ? EVENT_TITLE[tk] : (city ?? rangeLabel(d, d))
      const subtitle = tk ? (city ? `${city} · ${rangeLabel(d, d)}` : rangeLabel(d, d)) : title === city ? rangeLabel(d, d) : null
      add({ id: `event:${mid}`, type: 'event', ref: tk, title, subtitle, days: [d], keep: (p) => p.moment === mid, est: n })
      eventMoments.add(mid)
    })
  }

  // 主题:某个主题的前 3% 照片(而且最像的就是这个主题)≥ 12 张、分布在 ≥ 6 天,按年
  const byTheme = new Map<string, Map<number, number>>() // "主题下标|年" → 天 → 张数
  for (const d of dayNums) {
    if (d > ready) break
    for (const [, k, sim] of days.get(d)!.t) if (THEME_TITLE[themeKey(k)] && sim >= inp.cut97[k]) bump(byTheme, `${k}|${yearOf(d)}`, d, 1)
  }
  for (const [kk, dm] of byTheme) {
    const [k, year] = kk.split('|').map(Number)
    const n = sumOf(dm)
    if (n < M.THEME_MIN || dm.size < M.THEME_DAYS) continue
    const key = themeKey(k)
    const cut = inp.cut97[k]
    add({ id: `theme:${key.slice(6)}:${year}`, type: 'theme', ref: key, title: THEME_TITLE[key], subtitle: String(year), days: sortedDays(dm), keep: (p) => p.best === k && p.sim >= cut && p.day <= ready, key: `cut:${cut}`, est: total(sortedDays(dm)) })
  }

  // 季节:过完了的季节里参与的照片 ≥ 40 张
  const bySeason = new Map<string, number[]>()
  for (const d of dayNums) {
    if (!nOf(d)) continue
    const s = seasonOf(d)
    if (seasonRange(s.year, s.s)[1] > ready) continue
    const k = `${s.year}-${s.s}`
    bySeason.set(k, [...(bySeason.get(k) ?? []), d])
  }
  for (const [k, ds] of bySeason) {
    const [year, s] = k.split('-').map(Number)
    if (total(ds) >= M.SEASON_MIN) add({ id: `season:${year}-${SEASONS[s].toLowerCase()}`, type: 'season', ref: null, title: `${SEASONS[s]} ${s === 3 ? `${year}–${String(year + 1).slice(2)}` : year}`, subtitle: null, days: ds })
  }

  // 上个月(补位):只在每月头 7 天
  if (t.getUTCDate() <= M.MONTH_FIRST_DAYS) {
    const lastMonth = new Date(Date.UTC(tYear, t.getUTCMonth() - 1, 1))
    const ds = daysIn(dayOfDate(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth(), 1), dayOfDate(tYear, t.getUTCMonth(), 1) - 1)
    if (total(ds) >= M.MONTH_MIN)
      add({ id: `month:${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, '0')}`, type: 'month', ref: null, title: MONTH[lastMonth.getUTCMonth()], subtitle: String(lastMonth.getUTCFullYear()), days: ds, time: 0.6 })
  }

  // Recent Highlights:最近几周最好的照片。结束日对齐到上一个星期日(id 一周才变一次),从上一条结束的第二天开始(最多往回 6 周);
  // 满 3 周、≥ 20 张才出,所以大约每 3~6 周一条。和"上个月"可以同时有
  {
    const end = ready - ((dateOf(ready).getUTCDay() + 7) % 7) // 星期日 getUTCDay = 0
    const start = Math.max(end - M.RECENT_MAX_DAYS + 1, inp.recentEnd !== null ? inp.recentEnd + 1 : -Infinity)
    const ds = daysIn(start, end)
    const used = inp.recentlyUsed
    if (end - start + 1 >= M.RECENT_MIN_DAYS && total(ds) >= M.RECENT_PHOTOS)
      add({
        id: `recent:${end}`, type: 'recent', ref: null, title: 'Recent Highlights', subtitle: null, days: ds, time: 0.5, key: `used:${hash([...used].sort().join(','))}`,
        check: (ps) => {
          const fresh = ps.filter((p) => !used.has(p.id))
          const out = fresh.length >= M.RECENT_PHOTOS ? fresh : ps
          return out.length >= M.RECENT_PHOTOS ? { ps: out, subtitle: rangeLabel(Math.min(...out.map((p) => p.day)), end) } : null
        },
      })
  }

  // 节日:每年的那一次 ≥ 8 张(只有一天的 ≥ 6 张);再加一条"历年的这个节日"。今年的这个节日快到了(前 7 天到过完 3 天)时令记 1
  const firstDay = dayNums.find((d) => nOf(d) > 0)
  const firstYear = yearOf(Math.min(firstDay ?? today, today))
  for (const h of HOLIDAYS) {
    const occ = [tYear - 1, tYear, tYear + 1].map((y) => h.span(y)).find((sp) => sp && today >= sp[0] - M.HOLIDAY_BEFORE && today <= sp[1] + M.HOLIDAY_AFTER)
    const time = occ ? 1 : undefined
    const years: [number, number[], boolean][] = []
    for (let y = firstYear; y <= tYear; y++) {
      const sp = h.span(y)
      if (!sp || sp[1] > ready) continue
      const ds = daysIn(sp[0], sp[1])
      if (ds.length) years.push([y, ds, sp[0] === sp[1]])
    }
    for (const [y, ds, oneDay] of years) if (total(ds) >= (oneDay ? M.HOLIDAY_DAY_MIN : M.HOLIDAY_MIN)) add({ id: `holiday:${h.key}:${y}`, type: 'holiday', ref: h.key, title: h.title, subtitle: String(y), days: ds, time })
    const many = years.filter(([, ds]) => total(ds) >= M.HOLIDAY_YEAR_MIN)
    const all = many.flatMap(([, ds]) => ds)
    if (many.length >= 2 && total(all) >= M.HOLIDAY_YEARS_MIN) add({ id: `holiday:${h.key}`, type: 'holiday', ref: h.key, title: h.title, subtitle: `${many[0][0]} – ${many[many.length - 1][0]}`, days: all, time })
  }

  // 周末:周六、周日两天都有(各 ≥ 3 张)、一共 ≥ 15 张、≥ 2 个瞬间,不在旅行里;按最好的 10 张的平均分留 8 个
  {
    const weekends: { sat: number; q: number }[] = []
    for (const sat of dayNums) {
      if (dateOf(sat).getUTCDay() !== 6 || sat + 1 > ready || tripDays.has(sat) || tripDays.has(sat + 1)) continue
      const a = days.get(sat)!
      const b = days.get(sat + 1)
      if (!b || a.n < M.WEEKEND_DAY_MIN || b.n < M.WEEKEND_DAY_MIN || a.n + b.n < M.WEEKEND_MIN) continue
      if ([...a.m, ...b.m].filter((m) => m[1] > 0).length < 2) continue
      const best = [...a.top, ...b.top].sort((x, y) => y - x).slice(0, 10)
      weekends.push({ sat, q: best.reduce((s, x) => s + x, 0) / best.length })
    }
    for (const { sat } of weekends.sort((a, b) => b.q - a.q || a.sat - b.sat).slice(0, M.WEEKEND_TOP)) {
      const cities = new Map<string, number>()
      const themes = new Map<string, number>()
      let n = 0
      for (const d of [sat, sat + 1]) {
        const sm = days.get(d)!
        n += sm.n
        for (const [c, k] of Object.entries(sm.c)) cities.set(c, (cities.get(c) ?? 0) + k)
        for (const [, k, sim] of sm.t) if (WEEKEND_THEME[themeKey(k)] && sim >= inp.cut90[k]) themes.set(themeKey(k), (themes.get(themeKey(k)) ?? 0) + 1)
      }
      const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] ?? [null, 0]
      const [city, cn] = top(cities)
      const [theme, tn] = top(themes)
      const title =
        theme && tn >= n * M.WEEKEND_THEME_SHARE ? `Weekend ${WEEKEND_THEME[theme]}`
        : city && cn >= n * M.WEEKEND_CITY_SHARE ? `Weekend in ${city}`
        : theme && tn >= n * M.WEEKEND_THEME_WEAK ? `Weekend ${WEEKEND_THEME[theme]}`
        : city ? `Weekend in ${city}`
        : 'A Weekend to Remember'
      add({ id: `weekend:${sat}`, type: 'weekend', ref: null, title, subtitle: rangeLabel(sat, sat + 1), days: [sat, sat + 1] })
    }
  }

  // 年度回顾:过完了的一年 ≥ 80 张(今年的 12 月 15 日以后也出);今年的在 12 月、去年的在 1 月时令记 1
  {
    const byYear = new Map<number, number[]>()
    for (const d of dayNums) if (d <= ready && nOf(d)) byYear.set(yearOf(d), [...(byYear.get(yearOf(d)) ?? []), d])
    for (const [y, ds] of byYear) {
      const done = dayOfDate(y, 11, 31) <= ready || (y === tYear && t.getUTCMonth() === 11 && t.getUTCDate() >= 15)
      if (!done || total(ds) < M.YEAR_MIN) continue
      const time = (y === tYear && t.getUTCMonth() === 11) || (y === tYear - 1 && t.getUTCMonth() === 0) ? 1 : 0
      add({ id: `year:${y}`, type: 'year', ref: null, title: `Best of ${y}`, subtitle: null, days: ds, max: M.TRIP_N_MAX, time })
    }
  }

  // 常去的地方:常住地(拍照天数最多的城市)以外的城市去过 ≥ 3 次(中间隔开超过 1 天算两次)、≥ 20 张
  {
    const byCity = new Map<string, Map<number, number>>()
    for (const d of dayNums) {
      if (d > ready) break
      for (const [c, k] of Object.entries(days.get(d)!.c)) bump(byCity, c, d, k)
    }
    const home = [...byCity].sort((a, b) => b[1].size - a[1].size || sumOf(b[1]) - sumOf(a[1]) || (a[0] < b[0] ? -1 : 1))[0]?.[0]
    for (const [city, dm] of byCity) {
      if (city === home || sumOf(dm) < M.PLACE_MIN) continue
      const ds = sortedDays(dm)
      const visits = ds.filter((d, i) => i === 0 || d - ds[i - 1] > 1).length
      if (visits >= M.PLACE_VISITS) add({ id: `place:${city}`, type: 'place', ref: city, title: city, subtitle: yearsLabel(ds[0], ds[ds.length - 1]), days: ds, keep: (p) => p.city === city && p.day <= ready })
    }
  }

  // 打破日常:≥ 6 张的瞬间(不在旅行里、不是大事件)里新鲜度(到近 90 天其他瞬间的距离)前 10% 的;只留最新鲜的 10 个。
  // 百分位只在够张数的瞬间里算:只有一两张的瞬间新鲜度忽高忽低,放进来会把门槛抬到够张数的瞬间都过不了
  {
    const nov = moments.filter((m) => m.novelty !== null && m.day <= ready && !tripDays.has(m.day) && !eventMoments.has(m.id) && m.n >= M.NOVEL_MIN)
    const sorted = nov.map((m) => m.novelty!).sort((a, b) => a - b)
    const cut = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * M.NOVEL_PCT))] : Infinity
    for (const m of nov.filter((m) => m.novelty! >= cut).sort((a, b) => b.novelty! - a.novelty!).slice(0, M.NOVEL_TOP))
      add({ id: `novel:${m.id}`, type: 'novel', ref: null, title: 'Something New', subtitle: m.city ? `${m.city} · ${rangeLabel(m.day, m.day)}` : rangeLabel(m.day, m.day), days: [m.day], keep: (p) => p.moment === m.id, est: m.n })
  }

  return specs
}

/** 签名:用到的那几天的指纹、条件(门槛、移出的照片……)、张数上限;和上次一样就沿用上次选的照片 */
export function specSig(s: Spec, fps: Map<number, string>, excluded?: Set<string>): string {
  return hash([SIG_V, s.type, s.key, s.max, s.person ?? '', s.days.map((d) => `${d}:${fps.get(d) ?? ''}`).join(','), excluded ? [...excluded].sort().join(',') : ''].join('#'))
}

/** 读进来的照片(按 days 或 person 读的)→ 这条候选的照片(你移出的去掉);凑不够条件的返回 null */
export function poolFor(s: Spec, photos: SPhoto[], excluded?: Set<string>): { ps: SPhoto[]; subtitle: string | null } | null {
  let ps = photos.filter(s.keep)
  let subtitle = s.subtitle
  if (s.check) {
    const r = s.check(ps)
    if (!r) return null
    ps = r.ps
    if (r.subtitle !== undefined) subtitle = r.subtitle
  }
  if (excluded) ps = ps.filter((p) => !excluded.has(p.id))
  return ps.length ? { ps, subtitle } : null
}

/** 存起来的打分材料:[照片质量(前 10 张平均), 瞬间显著性(最高的), 跨度, 自动挑的封面] */
export type MemoryStats = [number, number, number, string]

/** 选好的照片 → 打分材料(封面:照片(不是视频)里 val 最高的;人物回忆含脸大的加分) */
export function statsOf(chosen: MPhoto[], val: (p: MPhoto) => number, momentScore: (id: string) => number): MemoryStats | null {
  if (!chosen.length) return null
  const stills = chosen.filter((p) => !p.video)
  const cover = (stills.length ? stills : chosen).reduce((a, b) => (val(b) > val(a) ? b : a))
  const top10 = chosen.map((p) => p.score).sort((a, b) => b - a).slice(0, 10)
  const moments = new Set(chosen.map((p) => p.moment))
  return [
    r4(top10.reduce((s, x) => s + x, 0) / top10.length),
    r4(Math.max(0, ...[...moments].map(momentScore))),
    r4(Math.log1p(moments.size) + Math.log1p(new Set(chosen.map((p) => p.day)).size)),
    cover.id,
  ]
}

/**
 * 回忆分(10.2):0.35 照片质量 + 0.25 瞬间显著性 + 0.2 跨度(在全部候选里的百分位)+ 0.2 时令,再乘类型先验和你的反馈权重
 */
export function scoreAll(items: { id: string; type: string; ref: string | null; time: number; stats: MemoryStats }[], weights: Record<string, number>): Map<string, number> {
  const spans = items.map((c) => c.stats[2]).sort((a, b) => a - b)
  const spanPct = (x: number) => (spans.length > 1 ? spans.filter((s) => s < x).length / (spans.length - 1) : 0.5)
  return new Map(
    items.map((c) => {
      const [quality, salience, span] = c.stats
      return [c.id, Math.round((0.35 * quality + 0.25 * salience + 0.2 * spanPct(span) + 0.2 * c.time) * (M.PRIOR[c.type] ?? 1) * (weights[feedbackKey(c.type, c.ref)] ?? 1) * 1000) / 1000]
    }),
  )
}

// ---------- 上架(10.4) ----------

export type Existing = { id: string; type: string; ref: string | null; status: string; shownAt: number | null; assets: string[] }

const jaccard = (a: Set<string>, b: string[]) => {
  let inter = 0
  for (const x of b) if (a.has(x)) inter++
  const union = a.size + b.length - inter
  return union ? inter / union : 0
}

/**
 * 今天上哪几条(id 列表,按上架先后)。至少隔 2 天上 1 条(不设在架上限);同类型 7 天内不重复;同一个人 14 天内最多 1 次;
 * 同一条 180 天后才能再上;和近 60 天上过的照片重合 > 0.3 跳过;隐藏的不上。从来没上过(第一次)一次上 SEED 条。
 */
export function shelve(cands: Candidate[], existing: Existing[], now: number): string[] {
  const byId = new Map(existing.map((e) => [e.id, e]))
  const shown = existing.filter((e) => e.status === 'shown' && e.shownAt != null)
  const first = shown.length === 0
  const want = first ? M.SEED : 1
  if (!first && shown.some((e) => now - e.shownAt! < M.GAP_DAYS * DAY_MS - 4 * 3_600_000)) return [] // 前两天上过了(留 4 小时余量:cron 每天时间差一点也不会多等一天)
  const recent = shown.filter((e) => now - e.shownAt! < M.OVERLAP_DAYS * DAY_MS).map((e) => ({ type: e.type, ref: e.ref, at: e.shownAt!, set: new Set(e.assets) }))
  const out: string[] = []
  const ok = (c: Candidate) => {
    const e = byId.get(c.id)
    if (e?.status === 'hidden') return false
    if (e?.status === 'shown' && e.shownAt != null && now - e.shownAt < M.RESHOW_DAYS * DAY_MS) return false
    if (c.score < M.MIN_SCORE) return false
    for (const r of recent) {
      if (!first && r.type === c.type && now - r.at < M.TYPE_COOLDOWN_DAYS * DAY_MS) return false
      if (c.ref && r.ref === c.ref && (c.type === 'person' || c.type === 'with') && now - r.at < M.PERSON_COOLDOWN_DAYS * DAY_MS) return false
      if (jaccard(r.set, c.assets) > M.OVERLAP_MAX) return false
    }
    // 第一次一次上几条:每种类型 1 条
    if (first && out.filter((id) => cands.find((x) => x.id === id)?.type === c.type).length >= 1) return false
    return true
  }
  for (const c of [...cands].sort((a, b) => b.score - a.score)) {
    if (out.length >= want) break
    if (!ok(c)) continue
    out.push(c.id)
    recent.push({ type: c.type, ref: c.ref, at: now, set: new Set(c.assets) })
  }
  return out
}
