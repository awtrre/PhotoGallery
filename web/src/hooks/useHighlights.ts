import { useCallback, useMemo } from 'react'
import type { Highlights } from '../api/types'
import { localHighlights, syncStore } from '../lib/photoStore'
import { onShelf, useLists, useOverlay, useSyncWhen } from './useLists'

// Collections 首页的 Featured Photos、Recent Days、Trips、Memories:都在本地算(本地库里的照片和随同步存下的列表),
// 进页面不等网络,断网也完整

/** active 变成 true(切到 Collections)时同步一次 */
export function useHighlights(active: boolean) {
  const lists = useLists() // 本地库每变一次重画,下面跟着重算
  useSyncWhen(active)
  const h = localHighlights()
  const base = useMemo<Highlights | null>(
    () => (h && lists ? { today: h.today, featured: h.featured, days: h.days, trips: lists.trips, memories: onShelf(lists.memories) } : null),
    [h, lists],
  )
  // 先在本地改(移出精选、确认 / 删除旅行……),界面马上变;服务器的新列表同步回来就换上
  const [data, update] = useOverlay(base, lists?.v ?? null)
  const patch = useCallback((fn: (h: Highlights) => Highlights) => update((d) => d && fn(d)), [update])
  /** 改完以后:同步一次,服务器的新数据回来就换上 */
  const reload = useCallback(() => syncStore().catch(() => {}), [])
  return { data, reload, patch }
}
