import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Glass } from 'konsta/react'
import PhotoGrid, { type PhotoGridHandle } from '../../PhotoGrid'
import FilterMenu from '../../FilterMenu'
import { Magnifier, XMark } from '../../icons'
import { DoneButton } from './EditSheet'
import { softShadow } from '../../glassStyle'
import { useTimeline } from '../../../hooks/useTimeline'
import { buildQuery, useLibraryOptions } from '../../../hooks/useLibraryOptions'
import { albumQuery } from '../../../hooks/useAlbums'
import { lockedOptions, type Lock } from '../pinned/pins'
import type { Item, TimelineSource } from '../../../api/types'
import { usePhotoMenu } from '../../photoMenu/usePhotoMenu'
import BottomSearch from './BottomSearch'
import { useEntered } from './useEntered'
import { SheetPanel, BAR_BOTTOM, BAR_PX, KB_DOCK, ViewportLayer } from '../../common/KeyboardSafe'
import { useSheetDrag } from '../../common/useSheetDrag'

type Props = {
  onClose: () => void
  /** 点右上角的勾:交出选中的照片(按选的先后顺序) */
  onConfirm: (items: Item[]) => void
  /** 单选(选封面):点哪张就只选哪张 */
  single?: boolean
  /** 固定的候选照片(新建相册时选封面用,只能在这些里面选,没有筛选和搜索;网格用方形) */
  pool?: Item[]
  /** 只在这个相册里选(选封面):和相册页一样有筛选、搜索、时间条。pool 和 albumId 都不传 = 整个照片库 */
  albumId?: string
  initialSelected?: Item[]
  /** 只在这个智能集合里选(Pinned 里 Favorites 等选封面):筛选里那项始终勾着 */
  lock?: Lock
  /** 第几层 sheet:1 = 直接从页面上弹出(顶边离屏幕顶端留一点空);2 = 在新建 / 编辑相册的 sheet 上再弹出(比第 1 层再低一点) */
  level?: number
  /** 在查看器等有动画的容器里用 absolute 定位(fixed 会被带变换的祖先影响) */
  contained?: boolean
  /** pool 还在取(先打开页面,取到再排出来) */
  loading?: boolean
}

// 搜索页的排序、是否显示截图每次打开都回到默认,不保存;只记住方形网格(和搜索页一致)

// 布局常量:顶上一排按钮 76,底部给悬浮的按钮留位置
const VARS = { '--grid-top': '76px', '--grid-bottom': 'calc(var(--k-safe-area-bottom) + 112px)' } as React.CSSProperties
const gradient = 'bg-gradient-to-b from-white via-white/85 to-transparent dark:from-black dark:via-black/85'

const MenuIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <path d="M3.5 7h17M6.5 12h11M9.5 17h5" />
  </svg>
)

/** 外壳:一页从底部升起、顶部圆角的 sheet(顶边位置见 sheetTop)。顶上左边叉、右边勾(没选照片时灰掉),中间是照片网格,底部按钮由 bottom 传入。
 *  键盘弹出时顶边位置不变,sheet 跟着可视区域缩到键盘上方,搜索栏停在键盘上方(见 KeyboardSafe) */
