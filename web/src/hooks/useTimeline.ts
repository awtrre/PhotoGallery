import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import type { Bucket, Item, TimelineSource } from '../api/types'
import { useLatest } from './useLatest'
import { onAlbumAdd, onItemsChanged, onViewed } from '../lib/itemEvents'
import { onSynced, refreshStore, timelineHead, warmTimeline } from '../lib/photoStore'

/**
 * 时间线(按位置加载)。
 *
 * 先取当前条件下每个月有多少张(buckets),于是整条时间线有多长、每一张排第几、每个月从第几张开始都是确定的:
 * items 是一个长度等于总数的稀疏数组,没加载的位置是 undefined。网格按"第几张"排版,没加载的位置也占着准确的格子,
 * 所以可以从任意位置开始显示,往上翻和往下翻完全一样,加载回来的照片只是填进自己的格子,不会让别的照片挪位置。
 *
 * 网格滚动时告诉这里它看到了哪一段(ensure),这里按块(BLOCK 张)去取还没加载的部分,离可视区中心近的先取,
 * 滚走了的请求直接取消。换条件(筛选 / 排序 / 搜索)时先向网格要"现在屏幕上看到的是哪些照片"(snapshot),
 * 在新条件下查出它排第几(locate),把那附近的一段先取回来,再整个换过去,屏幕上的照片原位不动。
 */

const BLOCK = 100 // 一次取多少张(和块对齐:第 k 块是 [k*BLOCK, (k+1)*BLOCK))
const MAX_INFLIGHT = 3 // 同时最多几个请求
const PUMP_MS = 90 // 网格滚动时最多每隔多久发一轮请求:飞快地拖进度条时,中间经过的位置不会每一段都去请求

/** 换列表前记下的屏幕位置:可视区里的照片(离可视区中心近的在前)。
 *  scrY = 照片中心在滚动容器视口里的 y;col = 照片所在的列(含第一行的空位偏移);time = 正中心那张的拍摄时间(新列表里一张共同的照片都没有时按时间落位);
 *  top = 停在最顶部(换完仍停在顶部,只让第一张照片留在原来的那一列) */
export type Snap = { entries: { id: string; time: number; scrY: number; col: number }[]; time: number; top?: boolean }

/** 换成新列表时让网格把 index 这张放到哪里:scrY / col 同 Snap;center = 放到可视区正中间;top = 滚到最顶部。seq 每次换列表加一 */
export type Place = { seq: number; index: number; scrY: number; col: number; center?: boolean; top?: boolean; snap: Snap | null }

/** 进度条用:每个月从第几张开始、有几张 */
export type Section = { month: string; start: number; count: number }

type State = {
  key: string
  buckets: Bucket[]
  starts: number[] // starts[b] = 第 b 个月的第一张排第几;最后多一个 = 总数
  items: (Item | undefined)[]
  place: Place | null
  error: string | null
}

const EMPTY_STATE: State = { key: '', buckets: [], starts: [0], items: [], place: null, error: null }

const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7)
/** 按加入先后排(order=added)时整条时间线只有一个桶,月份是这个(见后端 ADDED_BUCKET) */
const ADDED = 'added'

function startsOf(buckets: Bucket[]): number[] {
  const s = [0]
  for (const b of buckets) s.push(s[s.length - 1] + b.count)
  return s
}

/** 第 i 张在第几个月(二分) */
function bucketAt(starts: number[], i: number): number {
  let lo = 0
  let hi = starts.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= i) lo = mid
    else hi = mid - 1
  }
  return lo
}

const keyOf = (src: TimelineSource | null) => (src ? JSON.stringify(src) : '')

/** 一段从 from 开始的照片放进稀疏数组。返回 false = 和每月张数对不上(数据在这期间变过) */
function fits(st: State, from: number, got: Item[], want: number): boolean {
  if (got.length < want) return false
  for (let j = 0; j < got.length; j++) {
    const i = from + j
    if (i >= st.items.length) break
    const m = st.buckets[bucketAt(st.starts, i)].month
    if (m !== ADDED && monthOf(got[j].takenAt) !== m) return false
  }
  return true
}

