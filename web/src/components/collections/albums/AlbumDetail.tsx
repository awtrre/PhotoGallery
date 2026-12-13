import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import FaceCover from '../../common/FaceCover'
import { Glass } from 'konsta/react'
import { flagChanges } from '../../../lib/flags'
import Header from '../../common/Header'
import PhotoGrid, { type PhotoGridHandle, type TileRect } from '../../PhotoGrid'
import FilterMenu from '../../FilterMenu'
import PhotoViewer from '../../viewer/PhotoViewer'
import { ArchiveIcon, Chevron, EditSquareIcon, Ellipsis, Magnifier, PhotoIcon, PlusIcon, ProgressRing, Share, TrashIcon, XMark } from '../../icons'
import { softShadow } from '../../glassStyle'
import { api } from '../../../api/client'
import { broadcastItems } from '../../../lib/itemEvents'
import type { AlbumSummary, Item, PhotoQuery, TimelineSource } from '../../../api/types'
import { albumQuery, fetchAlbumItems, fetchPhotoItems } from '../../../hooks/useAlbums'
import { useTimeline, useViewerList } from '../../../hooks/useTimeline'
import { useLibraryOptions } from '../../../hooks/useLibraryOptions'
import { itemsLabel } from '../../../lib/format'
import BottomSearch from '../shared/BottomSearch'
import { ConfirmSheet, GlassMenu, MenuDivider, MenuRow, Toast } from '../shared/Overlays'
import { shareItems } from '../../viewer/share'
import { usePhotoMenu } from '../../photoMenu/usePhotoMenu'
import SelectionMenu, { SelectCount } from '../../photoMenu/SelectionMenu'
import { AddToAlbumSheet } from '../../viewer/Dialogs'
import { BAR_BOTTOM, BAR_PX, KB_DOCK, TOP_X, ViewportLayer } from '../../common/KeyboardSafe'
import { useAlbumTransition } from './useAlbumTransition'
import PaintedThumb from '../../common/PaintedThumb'
import type { OpenFrom } from './AlbumTile'
import { EMPTY_COVER } from '../shared/sheet'
import { menuSpot, type MenuSpot } from '../../common/menuSpot'
import { lockedOptions, type Lock } from '../pinned/pins'
import PhotoPicker from '../shared/PhotoPicker'

const GRID_VARS = { '--grid-top': 'calc(var(--k-safe-area-top) + 76px)', '--grid-bottom': 'calc(var(--k-safe-area-bottom) + 112px)' } as React.CSSProperties

const MenuIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <path d="M3.5 7h17M6.5 12h11M9.5 17h5" />
  </svg>
)

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * 相册里面(点相册封面进来):
 * - 和 Library 一样的照片网格,可以捏合换 2 / 4 / 6 栏;排序、筛选、搜索都由后端做
 * - 左下角筛选(Sort / Filter / View Options),右下角搜索(和搜索页一样,输入停下后有标签联想,回车才搜)
 * - 右上角:三个点(相册信息、Add Photos、Delete Album)、Select
 * - Select:点照片打勾。顶上左边变成 Select All,右边是叉(退出);底部左边是分享,中间一行小字 "N photos selected",
 *   右边是删除(把选中的照片移出这个相册,照片本身不删)
 * - 点照片进查看器;查看器里点所在相册可以跳到那个相册
 * smart:Pinned 里的智能集合(Favorites、Videos……)也用这一页,album 只用来显示名字和封面。照片来自整个照片库(按 smart 这项条件),
 *   筛选里这项始终勾着;右上角只有 Select(没有三个点);Select 之后的三个点没有 Remove from Album,底部右边也没有删除
 */
