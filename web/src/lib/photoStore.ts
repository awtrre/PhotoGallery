import { useSyncExternalStore } from 'react'
import type { AlbumSummary, Bucket, Item, Location, Person, TimelineSource } from '../api/types'
import { readJSON } from './cache'
import { onOutboxQueued, onOutboxSettled, pendingOps, type OutboxOp } from '../api/outbox'

// ---------------------------------------------------------------------------
// 本地照片库:所有照片的资料存在 IndexedDB 里,Library、Favorites、Archive、相册、Media Types、Utilities 这些瀑布流
// 都在本地筛选、排序、分月(和后端 timelineRoutes 的口径一模一样),进去不用等网络。
//
// 显示的 = 服务器的数据(base) + 叠在上面的改动:
// - 发件箱里还没发出去的改动(收藏、归档、加进 / 移出相册、改时间、改地点、删相册)
// - 已经发出去、但服务器的新数据还没同步回来的改动(sent)
// 同步回来的数据只改 base,叠着的改动还在上面,所以服务器的旧数据不会把刚改的盖回去。
//
// 同步:GET /api/sync(见后端),按 (rev, id) 取变过的照片,加上删掉的照片。第一次是全量(断了下次接着取),之后只取变化。
// 打开 App、回到前台、网络恢复、改动发完之后各同步一次。
// 所有照片列表都只在这里算(后端只管同步数据):搜索、标签、地点、最近查看、地图也是。第一次打开等第一次全量同步完;断网时用已有的。
// 人物、精选、旅行、回忆里的照片也在本地算:每张照片带着上面有哪几个人、进精选的时间;旅行移出的照片、回忆的照片清单另外整份同步(groups)。
// Collections 的张数和封面(Media Types / Utilities、Pinned、相册列表、搜索页)也在这里算,见文件末尾。
// ---------------------------------------------------------------------------

export type Rec = Item & {
  rev: number
  flaggedAt: number | null // 收藏 / 归档的时间(Sort by Added)
  selfie: boolean
  docKinds: string[]
  albums: Record<string, number> // 相册 id → 加进去的先后(越大越晚)
  people: number[] // 照片上有哪几个人
  featuredAt: number | null // 进精选的时间(移除了为 null)
  tags: string[] // 标签(搜索)
  viewedAt: number | null // 最后在查看器里看的时间(Recently Viewed)
  geo: [number, number] | null // [纬度, 经度](地图)
}
/** 旅行移出的照片;回忆 id → [选的照片, 移出的照片] */
type Groups = { trips: Record<string, string[]>; memories: Record<string, [string[], string[]]> }

const BASE = import.meta.env.VITE_API_BASE ?? ''
const DB_NAME = 'pg-photos'
const SCHEMA = 3 // Rec 的字段变了就加一:本地库清空重新取
const SENT_KEY = 'photoStore.sent'
const DAY_MS = 86_400_000
const DAY_START_MS = 4 * 3_600_000
const EXCLUDED = ['截图', '文档', '录屏']
const SCREENSHOT = '截图'
const ADDED = 'added'
const FEATURED_DAYS = 30 // 精选网格显示最近 30 天加进来的(和后端 featured.ts 的 SHOW_DAYS 一致)

// ---------- IndexedDB ----------
let dbp: Promise<IDBDatabase> | null = null
function openDb(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore('items', { keyPath: 'id' })
      r.result.createObjectStore('meta')
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  return dbp
}
const done = (t: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve()
    t.onerror = t.onabort = () => reject(t.error)
  })
const result = <T,>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })

type Meta = { schema: number; rev: number; id: string; del: number; full: boolean; g: number }
const FRESH: Meta = { schema: SCHEMA, rev: -1, id: '', del: 0, full: false, g: 0 }