/** 按 Snap 在新条件下找位置:先找共同的照片,没有就按时间 */
async function locate(src: TimelineSource, buckets: Bucket[], starts: number[], snap: Snap): Promise<{ index: number; scrY: number; col: number } | null> {
  const total = starts[starts.length - 1]
  if (!total || !snap.entries.length) return null
  const byMonth = new Map(buckets.map((b, k) => [b.month, k]))
  const r = await api.locateIds(src, snap.entries.slice(0, 40).map((e) => e.id))
  if (r.hit) {
    const k = byMonth.get(r.hit.month)
    const e = snap.entries.find((x) => x.id === r.hit!.id)!
    if (k !== undefined) return { index: Math.min(total - 1, starts[k] + r.hit.before), scrY: e.scrY, col: e.col }
  }
  if (src.query.order === 'added') return null // 按加入先后排没有时间可以对:从头开始
  // 一张共同的照片都没有:按正中心那张的拍摄时间落位
  const m = monthOf(snap.time)
  const k = byMonth.get(m)
  const { scrY, col } = snap.entries[0]
  if (k !== undefined) {
    const t = await api.locateTime(src, snap.time)
    return { index: Math.min(total - 1, starts[k] + t.before), scrY, col }
  }
  // 那个月在新条件下没有照片:落在按排序方向紧接着的那个月的开头
  const asc = src.query.order === 'asc'
  const next = buckets.findIndex((b) => (asc ? b.month > m : b.month < m))
  return { index: next < 0 ? total - 1 : starts[next], scrY, col }
}

/** 别处改了照片时这条时间线怎么跟着变(见 lib/itemEvents):
 *  keep = 改完还该不该留在这里(不该就拿掉);accept = 不在这里的照片改完后该不该加进来(Library 取消归档、Favorites 里收藏);
 *  albumId = 这是哪个相册(加进这个相册的照片插进来) */
export type Follow = { keep?: (i: Item) => boolean; accept?: (i: Item) => boolean; albumId?: string }

/** 从头开始的一个状态:每月张数 + 开头一段(其余的由 pump 按需取) */
function headState(key: string, buckets: Bucket[], head: Item[]): State {
  const starts = startsOf(buckets)
  const items: (Item | undefined)[] = new Array(starts[starts.length - 1])
  for (let i = 0; i < head.length && i < items.length; i++) items[i] = head[i]
  return { key, buckets, starts, items, place: { seq: 1, index: 0, scrY: 0, col: 0, top: true, snap: null }, error: null }
}

/** 这个列表打开过(本地库记着它的开头一段):第一次渲染就把开头排好 */
function stateNow(src: TimelineSource | null, key: string): State | null {
  const h = src ? timelineHead(src) : null
  return h ? headState(key, h.buckets, h.items) : null
}

/** 重新从头取(Recently Viewed 重排) */
async function freshState(src: TimelineSource, key: string): Promise<State> {
  const { buckets } = await api.buckets(src)
  const head = buckets.length ? (await api.slice(src, buckets[0].month, 0, 2 * BLOCK)).items : []
  return headState(key, buckets, head)
}

