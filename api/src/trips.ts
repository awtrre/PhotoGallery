// Trips(README「算法」)。纯计算,不碰 D1。
// summarizeDays:一天的照片 → 日摘要(9.1),跟着派生计算的脏日期增量刷新;detectTrips:只在日摘要上连出旅行、起名(9.2~9.5)。
// 判定用所有照片(含截图、票据、文档);计数和封面只用摄影类(大类不是截图 / 文档 / 录屏)。

export const T = {
  HOME_WINDOW: 90, // 常驻地:±90 天里
  HOME_MIN_DAYS: 6, // 出现过 ≥ 6 天的城市都算(可以有好几个)
  FREQ_WINDOW: 182, // 常去的地方:过去 182 天里(只往前看)
  FREQ_MIN_TRIPS: 4, // 在 ≥ 4 段不同行程中出现
  AWAY_KM: 80,
  HOME_KM: 30,
  GAP: 2, // 相邻两天之间最多隔几个不确定天
  GAP_ABROAD: 5,
  MIN_PHOTOS: 8, // 跨夜旅行至少几张摄影类照片
  DAY_TRIP_KM: 150, // 当天往返:离常驻地 ≥ 150km
  DAY_TRIP_PHOTOS: 15,
  BURST_MIN: 6, // 像在旅行:当天 ≥ 6 张
  BURST_RATIO: 2, // 且 ≥ 近 30 天日均的 2 倍
  BURST_SCENERY: 0.5, // 且风景 + 城市占一半以上
  TITLE_SHARE: 0.75, // 标题:≤ 2 个地方拿到 ≥ 75% 的票
  ONGOING_DAYS: 2,
  HOME_TZ: 480,
  HOME_COUNTRY: '中国', // 国家这一级只在出国时用
}

export const EXCLUDED = ['截图', '文档', '录屏']
const TICKET = /机票|登机|火车票|高铁|乘车信息|行程单|酒店/

/** 一张照片里日摘要要用的 */
export type TripPhoto = {
  id: string
  day: number
  t: number // 拍摄时间(找当天最后到的城市)
  lat: number | null
  lon: number | null
  country: string | null
  province: string | null
  city: string | null // place,没有就用 province
  tz: number | null // 只有 EXIF 来的时区才填
  cat: string | null
  ticket: boolean
  score: number | null // 照片分(参与的每组代表才有)
}

/** 当天到过的一个城市:[城市, 省, 国家, 张数, 平均纬度, 平均经度] */
export type DayPlace = [string, string | null, string | null, number, number, number]

/** 日摘要(9.1) */
export type DaySummary = {
  day: number
  photos: number
  shots: number
  scenery: number
  abroad: boolean
  ticket: boolean
  last: string | null // 当天最后到的城市
  cover: string | null
  coverScore: number | null
  places: DayPlace[]
}

export type DetectedTrip = {
  start: number
  end: number
  status: 'trip' | 'suspected'
  title: string | null
  places: string[] // 一路到过的城市(按到达先后)
  count: number // 摄影类照片数
  cover: string | null
  ongoing: boolean
}

const km = (a: number, b: number, c: number, d: number) => {
  const r = Math.PI / 180
  const x = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(x))
}
const isPhoto = (cat: string | null) => !!cat && !EXCLUDED.includes(cat)
/** 标题里去掉"市""省"(江门市 → 江门,广东省 → 广东);自治州、地区这些保留 */
export const shortPlace = (s: string) => s.replace(/(市|省)$/, '') || s

/** 票据标签里有没有车票 / 机票 / 酒店 */
export const isTicket = (docKinds: string | null, tags: string | null) => !!docKinds?.split('|').includes('receipt') && TICKET.test(tags ?? '')

/** 一批照片 → 每天一行日摘要(只有照片的天才有) */
export function summarizeDays(photos: TripPhoto[]): DaySummary[] {
  const byDay = new Map<number, TripPhoto[]>()
  for (const p of photos) {
    const l = byDay.get(p.day)
    if (l) l.push(p)
    else byDay.set(p.day, [p])
  }
  return [...byDay].map(([day, ps]) => {
    const cities = new Map<string, DayPlace>()
    let last: TripPhoto | null = null
    let cover: TripPhoto | null = null
    for (const p of ps) {
      if (isPhoto(p.cat) && p.score !== null && (!cover || p.score > cover.score!)) cover = p
      if (p.lat === null || p.lon === null || !p.city) continue
      const c = cities.get(p.city) ?? [p.city, p.province, p.country, 0, 0, 0]
      c[3]++
      c[4] += p.lat
      c[5] += p.lon
      cities.set(p.city, c)
      if (!last || p.t > last.t) last = p
    }
    const places = [...cities.values()].map((c): DayPlace => [c[0], c[1], c[2], c[3], c[4] / c[3], c[5] / c[3]])
    if (!cover) cover = ps.find((p) => isPhoto(p.cat)) ?? null
    return {
      day,
      photos: ps.length,
      shots: ps.filter((p) => isPhoto(p.cat)).length,
      scenery: ps.filter((p) => p.cat === '风景' || p.cat === '城市').length,
      abroad: ps.some((p) => p.tz !== null && p.tz !== 0 && p.tz !== T.HOME_TZ),
      ticket: ps.some((p) => p.ticket),
      last: last?.city ?? null,
      cover: cover?.id ?? null,
      coverScore: cover?.score ?? null,
      places,
    }
  })
}