// ---------- 状态 ----------
const base = new Map<string, Rec>()
let baseGroups: Groups = { trips: {}, memories: {} }
let meta: Meta = { ...FRESH }
let version = 0 // 显示的数据每变一次加一(列表的缓存据此作废)
let shown: { items: Map<string, Rec>; groups: Groups } | null = null // base + 叠着的改动,用到时才算
let shownAt = -1
type Sent = { op: OutboxOp; at: number }
let sent: Sent[] = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(SENT_KEY) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
})()
const saveSent = () => {
  try {
    localStorage.setItem(SENT_KEY, JSON.stringify(sent))
  } catch {}
}
const listeners = new Set<() => void>()
const bump = () => {
  version++
  listeners.forEach((f) => f())
}
/** 本地库变了(同步回来新数据、叠上 / 去掉改动) */
export function onStoreChanged(fn: () => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
/** 组件里用:本地库每变一次就重画(返回版本号,放进 useMemo 的依赖) */
export const useStoreVersion = () => useSyncExternalStore(onStoreChanged, () => version)

// ---------- 改动叠上去 ----------
/** 一条发件箱改动对照片的影响;不影响照片的改动(改相册名、固定……)跳过 */
function applyOp(m: Map<string, Rec>, g: Groups, op: OutboxOp, now: number) {
  const body = (op.json ?? {}) as { ids?: unknown[]; id?: unknown; value?: boolean; albumId?: string; takenAt?: number; location?: Location | null; exclude?: string[]; assets?: string[] }
  const path = op.path.split('?')[0]
  const ids = (body.ids ?? (typeof body.id === 'string' ? [body.id] : [])).filter((x): x is string => typeof x === 'string')
  const edit = (id: string, fn: (r: Rec) => Rec) => {
    const r = m.get(id)
    if (r) m.set(id, fn(r))
  }
  if (path === '/api/assets/favorite' || path === '/api/assets/archive') {
    const col = path.endsWith('favorite') ? 'favorite' : 'archived'
    const other = col === 'favorite' ? 'archived' : 'favorite'
    for (const id of ids)
      edit(id, (r) => (body.value ? { ...r, [col]: true, [other]: false, flaggedAt: r[col] ? r.flaggedAt : now } : { ...r, [col]: false }))
  } else if (path === '/api/albums/add' && body.albumId) {
    // 本地不知道服务器的先后编号:给一个比所有真编号都大的,刚加的排最前;同步回来后换成真的
    for (const id of ids) edit(id, (r) => (body.albumId! in r.albums ? r : { ...r, albums: { ...r.albums, [body.albumId!]: 1e15 + now } }))
  } else if (path === '/api/albums/remove' && body.albumId) {
    for (const id of ids)
      edit(id, (r) => {
        if (!(body.albumId! in r.albums)) return r
        const albums = { ...r.albums }
        delete albums[body.albumId!]
        return { ...r, albums }
      })
  } else if (path === '/api/assets/taken-at' && typeof body.takenAt === 'number') {
    for (const id of ids) edit(id, (r) => ({ ...r, takenAt: body.takenAt! }))
  } else if (path === '/api/assets/location' && 'location' in body) {
    for (const id of ids) edit(id, (r) => ({ ...r, location: body.location ?? null }))
  } else if (path === '/api/assets/viewed') {
    for (const id of ids) edit(id, (r) => ({ ...r, viewedAt: now }))
  } else if (path === '/api/featured/remove') {
    for (const id of ids) edit(id, (r) => (r.featuredAt == null ? r : { ...r, featuredAt: null }))
  } else if (path === '/api/trips/update' && typeof body.id === 'string' && body.exclude?.length) {
    g.trips = { ...g.trips, [body.id]: [...(g.trips[body.id] ?? []), ...body.exclude] }
  } else if (path === '/api/memories/update' && typeof body.id === 'string' && body.exclude?.length) {
    const cur = g.memories[body.id]
    if (cur) g.memories = { ...g.memories, [body.id]: [cur[0], [...cur[1], ...body.exclude]] }
  } else if (path === '/api/people/remove' && typeof body.id === 'number' && body.assets?.length) {
    // 只移出整张照片的能在本地算(按脸移出的要等同步:本地没有每张脸)
    const person = body.id
    for (const id of body.assets) edit(id, (r) => (r.people.includes(person) ? { ...r, people: r.people.filter((p) => p !== person) } : r))
  } else if (path === '/api/people/merge') {
    // 并进哪个人和后端一样挑:是"我"的 > 有名字的 > id 小的(从本地存着的人物列表里看;找不到就等同步)
    const known = (readJSON<{ people: Person[] }>('people.cache')?.people ?? []).filter((p) => body.ids?.includes(p.id))
    known.sort((a, b) => Number(b.isMe) - Number(a.isMe) || Number(a.name == null) - Number(b.name == null) || a.id - b.id)
    const into = known[0]?.id
    const from = new Set(known.slice(1).map((p) => p.id))
    if (into !== undefined && known.length === body.ids?.length)
      for (const [id, r] of m)
        if (r.people.some((p) => from.has(p))) m.set(id, { ...r, people: [...new Set(r.people.map((p) => (from.has(p) ? into : p)))] })
  } else if (path === '/api/albums' && op.method === 'DELETE') {
    const albumId = new URLSearchParams(op.path.split('?')[1] ?? '').get('albumId')
    if (albumId)
      for (const [id, r] of m)
        if (albumId in r.albums) {
          const albums = { ...r.albums }
          delete albums[albumId]
          m.set(id, { ...r, albums })
        }
  }
}

function shownState() {
  if (shown && shownAt === version) return shown
  const ops = [...sent.map((s) => s.op), ...pendingOps()]
  const m = ops.length ? new Map(base) : base
  const g = { ...baseGroups }
  const now = Date.now()
  for (const op of ops) applyOp(m, g, op, now)
  shown = { items: m, groups: g }
  shownAt = version
  return shown
}
const view = () => shownState().items

/** 显示的这张照片(含还没同步回来的改动) */
export const storeItem = (id: string): Rec | undefined => view().get(id)

// ---------- 同步 ----------
let loaded: Promise<void> | null = null
let readDone = false
/** 本地库能用了:读出来了,而且全量同步完成过 */
const ready = () => readDone && meta.full
/** 从 IndexedDB 读出上次存的(很快);读完就能用(全量同步完成过的话) */
function load(): Promise<void> {
  loaded ??= (async () => {
    try {
      const db = await openDb()
      const t = db.transaction(['items', 'meta'], 'readonly')
      const [m, all, g] = await Promise.all([result(t.objectStore('meta').get('state')), result(t.objectStore('items').getAll()), result(t.objectStore('meta').get('groups'))])
      if ((m as Meta | undefined)?.schema === SCHEMA) {
        meta = { ...FRESH, ...(m as Meta) }
        for (const r of all as Rec[]) base.set(r.id, r)
        if (g) baseGroups = g as Groups
        else meta.g = 0
      } else if (m) {
        // 旧版本的本地库:清空,重新全量取
        const w = db.transaction(['items', 'meta'], 'readwrite')
        w.objectStore('items').clear()
        w.objectStore('meta').clear()
        await done(w)
      }
    } catch {
      // IndexedDB 用不了(隐私模式等):只在内存里,每次打开全量同步
    }
    readDone = true
    bump()
  })()
  return loaded
}

let syncing: Promise<void> | null = null
let again = false
let lastSync = 0

/** 同步一次;正在同步时再要求同步,等这次完了再来一次 */
export function syncStore(): Promise<void> {
  if (syncing) {
    again = true
    return syncing
  }
  syncing = (async () => {
    try {
      await load()
      do {
        again = false
        await syncOnce()
      } while (again)
      lastSync = Date.now()
    } catch {
      // 网络不通、接口出错:下次再说,列表照旧用本地已有的
    } finally {
      syncing = null
    }
  })()
  return syncing
}

async function syncOnce() {
  const startedAt = Date.now()
  let changed = false
  for (;;) {
    const params = new URLSearchParams({ rev: String(meta.rev), id: meta.id, del: String(meta.del), g: String(meta.g) })
    const res = await fetch(`${BASE}/api/sync?${params}`, { cache: 'no-store' })
    const data = (await res.json().catch(() => null)) as { success: boolean; items: Rec[]; more: boolean; deleted: string[]; del: number; g: number; groups?: Groups } | null
    if (!res.ok || !data?.success) throw new Error(`sync ${res.status}`)
    for (const r of data.items) base.set(r.id, r)
    for (const id of data.deleted) base.delete(id)
    if (data.groups) baseGroups = data.groups
    const last = data.items[data.items.length - 1]
    meta = { ...meta, rev: last ? last.rev : meta.rev, id: last ? last.id : meta.id, del: data.del, full: meta.full || !data.more, g: data.g }
    if (data.items.length || data.deleted.length || data.groups) changed = true
    try {
      const db = await openDb()
      const t = db.transaction(['items', 'meta'], 'readwrite')
      const s = t.objectStore('items')
      for (const r of data.items) s.put(r)
      for (const id of data.deleted) s.delete(id)
      if (data.groups) t.objectStore('meta').put(data.groups, 'groups')
      t.objectStore('meta').put(meta, 'state')
      await done(t)
    } catch {}
    if (!data.more) break
  }
  // 在这次同步开始之前就发完的改动,服务器的数据里已经有了:不用再叠
  const keep = sent.filter((s) => s.at >= startedAt)
  if (keep.length !== sent.length) {
    sent = keep
    saveSent()
    changed = true
  }
  if (changed) bump()
}

let started = false
let soon: number | undefined
const syncSoon = (ms = 600) => {
  window.clearTimeout(soon)
  soon = window.setTimeout(() => void syncStore(), ms)
}

/** 启动:读本地库、同步,接上发件箱和前后台 */
export function startStore() {
  if (started) return
  started = true
  void syncStore()
  onOutboxQueued(() => bump())
  onOutboxSettled((op, ok) => {
    if (ok) {
      sent.push({ op, at: Date.now() })
      saveSent()
    }
    bump()
    syncSoon()
  })
  window.addEventListener('online', () => syncSoon(0))
  // 回到前台:刚同步过(30 秒内)就不再同步,来回切 App 不会一直发请求
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastSync > 30_000) syncSoon(0)
  })
}

