// ---------------------------------------------------------------------------
// 改动的发件箱:所有"改东西"的请求都先放进这里(界面已经先改好了),按顺序一条条发,发成功才拿掉。
// - 存在本地照片库(SQLite)的 pending_ops 里,所有标签页共用一份,由开着数据库线程的那个标签页统一发(见 lib/db/worker.ts):
//   断网、关掉 App 都不丢,开了几个标签页也不会重复发
// - 网络不通 / 服务器暂时出错:不算失败,隔一会儿再试(网络恢复、回到前台时马上试),界面不改回去
// - 服务器明确不收(4xx,比如相册已经被删了):这条丢掉,调用方的 catch 收到错误(改回去、提示)
// - 读接口在发件箱清空之前先等着(见 client.ts 的 request):不会拿到改之前的数据把界面盖回去
// ---------------------------------------------------------------------------
import type { Person } from './types'
import { ApiError } from './error'
import { notifyAuthRequired } from './auth'
import { readJSON } from '../lib/cache'
import { call, onDbMessage, TAB } from '../lib/db/link'
import type { Op } from '../lib/db/core'

const OLD_KEY = 'outbox.v1' // 以前存在 localStorage 里的发件箱:启动时搬进本地库
const LAST_KEY = 'outbox.lastWrite'

const waiters = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
let size: number | null = null // 还没发的(所有标签页一共);还没问到时为 null
let remoteSeq = 0
let localSeq = 0
let sending = 0 // 这个标签页放进来、数据库线程还没收到的
let idleWaiters: (() => void)[] = []
let lastWrite = Number(localStorage.getItem(LAST_KEY) ?? 0) || 0

const idle = () => sending === 0 && size === 0
function settleIdle() {
  if (!idle()) return
  const ws = idleWaiters
  idleWaiters = []
  ws.forEach((w) => w())
}

onDbMessage((m) => {
  if (m.t === 'outbox') {
    size = m.size
    remoteSeq = m.seq
    settleIdle()
  } else if (m.t === 'settled') {
    if (m.ok) {
      lastWrite = Date.now()
      try {
        localStorage.setItem(LAST_KEY, String(lastWrite))
      } catch {}
    }
    const w = waiters.get(m.op.id)
    if (!w) return
    waiters.delete(m.op.id)
    if (m.ok) w.resolve(m.value)
    else w.reject(new ApiError(m.error, m.status))
  } else if (m.t === 'auth') notifyAuthRequired() // 锁屏会盖上;输对后整页重新加载,发件箱接着发
})

/** 合并人物:并进哪个人和后端一样挑:是"我"的 > 有名字的 > id 小的(从本地存着的人物列表里看;有不认识的就等同步,本地先不改) */
function withInto(op: Op): Op {
  if (op.path.split('?')[0] !== '/api/people/merge') return op
  const ids = ((op.json as { ids?: unknown[] } | undefined)?.ids ?? []).filter((x): x is number => typeof x === 'number')
  const known = (readJSON<{ people: Person[] }>('people.cache')?.people ?? []).filter((p) => ids.includes(p.id))
  known.sort((a, b) => Number(b.isMe) - Number(a.isMe) || Number(a.name == null) - Number(b.name == null) || a.id - b.id)
  return known.length && known.length === ids.length ? { ...op, into: known[0].id } : op
}

function put(op: Op) {
  sending++
  void call('enqueue', withInto(op), Date.now())
    .catch(() => {})
    .finally(() => {
      sending--
      settleIdle()
    })
}

/** 启动(登录后):搬旧的发件箱,接着发,网络恢复、回到前台时马上试 */
export function startOutbox() {
  try {
    const old = JSON.parse(localStorage.getItem(OLD_KEY) ?? '[]') as Op[]
    if (Array.isArray(old)) old.forEach((o) => put({ id: o.id, path: o.path, method: o.method, json: o.json }))
    localStorage.removeItem(OLD_KEY)
  } catch {}
  void call<{ size: number; seq: number }>('resume')
    .then((s) => {
      size = s.size
      remoteSeq = s.seq
      settleIdle()
    })
    .catch(() => {})
  const pump = () => void call('pump').catch(() => {})
  window.addEventListener('online', pump)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pump()
  })
}

/** 放进发件箱;返回的 Promise 在真正发成功时 resolve,服务器明确不收时 reject,网络不通时一直等(不会 reject) */
export function enqueue<T>(path: string, method: string, json?: unknown): Promise<T> {
  const op: Op = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, path, method, json, from: TAB }
  localSeq++
  const p = new Promise<T>((resolve, reject) => waiters.set(op.id, { resolve: resolve as (v: unknown) => void, reject }))
  put(op)
  return p
}
/** 发件箱清空(之前的改动都写进去了)时 resolve */
export function outboxIdle(): Promise<void> {
  if (idle()) return Promise.resolve()
  return new Promise((r) => idleWaiters.push(r))
}
/** 最近改过东西:读接口跳过浏览器缓存(有的接口缓存 60 秒,不跳过会拿到改之前的) */
export const wroteRecently = () => Date.now() - lastWrite < 6 * 60_000
/** 放进过多少条改动(读接口在读之前、读完后各看一次) */
export const writeSeq = () => localSeq + remoteSeq
