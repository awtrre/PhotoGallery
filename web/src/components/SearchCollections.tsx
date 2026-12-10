import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import type { AlbumSummary, Person, Pin } from '../api/types'
import { readJSON, writeJSON } from '../lib/cache'
import { smartCover, useStoreVersion } from '../lib/photoStore'
import { useAlbums } from '../hooks/useAlbums'
import { useHighlights } from '../hooks/useHighlights'
import AlbumTile, { type OpenFrom } from './collections/albums/AlbumTile'
import type { TileSize } from './collections/albums/tileSize'
import { SECTIONS, arrangePills } from './collections/home/sections'
import { PILL_PIN } from './collections/pinned/pins'
import { memoryFace, personFace, tripFace } from './collections/faces'
import ScrollBar from './common/ScrollBar'

/**
 * 搜索页的 Collections:在相册、人物、回忆、旅行、Media Types / Utilities 里按名字找(不分大小写,名字或第二行小字里含这几个字就算)。
 * 数据和 Collections 页同一份(先用本地缓存,再在后台更新),不另外问服务器搜索。
 * Media Types、Utilities 和 Collections 首页一样分两栏,但这里也用封面图(和 Pinned 里固定了它们时的封面一样)。
 * 点一个:交给 onOpen(相册 id / person:id / trip:id / memory:id / pill:名字;from = 封面位置;face = 这张封面)。打开的页面盖在搜索页上面,关掉回到搜索页
 */
/** Media Types / Utilities 各项在搜索页的封面 id:和 Collections 首页那条长条(pill:名字)分开,打开 / 缩回时不会找到首页的长条 */
const searchPill = (label: string) => `search:pill:${label}`
/** 不放照片当封面、用没有封面时的灰底:Archive(归档的照片本来就是不想看到的) */
const NO_COVER = new Set(['archive'])

export default function SearchCollections({ q, onOpen, renderCount }: { q: string; onOpen: (id: string, from: OpenFrom | null, face: AlbumSummary) => void; /** 顶上的 "N Results"(和 Library 结果同一行) */ renderCount: (text: string) => ReactNode }) {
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
  // Media Types / Utilities 各项的封面:在本地照片库里算(固定过、自己选过封面的用那张,和 Pinned 里一样)
  const v = useStoreVersion()
  const covers = useMemo(() => {
    const own = new Map((readJSON<Pin[]>('pins.cache') ?? []).flatMap((p) => ('own' in p && p.own ? [[p.id, p.own] as const] : [])))
    const out: Record<string, AlbumSummary['cover']> = {}
    for (const id of new Set(Object.values(PILL_PIN))) out[id] = smartCover(id, own.get(id)) ?? null
    return out
  }, [v]) // eslint-disable-line react-hooks/exhaustive-deps -- v:本地库变了就重算
  const scroller = useRef<HTMLDivElement>(null)
  // 封面大小和 Collections 首页一样(那边 ••• 里选的小 / 中;放大首栏只用在首页第一栏)
  const [size] = useState<TileSize>(() => (readJSON<string>('collections.size') === 'medium' ? 'medium' : 'small'))

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const hit = (...texts: (string | null | undefined)[]) => texts.some((t) => !!t && t.toLowerCase().includes(needle))
    // 顺序和 Collections 首页一样(列表页里拖过的顺序)
    const pillOrder = readJSON<Record<string, string[]>>('gallery.pillOrder') ?? {}
    const pillFaces = (id: 'media' | 'utilities'): AlbumSummary[] => {
      const def = SECTIONS[id]
      return (def.kind === 'pills' ? arrangePills(def.pills, pillOrder[id]) : [])
        .filter((p) => hit(p.label))
        .map((p) => ({ id: searchPill(p.label), name: p.label, count: 0, createdAt: 0, updatedAt: 0, cover: NO_COVER.has(PILL_PIN[p.label]) ? null : (covers[PILL_PIN[p.label]] ?? null) }))
    }
    return [
      { title: 'Albums', faces: albums.filter((a) => hit(a.name)) },
      { title: 'People', faces: people.filter((p) => hit(p.name)).map(personFace) },
      { title: 'Memories', faces: (highlights?.memories ?? []).map(memoryFace).filter((f) => hit(f.name, f.subtitle)) },
      { title: 'Trips', faces: (highlights?.trips ?? []).filter((t) => t.status === 'trip').map(tripFace).filter((f) => hit(f.name, f.subtitle)) },
      { title: 'Media Types', faces: pillFaces('media') },
      { title: 'Utilities', faces: pillFaces('utilities') },
    ].filter((g) => g.faces.length > 0)
  }, [q, albums, people, highlights, covers])

  const total = groups.reduce((n, g) => n + g.faces.length, 0)

  return (
    <>
      {renderCount(`${total.toLocaleString('en-US')} ${total === 1 ? 'Result' : 'Results'}`)}
      <ScrollBar scroller={scroller} />
      <div ref={scroller} data-search-results className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain select-none" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'calc(var(--grid-bottom) + var(--kb-pad, 0px))', WebkitTouchCallout: 'none', containerType: 'inline-size' } as React.CSSProperties}>
        {total === 0 && <div className="py-24 text-center text-black/50 dark:text-white/50">No Results</div>}
        {groups.map((g) => (
          <section key={g.title} className="pb-5">
            <h2 className="flex h-[44px] items-center px-5 text-[22px] font-bold text-black dark:text-white">{g.title}</h2>
            {/* 不横着滑:一行排满换行,结果一眼都能看到;封面和 Collections 首页那一排同样大小、同样间距 */}
            <div className="flex flex-wrap gap-3 px-5">
              {g.faces.map((f) => (
                <AlbumTile key={f.id} album={f} size={size} onOpen={(from) => onOpen(f.id.startsWith('search:pill:') ? f.id.slice(7) : f.id, from, f)} onLongPress={() => {}} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  )
}
