import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { AlbumPhotoQuery, AlbumSort, AlbumSummary, Item, PhotoQuery } from '../api/types'
import type { LibraryOptions } from '../components/FilterMenu'
import { readJSON, writeJSON } from '../lib/cache'

// ---------------------------------------------------------------------------
// 相册集列表(含封面):先显示本地缓存(内存 + localStorage),再在后台静默更新,所以进页面封面立刻就在,不出现 Loading
// ---------------------------------------------------------------------------

// 以前版本缓存过相册里的照片,现在不缓存了:清掉浏览器里留下的旧数据
try {
  for (const k of Object.keys(localStorage)) if (k.startsWith('albumItems.v1.')) localStorage.removeItem(k)
} catch {}

const albumsMem: Partial<Record<AlbumSort, AlbumSummary[]>> = {}
const readAlbums = (sort: AlbumSort): AlbumSummary[] | null => albumsMem[sort] ?? readJSON<AlbumSummary[]>(`albums.cache.${sort}`)
const saveAlbums = (sort: AlbumSort, list: AlbumSummary[]) => {
  albumsMem[sort] = list
  writeJSON(`albums.cache.${sort}`, list)
}

const PATCH_EVENT = 'pg:album-patch'
/** 别的页面(相册里长按 Make Key Photo 等)改了某个相册:所有相册列表先在本地跟着改 */
export const patchAlbumEverywhere = (id: string, changes: Partial<AlbumSummary>) => window.dispatchEvent(new CustomEvent(PATCH_EVENT, { detail: { id, changes } }))

/** 相册集列表。active 变成 true(切到 Collections)或排序方式变了,都会在后台重新拉一次;有缓存时 loaded 一开始就是 true */
export function useAlbums(active: boolean, sort: AlbumSort) {
  const [albums, setAlbums] = useState<AlbumSummary[]>(() => readAlbums(sort) ?? [])
  const [loaded, setLoaded] = useState(() => readAlbums(sort) !== null)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  const seq = useRef(0) // 只认最后一次请求的结果(连着切排序时,先发的后到不能盖掉后发的)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const reload = useCallback(async () => {
    const my = ++seq.current
    try {
      const r = await api.albums(sort)
      if (!alive.current || my !== seq.current) return
      saveAlbums(sort, r.albums)
      setAlbums(r.albums)
      setError(null)
    } catch (e) {
      if (alive.current && my === seq.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (alive.current && my === seq.current) setLoaded(true)
    }
  }, [sort])

  // 排序换了:有这种排序的缓存就先用它,没有就继续显示现在的列表,等新的回来再换(不闪 Loading)
  const [prevSort, setPrevSort] = useState(sort)
  if (sort !== prevSort) {
    setPrevSort(sort)
    const c = readAlbums(sort)
    if (c) setAlbums(c)
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload 为 async 请求,仅在 await 后更新 state
    if (active) void reload()
  }, [active, reload])

  const remove = useCallback(
    (id: string) =>
      setAlbums((prev) => {
        const next = prev.filter((a) => a.id !== id)
        saveAlbums(sort, next)
        return next
      }),
    [sort],
  )
  /** 只改本地这一项(改名、换封面后先显示,不等后端) */
  const patch = useCallback(
    (id: string, changes: Partial<AlbumSummary>) =>
      setAlbums((prev) => {
        const next = prev.map((a) => (a.id === id ? { ...a, ...changes } : a))
        saveAlbums(sort, next)
        return next
      }),
    [sort],
  )
  useEffect(() => {
    const on = (e: Event) => {
      const { id, changes } = (e as CustomEvent<{ id: string; changes: Partial<AlbumSummary> }>).detail
      patch(id, changes)
    }
    window.addEventListener(PATCH_EVENT, on)
    return () => window.removeEventListener(PATCH_EVENT, on)
  }, [patch])
  return { albums, loaded, error, reload, remove, patch }
}

/** 把菜单里的排序 / 筛选 / 显示选项换成相册接口的参数。
 *  相册里默认包含已归档的照片(后端就是这样);Favorites = 只看收藏的,Archive = 只看已归档的 */
export function albumQuery(o: LibraryOptions, q = ''): AlbumPhotoQuery {
  return {
    q: q || undefined,
    view: o.collection === 'favorite' ? 'favorite' : o.collection === 'archive' ? 'archived' : undefined,
    types: o.types.length ? o.types.join(',') : undefined,
    hideScreenshots: o.showScreenshots ? undefined : true,
    order: o.sort === 'old' ? 'asc' : o.sort === 'added' ? 'added' : undefined,
  }
}

/** 当前条件下相册里的全部照片(Select All 用:列表是分页加载的,没加载到的也要选上,分享时还要用到它们的文件地址) */
export async function fetchAlbumItems(albumId: string, query: AlbumPhotoQuery): Promise<Item[]> {
  const all: Item[] = []
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof api.albumPhotos>> = await api.albumPhotos(albumId, query, cursor)
    all.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return all
}

/** 同上,条件是整个照片库里的(Pinned 里的智能集合用) */
export async function fetchPhotoItems(query: PhotoQuery): Promise<Item[]> {
  const all: Item[] = []
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof api.photos>> = await api.photos({ ...query, cursor })
    all.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return all
}
