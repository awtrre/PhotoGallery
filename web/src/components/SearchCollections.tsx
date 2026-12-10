import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import type { Person } from '../api/types'
import { readJSON, writeJSON } from '../lib/cache'
import { useAlbums } from '../hooks/useAlbums'
import { useHighlights } from '../hooks/useHighlights'
import { PickTile } from './collections/albums/AlbumTile'
import { PillGrid } from './collections/home/SectionCards'
import { SECTIONS, type Pill } from './collections/home/sections'
import { memoryFace, personFace, tripFace } from './collections/faces'
import ScrollBar from './common/ScrollBar'

/**
 * 搜索页的 Collections:在相册、人物、回忆、旅行、Media Types / Utilities 里按名字找(不分大小写,名字或第二行小字里含这几个字就算)。
 * 数据和 Collections 页同一份(先用本地缓存,再在后台更新),不另外问服务器搜索。
 * 点一个:交给 onOpen(App 切到 Collections 打开它:相册 id / person:id / trip:id / memory:id / pill:名字)
 */
export default function SearchCollections({ q, onOpen, renderCount }: { q: string; onOpen: (id: string) => void; /** 顶上的 "N Results"(和 Library 结果同一行) */ renderCount: (text: string) => ReactNode }) {
  const { albums } = useAlbums(true, 'modified')
  const { data: highlights } = useHighlights(true)
  const [people, setPeople] = useState<Person[]>(() => readJSON<{ people: Person[] }>('people.cache')?.people ?? [])
  useEffect(() => {
    api
      .people()
      .then((d) => {
        writeJSON('people.cache', d)
        setPeople(d.people)
      })
      .catch(() => {})
  }, [])
  const scroller = useRef<HTMLDivElement>(null)

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const hit = (...texts: (string | null | undefined)[]) => texts.some((t) => !!t && t.toLowerCase().includes(needle))
    const pills = (['media', 'utilities'] as const).flatMap((id) => {
      const def = SECTIONS[id]
      return def.kind === 'pills' ? def.pills : []
    })
    return [
      { title: 'Albums', faces: albums.filter((a) => hit(a.name)) },
      { title: 'People', faces: people.filter((p) => hit(p.name)).map(personFace) },
      { title: 'Memories', faces: (highlights?.memories ?? []).map(memoryFace).filter((f) => hit(f.name, f.subtitle)) },
      { title: 'Trips', faces: (highlights?.trips ?? []).filter((t) => t.status === 'trip').map(tripFace).filter((f) => hit(f.name, f.subtitle)) },
      { title: 'Media Types & Utilities', pills: pills.filter((p) => hit(p.label)) as Pill[] },
    ].filter((g) => (g.faces ?? g.pills ?? []).length > 0)
  }, [q, albums, people, highlights])

  const total = groups.reduce((n, g) => n + (g.faces ?? g.pills ?? []).length, 0)

  return (
    <>
      {renderCount(`${total.toLocaleString('en-US')} ${total === 1 ? 'Result' : 'Results'}`)}
      <ScrollBar scroller={scroller} />
      <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain select-none" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'calc(var(--grid-bottom) + var(--kb-pad, 0px))', WebkitTouchCallout: 'none', containerType: 'inline-size' } as React.CSSProperties}>
        {total === 0 && <div className="py-24 text-center text-black/50 dark:text-white/50">No Results</div>}
        {groups.map((g) => (
          <section key={g.title} className="mb-6">
            <h2 className="flex h-[44px] items-center px-5 text-[22px] font-bold text-black dark:text-white">{g.title}</h2>
            {g.faces ? (
              <div className="grid grid-cols-3 gap-3 px-5">
                {g.faces.map((f) => (
                  <PickTile key={f.id} album={f} label={f.name} onTap={() => onOpen(f.id)} onLongPress={() => {}} />
                ))}
              </div>
            ) : (
              <PillGrid pills={g.pills!} pad="px-5" onOpen={(label) => onOpen(`pill:${label}`)} />
            )}
          </section>
        ))}
      </div>
    </>
  )
}
