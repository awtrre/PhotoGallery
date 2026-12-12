import { useSyncExternalStore } from 'react'
import type { AlbumSummary, Bucket, Item, MapItem, TimelineSource } from '../api/types'
import { startOutbox } from '../api/outbox'
import { isSmart, smartTest, type Cover, type Rec, type Summary } from './db/core'
export type { Lists, PinRef, Recent, ShelfMemory } from './db/core'
import { call, onDbMessage } from './db/link'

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
  highlights = { featured: s.featured, days: s.days, today: s.today, pinDays: s.pinDays }
  dataVersion++
  refreshHeadsSoon()
  notify()
}
const syncedListeners = new Set<() => void>()
onDbMessage((m) => {
  if (m.t !== 'changed') return
  setSummary(m.summary)
  if (m.synced) syncedListeners.forEach((f) => f())
})
/** 服务器同步回来了改动(别的设备上传、删除、改过的照片):开着的列表在原位更新 */
export function onSynced(fn: () => void) {
  syncedListeners.add(fn)
  return () => void syncedListeners.delete(fn)
}
/** 本地库变了(同步回来新数据、叠上 / 去掉改动) */
export function onStoreChanged(fn: () => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
/** 组件里用:本地库每变一次就重画(返回版本号,放进 useMemo 的依赖) */
export const useStoreVersion = () => useSyncExternalStore(onStoreChanged, () => stamp)

/** 相册、人物、旅行、回忆的列表和最近搜索(本地库里存着的,还没同步到过为 null);组件里用 hooks/useLists */
export const localLists = () => summary?.lists ?? null

/** Featured Photos、Recent Days、固定的某一天(本地库里算的,还没读出来为 null) */
export const localHighlights = () => highlights
let highlights: Pick<Summary, 'featured' | 'days' | 'today' | 'pinDays'> | null = null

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
/** 刷新的规则(全站统一):打开一个页面、回到前台、网络恢复时,在后台同步一次;10 秒内同步过就不再发
 *  (来回切页面、切 App 不会一直发请求)。同步回来的改动,开着的列表在原位更新(onSynced) */
const REFRESH_GAP = 10_000
export function refreshStore() {
  if (Date.now() - lastSync < REFRESH_GAP) return
  void syncStore().catch(() => {})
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
  // 请浏览器别在空间紧张时清掉本地库(清掉也不丢数据,只是要重新全量同步一次)
  void navigator.storage?.persist?.().catch(() => {})
  startOutbox()
  void whenStoreReady().catch(() => {})
  void syncStore().catch(() => {})
  window.addEventListener('online', refreshStore)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshStore()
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

/** 这些照片(按给的顺序;本地没有的跳过) */
export async function itemsByIds(ids: string[]): Promise<Item[]> {
  await whenStoreReady()
  return call<Item[]>('byIds', ids)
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
/** 数据变了:停下来 400ms 后再重取(连着改好几下、同步一页页回来时只重取一次) */
let headsTimer: number | undefined
function refreshHeadsSoon() {
  window.clearTimeout(headsTimer)
  headsTimer = window.setTimeout(() => {
    for (const key of heads.keys()) void loadHead(key)
  }, 400)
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
