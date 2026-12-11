// 标签页这一侧和数据库线程说话(见 protocol.ts):抢到 Web Lock 的标签页开数据库线程,所有标签页都通过 BroadcastChannel 问它
import { CHANNEL, LEADER_LOCK, type Message, type Request } from './protocol'

export const TAB = crypto.randomUUID()
let channel: BroadcastChannel | null = null
let nextId = 0
const waiting = new Map<number, { msg: Request; resolve: (v: unknown) => void; reject: (e: Error) => void }>()
const listeners = new Set<(m: Message) => void>()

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
      return
    }
    // 数据库线程(重新)开好了:之前没收到回答的再问一遍(所有方法都可以重复调用)
    if (m.t === 'ready') for (const w of waiting.values()) ch.postMessage(w.msg)
    listeners.forEach((f) => f(m))
  }
  // 抢到锁的标签页开数据库线程,一直拿着锁直到标签页关掉
  void navigator.locks.request(LEADER_LOCK, () => {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'photo-db' })
    w.onerror = (e) => console.error('photo db', e.message)
    return new Promise<never>(() => {})
  })
  return ch
}

/** 问数据库线程(它换了也会重问,直到有回答) */
export function call<T>(method: string, ...args: unknown[]): Promise<T> {
  const ch = link()
  const msg: Request = { t: 'req', from: TAB, id: ++nextId, method, args }
  return new Promise<T>((resolve, reject) => {
    waiting.set(msg.id, { msg, resolve: resolve as (v: unknown) => void, reject })
    ch.postMessage(msg)
  })
}

/** 数据库线程广播的消息(数据变了、发件箱的进度……) */
export function onDbMessage(fn: (m: Message) => void) {
  link()
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