// ---------- 时间线(和后端 timelineRoutes 一致) ----------
type Q = Record<string, unknown>
const has = (q: Q, k: string) => q[k] !== undefined && q[k] !== null && q[k] !== '' && q[k] !== false
const on = (q: Q, k: string) => q[k] === true || q[k] === 1 || q[k] === '1'

type Filter = { keep: (r: Rec) => boolean; asc: boolean; added: ((r: Rec) => number) | null }

/** 搜索框原文:能认成日期("2026年12月"、"2026-12-02"、"2026")就按拍摄时间范围,否则当作标签 / 大类 / 地名的前缀。范围 [from, to),墙上时间按 UTC 记 */
export function parseSearch(input: string): { kind: 'date'; from: number; to: number } | { kind: 'tag'; prefix: string } | null {
  const s = input.trim()
  if (!s) return null
  const m = s.match(/^(\d{4})(?:\s*(?:年|[-/.])\s*(\d{1,2})(?:\s*(?:月|[-/.])\s*(?:(\d{1,2})\s*[日号]?)?)?)?\s*年?$/)
  if (m) {
    const y = +m[1]
    const mo = m[2] ? +m[2] : null
    const d = m[3] ? +m[3] : null
    if ((mo === null || (mo >= 1 && mo <= 12)) && (d === null || (d >= 1 && d <= 31))) {
      const from = Date.UTC(y, mo ? mo - 1 : 0, d ?? 1)
      const to = d ? Date.UTC(y, mo! - 1, d + 1) : mo ? Date.UTC(y, mo, 1) : Date.UTC(y + 1, 0, 1)
      if (!d || new Date(from).getUTCDate() === d) return { kind: 'date', from, to } // 2 月 30 日这类不存在的日期不算
    }
  }
  return { kind: 'tag', prefix: s }
}
/** 不分大小写比较(只折叠英文字母,其他字照原样) */
const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase())
const LOC_FIELDS = ['country', 'province', 'place', 'district', 'area', 'name'] as const
const RECENT_MAX = 1000 // Recently Viewed:最近看过的 1000 张

