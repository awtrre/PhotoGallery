// ---------------------------------------------------------------------------
// 本地照片库的 SQLite 部分:表结构、同步写入、改动叠加、各种查询。
// 只在数据库所在的后台线程里跑(见 worker.ts);不碰 DOM,也能在 Node 里直接测。
//
// 每张照片一行(photos),服务器给的原样存一份(srv),显示的那份(item)= srv + 还没被服务器确认的改动(pending_ops)。
// 筛选要用的字段拆成列,一对多的(相册、人物、标签、搜索词、文档子类)拆成小表,都建了索引:
// 列表、张数、封面都按索引查,不扫整张表,也不把整个库读进内存。
// 改一张照片只重写这一行和它在小表里的几行(writeRow),改动叠加 / 撤销也只重算受影响的那几行。
// ---------------------------------------------------------------------------

import type { AlbumSummary, Bucket, Day, Item, Location, Memory, Person, TimelineSource, Trip } from '../../api/types'
import { logicalToday } from '../format'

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
  // 派生结果(Recent Days):pick = 参与精选的每组代表(还没派生过为 null),score = 照片分,placeInferred = 没有地点时借来的
  pick?: boolean | null
  score?: number | null
  placeInferred?: Location | null
}
/** 旅行移出的照片;回忆 id → [选的照片, 移出的照片] */
export type Groups = { trips: Record<string, string[]>; memories: Record<string, [string[], string[]]> }
/** 发件箱里的一条改动(见 api/outbox);into = 合并人物时并进哪个人(主线程按人物列表算好带过来) */
export type Op = { id: string; path: string; method: string; json?: unknown; into?: number; /** 哪个标签页放进来的(发完告诉它) */ from?: string }
export type Cover = { id: string; thumb: string } | null
/** 搜索页的一条最近搜索 */
export type Recent = { q: string; thumb: string }
/** 回忆列表的一项:until = 到这个时间下架(收藏的为 null) */
export type ShelfMemory = Memory & { until: number | null }
/** 服务器同步过来的列表(相册、人物、旅行、回忆、最近搜索),见后端 /api/sync 的 lists */
/** 固定的一项:id 和自己选的封面(智能集合) */
export type PinRef = { id: string; own: string | null }
export type ServerLists = { albums: AlbumSummary[]; people: Person[]; trips: Trip[]; memories: ShelfMemory[]; recents: Recent[]; pins: PinRef[] }
/** 同步带回来的一整份:列表 + 旅行 / 回忆清单(清单写进本地库的小表,不放进 Lists) */
export type SyncLists = ServerLists & { groups: Groups }
/** 显示的列表 = 服务器的 + 还没确认的最近搜索改动;v = 版本(服务器的变了、改动变了都会变) */
export type Lists = ServerLists & { v: string }
export type Summary = {
  /** 全量同步完成过(没完成时张数和封面还不全) */
  full: boolean
  size: number
  counts: Record<string, number>
  covers: Record<string, Cover>
  albums: Record<string, { count: number; first: Cover }>
  /** 问到的照片(智能集合自己选的封面还符合条件吗) */
  owned: Record<string, Rec>
  /** 相册、人物、旅行、回忆、固定的集合的列表和最近搜索(还没同步到过为 null) */
  lists: Lists | null
  /** Featured Photos(精选里最新的 12 张) */
  featured: Rec[]
  /** Recent Days:最近 30 天里有可看照片的天,新的在前;today = 按哪天算的 */
  days: Day[]
  today: number
  /** 固定在 Pinned 里的某一天(不管多久以前) */
  pinDays: Record<string, Day>
}

/** sqlite-wasm 的 oo1 数据库里用到的那几个方法 */
type Stmt = { bind(v: unknown[]): Stmt; step(): boolean; get(o: object): Record<string, unknown>; reset(clear?: boolean): Stmt; finalize(): void }
export type Db = { prepare(sql: string): Stmt; exec(sql: string): unknown }

export const SCHEMA_VERSION = 1 // 表结构变了就加一:本地库清空重新同步
const FIELDS_VERSION = 3 // 服务器同步的字段变了就加一:重新取一遍所有照片和列表(本地库和发件箱不清)
const DAY_MS = 86_400_000
const DAY_START_MS = 4 * 3_600_000
const SCREENSHOT = '截图'
const EXCLUDED = ['截图', '文档', '录屏']
const ADDED = 'added'
const FEATURED_DAYS = 30 // 精选网格显示最近 30 天加进来的(和后端 featured.ts 的 SHOW_DAYS 一致)
const RECENT_MAX = 1000 // Recently Viewed:最近看过的 1000 张
const LOC_FIELDS = ['country', 'province', 'place', 'district', 'area', 'name'] as const

