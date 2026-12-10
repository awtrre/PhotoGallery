// ---------------------------------------------------------------------------
// 改动的发件箱:所有"改东西"的请求都先放进这里(界面已经先改好了),按顺序一条条发,发成功才拿掉。
// - 存在 localStorage:断网、关掉 App 都不丢,下次打开接着发
// - 网络不通 / 服务器暂时出错:不算失败,隔一会儿再试(网络恢复、回到前台时马上试),界面不改回去
// - 服务器明确不收(4xx,比如相册已经被删了):这条丢掉,调用方的 catch 收到错误(改回去、提示)
// - 读接口在发件箱清空之前先等着(见 client.ts 的 request):不会拿到改之前的数据把界面盖回去
// ---------------------------------------------------------------------------

export type OutboxOp = { id: string; path: string; method: string; json?: unknown; tries: number }
type Send = (op: OutboxOp) => Promise<unknown>
/** 发送出错时的状态码:0 = 网络不通 */
type Failure = { status: number; message: string }

const KEY = 'outbox.v1'
const LAST_KEY = 'outbox.lastWrite'
/** 服务器出错(5xx)最多重试这么多次就放弃;网络不通一直重试 */
const SERVER_TRIES = 6

const load = (): OutboxOp[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

const queue: OutboxOp[] = load()
const waiters = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
let idleWaiters: (() => void)[] = []
let running = false
let paused = false // 会话过期(401):等重新登录后整页重新加载再发
let timer: number | undefined
let sender: Send | null = null
let lastWrite = Number(localStorage.getItem(LAST_KEY) ?? 0) || 0
let seq = 0 // 每放进一条加一:读接口据此判断读的途中有没有新的改动

const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(queue))
  } catch {}
}

const backoff = (tries: number) => Math.min(30_000, 1000 * 2 ** Math.min(tries, 5))

function settleIdle() {
  if (queue.length) return
  const ws = idleWaiters
  idleWaiters = []
  ws.forEach((w) => w())
}

async function pump() {
  if (running || paused || !sender) return
  running = true
  window.clearTimeout(timer)
  try {
    while (queue.length && !paused) {
      const op = queue[0]
      try {
        const res = await sender(op)
        queue.shift()
        save()
        lastWrite = Date.now()
        try {
          localStorage.setItem(LAST_KEY, String(lastWrite))
        } catch {}
        waiters.get(op.id)?.resolve(res)
        waiters.delete(op.id)
        settled.forEach((f) => f(op, true))
      } catch (e) {
        const f = e as Failure
        const status = typeof f?.status === 'number' ? f.status : 0
        if (status === 401) {
          paused = true // 锁屏会盖上;输对后整页重新加载,发件箱从 localStorage 接着发
          break
        }
        const retry = status === 0 || status === 408 || status === 429 || (status >= 500 && op.tries + 1 < SERVER_TRIES)
        if (retry) {
          op.tries++
          save()
          timer = window.setTimeout(() => void pump(), backoff(op.tries))
          break
        }
        // 服务器明确不收:丢掉这条,告诉调用方
        queue.shift()
        save()
        waiters.get(op.id)?.reject(e)
        waiters.delete(op.id)
        settled.forEach((f) => f(op, false))
        window.dispatchEvent(new CustomEvent('pg:outbox-failed', { detail: { path: op.path, message: f?.message ?? String(e) } }))
      }
    }
  } finally {
    running = false
    settleIdle()
  }
}

/** 一条改动发完了(ok = 服务器收了;false = 明确不收、丢掉了)。本地照片库(lib/photoStore)据此决定什么时候不再叠这条改动 */
type Settled = (op: OutboxOp, ok: boolean) => void
const settled = new Set<Settled>()
export function onOutboxSettled(fn: Settled) {
  settled.add(fn)
  return () => void settled.delete(fn)
}
/** 放进一条改动时马上调用(本地照片库立刻叠上这条,列表不等) */
let queuedHook: ((op: OutboxOp) => void) | null = null
export function onOutboxQueued(fn: (op: OutboxOp) => void) {
  queuedHook = fn
}
/** 还没发出去的改动(按顺序) */
export const pendingOps = (): readonly OutboxOp[] => queue

/** 由 client.ts 在启动时接上真正的发送函数 */
export function setOutboxSender(send: Send) {
  sender = send
  void pump()
  window.addEventListener('online', () => void pump())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void pump()
  })
}

/** 放进发件箱;返回的 Promise 在真正发成功时 resolve,服务器明确不收时 reject,网络不通时一直等(不会 reject) */
export function enqueue<T>(path: string, method: string, json?: unknown): Promise<T> {
  const op: OutboxOp = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, path, method, json, tries: 0 }
  queue.push(op)
  seq++
  save()
  const p = new Promise<T>((resolve, reject) => waiters.set(op.id, { resolve: resolve as (v: unknown) => void, reject }))
  queuedHook?.(op)
  void pump()
  return p
}

/** 发件箱清空(之前的改动都写进去了)时 resolve */
export function outboxIdle(): Promise<void> {
  if (!queue.length) return Promise.resolve()
  return new Promise((r) => idleWaiters.push(r))
}

/** 最近改过东西:读接口跳过浏览器缓存(有的接口缓存 60 秒,不跳过会拿到改之前的) */
export const wroteRecently = () => Date.now() - lastWrite < 6 * 60_000

export const outboxSize = () => queue.length
/** 放进过多少条改动(读接口在读之前、读完后各看一次) */
export const writeSeq = () => seq
