import { useCallback, useEffect, useState } from 'react'
import type { LibraryOptions } from '../components/FilterMenu'
import type { PhotoQuery } from '../api/types'

type Saved = Pick<LibraryOptions, 'sort' | 'showScreenshots' | 'square'>

// 以前的旧键清掉
try {
  for (const k of Object.keys(localStorage)) if (/^gallery\.(.+\.)?(sort|showScreenshots|square)$/.test(k)) localStorage.removeItem(k)
} catch {
  // 读不到 localStorage(隐私模式等)就不清
}

function readSaved(key: string): Partial<Saved> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!v || typeof v !== 'object') return {}
    return {
      sort: v.sort === 'old' ? 'old' : v.sort === 'new' ? 'new' : undefined,
      showScreenshots: typeof v.showScreenshots === 'boolean' ? v.showScreenshots : undefined,
      square: typeof v.square === 'boolean' ? v.square : undefined,
    }
  } catch {
    return {}
  }
}

// Collections 里各个相册 / 智能集合各自选的排序,地图照片组共用一份:{ 'album:<相册 id>' | 'smart:<favorites…>' | 'map': 'new' | 'old' | 'added' },存在一个键里
const SORTS_KEY = 'gallery.collectionSorts'

function readSorts(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(SORTS_KEY) ?? 'null')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

function readSquare(key: string): boolean | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    return typeof v === 'boolean' ? v : undefined
  } catch {
    return undefined
  }
}

/**
 * 排序 / 筛选 / 显示选项。
 * saveKey:只有主页瀑布流传,排序和 View Options(方形网格、是否显示截图)存进 localStorage,刷新网页也还在;Filter 不记,每次打开都是全部。
 * 不传(搜索、相册集、Pinned、选照片)= 什么都不记,每次进来都是默认值。
 * sort:Collections 里的相册和智能集合只记排序,各记各的(key 见 SORTS_KEY);Filter 和 View Options 照样不记(相册里截图每次都显示)。
 *   allowAdded = 这里有 Sort by Added;记着 added 但这里没有这一项时回到 New。fallback = 没选过时的排序(默认 New;回忆是 Old)
 * squareKey:方形 / 原比例网格存在哪个键下,和栏数一样按页面分(所有相册集共用一份、地图一份、搜索一份……)
 */
export function useLibraryOptions(saveKey?: string, sort?: { key: string; allowAdded: boolean; fallback?: 'new' | 'old' }, squareKey?: string) {
  const sortKey = sort?.key
  const fallback = sort?.fallback ?? 'new'
  const [opts, setOpts] = useState<LibraryOptions>(() => {
    const m = saveKey ? readSaved(saveKey) : {}
    const kept = sort ? readSorts()[sort.key] : undefined
    const mine = kept === 'old' || kept === 'new' || (kept === 'added' && sort?.allowAdded) ? kept : undefined
    const sq = squareKey ? readSquare(squareKey) : undefined
    return { sort: mine ?? m.sort ?? fallback, collection: null, types: [], notInAlbum: false, showScreenshots: m.showScreenshots ?? true, square: sq ?? m.square ?? true }
  })
  useEffect(() => {
    if (!squareKey) return
    try {
      localStorage.setItem(squareKey, JSON.stringify(opts.square))
    } catch {
      // 存不了(隐私模式等)就只在这次有效
    }
  }, [squareKey, opts.square])
  useEffect(() => {
    if (!sortKey) return
    try {
      const all = readSorts()
      if (opts.sort === fallback) delete all[sortKey] // 默认的不存
      else all[sortKey] = opts.sort
      localStorage.setItem(SORTS_KEY, JSON.stringify(all))
    } catch {
      // 存不了(隐私模式等)就只在这次有效
    }
  }, [sortKey, opts.sort, fallback])
  const patchOpts = useCallback((p: Partial<LibraryOptions>) => setOpts((prev) => ({ ...prev, ...p })), [])
  useEffect(() => {
    if (!saveKey) return
    try {
      localStorage.setItem(saveKey, JSON.stringify({ sort: opts.sort, showScreenshots: opts.showScreenshots, square: opts.square }))
    } catch {
      // 存不了(隐私模式等)就只在这次有效
    }
  }, [saveKey, opts.square, opts.showScreenshots, opts.sort])
  return { opts, patchOpts }
}
/** Favorites / Archive 决定看哪一类,Photos / Videos / Screenshots 在其中按类型取并集 */
export function buildQuery(opts: LibraryOptions, extra: Partial<PhotoQuery> = {}): PhotoQuery {
  return {
    view: opts.collection === 'favorite' ? 'favorite' : opts.collection === 'archive' ? 'archived' : 'home',
    types: opts.types.length ? [...opts.types].sort().join(',') : undefined,
    notInAlbum: opts.notInAlbum || undefined,
    hideScreenshots: !opts.showScreenshots && !opts.types.includes('screenshot'),
    order: opts.sort === 'old' ? 'asc' : opts.sort === 'added' ? 'added' : undefined,
    ...extra,
  }
}
