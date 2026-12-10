import { useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import Header from '../../common/Header'
import ScrollBar from '../../common/ScrollBar'
import { usePageShell, type PageZoom } from '../shared/usePageShell'
import { ZoomCover, ZoomVeil } from '../shared/ZoomParts'
import { Chevron } from '../../icons'
import { softShadow } from '../../glassStyle'
import type { AlbumSummary, Item, PhotoQuery } from '../../../api/types'
import TripConfirmSheet from './TripConfirmSheet'
import AlbumTile, { type LongPressInfo, type OpenFrom } from '../albums/AlbumTile'

/**
 * 点 Collections 里的 "Trips" 标题进来的页面:所有旅行(两列大封面,新的在前),点进去是那几天的照片。
 * 下面是没有地点证据的"可能的旅行"(第 9.4 节):每张下面 Yes(是旅行,弹出确认面板:起名、选地点、取消勾选不属于这次旅行的照片)/ No(不是旅行,以后不再出现)。
 * 从右边滑进来,返回 / 从左往右滑时往右滑出去
 */
export default function TripsPage({
  trips,
  suspected,
  onBack,
  onOpen,
  onLongPress,
  onDecide,
  tripQuery,
  blocked = () => false,
  zoom,
}: {
  trips: AlbumSummary[]
  suspected: AlbumSummary[]
  onBack: () => void
  onOpen: (face: AlbumSummary, from: OpenFrom) => void
  /** 长按:浮起封面预览(没有菜单) */
  onLongPress: (face: AlbumSummary, info: LongPressInfo) => void
  /** 确认(带名字)或否掉一次可能的旅行 */
  onDecide: (face: AlbumSummary, decision: { trip: true; name: string; exclude: string[]; cover?: Item } | { trip: false }) => void
  /** 这次旅行的照片(和点进去看到的一样)和第一天中午的时间(找附近地点的参考) */
  tripQuery: (face: AlbumSummary) => PhotoQuery | null
  blocked?: () => boolean
  /** 从 Pinned 里的封面点进来:从封面放大出来(见 usePageShell) */
  zoom?: PageZoom
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [naming, setNaming] = useState<AlbumSummary | null>(null)
  const [namingQuery, setNamingQuery] = useState<PhotoQuery | null>(null)
  const confirm = (t: AlbumSummary) => {
    setNamingQuery(tripQuery(t))
    setNaming(t)
  }
  const { root, exit, cover, veil } = usePageShell(zoom, onBack, () => !!naming || blocked())
  const small = 'h-9 flex-1 rounded-full text-[14px] font-medium text-black dark:text-white bg-black/[0.05] dark:bg-white/10 active:bg-black/10 dark:active:bg-white/20'
  return (
    <>
    <ZoomVeil veil={veil} />
    <div ref={root} data-layer="trips" className="absolute inset-0 bg-white select-none dark:bg-black" style={{ WebkitTouchCallout: 'none' }}>
      <ScrollBar scroller={scroller} />
      <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)' }}>
        <div className="grid grid-cols-2 gap-3 px-6">
          {trips.map((t) => (
            <AlbumTile key={t.id} album={t} size="fill" onOpen={(from) => onOpen(t, from)} onLongPress={(info) => onLongPress(t, info)} />
          ))}
        </div>
        {suspected.length > 0 && (
          <>
            <h2 className="mt-8 mb-3 px-6 text-[22px] font-bold text-black dark:text-white">Possible Trips</h2>
            <div className="grid grid-cols-2 gap-x-3 gap-y-5 px-6">
              {suspected.map((t) => (
                <div key={t.id}>
                  <AlbumTile album={t} size="fill" onOpen={(from) => onOpen(t, from)} onLongPress={(info) => onLongPress(t, info)} />
                  <div className="mt-2 flex gap-2">
                    <button type="button" className={small} onClick={() => confirm(t)}>
                      Yes
                    </button>
                    <button type="button" className={small} onClick={() => onDecide(t, { trip: false })}>
                      No
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <Header
        title="Trips"
        center
        left={
          <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Back" onClick={exit}>
            <Chevron dir="left" size={20} />
          </Glass>
        }
      />
      {naming && namingQuery && (
        <TripConfirmSheet
          face={naming}
          query={namingQuery}
          onClose={() => setNaming(null)}
          onSave={(name, exclude, cover) => onDecide(naming, { trip: true, name, exclude, cover })}
        />
      )}
      <ZoomCover cover={cover} face={zoom?.face} />
    </div>
    </>
  )
}
