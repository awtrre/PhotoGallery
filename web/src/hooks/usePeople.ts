import { useCallback, useMemo } from 'react'
import type { Person } from '../api/types'
import { syncStore } from '../lib/photoStore'
import { useLists, useOverlay, useSyncWhen } from './useLists'

type Data = { people: Person[] }
const EMPTY: Person[] = []

/** People 列表(随同步存在本地库里,还没同步到过时 data 为 null)。active 变成 true 时同步一次;
 *  update = 先在本地改(名字、隐藏……马上变),服务器的新列表同步回来就换上 */
export function usePeople(active: boolean) {
  const lists = useLists()
  useSyncWhen(active)
  const [people, change] = useOverlay(lists?.people ?? EMPTY, lists?.v ?? null)
  const data = useMemo<Data | null>(() => (lists ? { people } : null), [lists, people])  
  const update = useCallback((fn: (d: Data | null) => Data | null) => change((p) => fn({ people: p })?.people ?? p), [change])
  const reload = useCallback(() => syncStore().catch(() => {}), [])
  return { data, update, reload }
}
