import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'

export type Tag = { name: string; count: number }

// 前 200 个标签整个页面生命周期里只拉一次(几个搜索框共用);失败就当没有,下次再试
let topCache: Promise<Tag[]> | null = null
const loadTop = () => (topCache ??= api.tags().then((r) => r.tags).catch(() => { topCache = null; return [] as Tag[] }))
// 不在前 200 里的:按输入的前缀再问一次(走主键,最多 50 个),每个前缀只问一次
const prefixCache = new Map<string, Promise<Tag[]>>()
const loadPrefix = (p: string) => {
  let x = prefixCache.get(p)
  if (!x) prefixCache.set(p, (x = api.tags(p).then((r) => r.tags).catch(() => { prefixCache.delete(p); return [] as Tag[] })))
  return x
}

/** 输入联想:前缀匹配的排前面,其次是包含匹配,各自按数量从多到少,最多 4 条;已经完整输入的标签不再提示 */
export function useTagSuggestions(settled: string): Tag[] {
  const [top, setTop] = useState<Tag[]>([])
  const [extra, setExtra] = useState<{ p: string; tags: Tag[] }>({ p: '', tags: [] })
  useEffect(() => {
    let alive = true
    void loadTop().then((t) => alive && setTop(t))
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    if (!settled) return
    let alive = true
    void loadPrefix(settled).then((t) => alive && setExtra({ p: settled, tags: t }))
    return () => {
      alive = false
    }
  }, [settled])
  return useMemo(() => {
    const needle = settled.toLowerCase()
    if (!needle) return []
    const all = new Map(top.map((t) => [t.name, t]))
    if (extra.p === settled) for (const t of extra.tags) all.set(t.name, t)
    const starts: Tag[] = []
    const contains: Tag[] = []
    for (const t of all.values()) {
      const n = t.name.toLowerCase()
      if (n === needle) continue
      if (n.startsWith(needle)) starts.push(t)
      else if (n.includes(needle)) contains.push(t)
    }
    const byCount = (a: Tag, b: Tag) => b.count - a.count
    return [...starts.sort(byCount), ...contains.sort(byCount)].slice(0, 4)
  }, [top, extra, settled])
}