/** 最近看过的 1000 张(含归档的,再按别的条件筛) */
function recentSet(): Set<string> {
  const list = [...view().values()].filter((r) => r.viewedAt != null)
  list.sort((a, b) => b.viewedAt! - a.viewedAt!)
  return new Set(list.slice(0, RECENT_MAX).map((r) => r.id))
}

/** 搜索、标签、地点、最近查看:照片库和相册里都能用 */
function searchConds(q: Q, conds: ((r: Rec) => boolean)[]) {
  const search = typeof q.q === 'string' ? parseSearch(q.q) : null
  if (search?.kind === 'date') conds.push((r) => r.takenAt >= search.from && r.takenAt < search.to)
  if (search?.kind === 'tag') {
    const p = fold(search.prefix)
    const hit = (v: unknown) => typeof v === 'string' && fold(v).startsWith(p)
    conds.push((r) => r.tags.some(hit) || hit(r.category) || (!!r.location && LOC_FIELDS.some((f) => hit(r.location![f]))))
  }
  for (const f of ['country', 'province', 'place'] as const) if (has(q, f)) conds.push((r) => r.location?.[f] === String(q[f]))
  if (on(q, 'noLocation')) conds.push((r) => !r.location || Object.keys(r.location).length === 0)
  if (has(q, 'tag')) {
    const tag = String(q.tag).trim().replace(/\s+/g, ' ')
    conds.push((r) => r.tags.includes(tag))
  }
  if (on(q, 'recent')) {
    const ids = recentSet()
    conds.push((r) => ids.has(r.id))
  }
}

