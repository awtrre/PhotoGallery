import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { Pin } from '../api/types'
import { readJSON, writeJSON } from '../lib/cache'

// ---------------------------------------------------------------------------
// Collections 页的 Pinned:和相册集列表一样,先显示本地缓存(内存 + localStorage,含封面),再在后台静默更新;
// 改动(固定、取消固定、排序)先在本地改好马上显示,再整体存到后端,失败就重新取一遍后端的
// ---------------------------------------------------------------------------

const KEY = 'pins.cache'
let mem: Pin[] | null = null
const readPins = (): Pin[] | null => mem ?? readJSON<Pin[]>(KEY)
const keep = (list: Pin[]) => {
  mem = list
  writeJSON(KEY, list)
}

/** active 变成 true(切到 Collections)时在后台重新拉一次;有缓存时 loaded 一开始就是 true */
export function usePins(active: boolean) {
  const [pins, setPins] = useState<Pin[]>(() => readPins() ?? [])
  const [loaded, setLoaded] = useState(() => readPins() !== null)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  const seq = useRef(0) // 只认最后一次请求的结果(连着改几下时,先发的后到不能盖掉后发的)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const apply = (list: Pin[]) => {
    keep(list)
    setPins(list)
  }

  const reload = useCallback(async () => {
    const my = ++seq.current
    try {
      const r = await api.pins()
      if (!alive.current || my !== seq.current) return
      apply(r.pins)
      setError(null)
    } catch (e) {
      if (alive.current && my === seq.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (alive.current && my === seq.current) setLoaded(true)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload 为 async 请求,仅在 await 后更新 state
    if (active) void reload()
  }, [active, reload])

  /** 换成这个列表(新加的项封面可以先是 null,存好后换成后端给的)。失败时抛出错误,并重新取后端的 */
  const save = useCallback(
    async (next: Pin[]) => {
      apply(next)
      const my = ++seq.current
      try {
        const r = await api.setPins(next.map((p) => p.id))
        if (alive.current && my === seq.current) apply(r.pins)
      } catch (e) {
        if (alive.current && my === seq.current) void reload()
        throw e
      }
    },
    [reload],
  )
  /** 智能集合换封面(Make Key Photo、⋯ 里选封面) */
  const setCover = useCallback(async (id: string, assetId: string | null) => {
    const my = ++seq.current
    const r = await api.pinCover(id, assetId)
    if (alive.current && my === seq.current) apply(r.pins)
  }, [])
  return { pins, loaded, error, reload, save, setCover }
}
