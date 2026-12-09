import { useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import Header from '../../common/Header'
import ScrollBar from '../../common/ScrollBar'
import { usePageShell, type PageZoom } from '../shared/usePageShell'
import { ZoomCover, ZoomVeil } from '../shared/ZoomParts'
import { Chevron, Ellipsis, PlusIcon } from '../../icons'
import { softShadow } from '../../glassStyle'
import type { AlbumSort, AlbumSummary } from '../../../api/types'
import AlbumRow from './AlbumRow'
import AlbumTile, { type LongPressInfo, type OpenFrom } from './AlbumTile'
import { LoadingCenter } from '../../common/Loading'
import AlbumsMenu, { type AlbumsView } from './AlbumsMenu'
import { menuSpot, type MenuSpot } from '../../common/menuSpot'

/** 点 Collections 里的 "Albums" 进来的页面:所有相册集。
 *  顶上:返回、居中的标题、右边一个胶囊里放「加号」(新建相册)和「三个点」(Key Photo / List View、按修改时间或名字排序)。
 *  Key Photo = 两列大封面;List View = 一行一个。底部的标签栏照常显示 */
export default function AlbumsPage({
  albums,
  loaded,
  error,
  view,
  sort,
  onView,
  onSort,
  onBack,
  onOpenAlbum,
  onLongPress,
  onCreate,
  onRetry,
  blocked = () => false,
  zoom,
}: {
  /** 从 Pinned 里的封面点进来:从封面放大出来(见 usePageShell) */
  zoom?: PageZoom
  albums: AlbumSummary[]
  loaded: boolean
  error: string | null
  view: AlbumsView
  sort: AlbumSort
  onView: (v: AlbumsView) => void
  onSort: (s: AlbumSort) => void
  onBack: () => void
  onOpenAlbum: (a: AlbumSummary, from: OpenFrom) => void
  onLongPress: (a: AlbumSummary, info: LongPressInfo) => void
  onCreate: () => void
  onRetry: () => void
  /** 上面还盖着别的页面(相册页、长按菜单)时不响应右滑 */
  blocked?: () => boolean
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuAt, setMenuAt] = useState<MenuSpot | null>(null) // 三个点按钮的位置:菜单和它对齐(按排版算,见 menuSpot)
  const scroller = useRef<HTMLDivElement>(null)
  // 返回:点返回键或者从左往右滑,页面往右滑出去,露出下面的 Collections
  const { root: swipeRoot, exit, cover, veil } = usePageShell(zoom, onBack, () => menuOpen || blocked())
  return (
    <>
    <ZoomVeil veil={veil} />
    <div ref={swipeRoot} data-layer="albums" className="absolute inset-0 bg-white select-none dark:bg-black" style={{ WebkitTouchCallout: 'none' }}>
      <ScrollBar scroller={scroller} />
      <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)' }}>
        {albums.length > 0 && view === 'grid' && (
          <div className="grid grid-cols-2 gap-3 px-6">
            {albums.map((a) => (
              <AlbumTile key={a.id} album={a} size="fill" onOpen={(from) => onOpenAlbum(a, from)} onLongPress={(info) => onLongPress(a, info)} />
            ))}
          </div>
        )}
        {albums.length > 0 && view === 'list' && (
          <div>
            {albums.map((a) => (
              <AlbumRow key={a.id} album={a} onOpen={(from) => onOpenAlbum(a, from)} onLongPress={(info) => onLongPress(a, info)} />
            ))}
          </div>
        )}
        {error && albums.length === 0 && (
          <div className="flex flex-col items-center gap-3 py-24 text-sm text-black/50 dark:text-white/50">
            <span>{error}</span>
            <button className="text-primary text-base" onClick={onRetry}>
              Try Again
            </button>
          </div>
        )}
        {loaded && !error && albums.length === 0 && <div className="py-24 text-center text-black/50 dark:text-white/50">No Albums</div>}
        {!loaded && !error && <LoadingCenter fixed />}
      </div>

      <Header
        title="Albums"
        center
        left={
          <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Back" onClick={exit}>
            <Chevron dir="left" size={20} />
          </Glass>
        }
        right={
          // 两个分开的圆形按钮(和相册里面一样):三个点在左,加号在右
          <div className="flex items-center gap-2">
            <Glass
              component="button"
              highlight={false}
              className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`}
              aria-label="View and sort"
              onClick={(e: React.MouseEvent<HTMLElement>) => {
                setMenuAt(menuSpot(e.currentTarget))
                setMenuOpen((o) => !o)
              }}
            >
              <Ellipsis size={22} />
            </Glass>
            <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="New Album" onClick={onCreate}>
              <PlusIcon size={22} />
            </Glass>
          </div>
        }
      />

      <AlbumsMenu open={menuOpen} anchor={menuAt} onClose={() => setMenuOpen(false)} view={view} onView={onView} sort={sort} onSort={onSort} />
      <ZoomCover cover={cover} face={zoom?.face} />
    </div>
    </>
  )
}
