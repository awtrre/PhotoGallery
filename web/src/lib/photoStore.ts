import { useSyncExternalStore } from 'react'
import type { AlbumSummary, Bucket, Item, MapItem, Person, TimelineSource } from '../api/types'
import { readJSON } from './cache'
import { onOutboxQueued, onOutboxSettled, pendingOps, type OutboxOp } from '../api/outbox'
import { isSmart, smartTest, type Cover, type Op, type Rec, type Summary } from './db/core'
import { CHANNEL, LEADER_LOCK, type Message, type Request } from './db/protocol'

// ---------------------------------------------------------------------------
// 本地照片库(主线程这一侧)。所有照片的资料在浏览器里的 SQLite(OPFS)里,Library、Favorites、Archive、相册、
// 搜索、人物、旅行、回忆、地图这些照片列表都在本地按索引查(见 db/core.ts),进去不用等网络。
//
// 多个标签页:只有一个标签页(拿到 Web Lock 的)开着数据库线程(db/worker.ts),所有标签页都通过 BroadcastChannel 问它;
// 那个标签页关了,下一个拿到锁的标签页接着开,没收到回答的问题重发一遍。同步也只由它做,数据变了它告诉所有标签页。
//
// 显示的 = 服务器的数据 + 还没被服务器确认的改动(发件箱里的、发出去了但还没同步回来的);改动在数据库里叠,见 core.ts。
// Collections 的张数和封面(Media Types / Utilities、Pinned、相册列表、搜索页)每次数据变了由数据库线程算好一起发过来,
// 这里存着一份,读的时候不用等。
// ---------------------------------------------------------------------------

export type { Rec }

// ---------- 和数据库线程说话 ----------
const TAB = crypto.randomUUID()
let channel: BroadcastChannel | null = null
let nextId = 0
const waiting = new Map<number, { msg: Request; resolve: (v: unknown) => void; reject: (e: Error) => void }>()

function link(): BroadcastChannel {
  if (channel) return channel
  const ch = new BroadcastChannel(CHANNEL)
  channel = ch
  ch.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data
    if (m.t === 'res') {
      if (m.to !== TAB) return
      const w = waiting.get(m.id)
      if (!w) return
      waiting.delete(m.id)
      if (m.ok) w.resolve(m.value)
      else w.reject(new Error(m.error))
    } else if (m.t === 'ready') {
      // 数据库线程(重新)开好了:之前没收到回答的再问一遍
      for (const w of waiting.values()) ch.postMessage(w.msg)
    } else if (m.t === 'changed') setSummary(m.summary)
  }
  // 抢到锁的标签页开数据库线程,一直拿着锁直到标签页关掉
  void navigator.locks.request(LEADER_LOCK, () => {
    const w = new Worker(new URL('./db/worker.ts', import.meta.url), { type: 'module', name: 'photo-db' })
    w.onerror = (e) => console.error('photo db', e.message)
    return new Promise<never>(() => {})
  })
  return ch
}

function call<T>(method: string, ...args: unknown[]): Promise<T> {
  const ch = link()
  const msg: Request = { t: 'req', from: TAB, id: ++nextId, method, args }
  return new Promise<T>((resolve, reject) => {
    waiting.set(msg.id, { msg, resolve: resolve as (v: unknown) => void, reject })
    ch.postMessage(msg)
  })
}