function filterOf(src: TimelineSource): Filter {
  const q = src.query as Q
  const view = (q.view as string | undefined) ?? 'home'
  const conds: ((r: Rec) => boolean)[] = []
  const types = String(q.types ?? '')
    .split(',')
    .filter((t) => ['photo', 'live', 'video', 'screenshot'].includes(t))
  searchConds(q, conds)
  if (src.kind === 'album') {
    const album = src.albumId
    conds.push((r) => album in r.albums)
    conds.push(view === 'archived' ? (r) => r.archived : (r) => !r.archived)
    if (view === 'favorite') conds.push((r) => r.favorite)
  } else {
    if (view === 'archived') conds.push((r) => r.archived)
    else if (view === 'favorite' || !on(q, 'archived')) conds.push((r) => !r.archived)
    if (view === 'favorite' || on(q, 'favorite')) conds.push((r) => r.favorite)
    if (has(q, 'category')) conds.push((r) => r.category === q.category)
    if (has(q, 'docKind')) conds.push((r) => r.docKinds.includes(String(q.docKind)))
    if (on(q, 'selfie')) conds.push((r) => r.selfie)
    if (has(q, 'day') || q.day === 0) {
      const day = Number(q.day)
      const dayTo = Number(q.dayTo)
      const last = has(q, 'dayTo') && Number.isInteger(dayTo) && dayTo >= day ? dayTo : day
      if (Number.isInteger(day)) {
        const lo = day * DAY_MS + DAY_START_MS
        const hi = (last + 1) * DAY_MS + DAY_START_MS
        conds.push((r) => r.takenAt >= lo && r.takenAt < hi)
      }
    }
    if (on(q, 'noDocs')) conds.push((r) => r.category == null || !EXCLUDED.includes(r.category))
    if (on(q, 'notInAlbum')) conds.push((r) => Object.keys(r.albums).length === 0)
    const groups = shownState().groups
    // 精选:最近 30 天加进来、没被移除的
    if (on(q, 'featured')) {
      const since = Date.now() - FEATURED_DAYS * DAY_MS
      conds.push((r) => r.featuredAt != null && r.featuredAt > since)
    }
    // 旅行:日期范围由 day / dayTo 给,这里去掉从旅行里移出的
    if (has(q, 'trip')) {
      const out = new Set(groups.trips[String(q.trip)] ?? [])
      if (out.size) conds.push((r) => !out.has(r.id))
    }
    // 人物:有他的脸的照片
    if (has(q, 'person') && Number.isInteger(Number(q.person))) {
      const person = Number(q.person)
      conds.push((r) => r.people.includes(person))
    }
    // 回忆:回忆选的照片,去掉移出的
    if (has(q, 'memory')) {
      const [ids, out] = groups.memories[String(q.memory)] ?? [[], []]
      const keep = new Set(ids)
      for (const id of out) keep.delete(id)
      conds.push((r) => keep.has(r.id))
    }
  }
  if (types.length)
    conds.push(
      (r) =>
        (types.includes('photo') && r.kind === 'photo') ||
        (types.includes('live') && r.kind === 'live') ||
        (types.includes('video') && r.kind === 'video') ||
        (types.includes('screenshot') && r.category === SCREENSHOT),
    )
  if (on(q, 'hideScreenshots')) conds.push((r) => r.category !== SCREENSHOT)
  const order = q.order as string | undefined
  const albumId = src.kind === 'album' ? src.albumId : null
  return {
    keep: (r) => conds.every((f) => f(r)),
    asc: order === 'asc',
    // 按加入先后(不分月):最近查看 = 看的时间、精选 = 进精选的时间(这两个不管 order);相册 = 加进相册的先后;其他 = 收藏 / 归档的时间(没有记录的排最后)
    added: on(q, 'recent')
      ? (r) => r.viewedAt ?? -1
      : src.kind === 'photos' && on(q, 'featured')
        ? (r) => r.featuredAt ?? -1
        : order === 'added'
          ? albumId
            ? (r) => r.albums[albumId] ?? -1
            : (r) => r.flaggedAt ?? -1
          : null,
  }
}