function Frame({
  canConfirm,
  onClose,
  onConfirm,
  level,
  contained,
  children,
  bottom,
}: {
  canConfirm: boolean
  onClose: () => void
  onConfirm: () => void
  level: number
  contained: boolean
  children: ReactNode
  bottom?: ReactNode
}) {
  const on = useEntered()
  // 往下拉关闭;叉也是滑下去
  const { panel, backdrop, dismiss } = useSheetDrag(onClose)
  return (
    <ViewportLayer contained={contained} className="z-[60]" backdrop={<div ref={backdrop} className={`absolute inset-0 bg-black/25 transition-opacity duration-300 ${on ? 'opacity-100' : 'opacity-0'}`} />}>
      <SheetPanel panelRef={panel} level={level} on={on} bg="bg-white dark:bg-black" style={VARS}>
        {children}
        <div data-chrome className={`pointer-events-none absolute inset-x-0 top-0 z-30 pb-3 ${gradient}`}>
          <div className="flex h-[76px] items-start justify-between px-5 pt-4">
            <Glass component="button" highlight={false} className={`pointer-events-auto grid h-12 w-12 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Cancel" onClick={() => dismiss()}>
              <XMark size={22} />
            </Glass>
            <DoneButton enabled={canConfirm} onClick={onConfirm} className="pointer-events-auto" />
          </div>
        </div>
        {bottom}
      </SheetPanel>
    </ViewportLayer>
  )
}

/** 选照片:加入相册集(多选)或选相册封面(单选)。
 *  样子和 Library 一样(照片网格,双指捏合换 2 / 4 / 6 栏);点照片打勾;左下角筛选,右下角搜索(都不带 Collections) */
export default function PhotoPicker(props: Props) {
  const { single, pool, albumId, lock, initialSelected, onClose, onConfirm, level = 1, contained = false, loading = false } = props
  const [sel, setSel] = useState<Map<string, Item>>(() => new Map((initialSelected ?? []).map((i) => [i.id, i])))
  const ids = useMemo(() => new Set(sel.keys()), [sel])
  // 有预先勾上的(Select Photos 改已有的):一张都没改时右上角的勾是灰的,点不了
  const initialIds = useMemo(() => new Set((initialSelected ?? []).map((i) => i.id)), [initialSelected])
  const changed = !initialSelected || ids.size !== initialIds.size || [...ids].some((id) => !initialIds.has(id))
  const pick = (item: Item) =>
    setSel((prev) => {
      if (single) return new Map([[item.id, item]])
      const next = new Map(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.set(item.id, item)
      return next
    })
  const shared = { ids, pick, count: sel.size, changed, firstThumb: [...sel.values()][0]?.thumb, onClose, onConfirm: () => onConfirm([...sel.values()]), level, contained }
  return pool ? <PoolBody pool={pool} loading={loading} {...shared} /> : <LibraryBody albumId={albumId} lock={lock} {...shared} />
}

type BodyProps = { ids: ReadonlySet<string>; pick: (item: Item) => void; count: number; /** 和预先勾上的比有没有改过 */ changed: boolean; firstThumb?: string; onClose: () => void; onConfirm: () => void; level: number; contained: boolean }

function PoolBody({ pool, loading, ids, pick, count, changed, onClose, onConfirm, level, contained }: BodyProps & { pool: Item[]; loading: boolean }) {
  const preview = usePhotoMenu({ variant: 'preview', onPick: pick, picked: ids }) // 长按只把照片放大,没有选项;点放大的照片 = 选它
  return (
    <Frame canConfirm={count > 0 && changed} onClose={onClose} onConfirm={onConfirm} level={level} contained={contained}>
      <PhotoGrid
        items={pool}
        loading={loading}
        active
        onOpen={pick}
        storageKey="gallery.cols.picker"
        square
        footer={pool.length === 0 && !loading ? <div className="py-24 text-center text-black/50 dark:text-white/50">No Photos</div> : null}
        selected={ids}
        onLongPress={preview.onLongPress}
      />
      {preview.menu}
    </Frame>
  )
}

function LibraryBody({ albumId, lock, ids, pick, count, changed, firstThumb, onClose, onConfirm, level, contained }: BodyProps & { albumId?: string; lock?: Lock }) {
  const { opts, patchOpts } = useLibraryOptions(undefined, undefined, 'gallery.square.picker')
  const [menuOpen, setMenuOpen] = useState(false)
  const [cols, setCols] = useState(4)
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const gridRef = useRef<PhotoGridHandle>(null)

  // 选封面:相册里的照片(和相册页一样的查询);否则整个照片库
  const locked = useMemo(() => (lock ? lockedOptions(opts, lock, q) : null), [lock, opts, q])
  const src = useMemo<TimelineSource>(
    () => (albumId ? { kind: 'album', albumId, query: albumQuery(opts, q) } : { kind: 'photos', query: locked ? locked.query : q ? buildQuery(opts, { q }) : buildQuery(opts) }),
    [albumId, locked, opts, q],
  )
  const photos = useTimeline(src, { snapshot: () => gridRef.current?.snapshot() ?? null })
  const preview = usePhotoMenu({ variant: 'preview', onPick: pick, picked: ids }) // 长按只把照片放大,没有选项;点放大的照片 = 选它
  const filtered = opts.collection !== null || opts.types.length > 0 || opts.notInAlbum || !opts.showScreenshots // 有筛选时联想里不显示数量

  const footer = photos.error ? (
    <div className="flex flex-col items-center gap-3 py-8 text-sm text-black/50 dark:text-white/50">
      <span>{photos.error}</span>
      <button className="text-primary text-base" onClick={photos.retry}>
        Try Again
      </button>
    </div>
  ) : photos.total === 0 && !photos.switching ? (
    <div className="py-24 text-center text-black/50 dark:text-white/50">{q ? 'No Results' : 'No Photos'}</div>
  ) : null

  const barBottom = BAR_BOTTOM
  const round = `pointer-events-auto grid h-12 w-12 place-items-center rounded-full text-black dark:text-white ${softShadow}`
  const bottom = searching ? (
    <BottomSearch
      value={q}
      bottom={barBottom}
      showCounts={!filtered && !albumId && !lock} // 在相册里选(封面):标签的数量是整个照片库的,对不上,只提示标签名(和相册页一样)
      onCommit={setQ}
      onClose={() => {
        setSearching(false)
        setQ('')
      }}
    />
  ) : (
    <div data-chrome className={`pointer-events-none absolute inset-x-0 z-30 flex items-center justify-between gap-3 ${BAR_PX} ${KB_DOCK}`} style={{ bottom: barBottom }}>
      <Glass component="button" highlight={false} className={round} aria-label="Sort and filter" onClick={() => setMenuOpen((o) => !o)}>
        <MenuIcon />
      </Glass>
      {count > 0 && (
        <Glass highlight={false} className={`pointer-events-auto flex h-12 items-center gap-2 rounded-full pr-4 pl-2 text-black dark:text-white ${softShadow}`}>
          {firstThumb && <img src={firstThumb} alt="" className="h-8 w-8 rounded-full object-cover" draggable={false} />}
          <span className="text-[16px] font-semibold">
            {count} {count === 1 ? 'Photo' : 'Photos'}
          </span>
        </Glass>
      )}
      <Glass component="button" highlight={false} className={round} aria-label="Search" onClick={() => setSearching(true)}>
        <Magnifier size={23} />
      </Glass>
    </div>
  )

  return (
    <Frame canConfirm={count > 0 && changed} onClose={onClose} onConfirm={onConfirm} level={level} contained={contained} bottom={bottom}>
      <PhotoGrid
        ref={gridRef}
        items={photos.items}
        place={photos.place}
        loading={photos.loading}
        sections={photos.sections}
        onRange={photos.ensure}
        active
        onOpen={pick}
        footer={footer}
        storageKey="gallery.cols.picker"
        square={opts.square}
        onColsChange={setCols}
        selected={ids}
        onLongPress={preview.onLongPress}
      />
      {preview.menu}
      <FilterMenu absolute anchor="bottom-left" showNotInAlbum={!albumId && !lock} lock={lock} open={menuOpen} onClose={() => setMenuOpen(false)} options={locked?.menu ?? opts} onChange={patchOpts} cols={cols} onZoom={(d) => gridRef.current?.zoom(d)} />
    </Frame>
  )
}