const SCHEMA = `
CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  taken_at INTEGER NOT NULL,
  month TEXT NOT NULL,             -- 'YYYY-MM'(UTC):按 (month, taken_at) 排和按 taken_at 排一样,分月计数也只读索引
  kind TEXT NOT NULL,
  category TEXT,
  archived INTEGER NOT NULL,
  favorite INTEGER NOT NULL,
  selfie INTEGER NOT NULL,
  flagged_at INTEGER,
  featured_at INTEGER,
  viewed_at INTEGER,
  lat REAL,
  lon REAL,
  country TEXT,
  province TEXT,
  place TEXT,
  no_loc INTEGER NOT NULL,
  item TEXT NOT NULL,              -- 显示的那份(JSON)
  srv TEXT NOT NULL                -- 服务器给的那份(JSON)
) WITHOUT ROWID;
CREATE INDEX photos_lib ON photos (archived, month, taken_at);
CREATE INDEX photos_fav ON photos (favorite, archived, month, taken_at);
CREATE INDEX photos_kind ON photos (kind, archived, month, taken_at);
CREATE INDEX photos_cat ON photos (category, archived, month, taken_at);
CREATE INDEX photos_selfie ON photos (archived, month, taken_at) WHERE selfie = 1;
CREATE INDEX photos_noloc ON photos (archived, month, taken_at) WHERE no_loc = 1;
CREATE INDEX photos_added ON photos (archived, COALESCE(flagged_at, -1) DESC, taken_at DESC, id DESC); -- Sort by Added
CREATE INDEX photos_featured ON photos (featured_at) WHERE featured_at IS NOT NULL;
CREATE INDEX photos_viewed ON photos (viewed_at) WHERE viewed_at IS NOT NULL;
CREATE INDEX photos_geo ON photos (taken_at) WHERE lat IS NOT NULL;
CREATE INDEX photos_country ON photos (country) WHERE country IS NOT NULL;
CREATE INDEX photos_province ON photos (province) WHERE province IS NOT NULL;
CREATE INDEX photos_place ON photos (place) WHERE place IS NOT NULL;

CREATE TABLE photo_albums (album_id TEXT NOT NULL, photo_id TEXT NOT NULL, ord REAL NOT NULL, PRIMARY KEY (album_id, photo_id)) WITHOUT ROWID;
CREATE INDEX photo_albums_ord ON photo_albums (album_id, ord);
CREATE INDEX photo_albums_photo ON photo_albums (photo_id);
CREATE TABLE photo_people (person_id INTEGER NOT NULL, photo_id TEXT NOT NULL, PRIMARY KEY (person_id, photo_id)) WITHOUT ROWID;
CREATE INDEX photo_people_photo ON photo_people (photo_id);
CREATE TABLE photo_tags (tag TEXT NOT NULL, photo_id TEXT NOT NULL, PRIMARY KEY (tag, photo_id)) WITHOUT ROWID;
CREATE INDEX photo_tags_photo ON photo_tags (photo_id);
-- 搜索框按前缀找:标签、大类、地点各级,英文字母转成小写
CREATE TABLE photo_terms (term TEXT NOT NULL, photo_id TEXT NOT NULL, PRIMARY KEY (term, photo_id)) WITHOUT ROWID;
CREATE INDEX photo_terms_photo ON photo_terms (photo_id);
CREATE TABLE photo_doc_kinds (kind TEXT NOT NULL, photo_id TEXT NOT NULL, PRIMARY KEY (kind, photo_id)) WITHOUT ROWID;
CREATE INDEX photo_doc_kinds_photo ON photo_doc_kinds (photo_id);

CREATE TABLE trip_out (trip_id TEXT NOT NULL, photo_id TEXT NOT NULL, PRIMARY KEY (trip_id, photo_id)) WITHOUT ROWID;
CREATE TABLE memory_photos (memory_id TEXT NOT NULL, photo_id TEXT NOT NULL, PRIMARY KEY (memory_id, photo_id)) WITHOUT ROWID;

-- 还没被服务器确认的改动:发件箱里的(sent_at 为空)和发出去了、但服务器的新数据还没同步回来的;ids = 影响到的照片
CREATE TABLE pending_ops (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, op TEXT NOT NULL, ids TEXT NOT NULL, at INTEGER NOT NULL, sent_at INTEGER);
CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
`
const TABLES = ['done_ops', 'photos', 'photo_albums', 'photo_people', 'photo_tags', 'photo_terms', 'photo_doc_kinds', 'trip_out', 'memory_photos', 'pending_ops', 'meta']

/** 不分大小写比较(只折叠英文字母,其他字照原样) */
export const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase())
const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7)

type Q = Record<string, unknown>
const has = (q: Q, k: string) => q[k] !== undefined && q[k] !== null && q[k] !== '' && q[k] !== false
const on = (q: Q, k: string) => q[k] === true || q[k] === 1 || q[k] === '1'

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

// ---------- 改动叠加 ----------
type Body = { ids?: unknown[]; id?: unknown; value?: boolean; albumId?: string; takenAt?: number; location?: Location | null; exclude?: string[]; assets?: string[] }
const bodyOf = (op: Op) => (op.json ?? {}) as Body
const pathOf = (op: Op) => op.path.split('?')[0]
const albumDeleted = (op: Op) => (pathOf(op) === '/api/albums' && op.method === 'DELETE' ? new URLSearchParams(op.path.split('?')[1] ?? '').get('albumId') : null)
const listedIds = (op: Op) => {
  const b = bodyOf(op)
  return (b.ids ?? (typeof b.id === 'string' ? [b.id] : [])).filter((x): x is string => typeof x === 'string')
}
/** 合并人物:从哪些人并进 into */
const mergedFrom = (op: Op) => (pathOf(op) === '/api/people/merge' && op.into !== undefined ? (bodyOf(op).ids ?? []).filter((x): x is number => typeof x === 'number' && x !== op.into) : [])
/** 改最近搜索、固定的集合的改动(只影响列表,不影响照片) */
const recentOp = (op: Op) => ['/api/search/recents', '/api/pins', '/api/pins/cover'].includes(pathOf(op))
function applyPinOp(list: PinRef[], op: Op): PinRef[] {
  const b = (op.json ?? {}) as { ids?: unknown[]; id?: string; assetId?: string | null }
  if (pathOf(op) === '/api/pins/cover') return list.map((p) => (p.id === b.id ? { ...p, own: b.assetId ?? null } : p))
  const own = new Map(list.map((p) => [p.id, p.own]))
  return (b.ids ?? []).filter((x): x is string => typeof x === 'string').map((id) => ({ id, own: own.get(id) ?? null }))
}
const RECENTS_MAX = 8 // 和后端一样
function applyRecentOp(list: Recent[], op: Op): Recent[] {
  if (op.method === 'DELETE') return []
  const b = (op.json ?? {}) as { q?: string; thumb?: string | null }
  if (typeof b.q !== 'string') return list
  const rest = list.filter((r) => r.q !== b.q)
  return b.thumb ? [{ q: b.q, thumb: b.thumb }, ...rest].slice(0, RECENTS_MAX) : rest
}
/** 只改旅行 / 回忆清单的改动 */
const groupOp = (op: Op) => ['/api/trips/update', '/api/memories/update'].includes(pathOf(op))

/** 一条改动对一张照片的影响(at = 放进发件箱的时间);不影响照片的改动(改相册名、固定……)原样返回 */
export function applyOp(r: Rec, op: Op, at: number): Rec {
  const b = bodyOf(op)
  const path = pathOf(op)
  const del = albumDeleted(op)
  if (del) {
    if (!(del in r.albums)) return r
    const albums = { ...r.albums }
    delete albums[del]
    return { ...r, albums }
  }
  const from = mergedFrom(op)
  if (from.length) return r.people.some((p) => from.includes(p)) ? { ...r, people: [...new Set(r.people.map((p) => (from.includes(p) ? op.into! : p)))] } : r
  if (path === '/api/people/remove' && typeof b.id === 'number') return b.assets?.includes(r.id) && r.people.includes(b.id) ? { ...r, people: r.people.filter((p) => p !== b.id) } : r
  if (!listedIds(op).includes(r.id)) return r
  if (path === '/api/assets/favorite' || path === '/api/assets/archive') {
    const col = path.endsWith('favorite') ? 'favorite' : 'archived'
    const other = col === 'favorite' ? 'archived' : 'favorite'
    return b.value ? { ...r, [col]: true, [other]: false, flaggedAt: r[col] ? r.flaggedAt : at } : { ...r, [col]: false }
  }
  // 本地不知道服务器的先后编号:给一个比所有真编号都大的,刚加的排最前;同步回来后换成真的
  if (path === '/api/albums/add' && b.albumId) return b.albumId in r.albums ? r : { ...r, albums: { ...r.albums, [b.albumId]: 1e15 + at } }
  if (path === '/api/albums/remove' && b.albumId) {
    if (!(b.albumId in r.albums)) return r
    const albums = { ...r.albums }
    delete albums[b.albumId]
    return { ...r, albums }
  }
  if (path === '/api/assets/taken-at' && typeof b.takenAt === 'number') return { ...r, takenAt: b.takenAt }
  if (path === '/api/assets/location' && 'location' in b) return { ...r, location: b.location ?? null }
  if (path === '/api/assets/viewed') return { ...r, viewedAt: at }
  if (path === '/api/featured/remove') return r.featuredAt == null ? r : { ...r, featuredAt: null }
  return r
}

