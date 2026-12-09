import { useState } from 'react'
import { Glass } from 'konsta/react'
import { softShadow } from './glassStyle'
import { AllItemsIcon, ArchiveIcon, CheckIcon, Chevron, HeartIcon, LivePhotoIcon, NotInAlbumIcon, PhotoIcon, ScreenshotIcon, SquareGridIcon, VideoIcon, ZoomIcon } from './icons'
import { BAR_BOTTOM, BAR_X, TOP_X } from './common/KeyboardSafe'

/** added = 按加入先后(Sort by Added):相册按加进相册的先后,Favorites / Archive 按收藏 / 归档的时间 */
export type SortOrder = 'new' | 'old' | 'added'
export type Collection = 'favorite' | 'archive' | null
export type MediaType = 'photo' | 'live' | 'video' | 'screenshot'

/** Library 页的排序 / 筛选 / 显示选项 */
export type LibraryOptions = {
  sort: SortOrder
  /** Favorites 和 Archive 是一组,只能选一个或不选;不选 = 全部未归档的照片 */
  collection: Collection
  /** Photos / Live Photos / Videos / Screenshots 可多选,取并集;一个都不选 = 不限类型 */
  types: MediaType[]
  /** Not in an Album:只看不属于任何手动创建的相册集的照片(自动生成的相册集不算)。和 Favorites / Archive、各类型取交集 */
  notInAlbum: boolean
  /** View Options 里的 Screenshots:关掉后网格里不显示截图 */
  showScreenshots: boolean
  /** 方形网格(默认原比例) */
  square: boolean
}

type Page = 'main' | 'filter' | 'view'

type Props = {
  open: boolean
  onClose: () => void
  options: LibraryOptions
  onChange: (patch: Partial<LibraryOptions>) => void
  /** 当前栏数,用来在最大 / 最小档时把 Zoom 灰掉 */
  cols: number
  onZoom: (dir: 'in' | 'out') => void
  /** 菜单右边缘距页边的距离。Library 有加号在右边,默认 68;搜索页只有菜单按钮,传 16 */
  right?: number
  /** 相对最近的定位父元素铺满(搜索页用),默认相对屏幕 fixed */
  absolute?: boolean
  /** 菜单从哪里长出来:右上角(默认,对着标题栏的按钮),或左下角(对着底栏左边的圆形筛选按钮,相册页、选照片页用;这时 right 不起作用) */
  anchor?: 'top-right' | 'bottom-left'
  /** 是否显示 Not in an Album。相册集里面这个筛选没有意义,传 false 隐藏 */
  showNotInAlbum?: boolean
  /** 智能集合(Pinned 里的 Favorites、Videos……):锁着的那项始终生效,菜单里不显示;选不了的项也不显示(Videos 里没有任何类型,
   *  Favorites / Archive 里两个都没有:收藏和归档互斥) */
  lock?: Pick<Partial<LibraryOptions>, 'collection' | 'types'> & { noSort?: boolean; noScreenshots?: boolean }
  /** 显示 Sort by Added(相册、Favorites、Archive) */
  addedSort?: boolean
  /** 是否显示 Archive。地图不显示已归档的照片,传 false 隐藏 */
  showArchive?: boolean
}

// ---------- 零件(行的样式和搜索页的输入联想保持一致) ----------

function Row({
  label,
  icon,
  checked,
  trailing,
  disabled,
  locked,
  onClick,
}: {
  label: string
  icon?: React.ReactNode
  checked?: boolean
  trailing?: React.ReactNode
  disabled?: boolean
  /** 始终勾着、点不动(不变灰) */
  locked?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={locked ? undefined : onClick}
      className={`${locked ? 'pointer-events-none ' : ''}flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-left text-[17px] active:bg-black/5 disabled:opacity-35 dark:active:bg-white/10`}
    >
      <span className="grid w-[18px] shrink-0 place-items-center">{checked && <CheckIcon />}</span>
      {icon && <span className="grid w-6 shrink-0 place-items-center">{icon}</span>}
      <span className="min-w-0 flex-1">{label}</span>
      {trailing}
    </button>
  )
}

const Divider = () => <div className="mx-3 my-1 h-px bg-black/10 dark:bg-white/15" />

function SubHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <button type="button" onClick={onBack} className="flex w-full items-center justify-between rounded-2xl px-3 py-2 text-left text-[17px] font-semibold active:bg-black/5 dark:active:bg-white/10">
      {title}
      <Chevron dir="down" />
    </button>
  )
}

/**
 * Library 右上角的菜单(仿苹果相册):
 * 弹出时盖住菜单按钮自己的位置,右边缘停在加号左边,加号不被遮住;样式和搜索页的输入联想一致(同一块玻璃)。
 * 主页:Sort by New / Sort by Old、Filter、View Options;点 Filter / View Options 进入二级,点二级标题回到主页。
 * 排序选完就收起;筛选和显示选项可以连着点几个,菜单保持打开。
 */
