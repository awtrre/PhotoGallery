// ---------------------------------------------------------------------------
// 数据库线程:只有一个标签页(拿到 Web Lock 的)开它;库存在 OPFS 里(SQLite 官方的 SAH pool,不需要跨源隔离)。
// 所有标签页都通过 BroadcastChannel 问它(见 protocol.ts);同步也只在这里做。
// ---------------------------------------------------------------------------
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { Store, type Db, type Op, type Rec, type SyncLists } from './core'
import { CHANNEL, type Message, type Request } from './protocol'

const BASE = import.meta.env.VITE_API_BASE ?? ''
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function open(): Promise<Db> {
  const sqlite3 = await sqlite3InitModule()
  // 上一个开着库的标签页刚关掉时,它的线程可能还没放开文件:等一会儿再试
  for (let i = 0; ; i++) {
    try {
      const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'pg-photos', preserveOnInitFailure: true, forceReinitIfPreviouslyFailed: true } as Parameters<typeof sqlite3.installOpfsSAHPoolVfs>[0])
      const db = new pool.OpfsSAHPoolDb('/photos.db')
      db.exec('PRAGMA journal_mode = TRUNCATE')
      return db as unknown as Db
    } catch (e) {
      if (i >= 8) throw e
      await sleep(Math.min(2000, 100 * 2 ** i))
    }
  }
}

const store = new Store(await open())
const ch = new BroadcastChannel(CHANNEL)
const post = (m: Message) => ch.postMessage(m)

// ---------- 同步 ----------
type Page = { success: boolean; items: Rec[]; more: boolean; deleted: string[]; del: number; l: number; lists?: SyncLists }
let syncing: Promise<void> | null = null
let again = false
/** 同步一次;正在同步时再要求,等这次完了再来一次 */
function sync(): Promise<void> {
  if (syncing) {
    again = true
    return syncing
  }
  syncing = (async () => {
    try {
      do {
        again = false
        await syncOnce()
      } while (again)
    } catch {
      // 网络不通、接口出错:下次再说,列表照旧用本地已有的
    } finally {
      syncing = null
    }
  })()
  return syncing
}
/** 删掉的照片、换了新图的照片:旧的缩略图 / 预览图从浏览器缓存里删掉(缓存由 sw.js 存,见 sw-template.js) */
async function dropCached(urls: string[]) {
  if (!urls.length || typeof caches === 'undefined') return
  try {
    const all = await Promise.all(['thumbs', 'previews'].map((n) => caches.open(n)))
    for (const u of urls) {
      const url = new URL(u, self.location.origin).href
      for (const c of all) await c.delete(url)
    }
  } catch {} // 隐私模式等拿不到 Cache API
}
async function syncOnce() {
  const startedAt = Date.now()
  let changed = false
  let fromServer = false
  try {
    for (;;) {
      const c = store.cursor()
      const params = new URLSearchParams({ rev: String(c.rev), id: c.id, del: String(c.del), l: String(c.l) })
      const res = await fetch(`${BASE}/api/sync?${params}`, { cache: 'no-store' })
      const data = (await res.json().catch(() => null)) as Page | null
      if (!res.ok || !data?.success) throw new Error(`sync ${res.status}`)
      if (store.applySync(data)) changed = fromServer = true
      if (!data.more) break
    }
    // 在这次同步开始之前就发完的改动,服务器的数据里已经有了:不用再叠
    if (store.syncDone(startedAt)) changed = true
  } finally {
    void dropCached(store.takeStale())
    if (changed) changedSoon(fromServer)
  }
}

// ---------- 发件箱:所有标签页放进来的改动,在这里按顺序一条条发 ----------
const SERVER_TRIES = 6 // 服务器出错(5xx)最多重试这么多次就放弃;网络不通一直重试
const backoff = (tries: number) => Math.min(30_000, 1000 * 2 ** Math.min(tries, 5))
const tries = new Map<string, number>()
let pumping = false
let paused = false // 会话过期(401):等重新登录后再发
let retryTimer: ReturnType<typeof setTimeout> | undefined
let syncTimer: ReturnType<typeof setTimeout> | undefined
const outboxState = () => ({ size: store.queueSize(), seq: store.enqueued() })
const postOutbox = () => post({ t: 'outbox', ...outboxState() })

