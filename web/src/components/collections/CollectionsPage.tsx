import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Glass } from 'konsta/react'
import Header from '../common/Header'
import ScrollBar from '../common/ScrollBar'
import { Chevron, Ellipsis, EyeSlashIcon, HeartIcon, EditSquareIcon, PhotoIcon, PinIcon, SelfieIcon, ThumbsDownIcon, TrashIcon, UnpinIcon } from '../icons'
import { softShadow } from '../glassStyle'
import { api } from '../../api/client'
import { flagChanges } from '../../lib/flags'
import { broadcastAlbumAdd, broadcastItems } from '../../lib/itemEvents'
import type { AlbumSort, AlbumSummary, Item, Memory, Person, Trip } from '../../api/types'
import { useAlbums } from '../../hooks/useAlbums'
import { readJSON, writeJSON } from '../../lib/cache'
import PillButton from '../common/PillButton'
import { usePins } from '../../hooks/usePins'
import type { Pin } from '../../api/types'
import PinnedPage from './pinned/PinnedPage'
import PinnedEditSheet from './pinned/PinnedEditSheet'
import { DoneButton } from './shared/EditSheet'
import TripConfirmSheet from './home/TripConfirmSheet'
import { PILL_PIN, PIN_ALBUM, SMART, albumPinned, insertPin, isSmart, pinFace, pinOf, type Lock } from './pinned/pins'
import type { PickItems } from './pinned/CollectionsPicker'
import { dayFace, memoryFace, personFace, tripFace } from './faces'
import { useHighlights } from '../../hooks/useHighlights'
import PhotoViewer from '../viewer/PhotoViewer'
import type { PhotoGridHandle, TileRect } from '../PhotoGrid'
import { usePhotoMenu } from '../photoMenu/usePhotoMenu'
import { logicalToday, tripRange } from '../../lib/format'
import type { PageZoom } from './shared/usePageShell'
import AlbumContextMenu, { type CtxTarget } from './albums/AlbumContextMenu'
import AlbumDetail from './albums/AlbumDetail'
import AlbumEditSheet, { type EditMode } from './albums/AlbumEditSheet'
import AlbumTile, { type OpenFrom, type TileSize } from './albums/AlbumTile'
import { TileRow } from './albums/TileRow'
import AlbumsPage from './albums/AlbumsPage'
import type { AlbumsView } from './albums/AlbumsMenu'
import CollectionsMenu, { type SizeMode } from './home/CollectionsMenu'
import { AnalysisButton, AnalysisPanel } from '../AnalysisMenu'
import { refreshAnalysis } from '../../analysis/analyzer'
import { ConfirmSheet, Toast } from './shared/Overlays'
import PhotoPicker from './shared/PhotoPicker'
import ReorderList from './home/ReorderList'
import { DEFAULT_ORDER, SECTIONS, arrangePills, pillTile, type SectionId } from './home/sections'
import { EmptyCard, PillFace, PillGrid } from './home/SectionCards'
import PillListPage from './home/PillListPage'
import DaysPage from './home/DaysPage'
import TripsPage from './home/TripsPage'
import PeoplePage from './home/PeoplePage'
import { AddPeopleSheet, PersonEditSheet } from './home/PersonSheets'
import { PEOPLE_CHANGED } from '../../lib/peopleEvents'
import type { Zoom } from '../map/MapPage'

// 整页地图(连地图库一起)点了 Utilities 里的 Map 才加载
const MapPage = lazy(() => import('../map/MapPage'))

// ---------- 记住用户的设置(顺序、封面大小、哪些栏收起了) ----------

const isIdList = (v: unknown): v is SectionId[] => Array.isArray(v) && v.every((x) => DEFAULT_ORDER.includes(x))
const isOrder = (v: unknown): v is SectionId[] => isIdList(v) && v.length === DEFAULT_ORDER.length && new Set(v).size === DEFAULT_ORDER.length
 // Media Types / Utilities 长条的顺序:{ media?: 名字列表, utilities?: 名字列表 }
const isPillOrder = (v: unknown): v is Partial<Record<'media' | 'utilities', string[]>> =>
  !!v && typeof v === 'object' && Object.values(v as object).every((x) => x === undefined || (Array.isArray(x) && x.every((l) => typeof l === 'string')))
const isSize = (v: unknown): v is SizeMode => v === 'featured' || v === 'small' || v === 'medium'
const isSort = (v: unknown): v is AlbumSort => v === 'modified' || v === 'name'
const isView = (v: unknown): v is AlbumsView => v === 'grid' || v === 'list'

/** 外面要求打开的集合:相册 id、person:id、trip:id、memory:id、pill:名字;from = 点的封面在屏幕上的位置;search = 从搜索页点的(盖在搜索页上面,关掉回到搜索页) */
export type AlbumRequest = { id: string; from?: OpenFrom | null; search?: boolean; /** 点的那张封面的 data-album-tile(不传 = id) */ tile?: string; /** 那张封面的图(搜索页里 Media Types / Utilities 的封面):放大 / 缩回时盖着的就是它 */ cover?: AlbumSummary['cover'] }

/** layer 里这个集合露在屏幕上的封面(data-album-tile):相册页缩回去的位置 */
function tileRect(layer: ParentNode | null, id: string): OpenFrom | null {
  for (const el of Array.from(layer?.querySelectorAll<HTMLElement>(`[data-album-tile="${CSS.escape(id)}"]`) ?? [])) {
    if (el.closest('.invisible')) continue
    const r = el.getBoundingClientRect()
    if (r.width && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth) return { rect: r, radius: Number(el.dataset.radius) || 20, font: Number(el.dataset.font) || undefined }
  }
  return null
}

function useStored<T>(key: string, init: T, valid: (v: unknown) => v is T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? 'null')
      return valid(v) ? v : init
    } catch {
      return init
    }
  })
  const set = (v: T) => {
    setValue(v)
    try {
      localStorage.setItem(key, JSON.stringify(v))
    } catch {}
  }
  return [value, set]
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** 折叠 / 展开时高度平滑变化 */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
      <div className="overflow-hidden">
        <div className="pb-5">{children}</div>
      </div>
    </div>
  )
}

/**
 * Collections 页(仿苹果相册 iOS 26)。
 * 九栏:Memories、Pinned、Albums、People、Featured Photos、Recent Days、Trips、Media Types、Utilities。
 * 做好了 Albums 和 Pinned;其余栏先放灰色空状态卡片(Media Types 和 Utilities 是两列横条的样子)。
 * - Pinned:固定的集合(存在后端,见 usePins),一排封面和 Albums 一样;标题旁的 Edit 打开编辑列表;点标题进 Pinned 页;
 *   点智能集合(Favorites、Videos……)进和相册一样的页面,点固定的相册进那个相册,点 Albums 进所有相册集页,点 Map 进地图;长按有 Unpin
 * - 每栏右边的蓝色小箭头:折叠 / 展开
 * - 右上角三个点:封面大小(首栏放大 / 全部小 / 全部中)、Show All、Collapse All、Reorder
 * - Albums:横向一排封面,长按有菜单;点标题进「所有相册集」页;点封面进相册
 */
