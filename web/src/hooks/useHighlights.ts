import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { Highlights } from '../api/types'
import { readJSON, writeJSON } from '../lib/cache'
import { logicalToday } from '../lib/format'

// Collections 首页的 Featured Photos 和 Recent Days:和相册列表一样先显示本地缓存,再在后台静默更新
const KEY = 'highlights.cache'

/** active 变成 true(切到 Collections)时在后台重新拉一次 */
export function useHighlights(active: boolean) {
  const [data, setData] = useState<Highlights | null>(() => readJSON<Highlights>(KEY))
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const reload = useCallback(async () => {
    try {
      const r = await api.highlights(logicalToday())
      if (!alive.current) return
      writeJSON(KEY, r)
      setData(r)
    } catch {} // 拉不到就继续显示缓存
  }, [])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload 为 async 请求,仅在 await 后更新 state
    if (active) void reload()
  }, [active, reload])
  /** 先在本地改(移出精选、确认 / 删除旅行……),界面马上变;之后照常 reload 拿后端的结果 */
  const patch = useCallback((fn: (h: Highlights) => Highlights) => {
    setData((h) => {
      if (!h) return h
      const next = fn(h)
      writeJSON(KEY, next)
      return next
    })
  }, [])
  return { data, reload, patch }
}
