// 照片分析的调度(README「算法」):
// - 网页上传的新照片:传完立刻分析(用上传时生成的缩略图和预览图,不用再下载)
// - 旧照片和不经过网页进来的照片(ZIP、直接写进 R2 的):只在充电时在后台慢慢补;
//   浏览器拿不到电池状态(iPhone 的 Safari)时不自动跑,在面板里点 Start 才跑
// - 手动开始的(没插电 / iPhone)页面切到后台就暂停,回到前台继续;插着电的在后台也继续
// 状态用 subscribe / snapshot 给 React(useSyncExternalStore)

import { api, ApiError } from '../api/client'
import type { Item } from '../api/types'
import { onSynced, storeSize } from '../lib/photoStore'
import { ANALYSIS as A } from './config'
import type { AnalysisOut, WorkerIn, WorkerOut } from './worker'

export type Row = { id: string; thumb: string; status: 'running' | 'done' | 'failed'; faces?: number; error?: string }
/** power:charging 在充电;battery 用电池;unknown 浏览器不给电池状态(iPhone) */
export type AnalysisState = {
  total: number | null
  pending: number | null
  power: 'charging' | 'battery' | 'unknown'
  manual: boolean // 点过 Start(记在本地,刷新后接着跑);没点过或点了 Pause 就不补旧照片,插着电也一样
  paused: boolean // = !manual
  acked: boolean // 不显示右上角的勾:只有这个页面里把剩下的分析跑完了才显示,打开面板看过后不再显示(打开页面时已经全部分析完的直接不显示)
  base: number | null // 这一批开始时已经分析了几张:进度按这一批算(这个页面里已分析的 + 还剩的),全部做完后又有新照片时重新开始一批
  running: boolean // 正在分析
  rows: Row[] // 最近分析的(新的在前)
  error: string | null // 需要你处理的问题(比如页面代码过期、连续出错停下了)
  failures: number // 这个页面里分析失败、还没点 Retry 的张数:有就把按钮变成叉(和上传失败一样)
  halted: boolean // 连续出错 HALT_AFTER 次:停下不再往下算(不然后面每一张都报同样的错),点 Retry 才继续
  unposted: number // 旧照片里已经算好、还没上报的张数(攒够 POST_EVERY 张才发):进度按算好一张走一点,不等上报
}

// 开 / 停记在本地:刷新页面、电脑插着电,第一次也要手动 Start,之后刷新才自动接着跑;Pause 了刷新也不会自己开始
const ON_KEY = 'analysis.on'
const stored = (k: string) => {
  try {
    return localStorage.getItem(k) === '1'
  } catch {
    return false
  }
}
const store = (k: string, v: boolean) => {
  try {
    if (v) localStorage.setItem(k, '1')
    else localStorage.removeItem(k)
  } catch {}
}
const on0 = stored(ON_KEY)
let state: AnalysisState = { total: null, pending: null, power: 'unknown', manual: on0, paused: !on0, acked: true, base: null, running: false, rows: [], error: null, failures: 0, halted: false, unposted: 0 }
/** 连续失败几张就停下 */
const HALT_AFTER = 3
let streak = 0 // 连续失败了几张
const listeners = new Set<() => void>()
const set = (patch: Partial<AnalysisState>) => {
  const was = state.pending
  state = { ...state, ...patch }
  if (state.total !== null && state.pending !== null && (state.base === null || (was === 0 && state.pending > 0))) {
    state = { ...state, base: state.total - state.pending }
  }
  if (state.acked && state.pending) {
    state = { ...state, acked: false } // 有没分析的照片:显示进度圈,在这个页面跑完后变成勾
  }
  listeners.forEach((l) => l())
}
export const analysisStore = {
  subscribe: (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  snapshot: () => state,
}

// ---------- Worker ----------
let worker: Worker | null = null
let used = 0
let seq = 0
const waiting = new Map<number, { ok: (r: AnalysisOut) => void; fail: (e: Error) => void }>()
/** 手机和平板(含桌面版网站模式的 iPad):Worker 只用 CPU,见 worker.ts 开头 */
const mobile = () => /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
function getWorker(): Worker {
  if (worker && used < A.WORKER_RECYCLE) return worker
  worker?.terminate()
  used = 0
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: mobile() ? 'ep=wasm' : undefined })
  w.onmessage = (e: MessageEvent<WorkerOut>) => {
    const p = waiting.get(e.data.id)
    waiting.delete(e.data.id)
    if (!p) return
    if (e.data.ok) p.ok(e.data.result)
    else p.fail(new Error(e.data.error))
  }
  w.onerror = (e) => {
    // Worker 整个挂了(比如内存不够被杀):手上的都算失败,下次重建
    for (const p of waiting.values()) p.fail(new Error(e.message || 'Analysis worker crashed'))
    waiting.clear()
    if (worker === w) worker = null
  }
  worker = w
  return w
}
function runWorker(thumb: Blob, preview: Blob): Promise<AnalysisOut> {
  const w = getWorker()
  used++
  const id = ++seq
  return new Promise((ok, fail) => {
    waiting.set(id, { ok, fail })
    w.postMessage({ id, thumb, preview } satisfies WorkerIn)
  })
}

