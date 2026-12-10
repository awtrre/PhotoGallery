// 标签页和数据库线程之间的消息(都走 BroadcastChannel 'pg-db')。
// 只有一个标签页(拿到 Web Lock 的那个)开着数据库线程;所有标签页(包括它自己)都通过这个频道问它,
// 它换了(那个标签页关了),新的一上来就广播 ready,还没收到回答的问题重发一遍(所有方法都可以重复调用)。
import type { Summary } from './core'

export const CHANNEL = 'pg-db'
export const LEADER_LOCK = 'pg-db-leader'

export type Request = { t: 'req'; from: string; id: number; method: string; args: unknown[] }
export type Message =
  | Request
  | { t: 'res'; to: string; id: number; ok: true; value: unknown }
  | { t: 'res'; to: string; id: number; ok: false; error: string }
  /** 数据库线程开好了:没收到回答的问题重发 */
  | { t: 'ready' }
  /** 数据变了:带上新的张数和封面 */
  | { t: 'changed'; summary: Summary }