export default function FilterMenu({ open, onClose, options, onChange, cols, onZoom, right = TOP_X + 44 + 8, absolute = false, anchor = 'top-right', showNotInAlbum = true, lock, addedSort = false, showArchive = true }: Props) {
  const [page, setPage] = useState<Page>('main')
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setPage('main')
  }

  const { sort, collection, types, notInAlbum, showScreenshots, square } = options
  const lockC = lock?.collection
  const toggleType = (t: MediaType) => onChange({ types: types.includes(t) ? types.filter((x) => x !== t) : [...types, t] })
  const pickSort = (s: SortOrder) => {
    onChange({ sort: s })
    onClose()
  }

  return (
    <div className={`${absolute ? 'absolute' : 'fixed'} inset-0 z-40 ${open ? '' : 'pointer-events-none'}`} onClick={onClose}>
      <Glass
        highlight={false}
        // 位置(右上角):顶端和右上角那排按钮齐平;右边缘 = 按钮离边 TOP_X + 加号 44 + 间距 8。从菜单按钮的位置长出来
        // 位置(左下角):和底栏左边那个 48 的圆形按钮齐平(左边距 BAR_X、离底 BAR_BOTTOM,和全站底部按钮一致),同样从按钮的位置长出来
        className={`absolute w-[250px] rounded-[26px] p-1.5 text-black transition duration-150 dark:text-white ${softShadow} ${open ? 'scale-100 opacity-100' : 'scale-95 opacity-0'}`}
        style={
          anchor === 'bottom-left'
            ? { left: BAR_X, bottom: BAR_BOTTOM, transformOrigin: '24px calc(100% - 24px)' }
            : { top: 'calc(var(--k-safe-area-top) + 8px)', right, transformOrigin: 'calc(100% - 22px) 22px' }
        }
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        {page === 'main' && (
          <>
            {!lock?.noSort && (
              <>
                <Row label="Sort by New" checked={sort === 'new'} onClick={() => pickSort('new')} />
                <Row label="Sort by Old" checked={sort === 'old'} onClick={() => pickSort('old')} />
                {addedSort && <Row label="Sort by Added" checked={sort === 'added'} onClick={() => pickSort('added')} />}
                <Divider />
              </>
            )}
            <Row label="Filter" trailing={<Chevron dir="right" />} onClick={() => setPage('filter')} />
            <Row label="View Options" trailing={<Chevron dir="right" />} onClick={() => setPage('view')} />
          </>
        )}

        {page === 'filter' && (
          <>
            <SubHeader title="Filter" onBack={() => setPage('main')} />
            <Divider />
            {/* All Items = 除了始终勾着的那项,别的都不选 */}
            <Row label="All Items" icon={<AllItemsIcon />} checked={(!collection || collection === lockC) && types.length === (lock?.types?.length ?? 0) && !(showNotInAlbum && notInAlbum)} onClick={() => onChange({ collection: null, types: [], notInAlbum: false })} />
            <Divider />
            {!lockC && <Row label="Favorites" icon={<HeartIcon />} checked={collection === 'favorite'} onClick={() => onChange({ collection: collection === 'favorite' ? null : 'favorite' })} />}
            {!lockC && showArchive && <Row label="Archive" icon={<ArchiveIcon />} checked={collection === 'archive'} onClick={() => onChange({ collection: collection === 'archive' ? null : 'archive' })} />}
            {(
              [
                ['photo', 'Photos', <PhotoIcon />],
                ['live', 'Live Photos', <LivePhotoIcon />],
                ['video', 'Videos', <VideoIcon />],
                ['screenshot', 'Screenshots', <ScreenshotIcon />],
              ] as const
            )
              .filter(([t]) => !lock?.types && !(lock?.noScreenshots && t === 'screenshot'))
              .map(([t, label, icon]) => (
                <Row key={t} label={label} icon={icon} checked={types.includes(t)} onClick={() => toggleType(t)} />
              ))}
            {showNotInAlbum && <Row label="Not in an Album" icon={<NotInAlbumIcon />} checked={notInAlbum} onClick={() => onChange({ notInAlbum: !notInAlbum })} />}
          </>
        )}

        {page === 'view' && (
          <>
            <SubHeader title="View Options" onBack={() => setPage('main')} />
            <Divider />
            <Row label="Zoom In" icon={<ZoomIcon plus />} disabled={cols <= 2} onClick={() => onZoom('in')} />
            <Row label="Zoom Out" icon={<ZoomIcon plus={false} />} disabled={cols >= 6} onClick={() => onZoom('out')} />
            <Row label={square ? 'Aspect Ratio Grid' : 'Square Photo Grid'} icon={<SquareGridIcon />} onClick={() => onChange({ square: !square })} />
            {/* Screenshots 集合里截图始终显示、精选里没有截图,这项不出现 */}
            {!lock?.types?.includes('screenshot') && !lock?.noScreenshots && (
              <>
                <Divider />
                <div className="px-3 pt-1.5 pb-0.5 text-[15px] font-medium text-black/45 dark:text-white/45">Show:</div>
                <Row label="Screenshots" icon={<ScreenshotIcon />} checked={showScreenshots} onClick={() => onChange({ showScreenshots: !showScreenshots })} />
              </>
            )}
          </>
        )}
      </Glass>
    </div>
  )
}