const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7)

type Line = { list: Rec[]; index: Map<string, number>; buckets: Bucket[]; starts: Map<string, number>; f: Filter }
const lines = new Map<string, { at: number; line: Line }>()

function lineOf(src: TimelineSource, f: Filter): Line {
  const q = src.query as Q
  const key = JSON.stringify([src.kind, src.kind === 'album' ? src.albumId : '', q])
  const hit = lines.get(key)
  if (hit && hit.at === version) return hit.line
  const list = [...view().values()].filter(f.keep)
  const byId = (a: Rec, b: Rec) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  if (f.added) {
    const k = f.added
    list.sort((a, b) => k(b) - k(a) || b.takenAt - a.takenAt || byId(a, b))
  } else if (f.asc) list.sort((a, b) => a.takenAt - b.takenAt || byId(a, b))
  else list.sort((a, b) => b.takenAt - a.takenAt || byId(a, b))
  const index = new Map(list.map((r, i) => [r.id, i]))
  const buckets: Bucket[] = []
  const starts = new Map<string, number>()
  if (f.added) {
    if (list.length) buckets.push({ month: ADDED, count: list.length })
    starts.set(ADDED, 0)
  } else
    list.forEach((r, i) => {
      const m = monthOf(r.takenAt)
      const b = buckets[buckets.length - 1]
      if (b?.month === m) b.count++
      else {
        buckets.push({ month: m, count: 1 })
        starts.set(m, i)
      }
    })
  const line = { list, index, buckets, starts, f }
  if (lines.size > 12) lines.clear()
  lines.set(key, { at: version, line })
  return line
}

/** 这个月(或它之后按当前方向的第一个月)从第几张开始 */
function monthStart(line: Line, month: string): number {
  const s = line.starts.get(month)
  if (s !== undefined) return s
  const hit = /^(\d{4})-(\d{2})$/.exec(month)
  if (!hit) return line.list.length
  const lo = Date.UTC(+hit[1], +hit[2] - 1, 1)
  const hi = Date.UTC(+hit[1], +hit[2], 1)
  const i = line.list.findIndex(line.f.asc ? (r) => r.takenAt >= lo : (r) => r.takenAt < hi)
  return i < 0 ? line.list.length : i
}

export type LocalTimeline = {
  buckets: () => { buckets: Bucket[] }
  slice: (month: string, skip: number, limit: number) => { items: Item[] }
  locateIds: (ids: string[]) => { hit: { id: string; month: string; before: number } | null }
  locateTime: (time: number) => { month: string; before: number }
  /** 全部(Select All) */
  all: () => Item[]
}

/** 本地库能用了(读出来了;第一次打开时等第一次全量同步完,断网时就用已有的) */
export async function whenStoreReady() {
  await load()
  if (!meta.full) await syncStore()
}

/** 一条时间线(所有照片列表都在这里算,后端只负责同步数据) */
export async function localTimeline(src: TimelineSource): Promise<LocalTimeline> {
  await whenStoreReady()
  return timelineOf(src)
}

