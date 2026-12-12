import { useCallback, useEffect, useMemo, useState } from 'react'
import { localLists, syncStore, useStoreVersion, type Lists, type ShelfMemory } from '../lib/photoStore'

// ---------------------------------------------------------------------------
// 相册、人物、旅行、回忆的列表和最近搜索都随同步存在本地库里(见 lib/db/core.ts 的 lists),这里读。
// 进页面不用等网络,断网也完整;服务器那边变了,下次同步回来自动换上。
// ---------------------------------------------------------------------------

// 以前这些列表各自缓存在 localStorage 里:不用了
try {
  for (const k of ['albums.cache.modified', 'albums.cache.name', 'people.cache', 'highlights.cache', 'pins.cache']) localStorage.removeItem(k)
} catch {}

/** 本地库里的列表(还没同步到过为 null);本地库每变一次重画 */
export function useLists(): Lists | null {
  useStoreVersion()
  return localLists()
}

/** 页面打开(active 变成 true)时同步一次:服务器上后台算出来的变化(新的旅行、回忆、人物)也能看到 */
export function useSyncWhen(active: boolean) {
  useEffect(() => {
    if (active) void syncStore().catch(() => {})
  }, [active])
}

/** 在本地列表上先改(改名、删掉……马上显示),等服务器的新列表同步回来(v 变了)就丢掉这些改动、用服务器的 */
export function useOverlay<T>(base: T, v: string | null): [T, (fn: (x: T) => T) => void] {
  const [st, setSt] = useState<{ v: string | null; fns: ((x: T) => T)[] }>({ v, fns: [] })
  let fns = st.fns
  if (st.v !== v) {
    fns = []
    setSt({ v, fns })
  }
  const value = useMemo(() => fns.reduce((x, f) => f(x), base), [base, fns])
  const update = useCallback((fn: (x: T) => T) => setSt((s) => ({ ...s, fns: [...s.fns, fn] })), [])
  return [value, update]
}

/** 在架的回忆:到期的(until 过了)去掉 */
export const onShelf = (list: ShelfMemory[], now = Date.now()) => list.filter((m) => m.until === null || m.until > now)
