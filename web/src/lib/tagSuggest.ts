import { useMemo } from 'react'
import { tagCounts, useStoreVersion } from './photoStore'

export type Tag = { name: string; count: number }

/** 输入联想(标签和张数在本地照片库里数):前缀匹配的排前面,其次是包含匹配,各自按数量从多到少,最多 4 条;已经完整输入的标签不再提示 */
export function useTagSuggestions(settled: string): Tag[] {
  const v = useStoreVersion()
  return useMemo(() => {
    const needle = settled.toLowerCase()
    if (!needle) return []
    const starts: Tag[] = []
    const contains: Tag[] = []
    for (const t of tagCounts()) {
      const n = t.name.toLowerCase()
      if (n === needle) continue
      if (n.startsWith(needle)) starts.push(t)
      else if (n.includes(needle)) contains.push(t)
    }
    // tagCounts 已经按数量从多到少排好
    return [...starts, ...contains].slice(0, 4)
  }, [settled, v]) // eslint-disable-line react-hooks/exhaustive-deps -- v:本地库变了就重算
}