type State = 'away' | 'home' | 'burst' | 'unk'
type DayState = { s: State; far: number; abroad: boolean; located: boolean }
type Vote = { city: string; province: string | null; country: string | null; far: number }

/** 9.5 标题:用最少的地名说清楚大部分日子在哪。votes 按天的先后 */
export function titleOf(votes: Vote[]): string | null {
  if (!votes.length) return null
  const levels: ((v: Vote) => string | null)[] = [(v) => v.city, (v) => v.province, (v) => (v.country && v.country !== T.HOME_COUNTRY ? v.country : null)]
  for (const key of levels) {
    const n = new Map<string, { n: number; first: number }>()
    votes.forEach((v, i) => {
      const k = key(v)
      if (!k) return
      const e = n.get(k)
      if (e) e.n++
      else n.set(k, { n: 1, first: i })
    })
    const top = [...n].sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first)
    const need = T.TITLE_SHARE * votes.length
    if (top[0] && top[0][1].n >= need) return shortPlace(top[0][0])
    if (top[1] && top[0][1].n + top[1][1].n >= need)
      return [top[0], top[1]]
        .sort((a, b) => a[1].first - b[1].first)
        .map((x) => shortPlace(x[0]))
        .join(' · ')
  }
  // 跨了三个以上省:第一站 · 离常驻地最远的一站
  const first = votes[0].city
  const far = votes.reduce((m, v) => (v.far > m.far ? v : m)).city
  const other = far !== first ? far : votes[votes.length - 1].city
  return other !== first ? `${shortPlace(first)} · ${shortPlace(other)}` : shortPlace(first)
}

