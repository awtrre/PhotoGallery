import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import type { Highlights, Memory, Trip } from '../api/types'
import { readJSON, writeJSON } from '../lib/cache'
import { logicalToday } from '../lib/format'
import { syncStore } from '../lib/photoStore'
import { onShelf, useLists, useOverlay } from './useLists'

// Collections 首页的 Featured Photos 和 Recent Days:先显示本地缓存,再在后台静默更新。
// 旅行、回忆的列表随同步存在本地库里(hooks/useLists),这里合在一起给页面用
const KEY = 'highlights.cache'
type Fetched = Pick<Highlights, 'today' | 'featured' | 'days'>
type Shelf = { trips: Trip[]; memories: Memory[] }
const NONE: Shelf = { trips: [], memories: [] }

/** active 变成 true(切到 Collections)时在后台重新拉一次 Featured / Recent Days、同步一次列表 */
export function useHighlights(active: boolean) {
  const [fetched, setFetched] = useState<Fetched | null>(() => readJSON<Fetched>(KEY))
  const lists = useLists()
  const base = useMemo<Shelf>(() => (lists ? { trips: lists.trips, memories: onShelf(lists.memories) } : NONE), [lists?.trips, lists?.memories]) // eslint-disable-line react-hooks/exhaustive-deps
  const [shelf, updateShelf] = useOverlay(base, lists?.v ?? null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const reload = useCallback(async () => {
    void syncStore().catch(() => {})
    try {
      const r = await api.highlights(logicalToday())
      if (!alive.current) return
      const next = { today: r.today, featured: r.featured, days: r.days }
      writeJSON(KEY, next)
      setFetched(next)
    } catch {} // 拉不到就继续显示缓存
  }, [])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload 为 async 请求,仅在 await 后更新 state
    if (active) void reload()
  }, [active, reload])
  const data = useMemo<Highlights | null>(() => (fetched ? { ...fetched, ...shelf } : null), [fetched, shelf])
  /** 先在本地改(移出精选、确认 / 删除旅行……),界面马上变;之后照常 reload 拿后端的结果 */
  const patch = useCallback(
    (fn: (h: Highlights) => Highlights) => {
      setFetched((f) => {
        if (!f) return f
        const n = fn({ ...f, ...NONE })
        const next = { today: n.today, featured: n.featured, days: n.days }
        writeJSON(KEY, next)
        return next
      })
      updateShelf((s) => {
        const n = fn({ today: 0, featured: [], days: [], ...s })
        return { trips: n.trips ?? [], memories: n.memories ?? [] }
      })
    },
    [updateShelf],
  )
  return { data, reload, patch }
}