// ---------- 张数和封面(数据库线程发过来的一份) ----------
let summary: Summary | null = null
let dataVersion = 0 // 数据每变一次加一
let stamp = 0 // 要重画就加一(数据变了、标签数回来了)
const listeners = new Set<() => void>()
const notify = () => {
  stamp++
  listeners.forEach((f) => f())
}
function setSummary(s: Summary) {
  summary = s
  dataVersion++
  refreshHeads()
  notify()
}
/** 本地库变了(同步回来新数据、叠上 / 去掉改动) */
export function onStoreChanged(fn: () => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
/** 组件里用:本地库每变一次就重画(返回版本号,放进 useMemo 的依赖) */
export const useStoreVersion = () => useSyncExternalStore(onStoreChanged, () => stamp)

/** 一共多少张(含归档的、视频):同步把 assets 的每一行都带回来,本地库的张数就是服务器上的总数 */
export const storeSize = () => summary?.size ?? 0

// ---------- 启动、同步 ----------
let readyP: Promise<void> | null = null
/** 本地库能用了(第一次打开时等第一次全量同步完,断网时就用已有的) */
export function whenStoreReady(): Promise<void> {
  if (summary?.full) return Promise.resolve()
  readyP ??= call<boolean>('ready')
    .then(() => call<Summary>('summary'))
    .then(setSummary)
    .finally(() => {
      readyP = null
    })
  return readyP
}

let lastSync = 0
/** 同步一次(数据库线程那边正在同步时,等这次完了再来一次) */
export function syncStore(): Promise<void> {
  lastSync = Date.now()
  return call('sync')
}
let soon: number | undefined
const syncSoon = (ms = 600) => {
  window.clearTimeout(soon)
  soon = window.setTimeout(() => void syncStore().catch(() => {}), ms)
}

/** 发件箱的一条改动交给数据库。合并人物:并进哪个人和后端一样挑:是"我"的 > 有名字的 > id 小的(从本地存着的人物列表里看;有不认识的就等同步) */
function opOf(o: OutboxOp): Op {
  const op: Op = { id: o.id, path: o.path, method: o.method, json: o.json }
  if (o.path.split('?')[0] !== '/api/people/merge') return op
  const ids = ((o.json as { ids?: unknown[] } | undefined)?.ids ?? []).filter((x): x is number => typeof x === 'number')
  const known = (readJSON<{ people: Person[] }>('people.cache')?.people ?? []).filter((p) => ids.includes(p.id))
  known.sort((a, b) => Number(b.isMe) - Number(a.isMe) || Number(a.name == null) - Number(b.name == null) || a.id - b.id)
  return known.length && known.length === ids.length ? { ...op, into: known[0].id } : op
}

let started = false
/** 启动:接上数据库线程、同步,接上发件箱和前后台 */
export function startStore() {
  if (started) return
  started = true
  // 以前存在 IndexedDB 里的本地库:不用了
  try {
    indexedDB.deleteDatabase('pg-photos')
    localStorage.removeItem('photoStore.sent')
  } catch {}
  const queue = pendingOps().map(opOf)
  // 对一遍发件箱:上次关掉前被丢掉的改动撤销,还在的叠上(重复报不会重复叠)
  void call('reset', queue.map((o) => o.id)).catch(() => {})
  for (const op of queue) void call('queued', op, Date.now()).catch(() => {})
  void whenStoreReady().catch(() => {})
  void syncStore().catch(() => {})
  onOutboxQueued((o) => void call('queued', opOf(o), Date.now()).catch(() => {}))
  onOutboxSettled((o, ok) => {
    void call('settled', o.id, ok, Date.now()).catch(() => {})
    syncSoon()
  })
  window.addEventListener('online', () => syncSoon(0))
  // 回到前台:刚同步过(30 秒内)就不再同步,来回切 App 不会一直发请求
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastSync > 30_000) syncSoon(0)
  })
}

// ---------- 时间线(所有照片列表都在这里查,后端只负责同步数据) ----------
export const timeline = {
  buckets: async (src: TimelineSource) => {
    await whenStoreReady()
    return { buckets: await call<Bucket[]>('buckets', src) }
  },
  /** 从这个月(没有就按排序方向紧接着的那个月)的开头往后数 skip 张,取 limit 张(可以跨月) */
  slice: async (src: TimelineSource, month: string, skip: number, limit: number) => {
    await whenStoreReady()
    return { items: await call<Item[]>('slice', src, month, skip, limit) }
  },
  locateIds: async (src: TimelineSource, ids: string[]) => {
    await whenStoreReady()
    return call<{ hit: { id: string; month: string; before: number } | null }>('locateIds', src, ids)
  },
  locateTime: async (src: TimelineSource, time: number) => {
    await whenStoreReady()
    return call<{ month: string; before: number }>('locateTime', src, time)
  },
  /** 全部(Select All、选封面) */
  all: async (src: TimelineSource) => {
    await whenStoreReady()
    return call<Item[]>('all', src)
  },
}

/** 列表的第一张(没有为 null) */
export async function timelineFirst(src: TimelineSource): Promise<Item | null> {
  const { buckets } = await timeline.buckets(src)
  return buckets.length ? ((await timeline.slice(src, buckets[0].month, 0, 1)).items[0] ?? null) : null
}

