import { useEffect, useMemo, useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import PhotoGrid, { type PhotoGridHandle, type TileRect } from './PhotoGrid'
import FilterMenu, { type LibraryOptions } from './FilterMenu'
import { useTimeline, useViewerList } from '../hooks/useTimeline'
import { useLibraryOptions, buildQuery } from '../hooks/useLibraryOptions'
import { useTagSuggestions } from '../lib/tagSuggest'
import { localLists, timelineFirst } from '../lib/photoStore'
import { useLists } from '../hooks/useLists'
import { api } from '../api/client'
import type { AlbumSummary, Item, TimelineSource } from '../api/types'
import PhotoViewer from './viewer/PhotoViewer'
import { usePhotoMenu } from './photoMenu/usePhotoMenu'
import { softShadow } from './glassStyle'
import ScrollBar from './common/ScrollBar'
import { useSwipeBack } from './common/useSwipeBack'
import SearchCollections from './SearchCollections'
import type { OpenFrom } from './collections/albums/AlbumTile'
import PillButton from './common/PillButton'
import { BAR_BOTTOM, BAR_X, KB_DOCK, ViewportLayer } from './common/KeyboardSafe'

export type SearchScope = 'photos' | 'collections'

// 最近搜索存在服务器上(多台设备一样),随同步存在本地库里(hooks/useLists);记一条 / 清空走发件箱,本地马上就变
// 搜索页的排序、是否显示截图每次打开都回到默认,不保存;只记住方形网格

/** 以前最近搜索只存在这台设备的 localStorage 里:搬到服务器上(旧的先发,顺序不变),然后删掉 */
const OLD_RECENTS_KEY = 'search-recents'
function moveOldRecents() {
  try {
    const raw = localStorage.getItem(OLD_RECENTS_KEY)
    if (raw === null) return
    localStorage.removeItem(OLD_RECENTS_KEY)
    const v = JSON.parse(raw) as unknown
    if (!Array.isArray(v)) return
    for (const x of [...v].reverse()) if (x && typeof x.q === 'string' && typeof x.thumb === 'string' && x.thumb) void api.recentSet(x.q, x.thumb).catch(() => {})
  } catch {}
}

// 布局常量:安全区 + 标题行 56 + 分段控件 52 + 结果数 40 + 渐变 8
const GRID_VARS = {
  '--grid-top': 'calc(var(--k-safe-area-top) + 156px)',
  '--grid-bottom': 'calc(var(--k-safe-area-bottom) + 112px)',
} as React.CSSProperties

const gradient = 'bg-gradient-to-b from-white via-white/85 to-transparent dark:from-black dark:via-black/85'

/** 分段控件(Photos / Collections) */
function Segmented({ value, onChange }: { value: SearchScope; onChange: (v: SearchScope) => void }) {
  const items: { id: SearchScope; label: string }[] = [
    { id: 'photos', label: 'Library' },
    { id: 'collections', label: 'Collections' },
  ]
  return (
    <Glass highlight={false} className={`pointer-events-auto flex h-11 rounded-full p-1 ${softShadow}`}>
      {items.map((it) => (
        <button
          key={it.id}
          onClick={() => onChange(it.id)}
          className={`flex-1 rounded-full text-[17px] transition-colors ${value === it.id ? 'bg-black/10 font-medium dark:bg-white/15' : ''} text-black dark:text-white`}
        >
          {it.label}
        </button>
      ))}
    </Glass>
  )
}

/** 固定在分段控件下面的 "N Results"。和顶栏一样算外框(data-chrome、z-30):长按预览、查看器从它下面飞出来 / 飞回去,不和它交叉(见 chrome.ts) */
function CountRow({ text }: { text: string }) {
  return (
    <div data-chrome className="pointer-events-none absolute inset-x-0 z-30 w-max max-w-full px-5 text-[22px] font-bold text-black dark:text-white" style={{ top: 'calc(var(--k-safe-area-top) + 108px)' }}>
      {text}
    </div>
  )
}

function PhotoResults({
  q,
  opts,
  gridRef,
  onColsChange,
  onCover,
  onEmpty,
  onOpen,
  onShowInLibrary,
}: {
  q: string
  opts: LibraryOptions
  gridRef: React.RefObject<PhotoGridHandle | null>
  onColsChange: (n: number) => void
  /** 第一页回来后把第一张照片的缩略图交给上层,用作最近搜索的封面(不用再查一次) */
  onCover: (q: string, thumb: string) => void
  /** 当前条件(含筛选)下确认没有结果时 empty = true;上层据此不记最近搜索 */
  onEmpty: (q: string, empty: boolean) => void
  onOpen: React.ComponentProps<typeof PhotoGrid>['onOpen']
  /** Show in All Photos:去 Library 的瀑布流里显示这张(搜索页随后关掉) */
  onShowInLibrary?: (item: Item) => void
}) {
  const query = useMemo(() => buildQuery(opts, { q }), [opts, q])
  const src = useMemo<TimelineSource>(() => ({ kind: 'photos', query }), [query])
  const photos = useTimeline(src, { snapshot: () => gridRef.current?.snapshot() ?? null })

  // 查看器:点结果里的照片打开,左右翻的范围是附近已加载的结果,翻到两头接着加载
  const [openId, setOpenId] = useState<string | null>(null)
  // 长按菜单里点放大的照片打开查看器时,从那张放大的照片的位置飞出去;点格子打开时为 null(从格子飞出去)
  const [openFrom, setOpenFrom] = useState<TileRect | null>(null)
  const viewer = useViewerList(photos, openId)
  // 改完收藏 / 归档后,这张照片在当前结果里还该不该留着(和 Library 一致)
  const keep = (i: Item) => (opts.collection === 'archive' ? i.archived : !i.archived && (opts.collection !== 'favorite' || i.favorite))
  // 长按结果里的照片:和 Library 的长按菜单一样,多一项 Show in All Photos
  const photoMenu = usePhotoMenu({
    variant: 'library',
    onShowInLibrary,
    onOpen: (item, from) => {
      setOpenFrom(from)
      setOpenId(item.id)
    },
    onChanged: (item, changes) => {
      photos.patch(item.id, changes)
      if (!keep({ ...item, ...changes })) photos.remove([item.id])
    },
  })
  const cover = !photos.switching && !photos.error ? photos.items[0]?.thumb : undefined
  useEffect(() => {
    if (cover) onCover(q, cover)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, cover])

  const empty = !photos.switching && !photos.error && photos.total === 0
  useEffect(() => {
    onEmpty(q, empty)
    return () => onEmpty(q, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, empty])

  const footer = photos.error ? (
    <div className="flex flex-col items-center gap-3 py-8 text-sm text-black/50 dark:text-white/50">
      <span>{photos.error}</span>
      <button className="text-primary text-base" onClick={photos.retry}>
        Try Again
      </button>
    </div>
  ) : empty ? (
    <div className="py-24 text-center text-black/50 dark:text-white/50">No Results</div>
  ) : null

  const count = photos.total != null && !photos.switching ? `${photos.total.toLocaleString('en-US')} ${photos.total === 1 ? 'Result' : 'Results'}` : 'Results'

  return (
    <>
      <CountRow text={count} />
      <PhotoGrid
        ref={gridRef}
        items={photos.items}
        place={photos.place}
        loading={photos.loading}
        sections={photos.sections}
        onRange={photos.ensure}
        active
        onOpen={(item) => {
          onOpen(item)
          setOpenFrom(null)
          setOpenId(item.id)
        }}
        footer={footer}
        storageKey="gallery.cols.search"
        square={opts.square}
        onColsChange={onColsChange}
        onLongPress={photoMenu.onLongPress}
      />
      {photoMenu.menu}
      {openId && (
        <PhotoViewer
          items={viewer.items}
          startId={openId}
          fromRect={openFrom}
          grid={gridRef}
          onPatch={photos.patch}
          keep={keep}
          onRemove={(id) => photos.remove([id])}
          onShowInLibrary={onShowInLibrary}
          onNearEnd={viewer.onNearEnd}
          onNearStart={viewer.onNearStart}
          onClose={(removed) => {
            setOpenId(null)
            photos.remove([...removed, ...viewer.items.filter((i: Item) => !keep(i)).map((i: Item) => i.id)])
          }}
        />
      )}
    </>
  )
}

export default function SearchPage({ onClose, onOpenPhoto, onShowInLibrary, onOpenCollection }: { onClose: () => void; onOpenPhoto?: React.ComponentProps<typeof PhotoGrid>['onOpen']; onShowInLibrary?: (item: Item) => void; /** Collections 结果里点了一个(相册 id / person:id / trip:id / memory:id / pill:名字) */ onOpenCollection?: (id: string, from: OpenFrom | null, face: AlbumSummary) => void }) {
  const [scope, setScope] = useState<SearchScope>('photos')
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const recents = useLists()?.recents ?? []
  useEffect(moveOldRecents, [])
  const [focused, setFocused] = useState(false)
  const [settled, setSettled] = useState('') // 停止输入一会儿之后的输入内容,联想只看它
  const inputRef = useRef<HTMLInputElement>(null)
  const { opts, patchOpts } = useLibraryOptions(undefined, undefined, 'gallery.square.search')
  // 有任何筛选条件时,联想里的标签数量(按全部照片数的)会对不上,不显示数量,只提示标签
  const hasFilter = opts.collection !== null || opts.types.length > 0 || opts.notInAlbum || !opts.showScreenshots
  const [menuOpen, setMenuOpen] = useState(false)
  const [cols, setCols] = useState(4)
  const gridRef = useRef<PhotoGridHandle>(null)
  const homeRef = useRef<HTMLDivElement>(null)

  // 输入联想:前 200 个标签在本地算,不在里面的按前缀问一次服务器(12.1 第 4 条)
  const suggestions = useTagSuggestions(settled)

  const pickSuggestion = (name: string) => {
    setInput(name)
    setQ(name)
    setScope('photos')
    inputRef.current?.blur()
  }

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  // 联想栏显示时,在整个窗口上(捕获阶段)按"按下的位置"找联想项:不管有没有别的元素盖在它上面、
  // 也不管输入框失焦后联想栏会不会先收起,按在联想项上就一定选中它。(桌面 Chrome 里点联想没反应,用这个兜底)
  const suggestOpen = focused && settled === input.trim() && suggestions.length > 0
  useEffect(() => {
    if (!suggestOpen) return
    const onDown = (e: PointerEvent) => {
      const hit = document.elementsFromPoint(e.clientX, e.clientY).find((el) => (el as HTMLElement).dataset?.suggest)
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      pickSuggestion((hit as HTMLElement).dataset.suggest!)
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [suggestOpen, suggestions])

  // 输入停下 500ms 才给联想;还在打字时联想栏先收起
  useEffect(() => {
    const t = setTimeout(() => setSettled(input.trim()), 500)
    return () => clearTimeout(t)
  }, [input])

  const typing = settled !== input.trim()

  const hasQuery = q !== ''
  const showMenu = hasQuery && scope === 'photos'
  const barBottom = BAR_BOTTOM

  // 搜索优先展示 Photos:每次从空关键词重新开始搜,都回到 Photos
  if (!hasQuery && scope !== 'photos') setScope('photos')

  // 记一条最近搜索:封面优先用搜索结果里已经拿到的第一张(covers 缓存),不再为了封面把同一个搜索再查一遍;
  // 没有缓存(搜索结果为空或还没回来就关闭)才查一次,查不到照片就不记(已有的同名记录也移除)。
  // 走发件箱,页面已经关掉了也能写完。
  const covers = useRef(new Map<string, string | null>())
  // 当前筛选下已确认没有结果的关键词:不记,也不动已有的同名记录
  const emptyFor = useRef<string | null>(null)
  const onEmpty = (text: string, empty: boolean) => {
    emptyFor.current = empty ? text : null
  }
  const remember = (text: string) => {
    if (!text || emptyFor.current === text) return
    const filtered = opts.collection !== null || opts.types.length > 0 || opts.notInAlbum || !opts.showScreenshots
    const apply = (thumb: string | null) => {
      const cur = localLists()?.recents ?? []
      if (thumb ? cur[0]?.q === text && cur[0].thumb === thumb : !cur.some((r) => r.q === text)) return // 已经是这样了,不再发
      void api.recentSet(text, thumb).catch(() => {})
    }
    const hit = covers.current.get(text)
    if (hit !== undefined) return apply(hit)
    // 兜底查询要带上当前的筛选条件,否则筛选后没结果的关键词会被不带筛选的查询"救活"
    timelineFirst({ kind: 'photos', query: buildQuery(opts, { q: text }) })
      .then((first) => {
        const thumb = first?.thumb ?? null
        if (!thumb && filtered) return // 筛选下没有:不留痕迹,也不移除别的条件下留下的记录
        covers.current.set(text, thumb)
        apply(thumb)
      })
      .catch(() => {})
  }
  // 搜索结果回来了:有照片就记一条最近搜索
  const onCover = (text: string, thumb: string) => {
    covers.current.set(text, thumb)
    remember(text)
  }
  const clearRecents = () => void api.recentsClear().catch(() => {})
  // 关闭:点叉或者从左往右滑,页面往右滑出去之后才真正关掉;查看器、菜单开着时不响应右滑
  const swipe = useSwipeBack(
    () => {
      remember(q)
      onClose()
    },
    () => menuOpen || !!document.querySelector('.vwr-root'),
  )
  const close = swipe.exit
  // 只有回车(或点联想、点最近搜索)才真正搜索,打字过程中不出结果
  const commit = () => {
    const text = input.trim()
    if (!text) return
    setQ(text)
    inputRef.current?.blur()
  }
  const changeInput = (v: string) => {
    setInput(v)
    if (!v.trim()) setQ('') // 清空后回到 Recents
  }

  return (
    // 外层铺满整个屏幕当不透明底,键盘/联想栏上方露出的缝隙不会再透出 Library;内层跟着可视视口走(见 KeyboardSafe)
    <ViewportLayer layerRef={swipe.root} className="z-40 bg-white dark:bg-black" innerClassName="overflow-hidden" innerStyle={GRID_VARS}>
        {/* 结果区 */}
        {hasQuery && scope === 'collections' && (
          <SearchCollections q={q} renderCount={(text) => <CountRow text={text} />} onOpen={(id, from, face) => (remember(q), onOpenCollection?.(id, from, face))} />
        )}
        {hasQuery && scope === 'photos' && (
          <PhotoResults key={q} q={q} opts={opts} gridRef={gridRef} onColsChange={setCols} onCover={onCover} onEmpty={onEmpty} onOpen={(...args) => (remember(q), onOpenPhoto?.(...args))} onShowInLibrary={onShowInLibrary && ((item) => (remember(q), onShowInLibrary(item)))} />
        )}

        {/* 还没输入:最近搜索,带封面 */}
        {!hasQuery && <ScrollBar scroller={homeRef} />}
        {!hasQuery && (
          <div ref={homeRef} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain" style={{ paddingTop: 'calc(var(--k-safe-area-top) + 66px)', paddingBottom: 'calc(var(--grid-bottom) + var(--kb-pad, 0px))' }}>
            {recents.length > 0 && (
              <>
                <div className="flex h-[44px] items-center justify-between gap-3 px-5">
                  <h2 className="min-w-0 text-[22px] font-bold text-black dark:text-white">Recents</h2>
                  <PillButton onClick={clearRecents}>Clear</PillButton>
                </div>
                <div data-hscroll className="mt-3 flex gap-3 overflow-x-auto overscroll-x-contain px-5 pb-3">
                  {recents.map((r) => (
                    <button
                      key={r.q}
                      className="relative aspect-square w-[calc((100%-24px)/3)] max-w-[160px] shrink-0 overflow-hidden sq-14 bg-black/5 text-left dark:bg-white/10"
                      onClick={() => {
                        setInput(r.q)
                        setQ(r.q)
                      }}
                    >
                      <img decoding="async" src={r.thumb} alt="" className="absolute inset-0 h-full w-full object-cover" draggable={false} />
                      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-3 pt-6 pb-2.5 text-[17px] leading-tight font-medium text-white">
                        <span className="line-clamp-2 break-all">“{r.q}”</span>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* 顶部:大标题 + (有关键词时)分段控件 */}
        <div data-chrome className={`pointer-events-none absolute inset-x-0 top-0 z-30 pt-[var(--k-safe-area-top)] pb-2 ${gradient}`}>
          <div className="flex h-14 items-center justify-between px-4">
            <h1 className="pl-1 text-[34px] leading-none font-bold tracking-tight text-black dark:text-white">Search</h1>
            {showMenu && (
              <Glass
                component="button"
                highlight={false}
                className={`pointer-events-auto grid h-12 w-12 place-items-center rounded-full text-black dark:text-white ${softShadow}`}
                style={{ marginRight: BAR_X - 16 }} // 右边和底部的叉、主页的大搜索按钮齐平(见 KeyboardSafe 的 EDGE_X)
                aria-label="Sort and filter"
                onClick={() => {
                  inputRef.current?.blur() // 先收键盘,免得菜单和键盘同时出现
                  setMenuOpen((o) => !o)
                }}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M3.5 7h17M6.5 12h11M9.5 17h5" />
                </svg>
              </Glass>
            )}
          </div>
          {hasQuery && (
            <div className="px-4">
              <Segmented value={scope} onChange={setScope} />
            </div>
          )}
        </div>

        {/* 排序 / 筛选 / 显示选项菜单(和 Library 同一个组件) */}
        <FilterMenu
          absolute
          right={BAR_X}
          open={menuOpen && showMenu}
          onClose={() => setMenuOpen(false)}
          options={opts}
          onChange={patchOpts}
          cols={cols}
          onZoom={(d) => gridRef.current?.zoom(d)}
        />

        {/* 输入联想:输入时在搜索框上方弹出匹配的标签和数量 */}
        {focused && !typing && suggestions.length > 0 && (
          <Glass
            highlight={false}
            className={`pointer-events-auto absolute left-5 z-30 w-max max-w-[min(70%,280px)] min-w-[150px] rounded-[26px] p-1.5 text-black dark:text-white ${softShadow} ${KB_DOCK}`}
            style={{ bottom: `calc(${barBottom} + 48px + 10px)` }}
            // 点联想时别让输入框先失焦,否则联想栏会在点击前消失
            onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
          >
            {suggestions.map((t) => (
              <button
                key={t.name}
                type="button"
                data-suggest={t.name}
                className="flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-left text-[17px] active:bg-black/5 dark:active:bg-white/10"
                // 鼠标 / 手指一按下就选:不依赖 click(桌面浏览器里输入框失焦、联想栏收起会让 click 落空)
                onMouseDown={(e) => {
                  e.preventDefault()
                  pickSuggestion(t.name)
                }}
                onClick={() => pickSuggestion(t.name)}
              >
                <svg className="shrink-0 text-black/60 dark:text-white/60" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                {/* 有筛选时数量不准,不显示;但位置照样占着(invisible),联想栏不会因此变窄 */}
                <span className={`ml-3 shrink-0 text-black/40 dark:text-white/40 ${hasFilter ? 'invisible' : ''}`}>{t.count}</span>
              </button>
            ))}
          </Glass>
        )}

        {/* 底部:搜索胶囊 + 关闭。键盘弹出时贴着键盘,不再留安全区空隙 */}
        {/* 左右边距和顶上的分段控件(Library / Collections)一样:搜索栏左边和它对齐,叉和右上角的筛选按钮对齐 */}
        <div data-chrome className={`pointer-events-none absolute inset-x-0 z-30 flex items-center gap-2 ${KB_DOCK}`} style={{ bottom: barBottom, paddingLeft: BAR_X, paddingRight: BAR_X }}>
          <Glass
            component="form"
            highlight={false}
            className={`pointer-events-auto flex h-12 min-w-0 flex-1 items-center gap-2 rounded-full px-4 text-black dark:text-white ${softShadow}`}
            // 用表单提交:回车、手机键盘的"搜索"键、点放大镜都走这里;输入法组字时的回车浏览器不会提交
            onSubmit={(e: React.FormEvent) => {
              e.preventDefault()
              commit()
            }}
          >
            <button type="submit" aria-label="Search" className="grid shrink-0 place-items-center">
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
            </button>
            <input
              ref={inputRef}
              id="search-input"
              value={input}
              onChange={(e) => changeInput(e.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={scope === 'photos' ? 'Search your library' : 'Search collections'}
              enterKeyHint="search"
              className="min-w-0 flex-1 bg-transparent text-[17px] outline-none placeholder:text-black/40 dark:placeholder:text-white/40"
            />
            {input && (
              <button type="button" aria-label="Clear" className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-black/35 text-white dark:bg-white/35 dark:text-black" onClick={() => changeInput('')}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round">
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            )}
          </Glass>
          <Glass
            component="button"
            highlight={false}
            className={`pointer-events-auto grid h-12 w-12 shrink-0 place-items-center rounded-full text-black dark:text-white ${softShadow}`}
            aria-label="Close search"
            onClick={close}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </Glass>
        </div>
    </ViewportLayer>
  )
}