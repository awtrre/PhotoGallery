import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import type { Pin } from '../api/types'
import { readJSON, writeJSON } from '../lib/cache'
import { albumLocal, smartCover, useStoreVersion, whenStoreReady } from '../lib/photoStore'

// ---------------------------------------------------------------------------
// Collections 页的 Pinned:和相册集列表一样,先显示本地缓存(内存 + localStorage,含封面),再在后台静默更新;
// 改动(固定、取消固定、排序)先在本地改好马上显示,再整体存到后端,失败就重新取一遍后端的。
// 智能集合和相册的封面、张数用本地照片库算(收藏、加进相册……马上就变),人物、旅行、回忆、某一天照旧用后端给的
// ---------------------------------------------------------------------------

/** 换成本地算的封面 / 张数(本地算不了的照旧) */
function localPin(p: Pin): Pin {
  if ('album' in p) {
    const album = albumLocal(p.album)
    return album === p.album ? p : { ...p, album }
  }
  if ('cover' in p) {
    const cover = smartCover(p.id, p.own)
    return cover === undefined || (cover?.id ?? null) === (p.cover?.id ?? null) ? p : { ...p, cover }
  }
  return p
}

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
  // 存的是本地算好封面的版本:下次打开直接有封面,不先灰一下
  const apply = (list: Pin[]) => {
    const out = list.map(localPin)
    keep(out)
    setPins(out)
  }

  const reload = useCallback(async () => {
    const my = ++seq.current
    try {
      const [r] = await Promise.all([api.pins(), whenStoreReady()]) // 智能集合的封面在本地算:等本地库读出来再换,不闪灰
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
  // 先换成这张(不等后端);恢复默认(null)时本地算出最新的一张(本地库还没好就等后端)
  const setCover = useCallback(async (id: string, asset: { id: string; thumb: string } | null) => {
    const list = readPins() ?? []
    apply(
      list.map((p) => {
        if (p.id !== id || !('cover' in p)) return p
        if (asset) return { ...p, cover: { id: asset.id, thumb: asset.thumb }, own: asset.id }
        const rest = { ...p }
        delete rest.own
        return rest
      }),
    )
    const my = ++seq.current
    try {
      const r = await api.pinCover(id, asset?.id ?? null)
      if (alive.current && my === seq.current) apply(r.pins)
    } catch (e) {
      if (alive.current && my === seq.current) void reload()
      throw e
    }
  }, [reload])
  /** 只在本地拿掉一项(后端那边已经跟着删了,比如删掉相册时),不发请求 */
  const drop = useCallback((id: string) => {
    seq.current++ // 正在路上的旧请求回来时不再盖掉
    setPins((list) => {
      const next = list.filter((p) => p.id !== id)
      keep(next)
      return next
    })
  }, [])
  const v = useStoreVersion()
  const shown = useMemo(() => pins.map(localPin), [pins, v]) // eslint-disable-line react-hooks/exhaustive-deps -- v:本地库变了就重算
  return { pins: shown, loaded, error, reload, save, setCover, drop }
}