export default function AlbumDetail({
  visible = true,
  above = false,
  album,
  smart,
  showArchive = true,
  version,
  onBack,
  onEdit,
  onAddPhotos,
  onDelete,
  onSetCover,
  onCountChanged,
  onOpenAlbum,
  onShowInLibrary,
  from,
  returnTo,
  tile,
  remover,
  menuRows,
  deleteLabel = 'Delete Album',
}: {
  /** 三个点里信息行下面的几行(人物页的收藏、This Is Me……) */
  menuRows?: { label: string; icon?: ReactNode; danger?: boolean; divider?: boolean; run: () => void }[]
  /** 三个点里删除那一行的字(旅行是 Delete Trip;智能集合给了 onDelete 才有这一行) */
  deleteLabel?: string
  /** 智能集合里也能"移出"的(精选):选择模式下右下角是移出,label 是按钮和确认框上的字,run 把这些照片移出 */
  remover?: { label: string; run: (ids: string[]) => Promise<unknown> }
  album: AlbumSummary
  /** 智能集合:筛选里始终勾着的那项(见 pins.ts);不传 = 普通相册 */
  smart?: Lock
  /** 筛选里显示 Archive。人物、旅行、Recent Days、精选本来就只算没归档的照片,传 false 去掉 */
  showArchive?: boolean
  /** 点封面进来时封面的位置:从这里放大出来;不传从右边滑进来 */
  from?: OpenFrom | null
  /** 返回时缩回的封面位置(找不到就往右滑走) */
  returnTo?: () => OpenFrom | null
  /** 点开的是哪张封面(data-album-tile):打开期间只把这一张留成空位。Pinned 里的相册是 album:<id>,和 Albums 一排里的同一个相册是两张不同的封面 */
  tile?: string
  /** 相册里的照片被外面改过(加了照片、改了封面……)就加一,这里会重新取 */
  version: number
  onBack: () => void
  onEdit?: (a: AlbumSummary) => void
  onAddPhotos?: (a: AlbumSummary) => void
  onDelete?: (a: AlbumSummary) => void
  /** 智能集合换封面(长按照片的 Make Key Photo、三个点里点编辑图标选封面);相册的封面走相册自己的接口 */
  onSetCover?: (item: Item) => Promise<unknown>
  /** 这里已经在本地改好了列表(移出、归档、取消收藏、换封面……),父组件只需要刷新相册列表(数量、封面),不用重新加载照片 */
  onCountChanged: () => void
  onOpenAlbum: (albumId: string) => void
  /** 长按菜单里的 Show in All Photos:去 Library 的瀑布流里显示这张 */
  onShowInLibrary?: (item: Item, then?: () => void) => void
  /** Collections 标签页正在显示(切到 Library 时相册还开着、只是看不见) */
  visible?: boolean
  /** 从搜索页打开的:盖在搜索页(z-40)上面 */
  above?: boolean
}) {
  const addedSort = !smart || smart.collection === 'favorite' || smart.collection === 'archive'
  // 排序每个相册 / 智能集合各记各的(智能集合的 album.id 就是 favorites、videos……)
  const { opts: chosen, patchOpts } = useLibraryOptions(undefined, { key: `${smart ? 'smart' : 'album'}:${album.id}`, allowAdded: addedSort, fallback: smart?.defaultSort }, 'gallery.square.album')
  // 智能集合:始终勾着的那项盖在用户选的上面(类型锁住时别的类型本来就选不了;截图集合里不能隐藏截图)
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const locked = useMemo(() => (smart ? lockedOptions(chosen, smart, q) : null), [chosen, smart, q])
  const opts = locked?.opts ?? chosen
  const query = useMemo(() => locked?.query ?? albumQuery(chosen, q), [locked, chosen, q])
  const gridRef = useRef<PhotoGridHandle>(null)
  // 时间线:按位置加载,和瀑布流一样可以从任意位置开始、往上往下都按需加载
  const src = useMemo<TimelineSource>(() => (smart ? { kind: 'photos', query: query as PhotoQuery } : { kind: 'album', albumId: album.id, query }), [smart, album.id, query])
  // 别处改了照片:跟着改;Favorites / Archive 里新收藏 / 归档的插进来,相册里新加进来的插进来
  const photos = useTimeline(src, {
    snapshot: () => gridRef.current?.snapshot() ?? null,
    follow: {
      keep: (i) => keepInList(i),
      accept: (smart?.collection === 'favorite' || smart?.collection === 'archive') && !opts.types.length && !opts.notInAlbum ? (i) => keepInList(i) : undefined,
      albumId: smart ? undefined : album.id,
    },
  })
  const { items: slots, total, loading, error, patch, remove, retry, reload } = photos
  // 相册被外面改过(加了照片、改了封面……):重新取一遍,屏幕上的照片留在原位
  const firstVersion = useRef(version)
  useEffect(() => {
    if (version !== firstVersion.current) reload()
  }, [version, reload])
  const shown = useMemo(() => slots.filter((i): i is Item => !!i), [slots]) // 已经加载的照片
  const done = shown.length === slots.length // 全部都加载了
  const [cols, setCols] = useState(4)
  const [range, setRange] = useState<[number, number] | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreAt, setMoreAt] = useState<MenuSpot | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  // 长按菜单里点放大的照片打开查看器时,从那张放大的照片的位置飞出去;点格子打开时为 null(从格子飞出去)
  const [openFrom, setOpenFrom] = useState<TileRect | null>(null)
  const viewer = useViewerList(photos, openId)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [sharing, setSharing] = useState<{ on: boolean; p: number }>({ on: false, p: 0 })
  const [pickingAll, setPickingAll] = useState(false)
  const [selMenu, setSelMenu] = useState(false) // Select 之后的三个点菜单
  const [addingSel, setAddingSel] = useState(false)
  const [pickingCover, setPickingCover] = useState(false) // 智能集合:三个点里点编辑图标 → 选封面
  const [extra, setExtra] = useState<ReadonlyMap<string, Item>>(() => new Map()) // Select All 时还没加载到列表里的照片,分享要用
  // 改完收藏 / 归档后,这张照片在当前列表里还该不该留着(和瀑布流一样:默认不含已归档的;Favorites 只看收藏的;Archive 只看已归档的)
  const keepInList = (i: Item) => (opts.collection === 'archive' ? i.archived : !i.archived && (opts.collection !== 'favorite' || i.favorite))
  // 长按照片的菜单:分享 / 收藏 / 归档、Show in All Photos、Make Key Photo、Add to Album、Remove from Album
  const photoMenu = usePhotoMenu({
    variant: 'album',
    onOpen: (item, from) => {
      setOpenFrom(from)
      setOpenId(item.id)
    },
    onChanged: (item, changes) => {
      patch(item.id, changes)
      if (!keepInList({ ...item, ...changes })) {
        remove([item.id])
        onCountChanged()
      }
    },
    album: smart ? undefined : {
      id: album.id,
      onRemoved: (item) => {
        remove([item.id])
        onCountChanged()
      },
      onRemoveFailed: reload,
      onKeyChanged: onCountChanged,
    },
    onMakeKey: smart ? onSetCover : undefined,
    remove: remover && {
      label: remover.label,
      // 先在本地拿掉,再请求;失败就重新取一遍(提示由菜单那边给)
      run: async (item) => {
        remove([item.id])
        try {
          await remover.run([item.id])
          onCountChanged()
        } catch (e) {
          reload()
          throw e
        }
      },
    },
    onShowInLibrary: smart?.collection === 'archive' ? undefined : onShowInLibrary, // 已归档的照片不在 All Photos 里
    onAlbumsChanged: onCountChanged,
  })

  const flash = (text: string) => {
    setToast(text)
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 2400)
  }
  // 选择模式里长按:只把照片放大,没有选项;点放大的照片 = 勾上 / 取消勾(和点格子一样),照片缩回格子(同 PhotoPicker)
  const preview = usePhotoMenu({ variant: 'preview', onPick: (item) => onOpen(item) })
  const stopSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
  }
  const onOpen = (item: Item) => {
    if (!selecting) {
      setOpenFrom(null)
      return setOpenId(item.id)
    }
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      return next
    })
  }

  // 后端按当前条件数出来的张数;还没回来时先用相册的总数(智能集合没有,先不显示)
  const count = total ?? (smart ? null : album.count)
  const allSelected = selected.size > 0 && selected.size >= (count ?? Infinity)
  const selectAll = async () => {
    if (pickingAll) return
    if (allSelected) return setSelected(new Set())
    setPickingAll(true)
    try {
      const all = done ? shown : smart ? await fetchPhotoItems(query as PhotoQuery) : await fetchAlbumItems(album.id, query) // 列表是分页加载的,没加载完就把剩下的取回来
      setExtra((m) => new Map([...m, ...all.map((i) => [i.id, i] as const)]))
      setSelected(new Set(all.map((i) => i.id)))
    } catch (e) {
      flash(errText(e))
    } finally {
      setPickingAll(false)
    }
  }

  const removeSelected = async () => {
    setConfirming(false)
    const ids = [...selected]
    // 先在本地拿掉,再请求;失败就提示并重新取一遍
    remove(ids)
    stopSelecting()
    try {
      await (remover ? remover.run(ids) : api.albumRemove(album.id, ids))
      onCountChanged()
    } catch (e) {
      flash(errText(e))
      reload()
    }
  }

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

  // 所选的照片(列表里的 + Select All 时取回来的)
  const selectedItems = (() => {
    const byId = new Map(shown.map((i) => [i.id, i]))
    return [...selected].map((id) => byId.get(id) ?? extra.get(id)).filter((i): i is Item => !!i)
  })()
  // 批量收藏 / 归档:接口一次最多 100 个,分批发;改完后不该留在当前列表里的拿掉
  // 归档前先确认(取消归档不用)
  const askBulk = (kind: 'favorite' | 'archived', value: boolean) => (kind === 'archived' && value ? setArchiving(true) : void bulk(kind, value))
  const bulk = async (kind: 'favorite' | 'archived', value: boolean) => {
    const ids = selectedItems.map((i) => i.id)
    // 先在本地改好(该离开当前列表的拿掉),再分批请求;失败就提示并重新取一遍
    const gone: string[] = []
    for (const it of selectedItems) {
      const changes = flagChanges(kind, value)
      patch(it.id, changes)
      if (!keepInList({ ...it, ...changes })) gone.push(it.id)
    }
    if (gone.length) {
      remove(gone)
      setSelected((prev) => new Set([...prev].filter((id) => !gone.includes(id))))
    }
    broadcastItems(selectedItems, flagChanges(kind, value))
    try {
      await (kind === 'favorite' ? api.favorite(ids, value) : api.archive(ids, value)) // 超过 100 个 api 里自动分批
      if (gone.length) onCountChanged()
    } catch (e) {
      flash(errText(e))
      reload()
    }
  }

  const closeSearch = () => {
    setSearching(false)
    setQ('')
  }

  // 往下翻也只显示总数,不显示日期。张数还没取到时(Favorites 这类)先占一行空白:不然数字出来时标题会被顶上去一下
  const subtitle = count === null ? '\u00a0' : itemsLabel(count)
  const barBottom = BAR_BOTTOM

  const footer = error ? (
    <div className="flex flex-col items-center gap-3 py-8 text-sm text-black/50 dark:text-white/50">
      <span>{error}</span>
      <button className="text-primary text-base" onClick={retry}>
        Try Again
      </button>
    </div>
  ) : total === 0 && !photos.switching ? (
    <div className="py-24 text-center text-black/50 dark:text-white/50">{q ? 'No Results' : smart || album.count === 0 ? 'No Photos' : 'No Matching Photos'}</div>
  ) : null

  // 查看器、菜单(包括长按照片的菜单,和所有相册集页长按相册时一样)、选择模式开着时不响应右滑返回;搜索栏开着照样能右滑返回
  const blocked = !!openId || photoMenu.open || preview.open || selecting || filterOpen || moreOpen || confirming || archiving || selMenu || addingSel || pickingCover
  const { root: trRoot, cover: trCover, veil: trVeil, exit, moving } = useAlbumTransition({ albumId: tile ?? album.id, from, returnTo, onBack, blocked: () => blocked, visible })
  const circle = `grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`
  const round = `pointer-events-auto grid h-12 w-12 place-items-center rounded-full text-black dark:text-white ${softShadow}`
  const pill = `grid h-11 place-items-center rounded-full px-5 text-[17px] font-medium text-black dark:text-white ${softShadow}`

  return (
    <>
    {/* 相册页后面的模糊底:打开时盖住相册集页,返回 / 右滑时渐渐淡掉(照查看器回瀑布流),平时藏着 */}
    <div ref={trVeil} className={`pointer-events-none fixed inset-0 ${above ? 'z-[41]' : 'z-[34]'} bg-white/55 backdrop-blur-2xl dark:bg-black/55`} style={{ opacity: 0, visibility: 'hidden' }} />
    {/* 外层(进出场动画的 root)铺满全屏当不透明底,内容跟着可视区域走:搜索时弹出键盘,搜索栏在键盘上方,缝里也不会透出后面的页面(见 KeyboardSafe) */}
    <ViewportLayer
      layerRef={trRoot}
      className={`${above ? 'z-[42]' : 'z-[35]'} bg-white dark:bg-black`}
      style={GRID_VARS}
      backdrop={
        <>
          {/* 进出场时盖在最上面的封面(平时隐藏) */}
          <div ref={trCover} className={`pointer-events-none absolute z-[90] overflow-hidden ${album.cover ? 'bg-black/[0.05] dark:bg-white/10' : EMPTY_COVER}`} style={{ display: 'none' }}>
            {/* 底下垫一张 canvas 画的同一张缩略图(见 PaintedThumb):手机 Safari 新插进来的 <img> 动画开头有时没画出来,封面是白的 */}
            {album.cover?.crop ? (
              <FaceCover crop={album.cover.crop} paint />
            ) : (
              <>
                {album.cover && <PaintedThumb src={album.cover.thumb} />}
                {album.cover && <img decoding="async" src={album.cover.thumb} alt="" draggable={false} className="relative h-full w-full object-cover" />}
              </>
            )}
            {/* 和封面上一样的名字 + 渐变阴影,字号、边距在 showCover 里按缩放比例换算 */}
            <span data-cover-label className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/45 to-transparent font-medium text-white">
              {album.name}
              {/* 第二行小字(Recent Days 的地点),和封面上一样(AlbumFace:标题字号的 0.8 倍) */}
              {album.subtitle && <span className="block truncate font-normal opacity-85" style={{ fontSize: '0.8em' }}>{album.subtitle}</span>}
            </span>
          </div>
        </>
      }
    >
      <PhotoGrid
        ref={gridRef}
        items={slots}
        place={photos.place}
        loading={loading}
        sections={photos.sections}
        onRange={photos.ensure}
        active
        onOpen={onOpen}
        footer={footer}
        storageKey="gallery.cols.album"
        lean={moving}
        onVisibleRange={setRange}
        square={opts.square}
        onColsChange={setCols}
        selected={selecting ? selected : undefined}
        onLongPress={selecting ? preview.onLongPress : photoMenu.onLongPress}
      />
      {photoMenu.menu}
      {preview.menu}

      {selecting ? (
        // 选择模式:左边 Select All(代替返回),右边黑色的叉(代替 Cancel),不显示标题
        <Header
          compact
          title=""
          overlay={range !== null}
          left={
            <Glass component="button" highlight={false} className={pill} aria-disabled={pickingAll} onClick={selectAll}>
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
          title={album.name}
          subtitle={subtitle}
          overlay={range !== null}
          left={
            <Glass component="button" highlight={false} className={circle} aria-label="Back" onClick={exit}>
              <Chevron dir="left" size={20} />
            </Glass>
          }
          right={
            <div className="flex items-center gap-2">
              {/* 智能集合的三个点里只有 Change Cover:换不了封面的(精选、Recent Days 的某一天、Recently Viewed)不显示 */}
              {(!smart || onSetCover || onDelete || menuRows?.length) && (
              <Glass
                component="button"
                highlight={false}
                className={circle}
                aria-label="More"
                onClick={(e: React.MouseEvent<HTMLElement>) => {
                  setMoreAt(menuSpot(e.currentTarget))
                  setMoreOpen((o) => !o)
                }}
              >
                <Ellipsis size={22} />
              </Glass>
              )}
              <Glass component="button" highlight={false} className={pill} onClick={() => setSelecting(true)}>
                Select
              </Glass>
            </div>
          }
        />
      )}

      {searching && !selecting ? (
        <BottomSearch value={q} bottom={barBottom} showCounts={false} onCommit={setQ} onClose={closeSearch} />
      ) : (
        // 底部:左边筛选(选择模式下是分享),右边搜索(选择模式下:相册是删除 = 移出相册,智能集合是归档 / 取消归档);选择模式中间一行小字
        <div data-chrome className={`pointer-events-none absolute inset-x-0 z-30 flex items-center justify-between gap-3 ${BAR_PX} ${KB_DOCK}`} style={{ bottom: barBottom }}>
          {selecting ? (
            <Glass component="button" highlight={false} className={round} aria-label="Share" aria-disabled={selected.size === 0} onClick={share}>
              <span className={`grid place-items-center ${selected.size === 0 ? 'opacity-40' : ''}`}>{sharing.on ? <ProgressRing progress={sharing.p} /> : <Share size={23} />}</span>
            </Glass>
          ) : (
            <Glass component="button" highlight={false} className={round} aria-label="Sort and filter" onClick={() => setFilterOpen((o) => !o)}>
              <MenuIcon />
            </Glass>
          )}
          {selecting && <SelectCount n={selected.size} />}
          {selecting && smart && !remover ? (
            // 智能集合(Favorites、Live Photos 等)不能"移出",右下角改成归档;Archive 里是取消归档
            <Glass component="button" highlight={false} className={round} aria-label={smart.collection === 'archive' ? 'Unarchive' : 'Archive'} aria-disabled={selected.size === 0} onClick={() => selected.size > 0 && void askBulk('archived', smart.collection !== 'archive')}>
              <span className={`grid place-items-center ${selected.size === 0 ? 'opacity-40' : ''}`}>
                <ArchiveIcon size={24} />
              </span>
            </Glass>
          ) : selecting ? (
            <Glass component="button" highlight={false} className={round} aria-label={remover?.label ?? 'Remove from Album'} aria-disabled={selected.size === 0} onClick={() => selected.size > 0 && setConfirming(true)}>
              <span className={`grid place-items-center ${selected.size === 0 ? 'opacity-40' : ''}`}>
                <TrashIcon size={24} />
              </span>
            </Glass>
          ) : (
            <Glass component="button" highlight={false} className={round} aria-label="Search" onClick={() => setSearching(true)}>
              <Magnifier size={23} />
            </Glass>
          )}
        </div>
      )}

      {/* 左下角筛选菜单(相册里没有 Not in an Album) */}
      <FilterMenu anchor="bottom-left" showNotInAlbum={false} lock={smart} addedSort={addedSort} showArchive={showArchive} open={filterOpen} onClose={() => setFilterOpen(false)} options={locked?.menu ?? opts} onChange={patchOpts} cols={cols} onZoom={(d) => gridRef.current?.zoom(d)} />

      {/* 右上角三个点:相册信息(点右边的编辑图标改名字和封面)、Add Photos、Delete Album */}
      {/* 菜单的右上角和三个点按钮的右上角对齐,从按钮的位置长出来 */}
      <GlassMenu
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        width={262}
        origin="calc(100% - 22px) 22px"
        style={moreAt ?? { top: 'calc(var(--k-safe-area-top) + 8px)', right: TOP_X }}
      >
        {smart && !onEdit ? (
          // 智能集合没有名字可改:直接一行 Change Cover(图标和长按照片的 Make Key Photo 一样)
          onSetCover && <MenuRow
            label="Change Cover"
            icon={<PhotoIcon />}
            onClick={() => {
              setMoreOpen(false)
              setPickingCover(true)
            }}
          />
        ) : (
        <div className="flex items-center gap-3 px-2.5 py-2">
          <span className="relative h-11 w-11 shrink-0 overflow-hidden rounded-xl bg-black/[0.06] dark:bg-white/10">{album.cover?.crop ? <FaceCover crop={album.cover.crop} /> : album.cover && <img decoding="async" src={album.cover.thumb} alt="" className="h-full w-full object-cover" draggable={false} />}</span>
          <span className="min-w-0 flex-1">
            {/* 人物没命名时写 Unnamed */}
            <span className="block truncate text-[17px] leading-tight font-semibold">{album.name || 'Unnamed'}</span>
            <span className="block text-[15px] leading-tight text-black/50 dark:text-white/50">{count === null ? '' : itemsLabel(count)}</span>
          </span>
          <button
            type="button"
            aria-label="Edit Title and Photos"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full active:bg-black/5 dark:active:bg-white/10"
            onClick={() => {
              setMoreOpen(false)
              onEdit?.(album)
            }}
          >
            <EditSquareIcon size={22} />
          </button>
        </div>
        )}
        {/* 有名字可改的智能集合(人物):换封面在信息行的编辑面板里(封面右下角),和相册一样 */}
        {menuRows?.map((r) => (
          <div key={r.label}>
            {r.divider && <MenuDivider />}
            <MenuRow
              label={r.label}
              icon={r.icon}
              danger={r.danger}
              onClick={() => {
                setMoreOpen(false)
                r.run()
              }}
            />
          </div>
        ))}
        {onAddPhotos && (
          <>
            <MenuDivider />
            <MenuRow
              label="Add Photos"
              icon={<PlusIcon />}
              onClick={() => {
                setMoreOpen(false)
                onAddPhotos(album)
              }}
            />
          </>
        )}
        {onDelete && (
          <>
            {(!smart || onSetCover || onAddPhotos || menuRows?.length) && <MenuDivider />}
            <MenuRow
              label={deleteLabel}
              icon={<TrashIcon />}
              danger
              onClick={() => {
                setMoreOpen(false)
                onDelete(album)
              }}
            />
          </>
        )}
      </GlassMenu>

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
          removeFromAlbum: smart && !remover ? undefined : () => selected.size > 0 && setConfirming(true),
          removeLabel: remover?.label,
        }}
      />
      {/* 智能集合选封面:只能从这个集合里的照片选(筛选里那项同样锁着) */}
      {pickingCover && smart && (
        <PhotoPicker
          single
          lock={smart}
          onClose={() => setPickingCover(false)}
          onConfirm={(items) => {
            setPickingCover(false)
            if (items[0]) void onSetCover?.(items[0]).catch((e) => flash(errText(e)))
          }}
        />
      )}
      {addingSel && (
        <div className="fixed inset-0 z-[65]">
          <AddToAlbumSheet photos={selectedItems} onDone={onCountChanged} onError={flash} onClose={() => setAddingSel(false)} />
        </div>
      )}
      <ConfirmSheet
        open={confirming}
        title={`Remove ${selected.size} ${selected.size === 1 ? 'Photo' : 'Photos'} from “${album.name}”?`}
        message="The photos stay in your library."
        confirmLabel={remover?.label ?? 'Remove from Album'}
        onConfirm={removeSelected}
        onCancel={() => setConfirming(false)}
      />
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
          items={viewer.items}
          startId={openId}
          fromRect={openFrom}
          grid={gridRef}
          onNearEnd={viewer.onNearEnd}
          onNearStart={viewer.onNearStart}
          onPatch={patch}
          keep={keepInList}
          onRemove={(id) => {
            remove([id])
            onCountChanged()
          }}
          // 三个点里的 Show in All Photos:切到 Library 那一刻把查看器关掉
          onShowInLibrary={
            smart?.collection === 'archive' || !onShowInLibrary
              ? undefined
              : (item) =>
                  onShowInLibrary(item, () => setOpenId(null))
          }
          onClose={(removed) => {
            // 和主页一样:查看器里归档 / 取消收藏的照片,关闭时从列表里拿掉(查看器自己有动画)
            setOpenId(null)
            const gone = [...removed, ...viewer.items.filter((i) => !keepInList(i)).map((i) => i.id)]
            if (gone.length) {
              remove(gone)
              onCountChanged()
            }
          }}
          onOpenAlbum={(id) => {
            setOpenId(null)
            onOpenAlbum(id)
          }}
          // 相册里右下角是移出(智能集合没有移出,还是归档)
          extraAction={remover ? { label: remover.label, run: (item) => remover.run([item.id]) } : smart ? undefined : { label: 'Remove from Album', run: (item) => api.albumRemove(album.id, [item.id]) }}
        />
      )}
    </ViewportLayer>
    </>
  )
}
