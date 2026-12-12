import { useCallback, useEffect, useMemo } from 'react'
import type { AlbumPhotoQuery, AlbumSort, AlbumSummary, Item, PhotoQuery } from '../api/types'
import type { LibraryOptions } from '../components/FilterMenu'
import { albumLocal, syncStore, timeline, useStoreVersion } from '../lib/photoStore'
import { useLists, useOverlay, useSyncWhen } from './useLists'

// ---------------------------------------------------------------------------
// 相册集列表:随同步存在本地库里(hooks/useLists),进页面立刻就有,断网也在。
// 张数和封面(没自己选过封面时)用本地照片库算:加进 / 移出相册、归档马上就变
// ---------------------------------------------------------------------------

// 以前版本缓存过相册里的照片,现在不缓存了:清掉浏览器里留下的旧数据
try {
  for (const k of Object.keys(localStorage)) if (k.startsWith('albumItems.v1.')) localStorage.removeItem(k)
} catch {}

const PATCH_EVENT = 'pg:album-patch'
/** 别的页面(相册里长按 Make Key Photo 等)改了某个相册:所有相册列表先在本地跟着改 */
export const patchAlbumEverywhere = (id: string, changes: Partial<AlbumSummary>) => window.dispatchEvent(new CustomEvent(PATCH_EVENT, { detail: { id, changes } }))

const EMPTY: AlbumSummary[] = []
/** 本地库里存的是按最后修改排好的;按名字排时不分英文大小写,同名的新建的在前(和以前后端的排法一样) */
function sorted(list: AlbumSummary[], sort: AlbumSort): AlbumSummary[] {
  if (sort !== 'name') return list
  const key = (a: AlbumSummary) => a.name.toLowerCase()
  return [...list].sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : y.createdAt - x.createdAt))
}

/** 相册集列表。active 变成 true(切到 Collections)时同步一次;loaded = 本地库里已经有列表了 */
export function useAlbums(active: boolean, sort: AlbumSort) {
  const lists = useLists()
  useSyncWhen(active)
  const base = useMemo(() => sorted(lists?.albums ?? EMPTY, sort), [lists?.albums, sort])
  const [albums, update] = useOverlay(base, lists?.v ?? null)
  /** 改完以后:同步一次,服务器的新列表回来就换上 */
  const reload = useCallback(() => syncStore().catch(() => {}), [])
  const remove = useCallback((id: string) => update((l) => l.filter((a) => a.id !== id)), [update])
  /** 只改本地这一项(改名、换封面后先显示,不等后端) */
  const patch = useCallback((id: string, changes: Partial<AlbumSummary>) => update((l) => l.map((a) => (a.id === id ? { ...a, ...changes } : a))), [update])
  useEffect(() => {
    const on = (e: Event) => {
      const { id, changes } = (e as CustomEvent<{ id: string; changes: Partial<AlbumSummary> }>).detail
      patch(id, changes)
    }
    window.addEventListener(PATCH_EVENT, on)
    return () => window.removeEventListener(PATCH_EVENT, on)
  }, [patch])
  const v = useStoreVersion()
  const shown = useMemo(() => albums.map(albumLocal), [albums, v]) // eslint-disable-line react-hooks/exhaustive-deps -- v:本地库变了就重算
  return { albums: shown, loaded: lists !== null, error: null as string | null, reload, remove, patch }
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

/** 当前条件下相册里的全部照片(Select All、选封面用;在本地照片库里取) */
export const fetchAlbumItems = async (albumId: string, query: AlbumPhotoQuery): Promise<Item[]> => timeline.all({ kind: 'album', albumId, query })

/** 同上,条件是整个照片库里的(Pinned 里的智能集合、旅行用) */
export const fetchPhotoItems = async (query: PhotoQuery): Promise<Item[]> => timeline.all({ kind: 'photos', query })