export function useTimeline(src: TimelineSource | null, { snapshot, follow }: { snapshot?: () => Snap | null; follow?: Follow } = {}) {
  const key = keyOf(src)
  // 打开时本地库已经好了:第一次渲染就把照片放好,在打开动画开始前一次排完(不然照片在动画头几帧里分几次塞进来,和动画抢主线程,一开始会顿一下)
  const [st, setSt] = useState<State>(() => stateNow(src, key) ?? EMPTY_STATE)
  const stRef = useRef(st)
  stRef.current = st
  const srcRef = useRef(src)
  srcRef.current = src
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot

  const gen = useRef(0) // 换列表、删照片都加一:之前发出去的请求回来后直接丢掉(位置已经变了)
  const resetCtl = useRef<AbortController | null>(null)
  const inflight = useRef(new Map<number, { ctl: AbortController; gen: number }>()) // 块号 -> 请求
  const wanted = useRef<Record<string, [number, number]>>({}) // 各个使用方(网格、查看器)想看的范围
  const pumpTimer = useRef(0)
  const focusRef = useRef<string | null>(null)
  const sortMemory = useRef<Record<'asc' | 'desc' | 'added', Snap | null>>({ asc: null, desc: null, added: null })
  const lastStale = useRef(0)
  const staleRun = useRef(0) // 连着几次对不上
  const [reloadTick, setReloadTick] = useState(0)
  const [placedFocus, setPlacedFocus] = useState<string | null>(null)

  // ---------- 按块加载 ----------
  const pump = useCallback(() => {
    pumpTimer.current = 0
    const s = stRef.current
    const cur = srcRef.current
    if (!cur || s.key !== keyOf(cur) || resetCtl.current) return // 正在换列表:等换完
    const total = s.items.length
    const ranges = Object.values(wanted.current)
    // 不在任何想看的范围(前后再留一块)里的请求取消掉:拖进度条飞快经过的位置不必等它回来
    for (const [blk, r] of inflight.current) {
      const a = blk * BLOCK
      const keep = ranges.some(([from, to]) => a + BLOCK > from - BLOCK && a < to + BLOCK)
      if (!keep) {
        r.ctl.abort()
        inflight.current.delete(blk)
      }
    }
    // 还缺的块,离各自范围中心近的先取
    const need: { blk: number; d: number }[] = []
    const seen = new Set<number>()
    for (const [from, to] of ranges) {
      const lo = Math.max(0, from)
      const hi = Math.min(total, to)
      if (lo >= hi) continue
      const mid = (lo + hi) / 2
      for (let blk = Math.floor(lo / BLOCK); blk * BLOCK < hi; blk++) {
        if (seen.has(blk) || inflight.current.has(blk)) continue
        seen.add(blk)
        const a = blk * BLOCK
        const b = Math.min(total, a + BLOCK)
        let missing = false
        for (let i = a; i < b; i++) {
          if (!s.items[i]) {
            missing = true
            break
          }
        }
        if (missing) need.push({ blk, d: Math.abs(a + (b - a) / 2 - mid) })
      }
    }
    need.sort((x, y) => x.d - y.d)
    for (const { blk } of need) {
      if (inflight.current.size >= MAX_INFLIGHT) break
      const from = blk * BLOCK
      const count = Math.min(BLOCK, total - from)
      const k = bucketAt(s.starts, from)
      const ctl = new AbortController()
      const my = gen.current
      inflight.current.set(blk, { ctl, gen: my })
      api
        .slice(cur, s.buckets[k].month, from - s.starts[k], count)
        .then(({ items: got }) => {
          if (my !== gen.current) return
          const now = stRef.current
          if (!fits(now, from, got, count)) {
            // 和每月张数对不上:数据在这期间变过(上传、删除、别的设备改了)。重新取一遍每月张数,屏幕上的照片留在原位
            // 连着对不上(比如计数表本身和照片对不上)就越等越久再重取:5 秒、10 秒、20 秒……最多 5 分钟;页面在后台不重取。
            // 不然开着页面就每 5 秒把这一段重新取一遍,一天能读掉几百万行
            const wait = Math.min(300_000, 5000 * 2 ** staleRun.current)
            if (document.visibilityState === 'visible' && Date.now() - lastStale.current > wait) {
              lastStale.current = Date.now()
              staleRun.current++
              setReloadTick((n) => n + 1)
              return
            }
          } else staleRun.current = 0
          setSt((p) => (p.key === now.key ? { ...p, items: mergeInto(p.items, from, got), error: null } : p))
        })
        .catch((e) => {
          if (my !== gen.current || ctl.signal.aborted) return
          setSt((p) => ({ ...p, error: e instanceof Error ? e.message : '加载失败' }))
        })
        .finally(() => {
          if (inflight.current.get(blk)?.ctl === ctl) inflight.current.delete(blk)
          if (my === gen.current) schedule()
        })
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const schedule = useCallback(() => {
    if (!pumpTimer.current) pumpTimer.current = window.setTimeout(pump, PUMP_MS)
  }, [pump])

  /** 使用方告诉这里它现在要看 [from, to) 这一段(channel 区分网格、查看器,各管各的) */
  const ensure = useCallback(
    (from: number, to: number, channel = 'grid') => {
      const prev = wanted.current[channel]
      if (prev && prev[0] === from && prev[1] === to) return
      wanted.current[channel] = [from, to]
      schedule()
    },
    [schedule],
  )
  const release = useCallback((channel: string) => {
    delete wanted.current[channel]
    if (channel === 'viewer' && recentDirty.current) window.setTimeout(() => resortRef.current(), 600) // 等查看器关闭的动画放完
    else if (channel === 'viewer' && syncDirty.current) window.setTimeout(() => serverChangeRef.current(), 600)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- 换列表 ----------
  const prevKey = useRef('')
  useEffect(() => {
    if (!src) return
    warmTimeline(src) // 下次打开时第一次渲染就有开头一段
    // 第一次渲染时已经排好了:不再取一遍(再取会在打开动画中途重新渲染一次)
    if (!prevKey.current && stRef.current.key === key && key) {
      prevKey.current = key
      return
    }
    const cur = src
    const old = stRef.current
    const fromKey = prevKey.current
    prevKey.current = key
    // 要回到的位置:Show in All Photos 指定的照片,否则是网格现在屏幕上的照片
    const focus = focusRef.current
    focusRef.current = null
    let snap: Snap | null = null
    if (focus) snap = { entries: [{ id: focus, time: 0, scrY: 0, col: 0 }], time: 0 }
    else if (old.items.length || old.key) snap = snapshotRef.current?.() ?? null
    // 排序方向变了 = 重新排:记下旧方向的位置;新方向有记录就回到记录,没有就从头开始
    const oldOrder = fromKey ? ((JSON.parse(fromKey) as TimelineSource).query.order ?? 'desc') : null
    const newOrder = cur.query.order ?? 'desc'
    if (!focus && oldOrder !== null && oldOrder !== newOrder) {
      sortMemory.current[oldOrder] = snap
      snap = sortMemory.current[newOrder]
    }

    resetCtl.current?.abort()
    const ctl = new AbortController()
    resetCtl.current = ctl
    const my = ++gen.current
    for (const r of inflight.current.values()) r.ctl.abort()
    inflight.current.clear()

    void (async () => {
      try {
        const { buckets } = await api.buckets(cur)
        const starts = startsOf(buckets)
        const total = starts[starts.length - 1]
        const items: (Item | undefined)[] = new Array(total)
        let place: Place | null = null
        const hit = snap ? await locate(cur, buckets, starts, snap) : null
        if (hit) place = { seq: 0, ...hit, center: !!focus, top: !!snap?.top, snap: focus ? null : snap }
        // 落点附近先取一段(落点前面一屏多、后面一屏多),换过去时屏幕上直接就是照片。
        // Show in All Photos 不等:知道位置就跳过去,照片由 pump 接着加载(先显示 Loading)
        const at = place ? place.index : 0
        const from = Math.max(0, Math.min(at - 60, total - 2 * BLOCK))
        const count = Math.min(2 * BLOCK, total - from)
        if (count > 0 && !focus) {
          const k = bucketAt(starts, from)
          const { items: got } = await api.slice(cur, buckets[k].month, from - starts[k], count)
          for (let j = 0; j < got.length && from + j < total; j++) items[from + j] = got[j]
        }
        if (my !== gen.current) return
        resetCtl.current = null
        setSt((p) => ({ key, buckets, starts, items, place: place ? { ...place, seq: (p.place?.seq ?? 0) + 1 } : { seq: (p.place?.seq ?? 0) + 1, index: 0, scrY: 0, col: 0, top: true, snap: null }, error: null }))
        if (focus) setPlacedFocus(focus)
        schedule()
      } catch (e) {
        if (my !== gen.current || ctl.signal.aborted) return
        resetCtl.current = null
        setSt((p) => ({ ...(p.key === key ? p : { ...EMPTY_STATE, key }), error: e instanceof Error ? e.message : '加载失败' }))
      }
    })()
  }, [key, reloadTick]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () => () => {
      resetCtl.current?.abort()
      for (const r of inflight.current.values()) r.ctl.abort()
      window.clearTimeout(pumpTimer.current)
    },
    [],
  )

  // ---------- 本地修改 ----------
  /** 就地改一张照片的字段(收藏、说明、拍摄时间等),不重新请求 */
  const patch = useCallback((id: string, changes: Partial<Item>) => {
    setSt((p) => {
      const i = p.items.findIndex((x) => x?.id === id)
      if (i < 0) return p
      const items = p.items.slice()
      items[i] = { ...items[i]!, ...changes }
      return { ...p, items }
    })
  }, [])

  /** 从列表里去掉几张照片(归档、移出相册等);后面的照片往前补,所在月份的张数跟着减 */
  const remove = useCallback((ids: string[]) => {
    if (!ids.length) return
    const gone = new Set(ids)
    setSt((p) => {
      const drop: number[] = []
      p.items.forEach((x, i) => {
        if (x && gone.has(x.id)) drop.push(i)
      })
      if (!drop.length) return p
      const counts = p.buckets.map((b) => b.count)
      for (const i of drop) counts[bucketAt(p.starts, i)]--
      const buckets = p.buckets.map((b, k) => ({ ...b, count: counts[k] })).filter((b) => b.count > 0)
      const dropSet = new Set(drop)
      const items: (Item | undefined)[] = new Array(p.items.length - drop.length)
      let w = 0
      for (let i = 0; i < p.items.length; i++) if (!dropSet.has(i)) items[w++] = p.items[i]
      return { ...p, buckets, starts: startsOf(buckets), items }
    })
    // 位置都变了:进行中的请求作废,缺的部分重新取
    gen.current++
    for (const r of inflight.current.values()) r.ctl.abort()
    inflight.current.clear()
    schedule()
  }, [schedule])

  /** 插进几张照片(加进相册、取消归档……):按这条时间线的排序放进对应的月份;还没加载的地方先放个大概的位置,之后重新取时按后端的 */
  const insert = useCallback((add: Item[]) => {
    if (!add.length) return
    const cur = srcRef.current
    const order = cur?.query.order ?? 'desc'
    setSt((p) => {
      if (!cur || p.key !== keyOf(cur)) return p
      const have = new Set(p.items.map((x) => x?.id))
      let buckets = p.buckets.slice()
      const items = p.items.slice()
      let changed = false
      for (const it of add) {
        if (have.has(it.id)) continue
        have.add(it.id)
        changed = true
        const month = order === 'added' ? ADDED : monthOf(it.takenAt)
        let k = buckets.findIndex((b) => b.month === month)
        if (k < 0) {
          // 这个月原来没有照片:按排序方向插一个新月份
          k = buckets.findIndex((b) => (order === 'asc' ? b.month > month : b.month < month))
          if (k < 0) k = buckets.length
          buckets.splice(k, 0, { month, count: 0 })
        }
        const starts = startsOf(buckets)
        let pos = starts[k] // 按加入先后排:新加的排最前
        if (order !== 'added') {
          pos = starts[k + 1]
          for (let i = starts[k]; i < starts[k + 1]; i++) {
            const x = items[i]
            if (x && (order === 'asc' ? x.takenAt > it.takenAt : x.takenAt < it.takenAt)) {
              pos = i
              break
            }
          }
        }
        items.splice(pos, 0, it)
        buckets = buckets.map((b, j) => (j === k ? { ...b, count: b.count + 1 } : b))
      }
      if (!changed) return p
      return { ...p, buckets, starts: startsOf(buckets), items }
    })
    gen.current++
    for (const r of inflight.current.values()) r.ctl.abort()
    inflight.current.clear()
    schedule()
  }, [schedule])

  // 别处改了照片:这里的跟着改;改完不该留着的过一会儿再拿掉(这条列表自己的查看器先播完缩小消失的动画)
  const followRef = useLatest(follow)
  useEffect(() => {
    const offItems = onItemsChanged(({ items: list, changes }) => {
      const f = followRef.current
      const present = new Set(stRef.current.items.map((x) => x?.id))
      for (const it of list) if (present.has(it.id)) patch(it.id, changes)
      const next = list.map((it) => ({ ...it, ...changes }))
      if (f?.accept) insert(next.filter((it) => !present.has(it.id) && f.accept!(it)))
      if (f?.keep) {
        const out = next.filter((it) => present.has(it.id) && !f.keep!(it)).map((it) => it.id)
        if (out.length)
          window.setTimeout(() => {
            const k = followRef.current?.keep
            remove(out.filter((id) => { const x = stRef.current.items.find((y) => y?.id === id); return x && k && !k(x) }))
          }, 1200)
      }
    })
    const offAdd = onAlbumAdd(({ albumId, items: list }) => {
      if (followRef.current?.albumId === albumId) insert(list)
    })
    return () => {
      offItems()
      offAdd()
    }
  }, [patch, insert, remove, followRef])

  /** 重新取一遍(上传完成后、出错后重试):屏幕上的照片留在原位 */
  const reload = useCallback(() => setReloadTick((n) => n + 1), [])

  // Recently Viewed 开着(哪怕盖在下面、切到了别的标签页)时又看了照片:按本地库重新排一遍、回到最前面,刚看的在第一张。
  // "看过"不走 onItemsChanged(那只改照片本身,不换顺序)。这个列表自己的查看器开着(在 Recently Viewed 里翻着看)时先不排,
  // 不然正在看的照片在查看器底下跟着挪位置;查看器关掉(release('viewer'))再排
  const isRecent = !!(src?.query as { recent?: unknown } | undefined)?.recent
  const recentDirty = useRef(false)
  const resort = useCallback(() => {
    recentDirty.current = false
    const k = stRef.current.key
    const cur = srcRef.current
    if (!k || !cur) return
    const my = ++gen.current
    void freshState(cur, k)
      .then((next) => {
        if (my !== gen.current) return
        setSt((p) => (p.key === k ? { ...next, place: { ...next.place!, seq: (p.place?.seq ?? 0) + 1 } } : p))
        schedule()
      })
      .catch(() => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const resortRef = useLatest(resort)
  useEffect(
    () =>
      isRecent
        ? onViewed(() => {
            if (wanted.current.viewer) recentDirty.current = true
            else resortRef.current()
          })
        : undefined,
    [isRecent, resortRef],
  )
  const retry = useCallback(() => {
    if (stRef.current.key === key) {
      setSt((p) => ({ ...p, error: null }))
      schedule()
    }
    if (!stRef.current.buckets.length) reload()
  }, [key, reload, schedule])

  // 服务器同步回来了改动(别的设备上传、删除、改了照片):
  // - 每月张数没变 = 只是照片本身改了(收藏、说明……):屏幕附近的就地换掉,位置一点不动
  // - 变了 = 重新排一遍(和上传完成后一样):停在顶部时,新照片排在第一格、其他的往后挤;不在顶部时,屏幕上的照片留在原位,新照片加在上面
  // 这个列表的查看器开着时先不动(正在看的照片会在底下挪位置),关掉再来
  const syncDirty = useRef(false)
  const serverChange = useCallback(() => {
    syncDirty.current = false
    const s = stRef.current
    const cur = srcRef.current
    if (!cur || !s.key || s.key !== keyOf(cur) || resetCtl.current) return
    const my = gen.current
    void (async () => {
      const { buckets } = await api.buckets(cur)
      if (my !== gen.current) return
      const same = buckets.length === s.buckets.length && buckets.every((b, k) => b.month === s.buckets[k].month && b.count === s.buckets[k].count)
      if (!same) return reload()
      for (const [from, to] of Object.values(wanted.current)) {
        for (let a = Math.max(0, Math.floor(from / BLOCK) * BLOCK); a < Math.min(s.items.length, to); a += BLOCK) {
          const k = bucketAt(s.starts, a)
          const { items: got } = await api.slice(cur, s.buckets[k].month, a - s.starts[k], Math.min(BLOCK, s.items.length - a))
          if (my !== gen.current) return
          setSt((p) => (p.key === s.key ? { ...p, items: mergeInto(p.items, a, got) } : p))
        }
      }
    })().catch(() => {})
  }, [reload])
  const serverChangeRef = useLatest(serverChange)
  // 打开一个照片列表(Library、相册、Favorites、Archive、人物、旅行、搜索……):后台刷新一次(规则见 refreshStore)
  useEffect(() => {
    if (key) refreshStore()
  }, [key])
  useEffect(
    () =>
      onSynced(() => {
        if (wanted.current.viewer) syncDirty.current = true
        else serverChangeRef.current()
      }),
    [serverChangeRef],
  )

  /** Show in All Photos:下一次换列表时把这张照片放到可视区正中间。条件没变就直接重新取一遍 */
  const focus = useCallback(
    (id: string, sameQuery: boolean) => {
      focusRef.current = id
      setPlacedFocus(null)
      if (sameQuery) reload()
    },
    [reload],
  )

  const fresh = st.key === key
  const sections = useMemo<Section[]>(() => st.buckets.map((b, k) => ({ month: b.month, start: st.starts[k], count: b.count })), [st.buckets, st.starts])
  return {
    /** 当前显示的列表(稀疏,没加载的位置是 undefined)。换条件后新列表准备好之前,继续是旧列表 */
    items: st.items,
    total: st.key ? st.items.length : null,
    sections,
    place: st.place,
    /** 新条件的列表还没换上来 */
    switching: !fresh,
    /** 第一次加载还没回来(什么都没显示) */
    loading: !st.key && !st.error,
    error: st.error,
    /** Show in All Photos 的照片已经放好(值是那张照片的 id) */
    placedFocus,
    ensure,
    release,
    patch,
    remove,
    insert,
    reload,
    retry,
    focus,
  }
}

function mergeInto(items: (Item | undefined)[], from: number, got: Item[]) {
  const out = items.slice()
  for (let j = 0; j < got.length && from + j < out.length; j++) out[from + j] = got[j]
  return out
}

/** 稀疏列表里,包含第 i 张、连续都已加载的那一段 [a, b) */
export function loadedRun(items: (Item | undefined)[], i: number): [number, number] {
  if (i < 0 || !items[i]) return [i, i]
  let a = i
  let b = i + 1
  while (a > 0 && items[a - 1]) a--
  while (b < items.length && items[b]) b++
  return [a, b]
}

const NO_ITEMS: Item[] = []

/**
 * 查看器用的列表:时间线里包含点开那张、连续都已加载的一段。翻到快到两头时让时间线接着加载前后的照片,
 * 加载出来的照片连上这一段就自动并进来(前面补进来的由查看器自己保持当前这张不动)
 */
export function useViewerList(tl: { items: (Item | undefined)[]; ensure: (from: number, to: number, channel?: string) => void; release: (channel: string) => void }, openId: string | null) {
  // 时间线或点开的照片变了才重新算(渲染期间按前一次的结果调整,见 React 文档「根据 props 调整 state」);
  // list 记着上一次的照片:点开的那张在查看器里被归档、已经从时间线拿掉了,用查看器里还剩下的照片定位
  const [cache, setCache] = useState(() => {
    const run = viewerRun(tl.items, openId, NO_ITEMS)
    return { items: tl.items, openId, run, list: run?.list ?? NO_ITEMS }
  })
  let { run, list } = cache
  if (cache.items !== tl.items || cache.openId !== openId) {
    run = viewerRun(tl.items, openId, cache.list)
    list = run ? run.list : openId ? cache.list : NO_ITEMS
    setCache({ items: tl.items, openId, run, list })
  }
  const runRef = useLatest(run)
  const { ensure, release } = tl
  useEffect(() => {
    if (!openId) {
      release('viewer')
      return
    }
    const r = runRef.current
    if (r) ensure(r.i - BLOCK, r.i + BLOCK, 'viewer')
  }, [openId, ensure, release, runRef])
  const onNearEnd = useCallback(() => {
    const r = runRef.current
    if (r) ensure(r.b, r.b + BLOCK, 'viewer')
  }, [ensure, runRef])
  const onNearStart = useCallback(() => {
    const r = runRef.current
    if (r) ensure(r.a - BLOCK, r.a, 'viewer')
  }, [ensure, runRef])
  return { items: list, onNearEnd, onNearStart }
}

/** 查看器用的那一段:包含点开那张(找不到就用 prev 里还在时间线上的第一张)、连续都已加载的 [a, b) */
function viewerRun(items: (Item | undefined)[], openId: string | null, prev: Item[]) {
  if (!openId) return null
  let i = items.findIndex((x) => x?.id === openId)
  if (i < 0) for (const x of prev) if ((i = items.findIndex((y) => y?.id === x.id)) >= 0) break
  if (i < 0) return null
  const [a, b] = loadedRun(items, i)
  return { a, b, i, list: items.slice(a, b) as Item[] }
}
