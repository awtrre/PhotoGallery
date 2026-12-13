import { useEffect, useMemo, useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import type { Item, MapItem } from '../../api/types'
import { api } from '../../api/client'
import { timeline } from '../../lib/photoStore'
import { broadcastItems } from '../../lib/itemEvents'
import { flagChanges } from '../../lib/flags'
import Header from '../common/Header'
import PhotoGrid, { type PhotoGridHandle, type TileRect } from '../PhotoGrid'
import type { Section } from '../../hooks/useTimeline'
import PhotoViewer from '../viewer/PhotoViewer'
import FilterMenu, { type LibraryOptions } from '../FilterMenu'
import { useLibraryOptions } from '../../hooks/useLibraryOptions'
import { usePhotoMenu } from '../photoMenu/usePhotoMenu'
import SelectionMenu, { SelectCount } from '../photoMenu/SelectionMenu'
import { AddToAlbumSheet } from '../viewer/Dialogs'
import { shareItems } from '../viewer/share'
import BottomSearch from '../collections/shared/BottomSearch'
import { ConfirmSheet, Toast } from '../collections/shared/Overlays'
import { useAlbumTransition } from '../collections/albums/useAlbumTransition'
import type { OpenFrom } from '../collections/albums/AlbumTile'
import { BAR_BOTTOM, BAR_PX, KB_DOCK, ViewportLayer } from '../common/KeyboardSafe'
import { softShadow } from '../glassStyle'
import { ArchiveIcon, Chevron, Ellipsis, Magnifier, ProgressRing, Share, XMark } from '../icons'
import { itemsLabel } from '../../lib/format'
import { groupPlace } from '../../api/places'
import PaintedThumb from '../common/PaintedThumb'

const GRID_VARS = { '--grid-top': 'calc(var(--k-safe-area-top) + 76px)', '--grid-bottom': 'calc(var(--k-safe-area-bottom) + 112px)' } as React.CSSProperties
const SCREENSHOT = '截图'

const notArchived = (i: Item) => !i.archived
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

const MenuIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <path d="M3.5 7h17M6.5 12h11M9.5 17h5" />
  </svg>
)

/** 筛选菜单里的条件(和 /api/photos 的 types、hideScreenshots、view=favorite 一致),在本地对这一组照片做 */
function matches(i: Item, o: LibraryOptions): boolean {
  if (o.collection === 'favorite' && !i.favorite) return false
  const shot = i.category === SCREENSHOT
  if (o.types.length) {
    const ok = o.types.some((t) => (t === 'screenshot' ? shot : t === 'photo' ? i.kind === 'photo' : i.kind === t))
    if (!ok) return false
  } else if (!o.showScreenshots && shot) return false
  return true
}

/** 按月分段(拖动滚动条时显示年月),列表已经按拍摄时间排好 */
function sectionsOf(list: Item[]): Section[] {
  const out: Section[] = []
  list.forEach((x, i) => {
    const month = new Date(x.takenAt).toISOString().slice(0, 7)
    const last = out[out.length - 1]
    if (last && last.month === month) last.count++
    else out.push({ month, start: i, count: 1 })
  })
  return out
}

/**
 * 地图上点一组(多张)照片:和苹果一样先进一页 Places 网格(像相册里面),点照片再进查看器;长按有和相册一样的菜单。
 * 和相册里一样:左下角筛选(排序 / 筛选 / 显示选项)、右下角搜索、右上角 Select,拖滚动条显示年月。
 * 这一组照片已经都在手上了:排序、筛选在本地做;搜索要查标签 / 地点,问后端(/api/map?q=)哪些有坐标的照片符合,再和这一组取交集
 */
