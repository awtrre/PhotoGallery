import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import { mapItems, whenStoreReady } from '../../lib/photoStore'
import type { Item, MapItem } from '../../api/types'
import type { PhotoGridHandle } from '../PhotoGrid'
import PhotoViewer from '../viewer/PhotoViewer'
import { softShadow } from '../glassStyle'
import { Chevron, XMark } from '../icons'
import { useAlbumTransition } from '../collections/albums/useAlbumTransition'
import type { OpenFrom } from '../collections/albums/AlbumTile'
import MapCover from './MapCover'
import PhotoMap, { type PhotoMapHandle } from './PhotoMap'
import MapGroup from './MapGroup'

const EASE = 'cubic-bezier(0.2, 0.9, 0.25, 1)'
const notArchived = (i: Item) => !i.archived
const EDGE = 20
/** 地图上那个缩略图现在的位置(地图可能被挪过;缩略图不在屏幕里 / 已经合并掉了就不缩回去) */
function boxOfTile(tile: string): OpenFrom | null {
  const el = document.querySelector<HTMLElement>(`[data-album-tile="${CSS.escape(tile)}"]`)
  const box = el?.lastElementChild?.lastElementChild as HTMLElement | null | undefined // root > fade > (tail, box)
  if (!box) return null
  const r = box.getBoundingClientRect()
  if (r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight) return null
  return { rect: r, radius: 9 }
} // 从左边缘多少 px 内往右滑算返回(中间拖动是挪地图)

type BodyProps = Omit<Parameters<typeof MapBody>[0], 'close'>
/** 外壳:进出场动画;里面的地图拿到外壳的 close(走退场动画再关) */
type Shell = { body: BodyProps; onClose: () => void; blocked: () => boolean; hidden?: boolean; zoom?: Zoom }
/** 从 Collections 的哪里点进来的(Pinned 里的封面 / Utilities 里的长条):从那里放大出来、返回时缩回去,和打开相册一样 */
export type Zoom = { from: OpenFrom | null; returnTo: () => OpenFrom | null; tile: string; coverId?: string | null }

/** 从 Collections 进来:和打开相册一样从点的封面 / 长条放大出来,返回时缩回去;只有左边缘往右滑能返回(中间拖动是挪地图) */
function ZoomIn({ body, onClose, blocked, hidden, zoom }: Shell) {
  const { root, cover, veil, exit } = useAlbumTransition({ albumId: zoom?.tile ?? 'map', from: zoom?.from ?? null, returnTo: zoom?.returnTo, onBack: onClose, blocked, visible: !hidden, edge: EDGE })
  useEffect(() => {
    const el = root.current
    if (!el) return
    // 左边缘按下是要返回,别让地图跟着挪
    const stop = (e: MouseEvent | TouchEvent) => {
      const x = 'touches' in e ? e.touches[0]?.clientX : e.clientX
      if (x != null && x <= EDGE && !blocked()) e.stopPropagation()
    }
    el.addEventListener('mousedown', stop, true)
    el.addEventListener('touchstart', stop, true)
    return () => {
      el.removeEventListener('mousedown', stop, true)
      el.removeEventListener('touchstart', stop, true)
    }
  }, [root, blocked])
  return (
    <>
      {/* 后面的模糊底(和相册页一样:打开时盖住后面,返回时淡掉) */}
      <div ref={veil} className={`pointer-events-none fixed inset-0 z-[149] bg-white/55 backdrop-blur-2xl dark:bg-black/55 ${hidden ? 'invisible' : ''}`} style={{ opacity: 0, visibility: 'hidden' }} />
      {/* hidden:切到 Library 时(Show in All Photos)地图还开着,只是藏起来,回到 Collections 还在原处 */}
      <div ref={root} data-overlay className={`fixed inset-0 z-[150] bg-[rgb(242,243,240)] dark:bg-[rgb(12,12,12)] ${hidden ? 'pointer-events-none invisible' : ''}`}>
        <MapBody {...body} close={exit} />
        {/* 进出场时盖在最上面的封面(Pinned 里是地图封面;长条进来的没有封面,是长条的灰底),平时隐藏 */}
        <div ref={cover} className="pointer-events-none absolute z-[90] overflow-hidden bg-black/[0.05] dark:bg-white/10" style={{ display: 'none' }}>
          {zoom?.coverId !== undefined && <MapCover coverId={zoom.coverId ?? undefined} />}
          <span data-cover-label className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/45 to-transparent font-medium text-white">
            Map
          </span>
        </div>
      </div>
    </>
  )
}