/** 同上,但不等:本地库已经能用就马上给(打开相册时第一次渲染就把照片排好,不在打开动画中途再塞进来),还不能用给 null */
export const localTimelineNow = (src: TimelineSource): LocalTimeline | null => (ready() ? timelineOf(src) : null)

function timelineOf(src: TimelineSource): LocalTimeline {
  const f = filterOf(src)
  // 每次现取条件:旅行移出的照片、回忆的清单、最近查看同步回来变了,条件也跟着变
  const line = () => lineOf(src, filterOf(src))
  return {
    buckets: () => ({ buckets: line().buckets.map((b) => ({ ...b })) }),
    slice: (month, skip, limit) => {
      const l = line()
      const start = (f.added ? 0 : monthStart(l, month)) + Math.max(0, skip)
      return { items: l.list.slice(start, start + limit) }
    },
    locateIds: (ids) => {
      const l = line()
      for (const id of ids) {
        const i = l.index.get(id)
        if (i === undefined) continue
        if (f.added) return { hit: { id, month: ADDED, before: i } }
        const month = monthOf(l.list[i].takenAt)
        return { hit: { id, month, before: i - (l.starts.get(month) ?? i) } }
      }
      return { hit: null }
    },
    all: () => [...line().list],
    locateTime: (time) => {
      if (f.added) return { month: ADDED, before: 0 }
      const l = line()
      const month = monthOf(time)
      const s = l.starts.get(month)
      if (s === undefined) return { month, before: 0 }
      let n = 0
      for (let i = s; i < l.list.length && monthOf(l.list[i].takenAt) === month; i++) if (f.asc ? l.list[i].takenAt < time : l.list[i].takenAt > time) n++
      return { month, before: n }
    },
  }
}

// ---------- Collections 的张数和封面(和后端 PIN_WHERE / PIN_COVER、/api/albums 一致) ----------
/** 智能集合里的照片(点进去看到的,不管筛选菜单) */
const SMART: Record<string, (r: Rec) => boolean> = {
  favorites: (r) => !r.archived && r.favorite,
  videos: (r) => !r.archived && r.kind === 'video',
  screenshots: (r) => !r.archived && r.category === SCREENSHOT,
  live: (r) => !r.archived && r.kind === 'live',
  archive: (r) => r.archived,
  selfies: (r) => !r.archived && r.selfie,
  screenRecordings: (r) => !r.archived && r.category === '录屏',
  documents: (r) => !r.archived && r.category === '文档',
  receipts: (r) => !r.archived && r.docKinds.includes('receipt'),
  handwriting: (r) => !r.archived && r.docKinds.includes('handwriting'),
  illustrations: (r) => !r.archived && r.docKinds.includes('illustration'),
  qrCodes: (r) => !r.archived && r.docKinds.includes('qrcode'),
}
/** 只算封面 / 张数、点进去不是普通网格的入口:Media Types / Utilities 列表页(最新的一段视频 / 一张文档)、地图(有坐标的)、精选(最新进精选的) */
const COVER_ONLY: Record<string, (r: Rec) => boolean> = {
  mediaTypes: SMART.videos,
  utilities: SMART.documents,
  map: (r) => !r.archived && r.geo != null,
  featured: (r) => !r.archived && r.featuredAt != null,
}