export function detectTrips(days: DaySummary[], today: number): DetectedTrip[] {
  const byDay = new Map(days.filter((d) => d.photos > 0).map((d) => [d.day, d]))
  const dayList = [...byDay.keys()].sort((a, b) => a - b)
  if (!dayList.length) return []
  const cnt = (d: number) => byDay.get(d)?.photos ?? 0

  // 城市中心(带坐标照片的平均)、每个城市出现在哪些天
  const center = new Map<string, { lat: number; lon: number; n: number }>()
  const cityDays = new Map<string, number[]>()
  for (const d of dayList)
    for (const [city, , , n, lat, lon] of byDay.get(d)!.places) {
      const c = center.get(city) ?? { lat: 0, lon: 0, n: 0 }
      c.lat += lat * n
      c.lon += lon * n
      c.n += n
      center.set(city, c)
      const l = cityDays.get(city)
      if (l) l.push(d)
      else cityDays.set(city, [d])
    }
  for (const c of center.values()) {
    c.lat /= c.n
    c.lon /= c.n
  }

  const rawHomes = (t: number) => {
    const out: string[] = []
    for (const [c, ds] of cityDays) if (ds.filter((d) => Math.abs(d - t) <= T.HOME_WINDOW).length >= T.HOME_MIN_DAYS) out.push(c)
    return out
  }
  const homeCache = new Map<number, string[]>()
  const autoHomes = (t: number) => {
    const hit = homeCache.get(t)
    if (hit) return hit
    let h = rawHomes(t)
    for (let k = 1; !h.length && k < 400; k++) {
      h = rawHomes(t + k)
      if (!h.length) h = rawHomes(t - k)
    }
    homeCache.set(t, h)
    return h
  }
  const dist = (lat: number, lon: number, homes: string[]) => {
    let m = Infinity
    for (const h of homes) {
      const c = center.get(h)
      if (c) m = Math.min(m, km(lat, lon, c.lat, c.lon))
    }
    return m
  }
  const avg30 = (d: number) => {
    let s = 0
    for (let i = d - 30; i < d; i++) s += cnt(i)
    return s / 30
  }

  // 9.3 每一天的证据
  const status = (d: number, homes: string[]): DayState => {
    const s = byDay.get(d)!
    let total = 0
    let awayN = 0
    let home = false
    let far = 0
    for (const [, , , n, lat, lon] of s.places) {
      const x = dist(lat, lon, homes)
      total += n
      if (x > T.AWAY_KM) {
        awayN += n
        if (Number.isFinite(x)) far = Math.max(far, x)
      }
      if (x <= T.HOME_KM) home = true
    }
    const away = s.abroad || (awayN > 0 && (!home || awayN >= total / 2)) || (!total && s.ticket)
    const burst = !home && s.photos >= T.BURST_MIN && s.photos >= T.BURST_RATIO * avg30(d) && s.scenery / s.photos >= T.BURST_SCENERY
    return { s: away ? 'away' : home ? 'home' : burst ? 'burst' : 'unk', far, abroad: s.abroad, located: awayN > 0 }
  }

  // 9.4 连成一段:在外天和像在旅行的天,中间隔的不确定天 ≤ 2(出国 ≤ 5),在家天断开
  type Seg = { start: number; end: number; abroad: boolean; last: number }
  const connect = (homesAt: (d: number) => string[]) => {
    const st = new Map<number, DayState>(dayList.map((d) => [d, status(d, homesAt(d))]))
    const segs: Seg[] = []
    let cur: Seg | null = null
    for (const d of dayList) {
      const s = st.get(d)!
      if (s.s === 'away' || s.s === 'burst') {
        const gap = cur && (cur.abroad || s.abroad) ? T.GAP_ABROAD : T.GAP
        if (cur && d - cur.end - 1 <= gap) {
          cur.end = d
          cur.abroad ||= s.abroad
        } else {
          if (cur) segs.push(cur)
          cur = { start: d, end: d, abroad: s.abroad, last: d }
        }
        cur.last = d
      } else if (s.s === 'home' && cur) {
        segs.push(cur)
        cur = null
      }
    }
    if (cur) segs.push(cur)
    return { segs, st }
  }

  const describe = (g: Seg, st: Map<number, DayState>, homesAt: (d: number) => string[]) => {
    const homes = new Set(homesAt(g.start))
    let shots = 0
    let cover: DaySummary | null = null
    let far = 0
    let located = false
    const votes: Vote[] = []
    const stops: string[] = []
    for (let d = g.start; d <= g.end; d++) {
      const s = byDay.get(d)
      if (!s) continue
      shots += s.shots
      if (s.cover && (!cover || (s.coverScore ?? -1) > (cover.coverScore ?? -1))) cover = s
      const ds = st.get(d)
      if (ds) far = Math.max(far, ds.far)
      if (ds?.located) located = true
      // 每天投给当天最后到的城市(常驻地不算)
      const p = s.last ? s.places.find((x) => x[0] === s.last) : undefined
      if (p && !homes.has(p[0])) {
        votes.push({ city: p[0], province: p[1], country: p[2], far: dist(p[4], p[5], [...homes]) })
        if (stops[stops.length - 1] !== p[0]) stops.push(p[0])
      }
    }
    const n = g.end - g.start + 1
    const ok = n >= 2 ? shots >= T.MIN_PHOTOS : far >= T.DAY_TRIP_KM && shots >= T.DAY_TRIP_PHOTOS
    const title = located ? titleOf(votes) : null
    const trip: DetectedTrip = {
      start: g.start,
      end: g.end,
      // 没有带坐标的在外天(只有像在旅行、票据、时区):不起名,等你确认
      status: title ? 'trip' : 'suspected',
      title,
      places: [...new Set(stops)].map(shortPlace),
      count: shots,
      cover: cover?.cover ?? null,
      ongoing: today - g.last < T.ONGOING_DAYS,
    }
    return { trip, ok, cities: new Set(votes.map((v) => v.city)), start: g.start }
  }

  // 第一遍:只按常驻地规则
  const p1 = connect(autoHomes)
  const t1 = p1.segs.map((g) => describe(g, p1.st, autoHomes)).filter((t) => t.ok && t.trip.status === 'trip')
  // 第二遍:到这一天为止、过去 182 天里开始的 ≥ 4 段不同行程中出现过的城市补进常驻地,不再迭代。
  // 只往前看:前三次还是旅行,第 4 次起才算常去;后来又去不会把以前的旅行取消
  const homes2 = (d: number) => {
    const h = new Set(autoHomes(d))
    const c = new Map<string, number>()
    for (const t of t1) if (t.start <= d && d - t.start <= T.FREQ_WINDOW) for (const x of t.cities) c.set(x, (c.get(x) ?? 0) + 1)
    for (const [x, k] of c) if (k >= T.FREQ_MIN_TRIPS) h.add(x)
    return [...h]
  }
  const p2 = connect(homes2)
  return p2.segs.map((g) => describe(g, p2.st, homes2)).filter((t) => t.ok).map((t) => t.trip)
}