/** 从照片详情进来:整页从下面弹上来,关的时候落回去 */
function SlideUp({ body, onClose }: Shell) {
  const root = useRef<HTMLDivElement>(null)
  const leaving = useRef(false)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    for (const a of el.getAnimations()) a.cancel()
    el.animate([{ transform: `translateY(${el.offsetHeight}px)` }, { transform: 'translateY(0)' }], { duration: 380, easing: EASE })
  }, [])
  const close = useCallback(() => {
    const el = root.current
    if (!el || leaving.current) return
    leaving.current = true
    el.animate([{ transform: 'translateY(0)' }, { transform: `translateY(${el.offsetHeight}px)` }], { duration: 280, easing: 'cubic-bezier(0.3, 0, 0.8, 0.15)', fill: 'forwards' }).onfinish = onClose
  }, [onClose])
  return (
    <div ref={root} data-overlay className="fixed inset-0 z-[150] bg-[rgb(242,243,240)] dark:bg-[rgb(12,12,12)]">
      <MapBody {...body} close={close} />
    </div>
  )
}

/** 整页地图:所有有位置的照片按地点聚在一起,点缩略图从那里打开这一组照片。
 *  focus:从某张照片的详情点进来时,先只显示这一张,底部按钮 Show Nearby Photos 才把其余的照片也显示出来(和苹果相册一样) */
export default function MapPage({
  focus,
  onClose,
  onShowInLibrary,
  onArchived,
  hidden = false,
  zoom,
}: {
  focus?: MapItem | null
  /** 从 Collections 进来时从哪放大出来(见 Zoom) */
  zoom?: Zoom
  onClose: () => void
  /** 查看器三个点 / 长按里的 Show in All Photos(从 Collections 进来才有);then:切到 Library 那一刻要做的事(关掉查看器) */
  onShowInLibrary?: (item: Item, then: () => void) => void
  /** 在地图里归档了照片(地图封面可能跟着变) */
  onArchived?: () => void
  /** Collections 标签页没在显示 */
  hidden?: boolean
}) {
  const viewing = useRef(false)
  const hiddenRef = useRef(hidden)
  useEffect(() => {
    hiddenRef.current = hidden
  }, [hidden])
  const blocked = useMemo(() => () => viewing.current || hiddenRef.current, [])
  const setViewing = useMemo(() => (v: boolean) => {
    viewing.current = v
  }, [])
  const Shell = focus ? SlideUp : ZoomIn
  return (
    <Shell onClose={onClose} blocked={blocked} hidden={hidden} zoom={zoom} body={{ focus, onViewing: setViewing, onShowInLibrary, onArchived }} />
  )
}