type Cover = AlbumSummary['cover']
type Summary = { counts: Record<string, number>; newest: Map<string, Rec>; albums: Map<string, { count: number; first: Rec; key: number }> }
let summary: { at: number; s: Summary } | null = null
/** 一遍扫完:各智能集合的张数和最新一张、各相册的张数(不含归档的)和最早加进去的一张 */
function summarize(): Summary {
  if (summary?.at === version) return summary.s
  const counts: Record<string, number> = Object.fromEntries(Object.keys(SMART).map((k) => [k, 0]))
  const newest = new Map<string, Rec>()
  const albums: Summary['albums'] = new Map()
  const newer = (a: Rec, b: Rec | undefined) => !b || a.takenAt > b.takenAt || (a.takenAt === b.takenAt && a.id < b.id)
  const tests = [...Object.entries(SMART), ...Object.entries(COVER_ONLY)]
  for (const r of view().values()) {
    for (const [k, f] of tests)
      if (f(r)) {
        if (k in counts) counts[k]++
        if (newer(r, newest.get(k))) newest.set(k, r)
      }
    for (const [albumId, key] of Object.entries(r.albums)) {
      const a = albums.get(albumId)
      if (!a) albums.set(albumId, { count: r.archived ? 0 : 1, first: r, key })
      else {
        if (!r.archived) a.count++
        if (key < a.key) Object.assign(a, { first: r, key })
      }
    }
  }
  // 精选:最新进精选的那张;最近查看:最近看的那张(没归档的),张数 = 最近看过的 1000 张里没归档的
  let feat: Rec | undefined
  let seen: Rec | undefined
  for (const r of view().values()) {
    if (COVER_ONLY.featured(r) && (!feat || r.featuredAt! > feat.featuredAt!)) feat = r
    if (!r.archived && r.viewedAt != null && (!seen || r.viewedAt > seen.viewedAt!)) seen = r
  }
  if (feat) newest.set('featured', feat)
  else newest.delete('featured')
  if (seen) newest.set('recentlyViewed', seen)
  const recent = recentSet()
  counts.recentlyViewed = 0
  for (const id of recent) if (view().get(id)?.archived === false) counts.recentlyViewed++
  counts.map = 0
  for (const r of view().values()) if (COVER_ONLY.map(r)) counts.map++
  const s = { counts, newest, albums }
  summary = { at: version, s }
  return s
}
const coverOf = (r: Rec | undefined | null): Cover => (r ? { id: r.id, thumb: r.thumb } : null)

/** 智能集合的张数(Media Types / Utilities 列表页);本地算不了(还没同步过)返回 null */
export function smartCounts(): Record<string, number> | null {
  return ready() ? summarize().counts : null
}

/** 智能集合 / Media Types / Utilities 的封面:自己选的(own)还符合条件就用它,否则最新的一张。本地算不了返回 undefined */
export function smartCover(id: string, own?: string | null): Cover | undefined {
  const f = SMART[id] ?? COVER_ONLY[id] ?? (id === 'recentlyViewed' ? () => true : undefined)
  if (!f || !ready()) return undefined
  const mine = own && SMART[id] ? view().get(own) : undefined
  return coverOf(mine && f(mine) ? mine : summarize().newest.get(id))
}

/** 相册列表的一项换成本地的张数和封面(封面没自己选过时用最早加进去的一张) */
export function albumLocal(a: AlbumSummary): AlbumSummary {
  if (!ready()) return a
  const x = summarize().albums.get(a.id)
  const count = x?.count ?? 0
  const cover = a.own ? a.cover : coverOf(x?.first)
  return count === a.count && (cover?.id ?? null) === (a.cover?.id ?? null) ? a : { ...a, count, cover }
}

// ---------- 地图、标签、地点 ----------
/** 地图上的照片:有坐标、没归档的,新的在前 */
export function mapItems(): (Item & { lat: number; lon: number })[] {
  const list = [...view().values()].filter((r) => !r.archived && r.geo)
  list.sort((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? -1 : 1))
  return list.map((r) => ({ ...r, lat: r.geo![0], lon: r.geo![1] }))
}

/** 拍摄时间离 at 最近的一张有坐标的照片的位置(搜索地名时当参考点) */
export function geoNear(at = Date.now()): { lat: number; lon: number; takenAt: number } | null {
  let best: Rec | null = null
  for (const r of view().values()) if (r.geo && (!best || Math.abs(r.takenAt - at) < Math.abs(best.takenAt - at))) best = r
  return best ? { lat: best.geo![0], lon: best.geo![1], takenAt: best.takenAt } : null
}

let tagMemo: { at: number; list: { name: string; count: number }[] } | null = null
/** 所有标签和张数(不含归档的照片),多的在前 */
export function tagCounts(): { name: string; count: number }[] {
  if (tagMemo?.at === version) return tagMemo.list
  const m = new Map<string, number>()
  for (const r of view().values()) if (!r.archived) for (const t of r.tags) m.set(t, (m.get(t) ?? 0) + 1)
  const list = [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
  tagMemo = { at: version, list }
  return list
}