function applyGroupOp(g: Groups, op: Op) {
  const b = bodyOf(op)
  if (typeof b.id !== 'string' || !b.exclude?.length) return
  if (pathOf(op) === '/api/trips/update') g.trips = { ...g.trips, [b.id]: [...(g.trips[b.id] ?? []), ...b.exclude] }
  else if (pathOf(op) === '/api/memories/update') {
    const cur = g.memories[b.id]
    if (cur) g.memories = { ...g.memories, [b.id]: [cur[0], [...cur[1], ...b.exclude]] }
  }
}

// ---------- 查询条件 ----------
type Plan = {
  /** FROM 子句(相册的列表从相册小表连过来) */
  from: string
  where: string[]
  params: unknown[]
  order: 'desc' | 'asc' | 'added'
  /** 按加入先后排时的排序值 */
  key: string
}

/** 和以前在内存里筛选的口径一样(见 git 历史里的 photoStore.filterOf) */
function planOf(src: TimelineSource, now: number): Plan {
  const q = src.query as Q
  const where: string[] = []
  const params: unknown[] = []
  const w = (sql: string, ...v: unknown[]) => {
    where.push(sql)
    params.push(...v)
  }
  const view = (q.view as string | undefined) ?? 'home'
  let from = 'photos p'
  // 拍摄时间范围:同时换算成月份范围,走 (archived, month, taken_at) 索引
  const range = (a: number, b: number) => w('p.month >= ? AND p.month <= ? AND p.taken_at >= ? AND p.taken_at < ?', monthOf(a), monthOf(b - 1), a, b)
  // 有只命中一小部分照片的条件(人物、标签、地点……)时,从那个条件的索引出发、取出来再排序,
  // 不要按时间顺序扫整个照片库去一张张对;归档 / 收藏这两列前面加 +,SQLite 就不拿它们的索引来扫
  const narrow =
    (typeof q.q === 'string' && parseSearch(q.q)?.kind === 'tag') ||
    ['country', 'province', 'place', 'tag', 'docKind', 'person', 'memory'].some((k) => has(q, k)) ||
    on(q, 'recent') ||
    (src.kind === 'photos' && on(q, 'featured'))
  const col = (c: string) => `${narrow ? '+' : ''}p.${c}`
  // 搜索、标签、地点、最近查看:照片库和相册里都能用
  const search = typeof q.q === 'string' ? parseSearch(q.q) : null
  if (search?.kind === 'date') range(search.from, search.to)
  if (search?.kind === 'tag') {
    const p = fold(search.prefix)
    w('p.id IN (SELECT photo_id FROM photo_terms WHERE term >= ? AND term < ?)', p, p + '\u{10FFFF}')
  }
  for (const f of ['country', 'province', 'place'] as const) if (has(q, f)) w(`p.${f} = ?`, String(q[f]))
  if (on(q, 'noLocation')) w('p.no_loc = 1')
  if (has(q, 'tag')) w('p.id IN (SELECT photo_id FROM photo_tags WHERE tag = ?)', String(q.tag).trim().replace(/\s+/g, ' '))
  if (on(q, 'recent'))
    w(`p.viewed_at >= (SELECT COALESCE(MIN(v), 0) FROM (SELECT viewed_at AS v FROM photos WHERE viewed_at IS NOT NULL ORDER BY viewed_at DESC LIMIT ${RECENT_MAX}))`)

  if (src.kind === 'album') {
    from = 'photo_albums pa CROSS JOIN photos p ON p.id = pa.photo_id'
    w('pa.album_id = ?', src.albumId)
    w(`${col('archived')} = ${view === 'archived' ? 1 : 0}`)
    if (view === 'favorite') w(`${col('favorite')} = 1`)
  } else {
    if (view === 'archived') w(`${col('archived')} = 1`)
    else if (view === 'favorite' || !on(q, 'archived')) w(`${col('archived')} = 0`)
    if (view === 'favorite' || on(q, 'favorite')) w(`${col('favorite')} = 1`)
    if (has(q, 'category')) w('p.category = ?', String(q.category))
    if (has(q, 'docKind')) w('p.id IN (SELECT photo_id FROM photo_doc_kinds WHERE kind = ?)', String(q.docKind))
    if (on(q, 'selfie')) w('p.selfie = 1')
    if (has(q, 'day') || q.day === 0) {
      const day = Number(q.day)
      const dayTo = Number(q.dayTo)
      const last = has(q, 'dayTo') && Number.isInteger(dayTo) && dayTo >= day ? dayTo : day
      if (Number.isInteger(day)) range(day * DAY_MS + DAY_START_MS, (last + 1) * DAY_MS + DAY_START_MS)
    }
    if (on(q, 'noDocs')) w(`(p.category IS NULL OR p.category NOT IN (${EXCLUDED.map(() => '?').join(', ')}))`, ...EXCLUDED)
    if (on(q, 'notInAlbum')) w('NOT EXISTS (SELECT 1 FROM photo_albums a WHERE a.photo_id = p.id)')
    // 精选:最近 30 天加进来、没被移除的
    if (on(q, 'featured')) w('p.featured_at > ?', now - FEATURED_DAYS * DAY_MS)
    // 旅行:日期范围由 day / dayTo 给,这里去掉从旅行里移出的
    if (has(q, 'trip')) w('NOT EXISTS (SELECT 1 FROM trip_out t WHERE t.trip_id = ? AND t.photo_id = p.id)', String(q.trip))
    if (has(q, 'person') && Number.isInteger(Number(q.person))) w('p.id IN (SELECT photo_id FROM photo_people WHERE person_id = ?)', Number(q.person))
    if (has(q, 'memory')) w('p.id IN (SELECT photo_id FROM memory_photos WHERE memory_id = ?)', String(q.memory))
  }
  const types = String(q.types ?? '')
    .split(',')
    .filter((t) => ['photo', 'live', 'video', 'screenshot'].includes(t))
  if (types.length) {
    const kinds = types.filter((t) => t !== 'screenshot')
    const parts = [...(kinds.length ? [`p.kind IN (${kinds.map(() => '?').join(', ')})`] : []), ...(types.includes('screenshot') ? ['p.category = ?'] : [])]
    w(`(${parts.join(' OR ')})`, ...kinds, ...(types.includes('screenshot') ? [SCREENSHOT] : []))
  }
  if (on(q, 'hideScreenshots')) w('p.category IS NOT ?', SCREENSHOT)

  // 按加入先后(不分月):最近查看 = 看的时间、精选 = 进精选的时间(这两个不管 order);相册 = 加进相册的先后;其他 = 收藏 / 归档的时间(没有记录的排最后)
  const order = q.order as string | undefined
  const key = on(q, 'recent')
    ? 'p.viewed_at'
    : src.kind === 'photos' && on(q, 'featured')
      ? 'p.featured_at'
      : order === 'added'
        ? src.kind === 'album'
          ? 'pa.ord'
          : 'COALESCE(p.flagged_at, -1)'
        : ''
  return { from, where, params, order: key ? 'added' : order === 'asc' ? 'asc' : 'desc', key }
}