/** 打开过的列表的开头一段(每月张数 + 前 HEAD 张):再打开时第一次渲染就把照片排好,不在打开动画中途再塞进来。数据变了在后台重取 */
export type TimelineHead = { buckets: Bucket[]; items: Item[] }
const HEAD = 200
const HEADS_MAX = 24
const heads = new Map<string, { src: TimelineSource; head: TimelineHead | null; at: number }>()
const headKey = (src: TimelineSource) => JSON.stringify(src)
async function loadHead(key: string) {
  const e = heads.get(key)
  if (!e) return
  const at = dataVersion
  try {
    const { buckets } = await timeline.buckets(e.src)
    const items = buckets.length ? (await timeline.slice(e.src, buckets[0].month, 0, HEAD)).items : []
    if (heads.get(key) === e && e.at <= at) Object.assign(e, { head: { buckets, items }, at })
  } catch {}
}
function refreshHeads() {
  for (const key of heads.keys()) void loadHead(key)
}
/** 记下这个列表,数据变了就在后台重取开头一段 */
export function warmTimeline(src: TimelineSource) {
  const key = headKey(src)
  const e = heads.get(key)
  heads.delete(key)
  heads.set(key, e ?? { src, head: null, at: -1 })
  if (heads.size > HEADS_MAX) heads.delete(heads.keys().next().value!)
  if (!e) void loadHead(key)
}
/** 记着的开头一段(没有就 null) */
export const timelineHead = (src: TimelineSource): TimelineHead | null => heads.get(headKey(src))?.head ?? null

// ---------- Collections 的张数和封面 ----------
/** 智能集合的张数(Media Types / Utilities 列表页);本地算不了(还没同步过)返回 null */
export function smartCounts(): Record<string, number> | null {
  return summary?.full ? summary.counts : null
}

const asked = new Set<string>()
/** 智能集合 / Media Types / Utilities 的封面:自己选的(own)还符合条件就用它,否则最新的一张。本地算不了返回 undefined */
export function smartCover(id: string, own?: string | null): Cover | undefined {
  const s = summary
  if (!s?.full || !(id in s.covers)) return undefined
  const mine = own && isSmart(id) ? s.owned[own] : undefined
  if (own && isSmart(id) && !mine && !asked.has(own)) {
    // 自己选的那张还没问过:问一下(回来后重画),这之前照旧用服务器给的
    asked.add(own)
    void call<Summary>('own', [own]).then(setSummary, () => asked.delete(own))
    return undefined
  }
  return mine && smartTest(id, mine) ? { id: mine.id, thumb: mine.thumb } : s.covers[id]
}

/** 相册列表的一项换成本地的张数和封面(封面没自己选过时用最早加进去的一张) */
export function albumLocal(a: AlbumSummary): AlbumSummary {
  if (!summary?.full) return a
  const x = summary.albums[a.id]
  const count = x?.count ?? 0
  const cover = a.own ? a.cover : (x?.first ?? null)
  return count === a.count && (cover?.id ?? null) === (a.cover?.id ?? null) ? a : { ...a, count, cover }
}

// ---------- 地图、地点、标签 ----------
/** 地图上的照片:有坐标、没归档的,新的在前(limit = 只要最新的几张) */
export async function mapItems(limit?: number): Promise<MapItem[]> {
  await whenStoreReady()
  return call<MapItem[]>('mapItems', limit)
}

/** 拍摄时间离 at 最近的一张有坐标的照片的位置(搜索地名时当参考点) */
export async function geoNear(at = Date.now()): Promise<{ lat: number; lon: number; takenAt: number } | null> {
  await whenStoreReady()
  return call('geoNear', at)
}

let tags: { list: { name: string; count: number }[]; at: number; loading: boolean } = { list: [], at: -1, loading: false }
/** 所有标签和张数(不含归档的照片),多的在前。先给记着的,数据变过就在后台重数(数完重画) */
export function tagCounts(): { name: string; count: number }[] {
  if (tags.at !== dataVersion && !tags.loading) {
    const at = dataVersion
    tags.loading = true
    void call<{ name: string; count: number }[]>('tagCounts')
      .then((list) => {
        tags = { list, at, loading: false }
        notify()
      })
      .catch(() => {
        tags.loading = false
      })
  }
  return tags.list
}
