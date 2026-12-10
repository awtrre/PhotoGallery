// ---------------------------------------------------------------------------
// 数据库线程:只有一个标签页(拿到 Web Lock 的)开它;库存在 OPFS 里(SQLite 官方的 SAH pool,不需要跨源隔离)。
// 所有标签页都通过 BroadcastChannel 问它(见 protocol.ts);同步也只在这里做。
// ---------------------------------------------------------------------------
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { Store, type Db, type Groups, type Op, type Rec } from './core'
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
type Page = { success: boolean; items: Rec[]; more: boolean; deleted: string[]; del: number; g: number; groups?: Groups }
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
async function syncOnce() {
  const startedAt = Date.now()
  let changed = false
  try {
    for (;;) {
      const c = store.cursor()
      const params = new URLSearchParams({ rev: String(c.rev), id: c.id, del: String(c.del), g: String(c.g) })
      const res = await fetch(`${BASE}/api/sync?${params}`, { cache: 'no-store' })
      const data = (await res.json().catch(() => null)) as Page | null
      if (!res.ok || !data?.success) throw new Error(`sync ${res.status}`)
      if (store.applySync(data)) changed = true
      if (!data.more) break
    }
    // 在这次同步开始之前就发完的改动,服务器的数据里已经有了:不用再叠
    if (store.syncDone(startedAt)) changed = true
  } finally {
    if (changed) changedSoon()
  }
}

// ---------- 通知各标签页 ----------
/** 智能集合自己选的封面:各标签页问过的照片,张数和封面里一起带上 */
const owned = new Set<string>()
let pending = false
function changedSoon() {
  if (pending) return
  pending = true
  setTimeout(() => {
    pending = false
    post({ t: 'changed', summary: store.summary([...owned]) })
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
  queued: (op: Op, at: number) => store.queued(op, at) && changedSoon(),
  settled: (id: string, ok: boolean, at: number) => store.settled(id, ok, at) && changedSoon(),
  reset: (ids: string[]) => store.reset(ids) && changedSoon(),
  buckets: (src) => store.buckets(src),
  slice: (src, month: string, skip: number, limit: number) => store.slice(src, month, skip, limit),
  locateIds: (src, ids: string[]) => store.locateIds(src, ids),
  locateTime: (src, time: number) => store.locateTime(src, time),
  all: (src) => store.all(src),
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