export default function CollectionsPage({
  active,
  openAlbum,
  onOpenAlbumHandled,
  onShowInLibrary,
  onHideTabs,
  onSearchDone,
}: {
  active: boolean
  /** People 页的选择模式里盖住底下的 Library / Collections(6.9) */
  onHideTabs?: (hide: boolean) => void
  /** 外面(查看器里点"所在相册"、搜索页的 Collections 结果)要求打开:相册 id、person:id、trip:id、memory:id、pill:名字;打开后调用 onOpenAlbumHandled */
  openAlbum?: string | AlbumRequest | null
  /** 从搜索页打开的页面都关掉了(搜索页又露出来) */
  onSearchDone?: () => void
  onOpenAlbumHandled?: () => void
  /** 相册里长按照片 → Show in All Photos:去 Library 的瀑布流里显示这张 */
  onShowInLibrary?: (item: Item, then?: () => void) => void
}) {
  // 相册集的排序和视图:Albums 页的 ••• 里改,首页那一排也跟着排序;都记在本地
  const [albumSort, setAlbumSort] = useStored<AlbumSort>('albums.sort', 'modified', isSort)
  const [albumsView, setAlbumsView] = useStored<AlbumsView>('albums.view', 'grid', isView)
  const albums = useAlbums(active, albumSort)
  // 栏的顺序和封面大小存在 D1(换设备也一样);本地那份是打开时先用的缓存。服务器上还没有的项,把本地改过的传上去
  const [order, setOrderLocal] = useStored<SectionId[]>('collections.order', DEFAULT_ORDER, isOrder)
  const [size, setSizeLocal] = useStored<SizeMode>('collections.size', 'featured', isSize)
  const localLayout = useRef({ order, size })
  useEffect(() => {
    localLayout.current = { order, size }
  }, [order, size])
  useEffect(() => {
    let gone = false
    api
      .collectionsLayout()
      .then(({ layout }) => {
        if (gone) return
        const mine = localLayout.current
        const up: { order?: string[]; size?: string } = {}
        if (isOrder(layout.order)) setOrderLocal(layout.order)
        else if (mine.order.join() !== DEFAULT_ORDER.join()) up.order = mine.order
        if (isSize(layout.size)) setSizeLocal(layout.size)
        else if (mine.size !== 'featured') up.size = mine.size
        if (up.order || up.size) void api.setCollectionsLayout(up).catch(() => {})
      })
      .catch(() => {})
    return () => {
      gone = true
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const setOrder = (next: SectionId[]) => {
    setOrderLocal(next)
    void api.setCollectionsLayout({ order: next }).catch(() => {})
  }
  const setSize = (next: SizeMode) => {
    setSizeLocal(next)
    void api.setCollectionsLayout({ size: next }).catch(() => {})
  }
  const [collapsed, setCollapsed] = useStored<SectionId[]>('collections.collapsed', [], isIdList)

  const pins = usePins(active)
  const [showPinned, setShowPinned] = useState(false)
  const [editingPins, setEditingPins] = useState(false)
  const [pinOpen, setPinOpen] = useState<string | null>(null) // 打开的智能集合(Pin 的 ID)
  const [mapOpen, setMapOpen] = useState(false)
  // 地图从哪里点进来的(Pinned 里的封面 / Utilities 里的长条):从那里放大出来、返回时缩回去
  const [mapZoom, setMapZoom] = useState<Omit<Zoom, 'returnTo'> | null>(null)
  // 点 Media Types / Utilities 标题进来的列表页
  const [pillList, setPillList] = useState<'media' | 'utilities' | null>(null)
  // 从 Pinned 里的封面点进所有相册集页 / 列表页:从封面放大出来(点栏目标题进来的是 null,从右边滑进来)
  const [pageZoom, setPageZoom] = useState<{ from: OpenFrom; tile: string; face: AlbumSummary } | null>(null)
  const openList = (which: 'albums' | 'media' | 'utilities', z: { from: OpenFrom; tile: string; face: AlbumSummary } | null) => {
    setPageZoom(z)
    if (which === 'albums') setShowAlbums(true)
    else setPillList(which)
  }
  /** People / Trips / Memories / Recent Days 列表页(z 见 listZoom) */
  const openPage = (which: 'people' | 'trips' | 'memories' | 'recentDays', z: Omit<PageZoom, 'returnTo'> | null) => {
    setListZoom(z)
    if (which === 'people') setShowPeople(true)
    else if (which === 'trips') setShowTrips(true)
    else if (which === 'memories') setShowMemories(true)
    else setShowDays(true)
  }
  // 点 Recent Days 标题进来的 Days 页
  const [showDays, setShowDays] = useState(false)
  const [showTrips, setShowTrips] = useState(false)
  // People / Trips / Memories / Recent Days 列表页:从 Pinned 里的封面点进来时从封面放大出来(z),点栏目标题进来从右边滑进来(null)
  const [listZoom, setListZoom] = useState<Omit<PageZoom, 'returnTo'> | null>(null)
  const [pillOrder, setPillOrder] = useStored('gallery.pillOrder', {}, isPillOrder)
  const pillsOf = (id: 'media' | 'utilities') => {
    const def = SECTIONS[id]
    return def.kind === 'pills' ? arrangePills(def.pills, pillOrder[id]) : []
  }
  const [menuOpen, setMenuOpen] = useState(false)
  const [analysisOpen, setAnalysisOpen] = useState(false)
  const [reordering, setReordering] = useState(false)
  const [showAlbums, setShowAlbums] = useState(false)
  const [albumId, setAlbumId] = useState<string | null>(null)
  // 点封面进相册时封面的位置:相册页从这里放大出来;从别处打开(查看器里点所在相册)时为 null,从右边滑进来
  const [albumFrom, setAlbumFrom] = useState<OpenFrom | null>(null)
  // 打开时点的是哪个封面(data-album-tile):返回时缩回这一张。Pinned 里的相册和 Albums 一排里的同一个相册是两张不同的封面
  const [openTile, setOpenTile] = useState<string | null>(null)
  // 这次是从搜索页打开的:页面盖在搜索页上面(above),关掉时缩回搜索结果里的那一格,都关掉后回到搜索页
  const [fromSearch, setFromSearch] = useState(false)
  const searchSeen = useRef(false) // 打开的页面已经出来过(人物要先取列表,刚请求时还什么都没开)
  const openAlbumAt = (a: AlbumSummary, from: OpenFrom | null, tile = a.id) => {
    setAlbumFrom(from)
    setOpenTile(tile)
    setAlbumId(a.id)
  }
  const { data: highlights, reload: reloadHighlights, patch: patchHighlights } = useHighlights(active)
  // 打开的精选网格 / 某一天(Recent Days):和智能集合一样的页面。tile = 点的是哪张封面(返回时缩回去)
  const [special, setSpecial] = useState<{ key: string; album: AlbumSummary; lock: Lock; tile: string } | null>(null)
  const FEATURED_LOCK: Lock = { query: { featured: true }, noSort: true, noScreenshots: true } // 截图、文档、录屏不会选进精选(5.1)
  const openFeatured = (from: OpenFrom | null, tile = 'featured', cover: AlbumSummary['cover'] = null) => {
    setAlbumFrom(from)
    setSpecial({ key: 'featured', album: { id: 'featured', name: 'Featured Photos', count: 0, createdAt: 0, updatedAt: 0, cover }, lock: FEATURED_LOCK, tile })
  }
  /** 首页 Featured Photos 那一排先在本地拿掉这些照片(移出精选、归档),界面马上变 */
  const dropFeatured = (ids: string[]) => {
    const gone = new Set(ids)
    patchHighlights((h) => ({ ...h, featured: h.featured.filter((i) => !gone.has(i.id)) }))
  }
  /** 移出精选:以后不再抽到,首页那一排先在本地拿掉,请求完再刷新 */
  const removeFeatured = async (ids: string[]) => {
    dropFeatured(ids)
    try {
      await api.featuredRemove(ids)
    } finally {
      void reloadHighlights()
    }
  }
  // Recent Days:每天一张封面(标题 Today / Yesterday / 星期几 / 日期,下面一行是地点或标签)
  const today = highlights?.today ?? logicalToday()
  const dayList = highlights?.days ?? []
  const dayFaces = dayList.map((d) => dayFace(d, today))
  /** 某一天:Recent Days 里的,或固定在 Pinned 里的(过了 30 天也在) */
  const dayOf = (key: string) => {
    const p = pins.pins.find((x) => x.id === key)
    return dayList.find((d) => `day:${d.day}` === key) ?? (p && 'day' in p ? p.day : undefined)
  }
  const openDay = (face: AlbumSummary, from: OpenFrom | null, tile = face.id) => {
    const d = dayOf(face.id)
    if (!d) return
    setAlbumFrom(from)
    // album.id 固定为 recentDay:各天共用一份排序和筛选设置
    setSpecial({ key: `day:${d.day}`, album: { ...dayFace(d, today), id: 'recentDay' }, lock: { query: { day: d.day } }, tile })
  }
  // Trips:旅行(标题是目的地,下面一行是日期范围),点进去是那几天的摄影类照片;可能的旅行(没有地点证据)只在 Trips 页底下问
  const tripList = highlights?.trips ?? []
  const tripFaces = tripList.filter((t) => t.status === 'trip').map(tripFace)
  const suspectFaces = tripList.filter((t) => t.status === 'suspected').map(tripFace)
  // 固定在 Pinned 里的一个人 / 一次旅行 / 一条回忆(key = 'person:5' 这样;回忆下了架也还在这里)
  const pinnedItem = (key: string) => pins.pins.find((x) => x.id === key)
  const tripOf = (face: { id: string }) => {
    const p = pinnedItem(face.id)
    return tripList.find((x) => `trip:${x.id}` === face.id) ?? (p && 'trip' in p ? p.trip : undefined)
  }
  /** 这次旅行的照片(那几天的,不要截图 / 文档 / 录屏,去掉移出的) */
  const tripQuery = (t: Trip) => ({ day: t.start, dayTo: t.end, noDocs: true, trip: t.id })
  const openTrip = (face: AlbumSummary, from: OpenFrom | null, tile = face.id) => {
    const t = tripOf(face)
    if (!t) return
    setAlbumFrom(from)
    // album.id 固定为 trip:各次旅行共用一份排序和筛选设置
    setSpecial({ key: `trip:${t.id}`, album: { ...tripFace(t), id: 'trip' }, lock: { query: tripQuery(t) }, tile })
  }
  /** 改一次旅行:先在本地改好(界面马上变),再发请求;失败了提示并按后端的重新取 */
  const updateTrip = (id: string, local: (t: Trip) => Trip | null, body: Parameters<typeof api.tripUpdate>[1]) => {
    patchHighlights((h) => ({ ...h, trips: (h.trips ?? []).flatMap((t) => (t.id === id ? (local(t) ?? []) : [t])) }))
    return api
      .tripUpdate(id, body)
      .catch((e) => setToast(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        void reloadHighlights()
        if (pinnedItem(`trip:${id}`)) void pins.reload() // 固定的旅行:Pinned 里的名字、封面跟着变(删掉了就不再显示)
      })
  }
  const decideTrip = (face: AlbumSummary, d: { trip: true; name: string; exclude: string[]; cover?: Item } | { trip: false }) => {
    const id = face.id.slice(5)
    if (!d.trip) return void updateTrip(id, () => null, { status: 'hidden' })
    const c = d.cover && { id: d.cover.id, thumb: d.cover.thumb }
    void updateTrip(id, (t) => ({ ...t, status: 'trip', title: d.name, ...(c ? { cover: c } : {}), count: Math.max(0, t.count - d.exclude.length) }), { status: 'trip', title: d.name, ...(d.exclude.length ? { exclude: d.exclude } : {}), ...(c ? { cover: c.id } : {}) })
  }
  /** 改旅行(Edit Name and Photos):名字没改就是空的;取消勾的照片移出这次旅行 */
  const [editingTrip, setEditingTrip] = useState<Trip | null>(null)
  const editTrip = (t: Trip, name: string, exclude: string[], cover?: Item) => {
    if (name && special?.key === `trip:${t.id}`) setSpecial((sp) => sp && { ...sp, album: { ...sp.album, name } })
    const c = cover && { id: cover.id, thumb: cover.thumb }
    void updateTrip(t.id, (x) => ({ ...x, ...(name ? { title: name } : {}), ...(c ? { cover: c } : {}), count: Math.max(0, x.count - exclude.length) }), { ...(name ? { title: name } : {}), ...(exclude.length ? { exclude } : {}), ...(c ? { cover: c.id } : {}) })
  }
  /** 旅行菜单:长按旅行封面(已确认的才有 Edit Name and Photos);旅行页的三个点是信息行(铅笔 = 同一个面板)加 Delete Trip */
  const tripMenu = (t: Trip) => [
    ...(t.status === 'trip' ? [{ label: 'Edit Name and Photos', icon: <EditSquareIcon />, run: () => setEditingTrip(t) }] : []),
    { label: 'Delete Trip', icon: <TrashIcon />, danger: true, divider: true, run: () => setDeletingTrip(t) },
    pinRow(`trip:${t.id}`),
  ]
  /** 移出这次旅行的照片(查看器右下角、长按菜单、选择模式) */
  const removeFromTrip = async (tripId: string, ids: string[]) => {
    await updateTrip(tripId, (t) => ({ ...t, count: Math.max(0, t.count - ids.length) }), { exclude: ids })
  }
  // Memories(第 10 节):在架的回忆一条一张(标题 + 下面一行小字),点进去是选好的照片(按时间从旧到新)
  const [showMemories, setShowMemories] = useState(false)
  const memoryList = highlights?.memories ?? []
  const memoryFaces = memoryList.map(memoryFace)
  const memoryOf = (key: string) => {
    const p = pinnedItem(key)
    return memoryList.find((m) => `memory:${m.id}` === key) ?? (p && 'memory' in p ? p.memory : undefined)
  }
  const openMemory = (face: AlbumSummary, from: OpenFrom | null, tile = face.id) => {
    const m = memoryOf(face.id)
    if (!m) return
    setAlbumFrom(from)
    // album.id 固定为 memory:各条回忆共用一份筛选设置(排序也是,选过就一直用);没选过时按时间从旧到新(有故事感,10.3),也能换成从新到旧
    setSpecial({ key: `memory:${m.id}`, album: { ...memoryFace(m), id: 'memory' }, lock: { query: { memory: m.id }, defaultSort: 'old', noScreenshots: true }, tile })
  }
  /** 改一条回忆:先在本地改(删掉的马上消失、收藏马上出爱心),再发请求,最后按后端的重新取。Show Fewer 不删这条,只让以后同一个人 / 主题 / 类型少出 */
  const updateMemory = (m: Memory, body: Parameters<typeof api.memoryUpdate>[1]) => {
    if (body.favorite !== undefined) patchHighlights((h) => ({ ...h, memories: (h.memories ?? []).map((x) => (x.id === m.id ? { ...x, favorite: body.favorite } : x)) }))
    if (body.hide) {
      patchHighlights((h) => ({ ...h, memories: (h.memories ?? []).filter((x) => x.id !== m.id) }))
      if (special?.key === `memory:${m.id}`) setSpecial(null)
    }
    return api
      .memoryUpdate(m.id, body)
      .catch((e) => setToast(errText(e)))
      .finally(() => {
        void reloadHighlights()
        if (pinnedItem(`memory:${m.id}`)) void pins.reload() // 固定的回忆:Pinned 里的封面、爱心跟着变
      })
  }
  const [deletingMemory, setDeletingMemory] = useState<Memory | null>(null)
  /** 回忆菜单:长按回忆封面、回忆页的三个点。收藏的回忆一直留在 Memories 里(叫法和照片、人物一样 Favorite / Unfavorite)。
   *  longPress:长按封面时第一行加 Change Cover(回忆页的三个点里 AlbumDetail 自己有这一行) */
  const [coveringMemory, setCoveringMemory] = useState<Memory | null>(null)
  const memoryMenu = (m: Memory, longPress = false) => [
    ...(longPress ? [{ label: 'Change Cover', icon: <PhotoIcon />, run: () => setCoveringMemory(m) }] : []),
    { label: m.favorite ? 'Unfavorite' : 'Favorite', icon: <HeartIcon filled={m.favorite} />, run: () => void updateMemory(m, { favorite: !m.favorite }) },
    { label: 'Show Fewer Like This', icon: <ThumbsDownIcon />, run: () => void updateMemory(m, { fewer: true }).then(() => setToast('You’ll see fewer memories like this.')) },
    { label: 'Delete Memory', icon: <TrashIcon />, danger: true, divider: true, run: () => setDeletingMemory(m) },
    ...(longPress ? [pinRow(`memory:${m.id}`)] : []), // Pin / Unpin 只在长按封面的菜单里有,回忆页的三个点里没有
  ]
  // People(第 6 节,6.9):封面是浏览器从预览图里按人脸框裁的一块;点进去是有他的脸的照片
  // 和相册列表、Featured / Recent Days 一样:先显示本地缓存(封面地址也在里面,图在浏览器缓存里),再在后台静默更新
  const [peopleData, setPeopleRaw] = useState<{ people: Person[] } | null>(() => readJSON<{ people: Person[] }>('people.cache'))
  const setPeopleData = useCallback((v: { people: Person[] } | null | ((d: { people: Person[] } | null) => { people: Person[] } | null)) => {
    setPeopleRaw((d) => {
      const next = typeof v === 'function' ? v(d) : v
      if (next) writeJSON('people.cache', next)
      return next
    })
  }, [])
  const reloadPeople = useCallback(() => api.people().then(setPeopleData).catch(() => {}), [setPeopleData])
  useEffect(() => {
    if (active) void reloadPeople()
  }, [active, reloadPeople])
  const [showPeople, setShowPeople] = useState(false)
  const [addingPeople, setAddingPeople] = useState(false) // People 页右上角 +
  // 查看器里改了人物(起名、归人……):重新取一次,People 里马上看到
  useEffect(() => {
    const on = () => void reloadPeople()
    window.addEventListener(PEOPLE_CHANGED, on)
    return () => window.removeEventListener(PEOPLE_CHANGED, on)
  }, [reloadPeople])
  const [peopleSelecting, setPeopleSelecting] = useState(false)
  // People 页的选择模式:底栏换成 ♡ / 选了几个 / •••,盖住 Library / Collections(平时露出来)
  useEffect(() => {
    onHideTabs?.(showPeople && peopleSelecting)
  }, [showPeople, peopleSelecting, onHideTabs])
  const peopleList = peopleData?.people ?? []
  const peopleFaces = peopleList.map(personFace)
  const personOf = (key: string) => {
    const p = pinnedItem(key)
    return peopleList.find((x) => `person:${x.id}` === key) ?? (p && 'person' in p ? p.person : undefined)
  }
  const openPerson = (face: AlbumSummary, from: OpenFrom | null, tile = face.id) => {
    const p = personOf(face.id)
    if (!p) return
    setAlbumFrom(from)
    // album.id 固定为 person:各个人共用一份排序和筛选设置
    setSpecial({ key: `person:${p.id}`, album: { ...personFace(p), id: 'person' }, lock: { query: { person: p.id } }, tile })
  }
  /** 查看器里点"所在相册"(相册 id)或人物头像的 All Photos(person:人物 id):相册照旧打开;人物打开他的页面,人物列表里还没有就先取一次 */
  const openById = (id: string, from: OpenFrom | null = null, tile?: string, cover?: AlbumSummary['cover']) => {
    // 搜索页 Collections 结果:旅行、回忆、Media Types / Utilities 的一项(pill:名字),和在 Collections 里点开一样
    if (id.startsWith('trip:')) return openTrip({ id } as AlbumSummary, from)
    if (id.startsWith('memory:')) return openMemory({ id } as AlbumSummary, from)
    if (id.startsWith('pill:')) return openPill(id.slice(5), from, tile, cover ?? null)
    if (!id.startsWith('person:')) {
      setAlbumFrom(from)
      setOpenTile(id)
      return setAlbumId(id)
    }
    const go = (list: Person[]) => {
      const p = list.find((x) => `person:${x.id}` === id)
      if (!p) return
      setAlbumId(null)
      setPinOpen(null)
      setAlbumFrom(from)
      setSpecial({ key: id, album: { ...personFace(p), id: 'person' }, lock: { query: { person: p.id } }, tile: id })
    }
    if (personOf(id)) go(peopleList)
    else
      void api
        .people()
        .then((d) => {
          setPeopleData(d)
          go(d.people)
        })
        .catch(() => {})
  }
  const [namingPerson, setNamingPerson] = useState<Person | null>(null)
  /** 改一个人:先在本地改(名字、可见性马上变),再发请求,最后按后端的重新取 */
  const updatePerson = (p: Person, patch: Parameters<typeof api.personUpdate>[1]) => {
    setPeopleData((d) => d && { ...d, people: d.people.map((x) => (x.id === p.id ? { ...x, ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.visibility ? { visibility: patch.visibility } : {}), ...(patch.isMe ? { isMe: true } : {}) } : patch.isMe ? { ...x, isMe: false } : x)) })
    if (patch.name !== undefined && special?.key === `person:${p.id}`) setSpecial((sp) => sp && { ...sp, album: { ...sp.album, name: patch.name ?? (p.isMe ? 'Me' : 'Unnamed') } })
    return api
      .personUpdate(p.id, patch)
      .catch((e) => setToast(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        void reloadPeople()
        if (pinnedItem(`person:${p.id}`)) void pins.reload() // 固定的人:Pinned 里的名字、封面跟着变(隐藏了就不再显示)
      })
  }
  /** 人物菜单(6.9):人物页的 •••(信息行在上面,点它打开信息面板)和长按人物封面(named = 第一行 Rename,更精简:不放 This Is Me)共用。
   *  收藏 = 多显示(12.2 以后没有单独的 Don't Feature),叫法和照片一样 Favorite / Unfavorite */
  const personMenu = (p: Person, named = false) => [
    ...(named ? [{ label: 'Edit Name and Photos', icon: <EditSquareIcon />, run: () => setNamingPerson(p) }] : []),
    { label: p.visibility === 'favorite' ? 'Unfavorite' : 'Favorite', icon: <HeartIcon filled={p.visibility === 'favorite'} />, run: () => void updatePerson(p, { visibility: p.visibility === 'favorite' ? 'normal' : 'favorite' }) },
    ...(p.isMe || named ? [] : [{ label: 'This Is Me', icon: <SelfieIcon size={22} />, run: () => void updatePerson(p, { isMe: true }) }]),
    { label: 'Hide This Person', icon: <EyeSlashIcon />, danger: true, divider: true, run: () => setHidingPerson(p) },
    ...(named ? [pinRow(`person:${p.id}`)] : []), // Pin / Unpin 只在长按封面的菜单里有,人物页的三个点里没有
  ]
  const [hidingPerson, setHidingPerson] = useState<Person | null>(null)
  const hidePerson = () => {
    const p = hidingPerson
    setHidingPerson(null)
    if (!p) return
    if (special?.key === `person:${p.id}`) setSpecial(null)
    void updatePerson(p, { visibility: 'hidden' })
  }
  /** People 页 Edit:收藏 / 取消收藏 / 隐藏 / 合并选中的几个人(收藏、隐藏先在本地改) */
  const peopleBulk = async (ids: number[], what: Person['visibility'] | 'merge') => {
    if (what !== 'merge') setPeopleData((d) => d && { ...d, people: d.people.flatMap((x) => (!ids.includes(x.id) ? [x] : what === 'hidden' ? [] : [{ ...x, visibility: what }])) })
    try {
      if (what === 'merge') await api.peopleMerge(ids)
      else await Promise.all(ids.map((id) => api.personUpdate(id, { visibility: what })))
    } catch (e) {
      setToast(e instanceof Error ? e.message : String(e))
    }
    void reloadPeople()
  }

  // 删除旅行(三个点、长按封面):以后不再出现
  const [deletingTrip, setDeletingTrip] = useState<Trip | null>(null)
  const deleteTrip = () => {
    const t = deletingTrip
    setDeletingTrip(null)
    if (!t) return
    if (special?.key === `trip:${t.id}`) setSpecial(null)
    void updateTrip(t.id, () => null, { status: 'hidden' })
  }
  // Featured Photos 那一排:点照片直接进查看器(在这一排里左右翻),长按和精选网格里一样的照片菜单
  const [featView, setFeatView] = useState<{ items: Item[]; id: string; from: TileRect | null } | null>(null)
  const featTile = (id: string) => document.querySelector<HTMLElement>(`[data-album-tile="featured:${CSS.escape(id)}"]`)
  const featHidden = useRef<string | null>(null)
  // 查看器从这一排的照片飞出来、飞回去:借"瀑布流句柄"的 getRect / hide(滑出屏幕的那几张返回 null,查看器淡出)
  const featGrid = useMemo(
    () => ({
      current: {
        getRect: (id: string) => {
          const el = featTile(id)
          const r = el?.getBoundingClientRect()
          if (!el || !r || r.right <= 0 || r.left >= window.innerWidth || r.bottom <= 0 || r.top >= window.innerHeight) return null
          return { x: r.left, y: r.top, w: r.width, h: r.height, r: Number(el.dataset.radius) || 20 }
        },
        hide: (id: string | null) => {
          const old = featHidden.current && featTile(featHidden.current)
          if (old) old.style.visibility = ''
          featHidden.current = id
          const el = id && featTile(id)
          if (el) el.style.visibility = 'hidden'
        },
        reveal: () => {},
        zoom: () => {},
        snapshot: () => null,
      } as PhotoGridHandle,
    }),
    [],
  )
  const featMenu = usePhotoMenu({
    variant: 'album',
    onOpen: (item, from) => setFeatView({ items: highlights?.featured ?? [item], id: item.id, from }),
    // 本地改(请求还没回来,这时 reload 会拿到旧的):归档的不再出现在精选里
    onChanged: (item, changes) =>
      patchHighlights((h) => ({ ...h, featured: h.featured.flatMap((i) => (i.id !== item.id ? [i] : changes.archived ? [] : [{ ...i, ...changes }])) })),
    remove: { label: 'Remove from Featured', run: (item) => removeFeatured([item.id]) },
    onShowInLibrary: onShowInLibrary && ((item) => onShowInLibrary(item)),
    onAlbumsChanged: () => mutated(),
  })
  /** 点封面:Albums 一排 / 所有相册集页里的是相册;Pinned 里的按 Pin 的种类打开(见 pinFace) */
  const openFace = (face: AlbumSummary, from: OpenFrom | null) => {
    const p = pinOf(pins.pins, face.id)
    if (!p) return openAlbumAt(face, from)
    if ('album' in p) return openAlbumAt(albums.albums.find((a) => a.id === p.album.id) ?? p.album, from, p.id)
    // 一个人 / 一次旅行 / 一条回忆:和从 People、Trips、Memories 里点开一样,从 Pinned 里的这张封面放大出来
    if ('person' in p) return openPerson(personFace(p.person), from, face.id)
    if ('trip' in p) return openTrip(tripFace(p.trip), from, face.id)
    if ('memory' in p) return openMemory(memoryFace(p.memory), from, face.id)
    if ('day' in p) return openDay(dayFace(p.day, today), from, face.id)
    const z = from && { from, tile: p.id, face }
    if (p.id === 'albums') return openList('albums', z)
    if (p.id === 'mediaTypes') return openList('media', z)
    if (p.id === 'utilities') return openList('utilities', z)
    if (p.id === 'featured') return openFeatured(from, p.id, p.cover)
    if (p.id === 'people' || p.id === 'trips' || p.id === 'memories' || p.id === 'recentDays') return openPage(p.id, z)
    if (p.id === 'map') {
      setMapZoom({ from, tile: p.id, coverId: p.cover?.id ?? null })
      return setMapOpen(true)
    }
    if (!isSmart(p.id)) return
    setAlbumFrom(from)
    setOpenTile(p.id)
    setPinOpen(p.id)
  }
  /** 点 Media Types / Utilities 的长条(或列表页里的一行):地图打开地图页,其余是智能集合;都从这一条放大出来,返回时缩回去 */
  // 规则:点的东西有封面图(Pinned 里的封面、相册、精选、某一天)就从封面放大弹出来;没有封面图的(长条、列表里的一行)从右边滑进来、往右滑出去
  // 搜索页里的 Media Types / Utilities 是带封面图的(from、tile、cover 都传):和封面一样放大弹出来
  const openPill = (label: string, from: OpenFrom | null = null, tile = pillTile(label), cover: AlbumSummary['cover'] = null) => {
    const id = PILL_PIN[label]
    if (id === 'map') {
      setMapZoom({ from, tile, coverId: cover?.id ?? null })
      return setMapOpen(true)
    }
    if (!id || !isSmart(id)) return
    setAlbumFrom(from)
    setOpenTile(tile)
    setPillCover(cover)
    setPinOpen(id)
  }
  const [pillCover, setPillCover] = useState<AlbumSummary['cover']>(null)
  /** 返回时相册页缩回去的位置:当前露出来的那一页(所有相册集页 / 首页)上这个相册的封面,在屏幕里才用 */
  const returnRect = (id: string, closing?: 'albums' | 'pills' | 'list'): OpenFrom | null => {
    // 从搜索页打开的:底下露出来的是搜索页,只在搜索结果里找(Collections 首页在搜索页下面,看不见)
    if (fromSearch) return tileRect(document.querySelector('[data-search-results]'), id)
    // 只在最上面露出来的那一页里找:所有相册集页开着就在它里面找,Pinned 页开着就在它里面找,否则在首页找
    // closing:正在关的就是这一页(从 Pinned 的封面放大出来的所有相册集页 / 列表页 / People、Trips 这些列表页),在它下面那一页里找
    const layer = (showAlbums && closing !== 'albums' && document.querySelector('[data-layer="albums"]')) || (closing !== 'list' && ((showDays && document.querySelector('[data-layer="days"]')) || (showMemories && document.querySelector('[data-layer="memories"]')) || (showTrips && document.querySelector('[data-layer="trips"]')) || (showPeople && document.querySelector('[data-layer="people"]')))) || (showPinned && document.querySelector('[data-layer="pinned"]')) || (pillList && closing !== 'pills' && document.querySelector('[data-layer="pills"]')) || document
    return tileRect(layer, id)
  }
  const [ctx, setCtx] = useState<CtxTarget | null>(null)
  const [sheet, setSheet] = useState<EditMode | null>(null)
  const [adding, setAdding] = useState<AlbumSummary | null>(null)
  const [deleting, setDeleting] = useState<AlbumSummary | null>(null)
  const [version, setVersion] = useState(0) // 相册里的照片变了就加一,相册页据此重新取
  const [toast, setToast] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!openAlbum) return
    const req = typeof openAlbum === 'string' ? { id: openAlbum } : openAlbum
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 消费父组件命令式 openAlbum 并回调 onOpenAlbumHandled
    setAlbumFrom(null)
    setOpenTile(null)
    setPinOpen(null)
    setFromSearch(!!req.search)
    searchSeen.current = false
    openById(req.id, req.from ?? null, req.tile, req.cover)
    onOpenAlbumHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAlbum])
  // 从搜索页打开的那一页(以及在里面接着点开的)都关掉了:告诉 App 搜索页又露出来了
  const anyOpen = !!(albumId || pinOpen || special || mapOpen)
  useEffect(() => {
    if (!fromSearch) return
    if (anyOpen) searchSeen.current = true
    else if (searchSeen.current) {
      setFromSearch(false)
      onSearchDone?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromSearch, anyOpen])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 2400)
    return () => window.clearTimeout(t)
  }, [toast])

  const current = albumId ? albums.albums.find((a) => a.id === albumId) : undefined
  // 首页一直留着(不隐藏):所有相册集页、相册页右滑返回时要露出下面这一页。只是被盖住时它的滚动条不显示
  const stacked = showAlbums || showPinned || !!pillList || showDays || showTrips || showPeople || showMemories
  // 打开的智能集合(Pinned 里刚被拿掉也照样能看完)
  const smartPin: Pin | null = pinOpen && isSmart(pinOpen) ? (pins.pins.find((p) => p.id === pinOpen) ?? { id: pinOpen, cover: null }) : null

  const mapArchived = useRef(false)
  const mutated = () => {
    setVersion((v) => v + 1)
    void albums.reload()
    void pins.reload() // 固定的相册的名字、封面可能变了
  }
  const savePins = (next: Pin[]) => void pins.save(next).catch((e) => setToast(errText(e)))
  /** 固定 / 取消固定:id 是 Pin 的 ID;固定相册时 album 是那个相册。一个人 / 一次旅行 / 一条回忆先用手上的这份画出来,保存后按后端的 */
  const togglePin = (id: string, album: AlbumSummary | null) => {
    if (pins.pins.some((p) => p.id === id)) return savePins(pins.pins.filter((p) => p.id !== id))
    const person = id.startsWith('person:') ? personOf(id) : undefined
    const trip = id.startsWith('trip:') ? tripOf({ id }) : undefined
    const memory = id.startsWith('memory:') ? memoryOf(id) : undefined
    const day = id.startsWith('day:') ? dayOf(id) : undefined
    savePins(insertPin(pins.pins, album ? { id, album } : person ? { id, person } : trip ? { id, trip } : memory ? { id, memory } : day ? { id, day } : { id, cover: null }))
  }
  /** 长按封面的菜单里的 Pin / Unpin 一行(页面里的三个点不放;和长按相册的一样:放在最后,上面一条分隔线,已固定的是红色的 Unpin)。id 是 Pin 的 ID */
  const pinRow = (id: string, album: AlbumSummary | null = null) => {
    const on = pins.pins.some((p) => p.id === id)
    return { label: on ? 'Unpin' : 'Pin', icon: on ? <UnpinIcon /> : <PinIcon />, danger: on, divider: true, run: () => togglePin(id, album) }
  }
  // 长按的封面是 Pinned 里的哪一项;对应的真正的相册(智能集合没有)
  const ctxPin = ctx ? pinOf(pins.pins, ctx.album.id) : undefined
  // 长按的是 Recent Days 的某一天:只浮起封面预览,没有菜单
  // 某一天 / 某次旅行的封面:长按只浮起预览,没有菜单
  const ctxDay = !!ctx?.album.id.startsWith('day:') || !!ctx?.album.id.startsWith('trip:') || !!ctx?.album.id.startsWith('memory:')
  const ctxTrip = ctx?.album.id.startsWith('trip:') ? tripOf(ctx.album) : undefined
  const ctxMemory = ctx?.album.id.startsWith('memory:') ? memoryOf(ctx.album.id) : undefined // 回忆的封面:长按是回忆菜单
  const ctxPerson = ctx ? personOf(ctx.album.id) : undefined // 人物的封面:长按是人物菜单,不是相册菜单 // 旅行的封面:长按有 Delete Trip
  const ctxAlbum = ctx && !ctx.pill && !ctxDay ? (ctxPin ? ('album' in ctxPin ? ctxPin.album : null) : ctx.album) : null
  // 长按的是 Media Types / Utilities 的长条:菜单只有 Pin / Unpin(固定的是它对应的集合)
  const ctxPillPin = ctx?.pill ? PILL_PIN[ctx.album.name] : undefined
  // 相册的那几项(Add Photos、编辑、删除)只在相册本身的封面上有;Pinned 里的封面(包括固定的相册)长按只有 Unpin
  const menuAlbum = ctxPin ? null : ctxAlbum
  const toggle = (id: SectionId) => setCollapsed(collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id])

  const addPhotos = (album: AlbumSummary, items: Item[]) => {
    const ids = items.map((i) => i.id)
    // 先在界面上加好(打开着的相册里插进来、相册的张数和封面跟着变),改动进发件箱,断网也会在恢复后存上;只有被拒才提示
    if (album.id === 'favorites' || album.id === 'archive') {
      // Pinned 里的 Favorites / Archive 的 Add Photos = 把选的照片收藏 / 归档
      const changes = flagChanges(album.id === 'favorites' ? 'favorite' : 'archived', true)
      broadcastItems(items, changes)
      void (album.id === 'favorites' ? api.favorite(ids, true) : api.archive(ids, true)).then(() => void pins.reload()).catch((e) => {
        setToast(errText(e))
        mutated()
      })
      return
    }
    const fresh = items.filter((i) => !album.cover || i.id !== album.cover.id)
    albums.patch(album.id, { count: album.count + fresh.length, cover: album.cover ?? (items[0] ? { id: items[0].id, thumb: items[0].thumb } : null) })
    broadcastAlbumAdd(album.id, items)
    void api.albumAdd(album.id, ids).then(() => void pins.reload()).catch((e) => {
      setToast(errText(e))
      mutated()
    })
  }
  const deleteAlbum = async () => {
    const a = deleting
    if (!a) return
    setDeleting(null)
    // 先从界面上拿掉(相册、Pinned 里固定的它),再请求;失败就提示并重新取一遍
    albums.remove(a.id)
    if (albumId === a.id) setAlbumId(null)
    if (albumPinned(pins.pins, a.id)) pins.drop(PIN_ALBUM + a.id)
    try {
      await api.deleteAlbum(a.id) // 只删相册集本身,照片都还在;固定过的话后端也一起拿掉
      setVersion((v) => v + 1)
    } catch (e) {
      setToast(errText(e))
      void albums.reload()
      void pins.reload()
    }
  }

  const onLong = (album: AlbumSummary, info: Omit<CtxTarget, 'album'>) => setCtx({ album, ...info })
  // Pinned 的 Edit → Any Collection or Album 里各栏能选的:人物、旅行、回忆、某一天一个一张(Featured Photos 只在 Suggestions 里整页固定)
  const pickItems: PickItems = {
    people: peopleList.map((p) => ({ face: personFace(p), pin: { id: `person:${p.id}`, person: p } })),
    trips: tripList.filter((t) => t.status === 'trip').map((t) => ({ face: tripFace(t), pin: { id: `trip:${t.id}`, trip: t } })),
    memories: memoryList.map((m) => ({ face: memoryFace(m), pin: { id: `memory:${m.id}`, memory: m } })),
    recent: dayList.map((d) => ({ face: dayFace(d, today), pin: { id: `day:${d.day}`, day: d } })),
  }

  const tileSize = (index: number): TileSize => (index === 0 && size === 'featured' ? 'large' : size === 'medium' ? 'medium' : 'small')

  const body = (id: SectionId, index: number) => {
    const def = SECTIONS[id]
    if (def.kind === 'pills')
      return (
        <PillGrid
          pills={pillsOf(id as 'media' | 'utilities')}
          onOpen={(label) => openPill(label)}
          onLongPress={(p, from) => setCtx({ album: { id: pillTile(p.label), name: p.label, count: 0, createdAt: 0, updatedAt: 0, cover: null }, rect: from.rect, radius: from.radius, font: 0, pill: <PillFace pill={p} /> })}
        />
      )
    // Featured Photos:精选队列最新的一排照片,点照片进查看器;点标题进整个精选网格
    if (id === 'featured' && highlights?.featured.length)
      return (
        <TileRow>
          {highlights.featured.map((it) => {
            const face: AlbumSummary = { id: `featured:${it.id}`, name: '', count: 0, createdAt: 0, updatedAt: 0, cover: { id: it.id, thumb: it.thumb } }
            return (
              // data-photo-tile:长按预览浮起来时把这一格留成空位(见 useHideOrigin)
              <div key={it.id} data-photo-tile={it.id} className="shrink-0">
                <AlbumTile
                  album={face}
                  size={tileSize(index)}
                  onOpen={(from) => setFeatView({ items: highlights.featured, id: it.id, from: { x: from.rect.left, y: from.rect.top, w: from.rect.width, h: from.rect.height, r: from.radius } })}
                  onLongPress={(info) => featMenu.onLongPress(it, info.rect, info.radius)}
                />
              </div>
            )
          })}
        </TileRow>
      )
    // Memories:一条回忆一张(标题,下面一行是日期 / 年份)
    if (id === 'memories' && memoryFaces.length)
      return (
        <TileRow>
          {memoryFaces.map((face) => (
            <AlbumTile key={face.id} album={face} size={tileSize(index)} onOpen={(from) => openMemory(face, from)} onLongPress={(info) => onLong(face, info)} />
          ))}
        </TileRow>
      )
    // Recent Days:每天一张(标题 Today / Yesterday / 星期几 / 日期,下面一行是地点或标签),点进去是那一天的全部照片
    if (id === 'recent' && highlights?.days.length)
      return (
        <TileRow>
          {dayFaces.map((face) => (
            <AlbumTile key={face.id} album={face} size={tileSize(index)} onOpen={(from) => openDay(face, from)} onLongPress={(info) => onLong(face, info)} />
          ))}
        </TileRow>
      )
    // People:一个人一张(封面是人脸附近裁出来的一块,下面是名字)
    if (id === 'people' && peopleFaces.length)
      return (
        <TileRow>
          {peopleFaces.map((face) => (
            <AlbumTile key={face.id} album={face} size={tileSize(index)} onOpen={(from) => openPerson(face, from)} onLongPress={(info) => onLong(face, info)} />
          ))}
        </TileRow>
      )
    // Trips:一次旅行一张(标题是目的地,下面一行是日期范围)
    if (id === 'trips' && tripFaces.length)
      return (
        <TileRow>
          {tripFaces.map((face) => (
            <AlbumTile key={face.id} album={face} size={tileSize(index)} onOpen={(from) => openTrip(face, from)} onLongPress={(info) => onLong(face, info)} />
          ))}
        </TileRow>
      )
    if (def.kind === 'empty' && id !== 'pinned') return <EmptyCard icon={def.icon} heading={def.heading} text={def.text} />
    if (def.kind === 'empty') {
      // Pinned:没有固定任何集合时才是空状态卡片
      if (pins.pins.length === 0) return pins.loaded ? <EmptyCard icon={def.icon} heading={def.heading} text={def.text} /> : null
      return (
        <TileRow>
          {pins.pins.map((p) => {
            const face = pinFace(p)
            return <AlbumTile key={p.id} album={face} size={tileSize(index)} onOpen={(from) => openFace(face, from)} onLongPress={(info) => onLong(face, info)} />
          })}
        </TileRow>
      )
    }
    // Albums
    if (albums.error && albums.albums.length === 0)
      return (
        <div className="mx-5 flex h-[172px] flex-col items-center justify-center gap-3 sq-22 bg-black/[0.05] px-6 text-center text-[15px] text-black/45 dark:bg-white/10 dark:text-white/45">
          <span>{albums.error}</span>
          <button className="text-primary text-base font-medium" onClick={() => void albums.reload()}>
            Try Again
          </button>
        </div>
      )
    if (albums.loaded && albums.albums.length === 0)
      return <EmptyCard icon={<PhotoIcon size={40} />} heading="No Albums" text="Tap Albums, then the plus button, to create your first album." />
    return (
      <TileRow>
        {albums.albums.map((a) => (
          <AlbumTile key={a.id} album={a} size={tileSize(index)} onOpen={(from) => openAlbumAt(a, from)} onLongPress={(info) => onLong(a, info)} />
        ))}
      </TileRow>
    )
  }

  return (
    <div className={`absolute inset-0 ${active ? '' : 'pointer-events-none invisible'}`}>
      {/* 首页:盖着别的页面时 invisible(保留滚动位置) */}
      {/* 所有相册集页盖在上面时 isolate:首页自己的顶栏(fixed)只在首页这一层里叠,不会盖到所有相册集页上。
          平时不 isolate:Collections 标题和标签栏一样和相册页在同一层里叠,打开 / 关闭相册时相册页才能从标题下面穿过去(见 chrome.ts) */}
      <div className={`absolute inset-0 bg-white dark:bg-black ${stacked ? 'isolate' : ''}`}>
        <ScrollBar scroller={scroller} active={active && !stacked} />
        <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain select-none" style={{ WebkitTouchCallout: 'none', paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)', containerType: 'inline-size' } as React.CSSProperties}>
          {reordering ? (
            <ReorderList order={order} onChange={setOrder} label={(id) => SECTIONS[id].title} />
          ) : (
            // 栏和栏之间、第一栏和大标题之间比原来紧一些(照苹果相册的截图量的);第一栏标题和 Search 页的 Recents 一样高
            <div className="-mt-2.5">
            {order.map((id, index) => {
              const def = SECTIONS[id]
              const isCollapsed = collapsed.includes(id)
              const link = id === 'albums' || id === 'pinned' || id === 'media' || id === 'utilities' || (id === 'featured' && !!highlights?.featured.length) || (id === 'recent' && !!highlights?.days.length) || (id === 'trips' && tripList.length > 0) || (id === 'people' && peopleFaces.length > 0) || (id === 'memories' && memoryFaces.length > 0) // 收起后标题照样可以点,进所有相册集页 / Pinned 页 / 列表页 / 精选网格
              return (
                <section key={id}>
                  <div className="flex h-[44px] items-center justify-between px-5">
                    <div className={`flex min-w-0 items-center gap-1.5 text-[22px] font-bold text-black dark:text-white ${link ? 'cursor-pointer' : ''}`} onClick={link ? () => (id === 'pinned' ? setShowPinned(true) : id === 'media' || id === 'utilities' ? openList(id, null) : id === 'featured' ? openFeatured(null) : id === 'recent' ? openPage('recentDays', null) : id === 'trips' || id === 'people' || id === 'memories' ? openPage(id, null) : openList('albums', null)) : undefined}>
                      <span className="truncate">{def.title}</span>
                      {link && <Chevron dir="right" size={14} className="shrink-0 text-black/35 dark:text-white/40" />}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                    {id === 'pinned' && !isCollapsed && (
                      <PillButton onClick={() => setEditingPins(true)}>Edit</PillButton>
                    )}
                    <button type="button" aria-label={isCollapsed ? `Expand ${def.title}` : `Collapse ${def.title}`} aria-expanded={!isCollapsed} onClick={() => toggle(id)} className="text-primary grid h-7 w-7 place-items-center rounded-full bg-black/[0.06] active:bg-black/10 dark:bg-white/10">
                      <Chevron dir={isCollapsed ? 'right' : 'down'} size={13} />
                    </button>
                    </div>
                  </div>
                  <Collapse open={!isCollapsed}>{body(id, index)}</Collapse>
                  {/* 收起时,每栏之间的细线 */}
                  <div className={`mx-5 h-px bg-black/10 transition-opacity duration-300 dark:bg-white/15 ${isCollapsed ? 'opacity-100' : 'opacity-0'}`} />
                </section>
              )
            })}
            </div>
          )}
        </div>

        <Header
          title="Collections"
          right={
            reordering ? (
              <DoneButton onClick={() => setReordering(false)} className="shadow-md" />
            ) : (
              <div className="flex items-center gap-2">
                <AnalysisButton
                  open={analysisOpen}
                  onPanel={() => {
                    if (!analysisOpen) void refreshAnalysis() // 打开面板时顺手刷新进度
                    setAnalysisOpen((o) => !o)
                    setMenuOpen(false)
                  }}
                />
                <Glass
                  component="button"
                  highlight={false}
                  className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`}
                  aria-label="More"
                  onClick={() => {
                    setMenuOpen((o) => !o)
                    setAnalysisOpen(false)
                  }}
                >
                  <Ellipsis size={22} />
                </Glass>
              </div>
            )
          }
        />

        <AnalysisPanel open={analysisOpen && !reordering} onClose={() => setAnalysisOpen(false)} />

        <CollectionsMenu
          open={menuOpen && !reordering}
          onClose={() => setMenuOpen(false)}
          size={size}
          onSize={setSize}
          onShowAll={() => setCollapsed([])}
          onCollapseAll={() => setCollapsed([...DEFAULT_ORDER])}
          onReorder={() => {
            scroller.current?.scrollTo({ top: 0 })
            setReordering(true)
          }}
        />
      </div>

      {/* Pinned 页(在所有相册集页下面:从这里点 Albums 进去,所有相册集页盖在它上面) */}
      {showPinned && (
        <PinnedPage
          pins={pins.pins}
          onBack={() => setShowPinned(false)}
          onOpen={openFace}
          onLongPress={onLong}
          onEdit={() => setEditingPins(true)}
          covered={showAlbums || showPeople || showTrips || showMemories || showDays}
          blocked={() => showAlbums || showPeople || showTrips || showMemories || showDays || !!pillList || mapOpen || !!special || !!albumId || !!pinOpen || !!ctx || editingPins || !!sheet || !!adding || !!deleting}
        />
      )}

      {/* Media Types / Utilities 列表页 */}
      {pillList && (
        <PillListPage
          key={pillList}
          zoom={pageZoom ? { ...pageZoom, returnTo: () => returnRect(pageZoom.tile, 'pills') } : undefined}
          title={SECTIONS[pillList].title}
          pills={pillsOf(pillList)}
          onBack={() => setPillList(null)}
          onOpen={(label) => openPill(label)}
          onReorder={(labels) => setPillOrder({ ...pillOrder, [pillList]: labels })}
          onReset={() => setPillOrder({ ...pillOrder, [pillList]: undefined })}
          covered={!!pinOpen || mapOpen}
          blocked={() => !!pinOpen || mapOpen || !!ctx || !!adding}
        />
      )}

      {/* 所有相册集 */}
      {showAlbums && (
        <AlbumsPage
          zoom={pageZoom ? { ...pageZoom, returnTo: () => returnRect(pageZoom.tile, 'albums') } : undefined}
          albums={albums.albums}
          loaded={albums.loaded}
          error={albums.error}
          view={albumsView}
          sort={albumSort}
          onView={setAlbumsView}
          onSort={setAlbumSort}
          onBack={() => setShowAlbums(false)}
          onOpenAlbum={openAlbumAt}
          onLongPress={onLong}
          onCreate={() => setSheet({ type: 'create' })}
          onRetry={() => void albums.reload()}
          blocked={() => !!albumId || !!pinOpen || !!ctx || !!sheet || !!adding || !!deleting || editingPins}
        />
      )}

      {/* Recent Days 标题进来的 Days 页 */}
      {showTrips && <TripsPage zoom={listZoom ? { ...listZoom, returnTo: () => returnRect(listZoom.tile, 'list') } : undefined} trips={tripFaces} suspected={suspectFaces} onBack={() => setShowTrips(false)} onOpen={openTrip} onLongPress={onLong} onDecide={decideTrip} tripQuery={(f) => { const t = tripOf(f); return t ? tripQuery(t) : null }} blocked={() => !!special || !!ctx} />}
      {showPeople && <PeoplePage zoom={listZoom ? { ...listZoom, returnTo: () => returnRect(listZoom.tile, 'list') } : undefined} people={peopleFaces} persons={peopleList} onBulk={peopleBulk} onSelecting={setPeopleSelecting} onBack={() => {
        setPeopleSelecting(false)
        setShowPeople(false)
      }} onOpen={openPerson} onLongPress={onLong} onAdd={() => setAddingPeople(true)} blocked={() => !!special || !!ctx || addingPeople} />}
      {addingPeople && <AddPeopleSheet onClose={() => setAddingPeople(false)} onChanged={() => void reloadPeople()} />}
      {showMemories && <DaysPage zoom={listZoom ? { ...listZoom, returnTo: () => returnRect(listZoom.tile, 'list') } : undefined} title="Memories" layer="memories" days={memoryFaces} onBack={() => setShowMemories(false)} onOpen={openMemory} onLongPress={onLong} blocked={() => !!special || !!ctx || !!deletingMemory} />}
      {showDays && <DaysPage zoom={listZoom ? { ...listZoom, returnTo: () => returnRect(listZoom.tile, 'list') } : undefined} days={dayFaces} onBack={() => setShowDays(false)} onOpen={openDay} onLongPress={onLong} blocked={() => !!special || !!ctx} />}

      {/* 相册里面(盖住底部标签栏) */}
      {current && (
        <AlbumDetail
          key={current.id}
          visible={active}
          above={fromSearch}
          album={current}
          version={version}
          from={albumFrom}
          tile={openTile ?? current.id}
          returnTo={() => returnRect(openTile ?? current.id)}
          onBack={() => setAlbumId(null)}
          onEdit={(a) => setSheet({ type: 'edit', album: a })}
          onAddPhotos={setAdding}
          onDelete={setDeleting}
          onCountChanged={() => {
            void albums.reload()
            void pins.reload()
          }}
          onOpenAlbum={(id) => {
            setAlbumFrom(null)
            setOpenTile(null)
            openById(id)
          }}
          onShowInLibrary={onShowInLibrary}
        />
      )}

      {/* Pinned 里的智能集合(Favorites、Videos……):和相册一样的页面,照片来自整个照片库 */}
      {smartPin && isSmart(smartPin.id) && (
        <AlbumDetail
          key={smartPin.id}
          visible={active}
          above={fromSearch}
          // 从长条点进来的:进出场时盖着的是长条的灰底,不是 Pinned 里的封面图
          album={openTile?.startsWith('pill:') ? { ...pinFace(smartPin), cover: null } : openTile?.startsWith('search:pill:') ? { ...pinFace(smartPin), cover: pillCover } : pinFace(smartPin)}
          smart={SMART[smartPin.id].lock}
          tile={openTile ?? smartPin.id}
          version={version}
          onSetCover={smartPin.id === 'recentlyViewed' ? undefined : (item) => pins.setCover(smartPin.id, item)}
          onAddPhotos={smartPin.id === 'favorites' || smartPin.id === 'archive' ? setAdding : undefined}
          from={albumFrom}
          returnTo={() => returnRect(openTile ?? smartPin.id)}
          onBack={() => setPinOpen(null)}
          onCountChanged={() => {
            void albums.reload()
            void pins.reload()
          }}
          onOpenAlbum={(id) => {
            setPinOpen(null)
            setAlbumFrom(null)
            setOpenTile(null)
            openById(id)
          }}
          onShowInLibrary={onShowInLibrary}
        />
      )}

      {/* 精选网格 / Recent Days 的某一天 */}
      {special && (
        <AlbumDetail
          key={special.key}
          visible={active}
          above={fromSearch}
          album={special.album}
          smart={special.lock}
          showArchive={false}
          remover={
            special.key === 'featured'
              ? { label: 'Remove from Featured', run: removeFeatured }
              : special.key.startsWith('trip:')
                ? { label: 'Remove from Trip', run: (ids) => removeFromTrip(special.key.slice(5), ids) }
                : special.key.startsWith('memory:')
                  ? { label: 'Remove from Memory', run: (ids) => api.memoryUpdate(special.key.slice(7), { exclude: ids }).finally(() => void reloadHighlights()) }
                  : special.key.startsWith('person:')
                  ? { label: `This Is Not ${personOf(special.key)?.name ?? (personOf(special.key)?.isMe ? 'Me' : 'This Person')}`, run: (ids) => api.personRemove(Number(special.key.slice(7)), { assets: ids }).finally(() => void reloadPeople()) }
                  : undefined
          }
          menuRows={
            special.key.startsWith('person:') && personOf(special.key)
              ? personMenu(personOf(special.key)!)
              : special.key.startsWith('memory:') && memoryOf(special.key)
                ? memoryMenu(memoryOf(special.key)!)
                : undefined
          }
          onEdit={
            special.key.startsWith('person:') && personOf(special.key)
              ? () => setNamingPerson(personOf(special.key)!)
              : special.key.startsWith('trip:') && tripOf({ id: special.key })
                ? () => setEditingTrip(tripOf({ id: special.key }) ?? null)
                : undefined
          }
          onSetCover={
            special.key.startsWith('person:')
              ? (item) => api.personUpdate(Number(special.key.slice(7)), { coverAsset: item.id }).finally(() => void reloadPeople())
              : special.key.startsWith('memory:')
                ? (item) => {
                    const id = special.key.slice(7)
                    patchHighlights((h) => ({ ...h, memories: (h.memories ?? []).map((x) => (x.id === id ? { ...x, cover: { id: item.id, thumb: item.thumb } } : x)) })) // 先换上
                    return api.memoryUpdate(id, { cover: item.id }).catch((e) => setToast(errText(e))).finally(() => void reloadHighlights())
                  }
                : undefined
          }
          deleteLabel="Delete Trip"
          onDelete={special.key.startsWith('trip:') ? () => setDeletingTrip(tripOf({ id: special.key }) ?? null) : undefined}
          tile={special.tile}
          version={version}
          from={albumFrom}
          returnTo={() => returnRect(special.tile)}
          onBack={() => setSpecial(null)}
          onCountChanged={() => void pins.reload()}
          onOpenAlbum={(id) => {
            setSpecial(null)
            setAlbumFrom(null)
            setOpenTile(null)
            openById(id)
          }}
          onShowInLibrary={onShowInLibrary}
        />
      )}

      {/* 改旅行:和确认旅行同一个面板(封面、Select Photos、名字) */}
      {editingTrip && (
        <TripConfirmSheet
          face={tripFace(editingTrip)}
          query={tripQuery(editingTrip)}
          initialName={editingTrip.title ?? ''}
          onClose={() => setEditingTrip(null)}
          onSave={(name, exclude, cover) => editTrip(editingTrip, name, exclude, cover)}
        />
      )}
      {/* 人物信息面板:换封面(右下角)、Review Photos(封面和名字中间)、起名;人物页三个点的信息行、长按人物封面的 Rename 都打开它 */}
      {namingPerson && (
        <PersonEditSheet
          person={namingPerson}
          onClose={() => setNamingPerson(null)}
          onSave={(patch) => void updatePerson(namingPerson, patch).then(() => patch.coverAsset && setVersion((v) => v + 1))}
          onReviewed={(yes) =>
            api
              .personReview(namingPerson.id, yes, [])
              .then(() => setVersion((v) => v + 1))
              .catch((e) => setToast(e instanceof Error ? e.message : String(e)))
              .finally(() => void reloadPeople())
          }
        />
      )}
      <ConfirmSheet
        open={!!hidingPerson}
        title={`Hide ${hidingPerson?.name ?? 'This Person'}?`}
        message="This person will no longer appear in People."
        confirmLabel="Hide"
        onConfirm={hidePerson}
        onCancel={() => setHidingPerson(null)}
      />
      {/* Featured Photos 那一排:长按菜单、查看器 */}
      {featMenu.menu}
      {featView && (
        <PhotoViewer
          items={featView.items}
          startId={featView.id}
          fromRect={featView.from}
          grid={featGrid}
          onPatch={(id, changes) => setFeatView((v) => v && { ...v, items: v.items.map((x) => (x.id === id ? { ...x, ...changes } : x)) })}
          keep={(i) => !i.archived}
          onRemove={(id) => dropFeatured([id])}
          extraAction={{ label: 'Remove from Featured', run: (item) => removeFeatured([item.id]) }}
          onShowInLibrary={
            onShowInLibrary &&
            ((item) =>
              onShowInLibrary(item, () => setFeatView(null)))
          }
          onOpenAlbum={(id) => {
            setFeatView(null)
            setAlbumFrom(null)
            setOpenTile(null)
            openById(id)
          }}
          onClose={() => setFeatView(null)}
        />
      )}

      {/* 长按封面:相册有完整的菜单,Pinned 里的封面(智能集合、固定的相册)只有 Unpin */}
      <AlbumContextMenu
        target={ctx}
        onClose={() => setCtx(null)}
        rows={ctxPerson ? personMenu(ctxPerson, true) : ctxTrip ? tripMenu(ctxTrip) : ctxMemory ? memoryMenu(ctxMemory, true) : ctx?.album.id.startsWith('day:') ? [pinRow(ctx.album.id)] : undefined}
        onOpen={ctx?.pill ? (a) => openPill(a.name) : ctxPerson ? openPerson : ctxDay ? (a, from) => (a.id.startsWith('trip:') ? openTrip(a, from) : a.id.startsWith('memory:') ? openMemory(a, from) : openDay(a, from)) : openFace}
        onAddPhotos={menuAlbum ? () => setAdding(menuAlbum) : undefined}
        onEdit={menuAlbum ? () => setSheet({ type: 'edit', album: menuAlbum }) : undefined}
        onDelete={menuAlbum ? () => setDeleting(menuAlbum) : ctxTrip ? () => setDeletingTrip(ctxTrip) : undefined}
        deleteLabel={ctxTrip ? 'Delete Trip' : undefined}
        pinned={ctxPillPin ? pins.pins.some((p) => p.id === ctxPillPin) : !!ctxPin || (!!ctxAlbum && albumPinned(pins.pins, ctxAlbum.id))}
        onTogglePin={ctxPillPin ? () => togglePin(ctxPillPin, null) : ctx?.pill || ctxDay ? undefined : ctx ? () => togglePin(ctxPin?.id ?? PIN_ALBUM + ctxAlbum!.id, ctxPin && !('album' in ctxPin) ? null : ctxAlbum) : undefined}
      />

      {editingPins && (
        <div className="fixed inset-0 z-[60]">
          <PinnedEditSheet pins={pins.pins} albums={albums.albums} items={pickItems} order={order} size={size} onChange={savePins} onClose={() => setEditingPins(false)} />
        </div>
      )}

      {sheet && (
        <AlbumEditSheet
          mode={sheet}
          onClose={() => setSheet(null)}
          onSaved={(a) => {
            setSheet(null)
            const old = albums.albums.find((x) => x.id === a.id)
            if (old) albums.patch(a.id, { name: a.name, ...(a.cover ? { cover: a.cover, own: true } : {}), count: old.count + (a.added ?? 0) }) // 已有的相册:先按新的显示
            mutated()
          }}
        />
      )}

      {/* 长按回忆封面的 Change Cover:只能从这条回忆的照片里选(和回忆页三个点里的一样) */}
      {coveringMemory && (
        <PhotoPicker
          single
          lock={{ query: { memory: coveringMemory.id, order: 'asc' }, noSort: true, noScreenshots: true }}
          onClose={() => setCoveringMemory(null)}
          onConfirm={(items) => {
            const m = coveringMemory
            setCoveringMemory(null)
            if (!items[0]) return
            patchHighlights((h) => ({ ...h, memories: (h.memories ?? []).map((x) => (x.id === m.id ? { ...x, cover: { id: items[0].id, thumb: items[0].thumb } } : x)) }))
            void api
              .memoryUpdate(m.id, { cover: items[0].id })
              .catch((e) => setToast(errText(e)))
              .finally(() => void reloadHighlights())
          }}
        />
      )}
      {adding && (
        <PhotoPicker
          onClose={() => setAdding(null)}
          onConfirm={(items) => {
            const a = adding
            setAdding(null)
            void addPhotos(a, items)
          }}
        />
      )}

      <ConfirmSheet
        open={!!deletingTrip}
        title={deletingTrip ? `Delete “${deletingTrip.title ?? tripRange(deletingTrip.start, deletingTrip.end)}”?` : ''}
        message="The photos will stay in your library."
        confirmLabel="Delete Trip"
        onConfirm={deleteTrip}
        onCancel={() => setDeletingTrip(null)}
      />
      <ConfirmSheet
        open={!!deletingMemory}
        title={deletingMemory ? `Delete “${deletingMemory.title}”?` : ''}
        message="The photos will stay in your library."
        confirmLabel="Delete Memory"
        onConfirm={() => {
          const m = deletingMemory
          setDeletingMemory(null)
          if (m) void updateMemory(m, { hide: true })
        }}
        onCancel={() => setDeletingMemory(null)}
      />
      <ConfirmSheet open={!!deleting} title={deleting ? `Delete “${deleting.name}”?` : ''} message="The photos in this album will stay in your library." confirmLabel="Delete Album" onConfirm={deleteAlbum} onCancel={() => setDeleting(null)} />
      <Toast text={toast} />
      {mapOpen && (
        <Suspense fallback={null}>
          <MapPage
            hidden={!active}
            zoom={{ from: mapZoom?.from ?? null, tile: mapZoom?.tile ?? 'map', coverId: mapZoom?.coverId, returnTo: () => returnRect(mapZoom?.tile ?? 'map') }}
            onClose={() => {
              setMapOpen(false)
              if (mapArchived.current) void pins.reload() // 保险:归档请求这时肯定已经写好了
              mapArchived.current = false
            }}
            onShowInLibrary={onShowInLibrary}
            onArchived={() => {
              // 地图里归档了照片:Pinned 里 Map 的封面可能要换。等归档请求写进库再取(地图盖着,换的过程看不见)
              mapArchived.current = true
              window.setTimeout(() => void pins.reload(), 1500)
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