const whereOf = (p: Plan, extra: string[] = []) => {
  const all = [...p.where, ...extra]
  return all.length ? ` WHERE ${all.join(' AND ')}` : ''
}
// 同一时刻拍的按 id 排(两个方向都跟着时间走,和索引的顺序一致)
const orderBy = (p: Plan) =>
  p.order === 'added' ? ` ORDER BY ${p.key} DESC, p.taken_at DESC, p.id DESC` : p.order === 'asc' ? ' ORDER BY p.month, p.taken_at, p.id' : ' ORDER BY p.month DESC, p.taken_at DESC, p.id DESC'

// ---------- 智能集合(和后端 PIN_WHERE / PIN_COVER 一致) ----------
/** 智能集合里的照片(点进去看到的,不管筛选菜单) */
const SMART: Record<string, { sql: string; params?: unknown[]; test: (r: Rec) => boolean }> = {
  favorites: { sql: 'favorite = 1 AND archived = 0', test: (r) => !r.archived && r.favorite },
  videos: { sql: "kind = 'video' AND archived = 0", test: (r) => !r.archived && r.kind === 'video' },
  screenshots: { sql: 'category = ? AND archived = 0', params: [SCREENSHOT], test: (r) => !r.archived && r.category === SCREENSHOT },
  live: { sql: "kind = 'live' AND archived = 0", test: (r) => !r.archived && r.kind === 'live' },
  archive: { sql: 'archived = 1', test: (r) => r.archived },
  selfies: { sql: 'selfie = 1 AND archived = 0', test: (r) => !r.archived && r.selfie },
  screenRecordings: { sql: "category = '录屏' AND archived = 0", test: (r) => !r.archived && r.category === '录屏' },
  documents: { sql: "category = '文档' AND archived = 0", test: (r) => !r.archived && r.category === '文档' },
  receipts: docKind('receipt'),
  handwriting: docKind('handwriting'),
  illustrations: docKind('illustration'),
  qrCodes: docKind('qrcode'),
}
function docKind(kind: string) {
  return { sql: 'id IN (SELECT photo_id FROM photo_doc_kinds WHERE kind = ?) AND archived = 0', params: [kind], test: (r: Rec) => !r.archived && r.docKinds.includes(kind) }
}
/** 智能集合自己选的封面还符合条件吗(主线程用;条件和上面的 SQL 一样) */
export const smartTest = (id: string, r: Rec) => SMART[id]?.test(r) ?? false
/** 是能自己选封面的智能集合 */
export const isSmart = (id: string) => id in SMART
/** 只算封面 / 张数、点进去不是普通网格的入口:Media Types / Utilities 列表页(最新的一段视频 / 一张文档)、地图(有坐标的) */
const COVER_ONLY: Record<string, { sql: string; params?: unknown[] }> = {
  mediaTypes: SMART.videos,
  utilities: SMART.documents,
  map: { sql: 'lat IS NOT NULL AND archived = 0' },
}
const NEWEST = ' ORDER BY month DESC, taken_at DESC, id DESC LIMIT 1'

// ---------- 数据库 ----------
export class Store {
  private stmts = new Map<string, Stmt>()
  private ops: { op: Op; at: number; sentAt: number | null }[] = []

  private db: Db

  constructor(db: Db) {
    this.db = db
    const v = this.value('PRAGMA user_version')
    if (v !== SCHEMA_VERSION) {
      // 第一次用,或表结构变了:清空重建,重新全量同步
      this.db.exec('BEGIN')
      for (const t of TABLES) this.db.exec(`DROP TABLE IF EXISTS ${t}`)
      this.db.exec(SCHEMA)
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      this.db.exec('COMMIT')
    }
    // 处理完的改动(发完同步回来了、或者服务器不收)记 7 天:同一条又被放进来(标签页交接时重发的)不会再发一遍
    this.db.exec('CREATE TABLE IF NOT EXISTS done_ops (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID')
    this.ops = this.rows<{ op: string; at: number; sent_at: number | null }>('SELECT op, at, sent_at FROM pending_ops ORDER BY seq').map((r) => ({ op: JSON.parse(r.op) as Op, at: r.at, sentAt: r.sent_at }))
    if ((this.meta<number>('fields') ?? 1) < FIELDS_VERSION) {
      this.setMeta('cursor', { ...this.cursor(), rev: -1, id: '', l: 0 })
      this.setMeta('fields', FIELDS_VERSION)
    }
  }