// ---------- 队列 ----------
type Job = { item: Item; thumb?: Blob; preview?: Blob }
const uploads: Job[] = [] // 刚上传的,优先
let backlog: Item[] = [] // 从服务器取来的待分析的旧照片
const failed = new Set<string>() // 这次打开页面里失败过的,不再重试
const inFlight = new Set<string>() // 已分析、还没上报的
let buffer: (AnalysisOut & { asset_id: string; clip_model: string; face_model: string })[] = []
const uploaded = new Set<string>() // buffer 里哪些是刚上传的(不在服务器给的总数里)
// 取待分析的游标:接着上一批往下找(服务器沿索引走,不用每次扫全库)。找完了 exhausted,等下次刷新进度发现还有没分析的再从头找
let cursor: string | null = null
let exhausted = false
let busy = false
let stopped = false // 代码版本过期等,不再跑

// 点过 Start 才补旧照片;插着电时页面在后台也继续(不费电池),没插电(或拿不到电池状态)的页面切到后台就停
const background = () => !stopped && !state.halted && state.manual && (state.power === 'charging' || !document.hidden)

async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Image not available (${res.status})`)
  return res.blob()
}

function addRow(row: Row) {
  set({ rows: [row, ...state.rows.filter((r) => r.id !== row.id)].slice(0, A.RECENT_ROWS) })
}
function patchRow(id: string, patch: Partial<Row>) {
  set({ rows: state.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) })
}

// 进度只在打开 App、打开面板、待分析取完、同步后照片张数变了、刚上传的分析完时向服务器要(服务器只读一行计数,总数用本地照片库的张数);平时按上报结果自己扣减
async function refreshStatus() {
  try {
    const s = await api.analysisStatus()
    if (s.pending > 0 && exhausted) {
      exhausted = false
      cursor = null
    }
    if (s.clipModel !== A.CLIP_MODEL || s.faceModel !== A.FACE_MODEL) {
      stopped = true
      set({ total: s.total, pending: s.pending, error: 'The app was updated. Reload the page to continue analyzing.' })
      return
    }
    set({ total: s.total, pending: s.pending })
  } catch {}
}

async function flush() {
  if (!buffer.length) return
  const items = buffer
  buffer = []
  try {
    const res = await api.analysisPost(items)
    const rejected = new Set(res.rejected.map((r) => r.id))
    // 旧照片存好一张,待分析少一张;这批里有刚上传的就重新问一次进度(它们可能已经同步进总数,也可能还没有)
    const saved = items.filter((it) => !rejected.has(it.asset_id))
    const fromBacklog = saved.filter((it) => !uploaded.has(it.asset_id)).length
    if (state.pending !== null) set({ pending: Math.max(0, state.pending - fromBacklog) })
    if (fromBacklog < saved.length) void refreshStatus()
    for (const r of res.rejected) {
      failed.add(r.id)
      patchRow(r.id, { status: 'failed', error: r.error })
    }
    if (res.rejected.length) set({ failures: state.failures + res.rejected.length })
    if (res.rejected.some((r) => r.error.includes('模型版本'))) {
      stopped = true
      set({ error: 'The app was updated. Reload the page to continue analyzing.' })
    }
  } catch (e) {
    // 网络问题:这些照片下次还会出现在待分析里,不算失败
    for (const it of items) patchRow(it.asset_id, { status: 'failed', error: e instanceof ApiError ? e.message : 'Network unavailable' })
    set({ failures: state.failures + items.length })
  } finally {
    // 这一批已经发过了(存上的已经从待分析里扣掉):不再算作"算好没上报"
    const backlogN = items.filter((it) => !uploaded.has(it.asset_id)).length
    if (backlogN) set({ unposted: Math.max(0, state.unposted - backlogN) })
    for (const it of items) {
      inFlight.delete(it.asset_id)
      uploaded.delete(it.asset_id)
    }
  }
}

async function nextJob(): Promise<Job | null> {
  if (state.halted) return null
  const up = uploads.shift()
  if (up) return up
  if (!background()) return null
  backlog = backlog.filter((it) => !failed.has(it.id) && !inFlight.has(it.id))
  if (!backlog.length && !exhausted) {
    try {
      const res = await api.analysisPending(A.PENDING_BATCH, [...failed, ...inFlight], cursor)
      backlog = res.items.filter((it) => !failed.has(it.id) && !inFlight.has(it.id))
      cursor = res.next
      if (!res.next) {
        exhausted = true
        void refreshStatus()
      }
    } catch {
      return null
    }
  }
  const it = backlog.shift()
  return it ? { item: it } : null
}

// 下载和计算错开:当前这张在 Worker 里算的时候,后面几张的缩略图和预览图已经在下载了(一张一张来的话大部分时间在等网络)。
// 手机用 CPU 算得慢,预取 2 张就够
const PREFETCH = mobile() ? 2 : A.PREFETCH
type Ready = { job: Job; blobs: Promise<[Blob, Blob]> }
function prefetch(job: Job): Ready {
  inFlight.add(job.item.id)
  const blobs = Promise.all([job.thumb ?? fetchBlob(job.item.thumb), job.preview ?? fetchBlob(job.item.preview)])
  blobs.catch(() => {}) // 轮到它时再处理失败
  return { job, blobs }
}

async function pump() {
  if (busy) return
  busy = true
  set({ running: true })
  const ahead: Ready[] = []
  try {
    for (;;) {
      while (ahead.length < PREFETCH) {
        const job = await nextJob()
        if (!job) break
        ahead.push(prefetch(job))
      }
      const next = ahead.shift()
      if (!next) break
      const { job } = next
      const { item } = job
      addRow({ id: item.id, thumb: item.thumb, status: 'running' })
      try {
        const [thumb, preview] = await next.blobs
        const out = await runWorker(thumb, preview)
        buffer.push({ asset_id: item.id, clip_model: A.CLIP_MODEL, face_model: A.FACE_MODEL, ...out })
        if (job.thumb) uploaded.add(item.id)
        else set({ unposted: state.unposted + 1 })
        patchRow(item.id, { status: 'done', faces: out.faces.length })
        streak = 0
      } catch (e) {
        inFlight.delete(item.id)
        failed.add(item.id)
        const msg = e instanceof Error ? e.message : String(e)
        patchRow(item.id, { status: 'failed', error: msg })
        streak++
        set({ failures: state.failures + 1 })
        if (streak >= HALT_AFTER) {
          // 连着几张都失败,多半是同一个原因(模型没下载下来、Worker 被系统杀掉……):停下,等你看过再点 Retry
          set({ halted: true, error: `Stopped after ${HALT_AFTER} failures in a row: ${msg}` })
          for (const r of ahead) inFlight.delete(r.job.item.id) // 已经预取的几张放回去,下次还会取到
          ahead.length = 0
          break
        }
      }
      if (buffer.length >= A.POST_EVERY || (!uploads.length && !background())) await flush()
    }
  } finally {
    await flush()
    busy = false
    set({ running: false })
    // 停下来的这段时间里又有新上传的
    if (uploads.length && !state.halted) void pump() // 停下了(连续出错)就等 Retry,不然这里会一直空转
  }
}

/** 网页上传完成后调用:用上传时生成的缩略图和预览图立刻分析(不看是否充电) */
export function analyzeUploaded(item: Item, thumb: Blob, preview: Blob) {
  if (stopped) return
  uploads.push({ item, thumb, preview })
  void pump()
}

/** 面板里的 Start / Pause:没有电池状态(iPhone)时只能手动开始;充电时自动跑的也可以暂停。新上传的照片不受影响,照样立刻分析 */
export function setManual(on: boolean) {
  store(ON_KEY, on)
  set({ manual: on, paused: !on })
  if (on) void pump()
}
/** 面板里的 Retry:失败的照片重新排进待分析,停下的接着跑,按钮的叉消失 */
export function retryFailed() {
  failed.clear()
  streak = 0
  exhausted = false
  cursor = null
  backlog = []
  set({ failures: 0, halted: false, error: stopped ? state.error : null, rows: state.rows.filter((r) => r.status !== 'failed') })
  void pump()
}
/** 现在是不是在(或会)自动补旧照片:面板按钮显示 Pause 还是 Start */
export const backgroundOn = (s: AnalysisState) => s.manual
/** 全部分析完、看过面板后关掉:右上角的勾不再显示 */
export function ackComplete() {
  if (state.pending !== 0 || state.acked) return
  set({ acked: true })
}

/** 打开面板时刷新一下进度 */
export const refreshAnalysis = refreshStatus

let started = false
/** App 启动时调用一次:读进度、盯电池和页面前后台 */
export function startAnalysis() {
  if (started) return
  started = true
  const check = () =>
    void refreshStatus().then(() => {
      if (background()) void pump()
    })
  check()
  // 同步回来了新照片(别的设备上传的、打开 App 后才同步到的):马上更新进度、接着分析,不用重开 App
  onSynced(() => {
    if (storeSize() !== state.total) check()
  })
  const nav = navigator as Navigator & { getBattery?: () => Promise<{ charging: boolean; addEventListener: (t: string, f: () => void) => void }> }
  nav
    .getBattery?.()
    .then((b) => {
      const update = () => {
        set({ power: b.charging ? 'charging' : 'battery' })
        if (background()) void pump()
      }
      update()
      b.addEventListener('chargingchange', update)
    })
    .catch(() => {})
  document.addEventListener('visibilitychange', () => {
    if (background()) void pump()
  })
}