export default function MapGroup({
  items: initial,
  from,
  tile,
  returnTo,
  onClose,
  onShowInLibrary,
  onRemove,
}: {
  items: MapItem[]
  /** 地图上点的那个缩略图:页面从它放大出来,返回时缩回它现在的位置(和打开相册一样) */
  from: OpenFrom
  tile: string
  returnTo: () => OpenFrom | null
  onClose: () => void
  onShowInLibrary?: (item: Item, then: () => void) => void
  /** 归档了一张(地图不显示已归档的):地图上也拿掉 */
  onRemove?: (id: string) => void
}) {
  const [items, setItems] = useState<Item[]>(initial)
  const [openId, setOpenId] = useState<string | null>(null)
  const [openFrom, setOpenFrom] = useState<TileRect | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const [title] = useState(() => groupPlace(initial.map((i) => i.location)) || 'Places')
  const gridRef = useRef<PhotoGridHandle>(null)
  // 和相册一样只记排序(所有地图照片组共用一份);筛选、显示选项不记
  const { opts, patchOpts } = useLibraryOptions(undefined, { key: 'map', allowAdded: false }, 'gallery.square.map')
  const [cols, setCols] = useState(4)
  const [filterOpen, setFilterOpen] = useState(false)
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  // 搜索结果(有坐标的照片里符合的),记着是哪个词的结果:换了词、清空了就不算数
  const [found, setFound] = useState<{ q: string; ids: ReadonlySet<string> | null; err: string | null } | null>(null)
  const hits = q && found?.q === q ? found.ids : null
  const searchErr = q && found?.q === q ? found.err : null
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selMenu, setSelMenu] = useState(false)
  const [addingSel, setAddingSel] = useState(false)
  const [sharing, setSharing] = useState<{ on: boolean; p: number }>({ on: false, p: 0 })
  const [toast, setToast] = useState<string | null>(null)
  const [archiving, setArchiving] = useState(false)
  // 查看器里的照片:打开时的网格,之后只跟着改动(收藏 / 归档)走,拿掉要等查看器里的消失动画走完(onRemove)。
  // 网格那边按筛选现算,在查看器背后先排好
  const [viewList, setViewList] = useState<Item[]>([])

  // 查看器、菜单、选择模式开着时不响应右滑返回
  const blocked = useRef(false)
  useEffect(() => {
    blocked.current = !!openId || selecting || filterOpen || selMenu || addingSel
  }, [openId, selecting, filterOpen, selMenu, addingSel])
  const { root: trRoot, cover: trCover, veil: trVeil, exit, moving } = useAlbumTransition({ albumId: tile, from, returnTo, onBack: onClose, blocked: () => blocked.current })
  const [cover] = useState(() => (initial.find((i) => `mapgroup:${i.id}` === tile) ?? initial[0])?.thumb)

  // 搜索:回车后在本地照片库里找
  useEffect(() => {
    if (!q) return
    let live = true
    timeline
      .all({ kind: 'photos', query: { q } })
      .then((list) => live && setFound({ q, ids: new Set(list.map((x) => x.id)), err: null }))
      .catch((e) => live && setFound({ q, ids: null, err: errText(e) }))
    return () => {
      live = false
    }
  }, [q])

  // 网格里显示的:筛选、搜索之后,按排序方向排好(传进来的是从新到旧)
  const shown = useMemo(() => {
    const list = items.filter((i) => matches(i, opts) && (!hits || hits.has(i.id)))
    return opts.sort === 'old' ? list.reverse() : list
  }, [items, opts, hits])
  const sections = useMemo(() => sectionsOf(shown), [shown])
  const waiting = !!q && !hits && !searchErr

  const flash = (text: string) => {
    setToast(text)
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 2400)
  }
  const patch = (id: string, changes: Partial<Item>) => {
    const f = (list: Item[]) => list.map((x) => (x.id === id ? { ...x, ...changes } : x))
    setItems(f)
    setViewList(f)
  }
  const open = (item: Item, from: TileRect | null) => {
    setViewList(shown)
    setOpenFrom(from)
    setOpenId(item.id)
  }
  const remove = (id: string) => {
    setItems((list) => list.filter((x) => x.id !== id))
    setSelected((s) => {
      if (!s.has(id)) return s
      const next = new Set(s)
      next.delete(id)
      return next
    })
    onRemove?.(id)
  }
  // 改完收藏 / 归档后还该不该留在网格里:地图不显示已归档的;筛选了 Favorites 时取消收藏的也拿掉(只是不显示,不从这一组里去掉)
  const keepInView = (i: Item) => notArchived(i) && matches(i, opts)

  const photoMenu = usePhotoMenu({
    variant: 'library',
    onShowInLibrary: onShowInLibrary && ((item) => onShowInLibrary(item, () => {})),
    onOpen: open,
    onChanged: (item, changes) => {
      patch(item.id, changes)
      if (!notArchived({ ...item, ...changes })) remove(item.id) // 长按归档:和查看器里一样拿掉
    },
  })

  const stopSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
  }
  const onOpen = (item: Item) => {
    if (!selecting) return open(item, null)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      return next
    })
  }
  const allSelected = shown.length > 0 && shown.every((i) => selected.has(i.id))
  const selectAll = () => setSelected(allSelected ? new Set() : new Set(shown.map((i) => i.id)))
  const selectedItems = items.filter((i) => selected.has(i.id))

  const share = async () => {
    if (sharing.on || selected.size === 0) return
    setSharing({ on: true, p: 0 }) // 下载期间分享按钮变成进度环
    try {
      await shareItems(selectedItems, (p) => setSharing({ on: true, p }))
    } catch (e) {
      flash(errText(e))
    } finally {
      setSharing({ on: false, p: 0 })
    }
  }
  // 批量收藏 / 归档:接口一次最多 100 个,分批发;归档了的从这一组(和地图上)拿掉
  // 归档前先确认(取消归档不用)
  const askBulk = (kind: 'favorite' | 'archived', value: boolean) => (kind === 'archived' && value ? setArchiving(true) : void bulk(kind, value))
  const bulk = async (kind: 'favorite' | 'archived', value: boolean) => {
    const list = selectedItems
    const ids = list.map((i) => i.id)
    // 先在本地改好,再分批请求;失败就提示,并把这一组恢复成改之前的
    const before = items
    const changes = flagChanges(kind, value)
    const gone = new Set<string>()
    for (const it of list) {
      patch(it.id, changes)
      if (!notArchived({ ...it, ...changes })) {
        remove(it.id)
        gone.add(it.id)
      }
    }
    if (gone.size) setSelected((prev) => new Set([...prev].filter((id) => !gone.has(id)))) // 归档掉的不在地图上了,也不再算选中
    broadcastItems(list, changes)
    try {
      await (kind === 'favorite' ? api.favorite(ids, value) : api.archive(ids, value)) // 超过 100 个 api 里自动分批
    } catch (e) {
      flash(errText(e))
      setItems(before)
      setViewList(before)
    }
  }

  const footer = searchErr ? (
    <div className="flex flex-col items-center gap-3 py-8 text-sm text-black/50 dark:text-white/50">
      <span>{searchErr}</span>
    </div>
  ) : !waiting && shown.length === 0 ? (
    <div className="py-24 text-center text-black/50 dark:text-white/50">{q ? 'No Results' : 'No Matching Photos'}</div>
  ) : null

  const circle = `grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`
  const round = `pointer-events-auto grid h-12 w-12 place-items-center rounded-full text-black dark:text-white ${softShadow}`
  const pill = `grid h-11 place-items-center rounded-full px-5 text-[17px] font-medium text-black dark:text-white ${softShadow}`

  return (
    <>
    {/* 后面的模糊底(和相册页一样:打开时盖住地图,返回时淡掉) */}
    <div ref={trVeil} className="pointer-events-none fixed inset-0 z-[159] bg-white/55 backdrop-blur-2xl dark:bg-black/55" style={{ opacity: 0, visibility: 'hidden' }} />
    <ViewportLayer
      layerRef={trRoot}
      className="z-[160] bg-white dark:bg-black"
      style={GRID_VARS}
      backdrop={
        // 进出场时盖在最上面的缩略图(平时隐藏)
        <div ref={trCover} className="pointer-events-none absolute z-[90] overflow-hidden bg-black/[0.05] dark:bg-white/10" style={{ display: 'none' }}>
          {/* 底下垫一张 canvas 画的同一张缩略图(见 PaintedThumb):手机 Safari 新插进来的 <img> 动画开头有时没画出来,封面是白的 */}
          {cover && <PaintedThumb src={cover} />}
          {cover && <img decoding="async" src={cover} alt="" draggable={false} className="relative h-full w-full object-cover" />}
          <span data-cover-label className="hidden" />
        </div>
      }
    >
      <PhotoGrid
        ref={gridRef}
        items={waiting ? [] : shown}
        loading={waiting}
        sections={sections}
        active
        square={opts.square}
        storageKey="gallery.cols.map"
        onOpen={onOpen}
        footer={footer}
        onVisibleRange={(r) => setScrolled(r !== null)}
        onColsChange={setCols}
        selected={selecting ? selected : undefined}
        onLongPress={selecting ? undefined : photoMenu.onLongPress}
        lean={moving} // 放大 / 缩回时只挂一屏照片,停稳再补齐(和相册页一样,不然一下挂上几十张、同步解码,动画卡在半路)
      />
      {photoMenu.menu}

      {selecting ? (
        <Header
          compact
          title=""
          overlay={scrolled}
          left={
            <Glass component="button" highlight={false} className={pill} onClick={selectAll}>
              {allSelected ? 'Deselect All' : 'Select All'}
            </Glass>
          }
          right={
            <div className="flex items-center gap-2">
              {selected.size > 0 && (
                <Glass component="button" highlight={false} className={circle} aria-label="More" onClick={() => setSelMenu((o) => !o)}>
                  <Ellipsis size={22} />
                </Glass>
              )}
              <Glass component="button" highlight={false} className={circle} aria-label="Done selecting" onClick={stopSelecting}>
                <XMark size={22} />
              </Glass>
            </div>
          }
        />
      ) : (
        <Header
          compact
          title={title}
          subtitle={itemsLabel(waiting ? items.length : shown.length)}
          overlay={scrolled}
          left={
            <Glass component="button" highlight={false} className={circle} aria-label="Back" onClick={exit}>
              <Chevron dir="left" size={20} />
            </Glass>
          }
          right={
            <Glass component="button" highlight={false} className={pill} onClick={() => setSelecting(true)}>
              Select
            </Glass>
          }
        />
      )}

      {searching && !selecting ? (
        <BottomSearch
          value={q}
          bottom={BAR_BOTTOM}
          showCounts={false}
          onCommit={setQ}
          onClose={() => {
            setSearching(false)
            setQ('')
          }}
        />
      ) : (
        // 底部:左边筛选(选择模式下是分享),右边搜索(选择模式下是归档);选择模式中间是选了几张
        <div data-chrome className={`pointer-events-none absolute inset-x-0 z-30 flex items-center justify-between gap-3 ${BAR_PX} ${KB_DOCK}`} style={{ bottom: BAR_BOTTOM }}>
          {selecting ? (
            <Glass component="button" highlight={false} className={round} aria-label="Share" aria-disabled={selected.size === 0} onClick={share}>
              <span className={`grid place-items-center ${selected.size === 0 ? 'opacity-40' : ''}`}>{sharing.on ? <ProgressRing progress={sharing.p} /> : <Share size={23} />}</span>
            </Glass>
          ) : (
            <Glass component="button" highlight={false} className={round} aria-label="Sort and filter" onClick={() => setFilterOpen((o) => !o)}>
              <MenuIcon />
            </Glass>
          )}
          {selecting ? (
            <>
              <SelectCount n={selected.size} />
              <Glass component="button" highlight={false} className={round} aria-label="Archive" aria-disabled={selected.size === 0} onClick={() => selected.size > 0 && void askBulk('archived', true)}>
                <span className={`grid place-items-center ${selected.size === 0 ? 'opacity-40' : ''}`}>
                  <ArchiveIcon size={24} />
                </span>
              </Glass>
            </>
          ) : (
            <Glass component="button" highlight={false} className={round} aria-label="Search" onClick={() => setSearching(true)}>
              <Magnifier size={23} />
            </Glass>
          )}
        </div>
      )}

      {/* 左下角筛选菜单:地图不显示已归档的,没有 Archive;也没有 Not in an Album */}
      <FilterMenu anchor="bottom-left" showNotInAlbum={false} showArchive={false} open={filterOpen} onClose={() => setFilterOpen(false)} options={opts} onChange={patchOpts} cols={cols} onZoom={(d) => gridRef.current?.zoom(d)} />

      <SelectionMenu
        open={selMenu && selecting && selected.size > 0}
        onClose={() => setSelMenu(false)}
        items={selectedItems}
        actions={{
          share,
          favorite: (v) => void bulk('favorite', v),
          archive: (v) => void askBulk('archived', v),
          slideshow: () => {}, // 先只放着,没有功能
          addToAlbum: () => setAddingSel(true),
        }}
      />
      {addingSel && (
        <div className="fixed inset-0 z-[65]">
          <AddToAlbumSheet photos={selectedItems} onDone={() => {}} onError={flash} onClose={() => setAddingSel(false)} />
        </div>
      )}
      <ConfirmSheet
        open={archiving}
        title={`Archive ${selected.size} ${selected.size === 1 ? 'Photo' : 'Photos'}?`}
        message="You can still find them in Archive."
        confirmLabel={`Archive ${selected.size === 1 ? 'Photo' : `${selected.size} Photos`}`}
        onConfirm={() => {
          setArchiving(false)
          void bulk('archived', true)
        }}
        onCancel={() => setArchiving(false)}
      />
      <Toast text={toast} />

      {openId && (
        <PhotoViewer
          items={viewList}
          startId={openId}
          fromRect={openFrom}
          grid={gridRef}
          onPatch={patch}
          keep={keepInView}
          onRemove={(id) => {
            setViewList((list) => list.filter((x) => x.id !== id))
            const it = items.find((x) => x.id === id)
            if (it && !notArchived(it)) remove(id)
          }}
          onShowInLibrary={
            onShowInLibrary &&
            ((item) =>
              onShowInLibrary(item, () => setOpenId(null)))
          }
          onClose={() => {
            setOpenId(null)
            if (!items.length) exit() // 这一组都归档完了:回到地图
          }}
        />
      )}
    </ViewportLayer>
    </>
  )
}