function MapBody({
  focus,
  close,
  onViewing,
  onShowInLibrary,
  onArchived,
}: {
  focus?: MapItem | null
  close: () => void
  onViewing: (v: boolean) => void
  onShowInLibrary?: (item: Item, then: () => void) => void
  onArchived?: () => void
}) {
  const [all, setAll] = useState<MapItem[] | null>(null)
  const [nearby, setNearby] = useState(!focus)
  const [error, setError] = useState('')
  const [opened, setOpened] = useState<{ items: MapItem[]; from: OpenFrom; tile: string } | null>(null)
  const group = opened?.items ?? null
  const mapRef = useRef<PhotoMapHandle>(null)
  useEffect(() => {
    onViewing(!!group)
  }, [group, onViewing])

  useEffect(() => {
    let live = true
    whenStoreReady()
      .then(() => live && setAll(mapItems()))
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Couldn’t load photos'))
    return () => {
      live = false
    }
  }, [])

  // 查看器从地图上的缩略图飞出来、飞回去:借用"瀑布流句柄"的 getRect / hide,其余的在地图上没有意义
  const grid = useMemo(
    () => ({
      current: {
        getRect: (id: string) => mapRef.current?.getRect(id) ?? null,
        hide: (id: string | null) => mapRef.current?.hide(id),
        reveal: () => {},
        zoom: () => {},
        snapshot: () => null,
      } as PhotoGridHandle,
    }),
    [],
  )

  // 在查看器里归档掉的照片(地图不显示已归档的):马上从地图上拿掉,聚在一起的那一组的封面跟着换
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const removeIds = (id: string) => {
    setGone((g) => new Set(g).add(id))
    onArchived?.()
  }
  const left = useMemo(() => (all && gone.size ? all.filter((x) => !gone.has(x.id)) : all), [all, gone])
  const single = useMemo(() => (focus && !gone.has(focus.id) ? [focus] : focus ? [] : null), [focus, gone])
  const items = nearby ? left : single

  return (
    <>
      {items && <PhotoMap ref={mapRef} items={items} center={focus} zoom={focus ? 15 : undefined} onOpen={(items, from, tile) => setOpened({ items, from, tile })} pinned={focus?.id} className="absolute inset-0" />}
      {error && <div className="absolute inset-0 grid place-items-center text-[15px] text-neutral-500">{error}</div>}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 10px)' }}>
        <Glass component="button" highlight={false} className={`pointer-events-auto grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label={focus ? 'Close' : 'Back'} onClick={close}>
          {focus ? <XMark size={20} /> : <Chevron dir="left" size={20} />}
        </Glass>
        {!focus && (
          <Glass highlight={false} className={`grid h-11 place-items-center rounded-full px-5 text-[17px] font-semibold text-black dark:text-white ${softShadow}`}>
            {left ? `${left.length.toLocaleString('en-US')} ${left.length === 1 ? 'Photo' : 'Photos'}` : 'Map'}
          </Glass>
        )}
        <span className="h-11 w-11" />
      </div>
      {focus && (
        <div className="pointer-events-none absolute inset-x-0 flex justify-center" style={{ bottom: 'calc(env(safe-area-inset-bottom) + 18px)' }}>
          <Glass component="button" highlight={false} className={`pointer-events-auto h-12 rounded-full px-7 text-[17px] font-medium text-black dark:text-white ${softShadow} ${all ? '' : 'opacity-60'}`} onClick={() => all && setNearby((v) => !v)}>
            {nearby ? 'Hide Nearby Photos' : 'Show Nearby Photos'}
          </Glass>
        </div>
      )}
      {/* 和苹果一样:一组里有多张先进 Places 网格,只有一张直接进查看器 */}
      {opened && group && group.length > 1 && <MapGroup items={group} from={opened.from} tile={opened.tile} returnTo={() => boxOfTile(opened.tile)} onClose={() => setOpened(null)} onShowInLibrary={onShowInLibrary} onRemove={removeIds} />}
      {group && group.length === 1 && (
        <PhotoViewer
          items={group as Item[]}
          startId={group[0].id}
          grid={grid}
          onPatch={(id, changes) => setOpened((o) => o && { ...o, items: o.items.map((x) => (x.id === id ? { ...x, ...changes } : x)) })}
          keep={notArchived}
          onRemove={removeIds}
          onShowInLibrary={
            onShowInLibrary &&
            ((item) =>
              onShowInLibrary(item, () => setOpened(null)))
          }
          onClose={() => setOpened(null)}
        />
      )}
    </>
  )
}
