import { useCallback, useMemo } from 'react'
import { api } from '../api/client'
import type { Pin } from '../api/types'
import { albumLocal, localHighlights, smartCover, syncStore, type Lists, type PinRef } from '../lib/photoStore'
import { personFace } from '../components/collections/faces'
import { onShelf, useLists, useOverlay, useSyncWhen } from './useLists'

// ---------------------------------------------------------------------------
// Collections 页的 Pinned:固定了哪些、自己选的封面随同步存在本地库里(hooks/useLists)。
// 每一项的名字、封面、张数都用本地的列表和照片库算(收藏、加进相册、改名……马上就变)。
// 改动(固定、取消固定、排序、换封面)走发件箱,本地库先改好马上显示
// ---------------------------------------------------------------------------

/** 几个列表页固定入口的封面:相册集 = 最近修改的相册,People = 排第一的人的脸,Trips = 最近一次旅行,Memories = 最新的回忆,Recent Days = 最近一天 */
function listCover(id: string, l: Lists, h: NonNullable<ReturnType<typeof localHighlights>>): Pin | null {
  const cover = (() => {
    if (id === 'albums') return l.albums[0] ? albumLocal(l.albums[0]).cover : null
    if (id === 'people') {
      const p = l.people.find((x) => x.isMe || x.name || x.visibility === 'favorite')
      return p ? personFace(p).cover : null
    }
    if (id === 'trips') return l.trips.find((t) => t.status === 'trip' && t.cover)?.cover ?? null
    if (id === 'memories') return (onShelf(l.memories)[0] ?? l.memories[0])?.cover ?? null
    if (id === 'recentDays') return h.days[0]?.cover ?? null
    return undefined
  })()
  return cover === undefined ? null : { id, cover }
}

/** 固定的一项换成页面要画的样子;对应的东西不在了(相册删了、人隐藏了……)返回 null */
function resolve(p: PinRef, l: Lists, h: NonNullable<ReturnType<typeof localHighlights>>): Pin | null {
  const key = p.id.slice(p.id.indexOf(':') + 1)
  if (p.id.startsWith('album:')) {
    const a = l.albums.find((x) => x.id === key)
    return a ? { id: p.id, album: albumLocal(a) } : null
  }
  if (p.id.startsWith('person:')) {
    const person = l.people.find((x) => String(x.id) === key)
    return person ? { id: p.id, person } : null
  }
  if (p.id.startsWith('trip:')) {
    const trip = l.trips.find((x) => x.id === key)
    return trip ? { id: p.id, trip } : null
  }
  if (p.id.startsWith('memory:')) {
    const memory = l.memories.find((x) => x.id === key)
    return memory ? { id: p.id, memory } : null
  }
  if (p.id.startsWith('day:')) {
    const day = h.pinDays[key]
    return day ? { id: p.id, day } : null
  }
  return listCover(p.id, l, h) ?? { id: p.id, cover: smartCover(p.id, p.own) ?? null, ...(p.own ? { own: p.own } : {}) }
}

const EMPTY: Pin[] = []

/** active 变成 true(切到 Collections)时同步一次;loaded = 本地库里已经有列表了 */
export function usePins(active: boolean) {
  const lists = useLists() // 本地库每变一次重画,下面跟着重算
  useSyncWhen(active)
  const h = localHighlights()
  const base = useMemo(() => (lists && h ? lists.pins.flatMap((p) => resolve(p, lists, h) ?? []) : EMPTY), [lists, h])
  const [pins, update] = useOverlay(base, lists?.v ?? null)
  const reload = useCallback(() => syncStore().catch(() => {}), [])
  /** 换成这个列表(增、删、排序)。失败时抛出错误(本地库自动改回去) */
  const save = useCallback(async (next: Pin[]) => {
    await api.setPins(next.map((p) => p.id))
  }, [])
  /** 智能集合换封面(Make Key Photo、⋯ 里选封面);null = 恢复默认 */
  const setCover = useCallback(async (id: string, asset: { id: string; thumb: string } | null) => {
    await api.pinCover(id, asset?.id ?? null)
  }, [])
  /** 只在本地拿掉一项(后端那边已经跟着删了,比如删掉相册时),不发请求 */
  const drop = useCallback((id: string) => update((l) => l.filter((p) => p.id !== id)), [update])
  return { pins, loaded: lists !== null, error: null as string | null, reload, save, setCover, drop }
}