async function pump() {
  if (pumping || paused) return
  pumping = true
  clearTimeout(retryTimer)
  try {
    for (let op = store.nextToSend(); op && !paused; op = store.nextToSend()) {
      let status = 0
      let data: { success?: boolean; error?: string } | null = null
      try {
        const res = await fetch(BASE + op.path, {
          method: op.method,
          headers: op.json !== undefined ? { 'Content-Type': 'application/json' } : undefined,
          body: op.json !== undefined ? JSON.stringify(op.json) : undefined,
        })
        status = res.status
        data = await res.json().catch(() => null)
        if (res.ok && data?.success) {
          tries.delete(op.id)
          store.settled(op.id, true)
          post({ t: 'settled', op, ok: true, value: data })
          postOutbox()
          // 发完一会儿同步一次:服务器的新数据回来后,这条就不用再叠了
          clearTimeout(syncTimer)
          syncTimer = setTimeout(() => void sync(), 600)
          continue
        }
      } catch {
        status = 0 // 网络不通
      }
      if (status === 401) {
        paused = true
        post({ t: 'auth' })
        break
      }
      const n = (tries.get(op.id) ?? 0) + 1
      tries.set(op.id, n)
      if (status === 0 || status === 408 || status === 429 || (status >= 500 && n < SERVER_TRIES)) {
        retryTimer = setTimeout(() => void pump(), backoff(n))
        break
      }
      // 服务器明确不收:丢掉这条,撤销它在本地的效果,告诉放进来的标签页
      tries.delete(op.id)
      if (store.settled(op.id, false)) changedSoon()
      post({ t: 'settled', op, ok: false, error: data?.error ?? `Request failed (${status})`, status })
      postOutbox()
    }
  } finally {
    pumping = false
  }
}

// ---------- 通知各标签页 ----------
/** 智能集合自己选的封面:各标签页问过的照片,张数和封面里一起带上 */
const owned = new Set<string>()
let pending = false
let pendingSynced = false
function changedSoon(synced = false) {
  if (synced) pendingSynced = true
  if (pending) return
  pending = true
  setTimeout(() => {
    pending = false
    const s = pendingSynced
    pendingSynced = false
    post({ t: 'changed', summary: store.summary([...owned]), ...(s ? { synced: true } : {}) })
  }, 0)
}

// ---------- 回答问题 ----------
const methods: Record<string, (...a: never[]) => unknown> = {
  /** 能用了:第一次打开要等全量同步完(断网就用已有的) */
  ready: async () => {
    if (!store.cursor().full) await sync()
    return store.cursor().full
  },
  sync: () => sync(),
  summary: () => store.summary([...owned]),
  /** 这几张照片也要带上(返回带上了的张数和封面) */
  own: (ids: string[]) => {
    ids.forEach((id) => owned.add(id))
    return store.summary([...owned])
  },
  /** 放进发件箱(重复放同一条不会重复记) */
  enqueue: (op: Op, at: number) => {
    if (store.queued(op, at)) changedSoon()
    postOutbox()
    void pump()
  },
  /** 登录后:接着发(会话过期停下的也接着发) */
  resume: () => {
    paused = false
    void pump()
    return outboxState()
  },
  pump: () => void pump(),
  buckets: (src) => store.buckets(src),
  slice: (src, month: string, skip: number, limit: number) => store.slice(src, month, skip, limit),
  locateIds: (src, ids: string[]) => store.locateIds(src, ids),
  locateTime: (src, time: number) => store.locateTime(src, time),
  all: (src) => store.all(src),
  byIds: (ids: string[]) => store.byIds(ids),
  mapItems: (limit?: number) => store.mapItems(limit),
  geoNear: (at: number) => store.geoNear(at),
  tagCounts: () => store.tagCounts(),
}

ch.onmessage = async (e: MessageEvent<Message>) => {
  const m = e.data
  if (m.t !== 'req') return
  const { from, id, method, args } = m as Request
  try {
    const fn = methods[method]
    if (!fn) throw new Error(`unknown method ${method}`)
    const value = await (fn as (...a: unknown[]) => unknown)(...args)
    post({ t: 'res', to: from, id, ok: true, value: value === undefined ? null : value })
  } catch (err) {
    post({ t: 'res', to: from, id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
post({ t: 'ready' })
postOutbox()
void pump()