  // ----- SQL 小工具(语句编译一次反复用) -----
  private stmt(sql: string) {
    let s = this.stmts.get(sql)
    if (!s) {
      s = this.db.prepare(sql)
      this.stmts.set(sql, s)
    }
    return s
  }
  rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
    const s = this.stmt(sql)
    try {
      if (params.length) s.bind(params)
      const out: T[] = []
      while (s.step()) out.push(s.get({}) as T)
      return out
    } finally {
      s.reset(true)
    }
  }
  value(sql: string, params: unknown[] = []): unknown {
    const s = this.stmt(sql)
    try {
      if (params.length) s.bind(params)
      return s.step() ? Object.values(s.get({}))[0] : undefined
    } finally {
      s.reset(true)
    }
  }
  run(sql: string, params: unknown[] = []) {
    const s = this.stmt(sql)
    try {
      if (params.length) s.bind(params)
      s.step()
    } finally {
      s.reset(true)
    }
  }
  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const v = fn()
      this.db.exec('COMMIT')
      return v
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  meta<T>(k: string): T | undefined {
    const v = this.value('SELECT v FROM meta WHERE k = ?', [k])
    return typeof v === 'string' ? (JSON.parse(v) as T) : undefined
  }
  private setMeta(k: string, v: unknown) {
    this.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [k, JSON.stringify(v)])
  }

  // ----- 写一张照片(唯一的写入口:主表这一行 + 它在各小表里的几行) -----
  private writeRow(r: Rec, srv: string) {
    this.touch(this.itemOf(r.id), r)
    const loc = r.location && Object.keys(r.location).length ? r.location : null
    this.run(
      `INSERT INTO photos (id, taken_at, month, kind, category, archived, favorite, selfie, flagged_at, featured_at, viewed_at, lat, lon, country, province, place, no_loc, item, srv)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET taken_at = excluded.taken_at, month = excluded.month, kind = excluded.kind, category = excluded.category,
         archived = excluded.archived, favorite = excluded.favorite, selfie = excluded.selfie, flagged_at = excluded.flagged_at,
         featured_at = excluded.featured_at, viewed_at = excluded.viewed_at, lat = excluded.lat, lon = excluded.lon, country = excluded.country,
         province = excluded.province, place = excluded.place, no_loc = excluded.no_loc, item = excluded.item, srv = excluded.srv`,
      [
        r.id,
        r.takenAt,
        monthOf(r.takenAt),
        r.kind,
        r.category ?? null,
        r.archived ? 1 : 0,
        r.favorite ? 1 : 0,
        r.selfie ? 1 : 0,
        r.flaggedAt,
        r.featuredAt,
        r.viewedAt,
        r.geo?.[0] ?? null,
        r.geo?.[1] ?? null,
        loc?.country ?? null,
        loc?.province ?? null,
        loc?.place ?? null,
        loc ? 0 : 1,
        JSON.stringify(r),
        srv,
      ],
    )
    this.clearChildren(r.id)
    for (const [album, ord] of Object.entries(r.albums)) this.run('INSERT INTO photo_albums (album_id, photo_id, ord) VALUES (?, ?, ?)', [album, r.id, ord])
    for (const person of new Set(r.people)) this.run('INSERT INTO photo_people (person_id, photo_id) VALUES (?, ?)', [person, r.id])
    for (const tag of new Set(r.tags)) this.run('INSERT INTO photo_tags (tag, photo_id) VALUES (?, ?)', [tag, r.id])
    for (const kind of new Set(r.docKinds)) this.run('INSERT INTO photo_doc_kinds (kind, photo_id) VALUES (?, ?)', [kind, r.id])
    const terms = new Set<string>()
    for (const v of [...r.tags, r.category, ...(loc ? LOC_FIELDS.map((f) => loc[f]) : [])]) if (typeof v === 'string' && v) terms.add(fold(v))
    for (const t of terms) this.run('INSERT INTO photo_terms (term, photo_id) VALUES (?, ?)', [t, r.id])
  }
  private clearChildren(id: string) {
    for (const t of ['photo_albums', 'photo_people', 'photo_tags', 'photo_doc_kinds', 'photo_terms']) this.run(`DELETE FROM ${t} WHERE photo_id = ?`, [id])
  }
  private deleteRow(id: string) {
    this.touch(this.itemOf(id), null)
    this.clearChildren(id)
    this.run('DELETE FROM photos WHERE id = ?', [id])
  }
  private itemOf(id: string): Rec | null {
    const it = this.value('SELECT item FROM photos WHERE id = ?', [id])
    return typeof it === 'string' ? (JSON.parse(it) as Rec) : null
  }

  // ----- 张数和封面:只重算这次改到的那几项 -----
  private sum: Pick<Summary, 'counts' | 'covers' | 'albums'> = { counts: {}, covers: {}, albums: {} }
  private dirty = { all: true, keys: new Set<string>(), albums: new Set<string>() }
  /** 一张照片从 a 变成 b(null = 没有):记下哪些智能集合、哪些相册的张数 / 封面可能变了 */
  private touch(a: Rec | null, b: Rec | null) {
    if (this.dirty.all) return
    const same = !!a && !!b && a.takenAt === b.takenAt && a.thumb === b.thumb && a.archived === b.archived
    const check = (key: string, test: (r: Rec) => boolean) => {
      const x = !!a && test(a)
      const y = !!b && test(b)
      if ((x || y) && !(x && y && same)) this.dirty.keys.add(key)
    }
    for (const [k, t] of Object.entries(SMART)) check(k, t.test)
    check('map', (r) => !r.archived && r.geo != null)
    if (a?.featuredAt !== b?.featuredAt || (a?.featuredAt != null && !same)) this.dirty.keys.add('featured')
    if (a?.viewedAt !== b?.viewedAt || ((a?.viewedAt ?? b?.viewedAt) != null && !same)) this.dirty.keys.add('recentlyViewed')
    for (const album of new Set([...Object.keys(a?.albums ?? {}), ...Object.keys(b?.albums ?? {})]))
      if (!(same && a!.albums[album] === b!.albums[album])) this.dirty.albums.add(album)
  }

  /** 服务器的这份叠上所有还没确认的改动 */
  private shown(srv: Rec): Rec {
    let r = srv
    for (const o of this.ops) r = applyOp(r, o.op, o.at)
    return r
  }
  /** 重算这几张显示的那份(改动放进来、撤销、确认之后) */
  private recompute(ids: Iterable<string>) {
    for (const id of new Set(ids)) {
      const srv = this.value('SELECT srv FROM photos WHERE id = ?', [id])
      if (typeof srv === 'string') this.writeRow(this.shown(JSON.parse(srv) as Rec), srv)
    }
  }
  /** 旅行移出的照片、回忆的照片:服务器给的 + 改动,整份重写(都很小) */
  private writeGroups() {
    const g: Groups = structuredClone(this.meta<Groups>('groups') ?? { trips: {}, memories: {} })
    for (const o of this.ops) if (groupOp(o.op)) applyGroupOp(g, o.op)
    this.run('DELETE FROM trip_out')
    this.run('DELETE FROM memory_photos')
    for (const [trip, ids] of Object.entries(g.trips)) for (const id of new Set(ids)) this.run('INSERT INTO trip_out (trip_id, photo_id) VALUES (?, ?)', [trip, id])
    for (const [memory, [ids, out]] of Object.entries(g.memories)) {
      const gone = new Set(out)
      for (const id of new Set(ids)) if (!gone.has(id)) this.run('INSERT INTO memory_photos (memory_id, photo_id) VALUES (?, ?)', [memory, id])
    }
  }

  // ----- 同步(服务器的一页数据) -----
  /** 同步的进度:rev / id = 取到哪张了,del = 删除记录取到哪了,l = 列表(含旅行 / 回忆清单)的版本,full = 全量同步完成过 */
  cursor() {
    const c = this.meta<{ rev: number; id: string; del: number; l?: number; full: boolean }>('cursor') ?? { rev: -1, id: '', del: 0, full: false }
    return { rev: c.rev, id: c.id, del: c.del, l: c.l ?? 0, full: c.full }
  }
  /** 用不到的小图地址(照片删了,或换了新图):由 Worker 从浏览器缓存里删掉,见 takeStale */
  private stale: string[] = []
  takeStale(): string[] {
    return this.stale.splice(0)
  }
  private dropImages(old: Rec | null, now?: Rec) {
    if (!old) return
    for (const k of ['thumb', 'preview'] as const) if (old[k] && old[k] !== now?.[k]) this.stale.push(old[k])
  }
  applySync(page: { items: Rec[]; deleted: string[]; more: boolean; del: number; l: number; lists?: SyncLists }): boolean {
    if (!page.items.length && !page.deleted.length && !page.lists) {
      const c = this.cursor()
      if (c.full === (c.full || !page.more) && c.del === page.del && c.l === page.l) return false
    }
    this.tx(() => {
      let size = this.meta<number>('size') ?? 0
      for (const r of page.items) {
        const old = this.itemOf(r.id)
        if (!old) size++
        this.dropImages(old, r)
        this.writeRow(this.shown(r), JSON.stringify(r))
      }
      for (const id of page.deleted)
        if (this.value('SELECT 1 FROM photos WHERE id = ?', [id]) !== undefined) {
          this.dropImages(this.itemOf(id))
          this.deleteRow(id)
          size--
        }
      if (page.lists) {
        const { groups, ...lists } = page.lists
        this.setMeta('lists', lists)
        if (groups) {
          this.setMeta('groups', groups)
          this.writeGroups()
        }
      }
      const c = this.cursor()
      const last = page.items[page.items.length - 1]
      this.setMeta('cursor', { rev: last ? last.rev : c.rev, id: last ? last.id : c.id, del: page.del, l: page.l, full: c.full || !page.more })
      this.setMeta('size', size)
    })
    return true
  }
  /** 一次同步完成:在它开始之前就发出去的改动,服务器的数据里已经有了,不用再叠 */
  syncDone(startedAt: number): boolean {
    const old = this.ops.filter((o) => o.sentAt !== null && o.sentAt < startedAt)
    if (!old.length) return false
    this.drop(old.map((o) => o.op.id))
    return true
  }

  // ----- 发件箱的改动 -----
  /** 放进发件箱(同一条重复报来不重复记);发件箱就是 pending_ops 里还没发的那些,所有标签页共用 */
  queued(op: Op, at = Date.now()): boolean {
    if (this.ops.some((o) => o.op.id === op.id) || this.value('SELECT 1 FROM done_ops WHERE id = ?', [op.id]) !== undefined) return false
    // 影响到哪些照片:列出来的;删相册 / 合并人物是相册 / 人物里现有的全部
    const del = albumDeleted(op)
    const from = mergedFrom(op)
    const b = bodyOf(op)
    const ids = del
      ? this.rows<{ photo_id: string }>('SELECT photo_id FROM photo_albums WHERE album_id = ?', [del]).map((r) => r.photo_id)
      : from.length
        ? this.rows<{ photo_id: string }>(`SELECT DISTINCT photo_id FROM photo_people WHERE person_id IN (${from.map(() => '?').join(', ')})`, from).map((r) => r.photo_id)
        : pathOf(op) === '/api/people/remove'
          ? (b.assets ?? []).filter((x): x is string => typeof x === 'string')
          : listedIds(op)
    this.tx(() => {
      this.run('INSERT INTO pending_ops (id, op, ids, at) VALUES (?, ?, ?, ?)', [op.id, JSON.stringify(op), JSON.stringify(ids), at])
      this.ops.push({ op, at, sentAt: null })
      this.setMeta('enqueued', this.enqueued() + 1)
      this.recompute(ids)
      if (groupOp(op)) this.writeGroups()
    })
    return ids.length > 0 || groupOp(op) || recentOp(op) // 改相册名、固定这类不影响照片的,显示不变
  }
  /** 下一条要发的(按放进来的先后) */
  nextToSend(): Op | null {
    return this.ops.find((o) => o.sentAt === null)?.op ?? null
  }
  /** 还没发出去的有几条 */
  queueSize() {
    return this.ops.filter((o) => o.sentAt === null).length
  }
  /** 一共放进来过几条(读接口据此判断读的途中有没有新的改动) */
  enqueued() {
    return this.meta<number>('enqueued') ?? 0
  }
  /** 发完了:ok = 服务器收了(等下一次同步回来再拿掉);否则服务器不收,马上撤销 */
  settled(id: string, ok: boolean, at = Date.now()): boolean {
    const o = this.ops.find((x) => x.op.id === id)
    if (!o) return false
    if (!ok) {
      this.drop([id])
      return true
    }
    o.sentAt = at
    this.run('UPDATE pending_ops SET sent_at = ? WHERE id = ?', [at, id])
    return false
  }
  private drop(ids: string[]) {
    const gone = new Set(ids)
    this.tx(() => {
      const touched: string[] = []
      let groups = false
      for (const id of gone) {
        const affected = this.value('SELECT ids FROM pending_ops WHERE id = ?', [id])
        if (typeof affected === 'string') touched.push(...(JSON.parse(affected) as string[]))
        this.run('DELETE FROM pending_ops WHERE id = ?', [id])
        this.run('INSERT OR IGNORE INTO done_ops (id, at) VALUES (?, ?)', [id, Date.now()])
      }
      this.run('DELETE FROM done_ops WHERE at < ?', [Date.now() - 7 * 86_400_000])
      for (const o of this.ops) if (gone.has(o.op.id) && groupOp(o.op)) groups = true
      this.ops = this.ops.filter((o) => !gone.has(o.op.id))
      this.recompute(touched)
      if (groups) this.writeGroups()
    })
  }

  // ----- 时间线 -----
  buckets(src: TimelineSource): Bucket[] {
    const p = planOf(src, Date.now())
    if (p.order === 'added') {
      const n = Number(this.value(`SELECT COUNT(*) FROM ${p.from}${whereOf(p)}`, p.params))
      return n ? [{ month: ADDED, count: n }] : []
    }
    return this.rows<Bucket>(`SELECT p.month AS month, COUNT(*) AS count FROM ${p.from}${whereOf(p)} GROUP BY p.month ORDER BY p.month ${p.order === 'asc' ? 'ASC' : 'DESC'}`, p.params)
  }
  /** 从这个月(没有就按排序方向紧接着的那个月)的开头往后数 skip 张,取 limit 张(可以跨月) */
  slice(src: TimelineSource, month: string, skip: number, limit: number): Rec[] {
    const p = planOf(src, Date.now())
    const extra = p.order === 'added' ? [] : [p.order === 'asc' ? 'p.month >= ?' : 'p.month <= ?']
    const params = p.order === 'added' ? p.params : [...p.params, month]
    return this.items(`SELECT p.item FROM ${p.from}${whereOf(p, extra)}${orderBy(p)} LIMIT ? OFFSET ?`, [...params, Math.max(0, limit), Math.max(0, skip)])
  }
  /** 这几张里第一张在列表里的:在它那个月里排第几 */
  locateIds(src: TimelineSource, ids: string[]): { hit: { id: string; month: string; before: number } | null } {
    const p = planOf(src, Date.now())
    for (const id of ids) {
      const keyCol = p.order === 'added' ? `, ${p.key} AS k` : ''
      const row = this.rows<{ month: string; t: number; k?: number }>(`SELECT p.month AS month, p.taken_at AS t${keyCol} FROM ${p.from}${whereOf(p, ['p.id = ?'])}`, [...p.params, id])[0]
      if (!row) continue
      if (p.order === 'added') {
        const before = Number(
          this.value(`SELECT COUNT(*) FROM ${p.from}${whereOf(p, [`(${p.key} > ? OR (${p.key} = ? AND (p.taken_at > ? OR (p.taken_at = ? AND p.id > ?))))`])}`, [
            ...p.params,
            row.k,
            row.k,
            row.t,
            row.t,
            id,
          ]),
        )
        return { hit: { id, month: ADDED, before } }
      }
      const cmp = p.order === 'asc' ? '<' : '>'
      const before = Number(
        this.value(`SELECT COUNT(*) FROM ${p.from}${whereOf(p, ['p.month = ?', `(p.taken_at ${cmp} ? OR (p.taken_at = ? AND p.id ${cmp} ?))`])}`, [...p.params, row.month, row.t, row.t, id]),
      )
      return { hit: { id, month: row.month, before } }
    }
    return { hit: null }
  }
  /** 拍摄时间落在哪个月、那个月里排在它前面的有几张 */
  locateTime(src: TimelineSource, time: number): { month: string; before: number } {
    const p = planOf(src, Date.now())
    if (p.order === 'added') return { month: ADDED, before: 0 }
    const month = monthOf(time)
    const before = Number(this.value(`SELECT COUNT(*) FROM ${p.from}${whereOf(p, ['p.month = ?', `p.taken_at ${p.order === 'asc' ? '<' : '>'} ?`])}`, [...p.params, month, time]))
    return { month, before }
  }
  /** 全部(Select All、选封面) */
  all(src: TimelineSource): Rec[] {
    const p = planOf(src, Date.now())
    return this.items(`SELECT p.item FROM ${p.from}${whereOf(p)}${orderBy(p)}`, p.params)
  }
  /** 这些照片(按给的顺序;本地没有的跳过) */
  byIds(ids: string[]): Rec[] {
    const got = new Map(this.rows<{ id: string; item: string }>('SELECT id, item FROM photos WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]).map((r) => [r.id, r.item]))
    return ids.flatMap((id) => {
      const it = got.get(id)
      return it ? [JSON.parse(it) as Rec] : []
    })
  }
  private items(sql: string, params: unknown[]): Rec[] {
    return this.rows<{ item: string }>(sql, params).map((r) => JSON.parse(r.item) as Rec)
  }

  // ----- Collections 的张数和封面、相册、地图、标签 -----
  /** Collections 的张数和封面:第一次全算,之后只重算这期间改到的那几项(见 touch) */
  summary(owned: string[] = []): Summary {
    const { counts, covers, albums } = this.sum
    const all = this.dirty.all
    const want = (k: string) => all || this.dirty.keys.has(k)
    const cover = (sql: string, params: unknown[] = []) => {
      const r = this.rows<{ item: string }>(sql, params)[0]
      if (!r) return null
      const it = JSON.parse(r.item) as Rec
      return { id: it.id, thumb: it.thumb }
    }
    for (const [k, s] of Object.entries(SMART))
      if (want(k)) {
        counts[k] = Number(this.value(`SELECT COUNT(*) FROM photos WHERE ${s.sql}`, s.params))
        covers[k] = cover(`SELECT item FROM photos WHERE ${s.sql}${NEWEST}`, s.params)
      }
    // Media Types / Utilities 的封面跟着视频 / 文档变
    if (want('videos')) covers.mediaTypes = covers.videos
    if (want('documents')) covers.utilities = covers.documents
    if (want('map')) {
      covers.map = cover(`SELECT item FROM photos WHERE ${COVER_ONLY.map.sql}${NEWEST}`)
      counts.map = Number(this.value(`SELECT COUNT(*) FROM photos WHERE ${COVER_ONLY.map.sql}`))
    }
    // 精选:最新进精选的那张;最近查看:最近看的那张(没归档的),张数 = 最近看过的 1000 张里没归档的
    if (want('featured')) covers.featured = cover('SELECT item FROM photos WHERE featured_at IS NOT NULL AND archived = 0 ORDER BY featured_at DESC LIMIT 1')
    if (want('recentlyViewed')) {
      covers.recentlyViewed = cover('SELECT item FROM photos WHERE viewed_at IS NOT NULL AND archived = 0 ORDER BY viewed_at DESC LIMIT 1')
      counts.recentlyViewed = Number(this.value(`SELECT COUNT(*) FROM (SELECT archived FROM photos WHERE viewed_at IS NOT NULL ORDER BY viewed_at DESC LIMIT ${RECENT_MAX}) WHERE archived = 0`))
    }
    // 相册:张数不含归档的,封面(没自己选过时)= 最早加进去的一张
    if (all) {
      for (const k of Object.keys(albums)) delete albums[k]
      for (const r of this.rows<{ album_id: string; n: number }>('SELECT pa.album_id, SUM(p.archived = 0) AS n FROM photo_albums pa CROSS JOIN photos p ON p.id = pa.photo_id GROUP BY pa.album_id'))
        albums[r.album_id] = { count: Number(r.n), first: null }
      for (const r of this.rows<{ album_id: string; item: string }>(
        'SELECT f.album_id, p.item FROM (SELECT album_id, photo_id, MIN(ord) FROM photo_albums GROUP BY album_id) f CROSS JOIN photos p ON p.id = f.photo_id',
      )) {
        const it = JSON.parse(r.item) as Rec
        if (albums[r.album_id]) albums[r.album_id].first = { id: it.id, thumb: it.thumb }
      }
    } else
      for (const a of this.dirty.albums) {
        const first = cover('SELECT p.item FROM photo_albums pa CROSS JOIN photos p ON p.id = pa.photo_id WHERE pa.album_id = ? ORDER BY pa.ord LIMIT 1', [a])
        if (!first) delete albums[a]
        else albums[a] = { count: Number(this.value('SELECT SUM(p.archived = 0) FROM photo_albums pa CROSS JOIN photos p ON p.id = pa.photo_id WHERE pa.album_id = ?', [a])), first }
      }
    this.dirty = { all: false, keys: new Set(), albums: new Set() }
    const own: Record<string, Rec> = {}
    for (const id of new Set(owned)) {
      const it = this.itemOf(id)
      if (it) own[id] = it
    }
    const lists = this.lists()
    return { full: this.cursor().full, size: this.meta<number>('size') ?? 0, counts: { ...counts }, covers: { ...covers }, albums: { ...albums }, owned: own, lists, ...this.highlights(lists?.pins ?? []) }
  }
  /** 显示的列表:服务器的 + 还没确认的最近搜索改动;回忆的封面在本地库里看还在不在、没归档(不在了换成这条回忆里还在的第一张) */
  lists(): Lists | null {
    const srv = this.meta<ServerLists>('lists')
    if (!srv) return null
    let recents = srv.recents
    let pins = srv.pins ?? []
    const ops: string[] = []
    for (const o of this.ops)
      if (recentOp(o.op)) {
        ops.push(o.op.id)
        if (pathOf(o.op) === '/api/search/recents') recents = applyRecentOp(recents, o.op)
        else pins = applyPinOp(pins, o.op)
      }
    const memories = srv.memories.flatMap((m) => {
      const archived = m.cover ? this.value('SELECT archived FROM photos WHERE id = ?', [m.cover.id]) : 1
      if (archived === undefined || archived === 0) return [m] // 本地还没有这张(没同步完)时照服务器的
      const r = this.rows<{ item: string }>('SELECT p.item FROM memory_photos mp CROSS JOIN photos p ON p.id = mp.photo_id WHERE mp.memory_id = ? AND p.archived = 0 ORDER BY p.taken_at LIMIT 1', [m.id])[0]
      if (!r) return []
      const it = JSON.parse(r.item) as Rec
      return [{ ...m, cover: { id: it.id, thumb: it.thumb } }]
    })
    return { ...srv, memories, recents, pins, v: `${this.cursor().l}:${ops.join(',')}` }
  }
  /** Recent Days 的卡片:[from, to] 这几天里有可看照片的天,新的在前。
   *  可看的:参与精选的每组代表、视频(录屏除外);还没派生的先按大类(不是截图 / 文档 / 录屏,还没分类的先不算)。
   *  封面 = 照片分最高的(都没分取最新的);place = 最主要的地点,没有地点时 tag = 当天最多的标签 */
  private dayCards(from: number, to: number): Day[] {
    const lo = from * DAY_MS + DAY_START_MS
    const hi = (to + 1) * DAY_MS + DAY_START_MS
    const rows = this.items('SELECT p.item FROM photos p WHERE p.archived = 0 AND p.month >= ? AND p.month <= ? AND p.taken_at >= ? AND p.taken_at < ?', [monthOf(lo), monthOf(hi), lo, hi])
    const byDay = new Map<number, Rec[]>()
    for (const r of rows) {
      const day = Math.floor((r.takenAt - DAY_START_MS) / DAY_MS)
      byDay.set(day, [...(byDay.get(day) ?? []), r])
    }
    const shown = (r: Rec) => (r.kind === 'video' ? r.category !== '录屏' : r.pick != null ? r.pick : !!r.category && !EXCLUDED.includes(r.category))
    const top = (counts: Map<string, number>) => [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    return [...byDay]
      .sort((a, b) => b[0] - a[0])
      .flatMap(([day, all]) => {
        const picks = all.filter(shown)
        if (!picks.length) return []
        const cover = [...picks].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.takenAt - a.takenAt)[0]
        const places = new Map<string, number>()
        const tags = new Map<string, number>()
        for (const r of picks) {
          const loc = r.location ?? r.placeInferred
          const name = loc?.district ?? loc?.place ?? loc?.province ?? loc?.country
          if (name) places.set(name, (places.get(name) ?? 0) + 1)
          for (const t of r.tags) tags.set(t, (tags.get(t) ?? 0) + 1)
        }
        const place = top(places)
        return [{ day, count: all.length, cover: { id: cover.id, thumb: cover.thumb }, place, tag: place ? null : top(tags) }]
      })
  }
  /** Featured Photos、Recent Days、固定的某一天 */
  private highlights(pins: PinRef[]) {
    const today = logicalToday()
    const featured = this.items('SELECT p.item FROM photos p WHERE p.featured_at IS NOT NULL AND p.archived = 0 ORDER BY p.featured_at DESC LIMIT 12', [])
    const days = this.dayCards(today - 29, today)
    const pinDays: Record<string, Day> = {}
    for (const p of pins) {
      if (!p.id.startsWith('day:')) continue
      const d = Number(p.id.slice(4))
      if (!Number.isInteger(d)) continue
      // 这天没有可看的照片:照样显示,封面用这天的第一张
      pinDays[d] = this.dayCards(d, d)[0] ?? (() => {
        const lo = d * DAY_MS + DAY_START_MS
        const r = this.items('SELECT p.item FROM photos p WHERE p.archived = 0 AND p.taken_at >= ? AND p.taken_at < ? ORDER BY p.taken_at LIMIT 1', [lo, lo + DAY_MS])[0]
        return { day: d, count: Number(this.value('SELECT COUNT(*) FROM photos WHERE archived = 0 AND taken_at >= ? AND taken_at < ?', [lo, lo + DAY_MS])), cover: r ? { id: r.id, thumb: r.thumb } : null, place: null, tag: null }
      })()
    }
    return { featured, days, today, pinDays }
  }
  /** 地图上的照片:有坐标、没归档的,新的在前 */
  mapItems(limit = -1): (Rec & { lat: number; lon: number })[] {
    return this.rows<{ item: string; lat: number; lon: number }>('SELECT item, lat, lon FROM photos INDEXED BY photos_geo WHERE lat IS NOT NULL AND archived = 0 ORDER BY taken_at DESC LIMIT ?', [limit]).map((r) => ({
      ...(JSON.parse(r.item) as Rec),
      lat: r.lat,
      lon: r.lon,
    }))
  }
  /** 拍摄时间离 at 最近的一张有坐标的照片的位置(搜索地名时当参考点) */
  geoNear(at: number): { lat: number; lon: number; takenAt: number } | null {
    const before = this.rows<{ lat: number; lon: number; t: number }>('SELECT lat, lon, taken_at AS t FROM photos WHERE lat IS NOT NULL AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1', [at])[0]
    const after = this.rows<{ lat: number; lon: number; t: number }>('SELECT lat, lon, taken_at AS t FROM photos WHERE lat IS NOT NULL AND taken_at > ? ORDER BY taken_at LIMIT 1', [at])[0]
    const best = before && after ? (at - before.t <= after.t - at ? before : after) : (before ?? after)
    return best ? { lat: best.lat, lon: best.lon, takenAt: best.t } : null
  }
  /** 所有标签和张数(不含归档的照片),多的在前 */
  tagCounts(): { name: string; count: number }[] {
    return this.rows<{ name: string; count: number }>(
      'SELECT t.tag AS name, COUNT(*) AS count FROM photo_tags t CROSS JOIN photos p ON p.id = t.photo_id WHERE p.archived = 0 GROUP BY t.tag ORDER BY count DESC, name',
    )
  }
}
