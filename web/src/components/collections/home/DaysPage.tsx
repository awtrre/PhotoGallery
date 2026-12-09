import { useRef } from 'react'
import { Glass } from 'konsta/react'
import Header from '../../common/Header'
import ScrollBar from '../../common/ScrollBar'
import { usePageShell, type PageZoom } from '../shared/usePageShell'
import { ZoomCover, ZoomVeil } from '../shared/ZoomParts'
import { Chevron } from '../../icons'
import { softShadow } from '../../glassStyle'
import type { AlbumSummary } from '../../../api/types'
import AlbumTile, { type LongPressInfo, type OpenFrom } from '../albums/AlbumTile'

/** 点 Collections 里的 "Recent Days" 标题进来的页面:最近每天一张(两列大封面,和所有相册集页一样),点进去是那一天的照片。
 *  "Memories" 标题进来的也是它(title / layer 换一下)。从右边滑进来,返回 / 从左往右滑时往右滑出去 */
export default function DaysPage({ days, title = 'Days', layer = 'days', onBack, onOpen, onLongPress, blocked = () => false, zoom }: { days: AlbumSummary[]; title?: string; /** data-layer:返回时找封面缩回去用 */ layer?: string; onBack: () => void; onOpen: (face: AlbumSummary, from: OpenFrom) => void; /** 长按:浮起封面预览(Days 没有菜单,回忆有) */ onLongPress: (face: AlbumSummary, info: LongPressInfo) => void; blocked?: () => boolean; /** 从 Pinned 里的封面点进来:从封面放大出来(见 usePageShell) */ zoom?: PageZoom }) {
  const scroller = useRef<HTMLDivElement>(null)
  const { root, exit, cover, veil } = usePageShell(zoom, onBack, blocked)
  return (
    <>
    <ZoomVeil veil={veil} />
    <div ref={root} data-layer={layer} className="absolute inset-0 bg-white select-none dark:bg-black" style={{ WebkitTouchCallout: 'none' }}>
      <ScrollBar scroller={scroller} />
      <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)' }}>
        <div className="grid grid-cols-2 gap-3 px-6">
          {days.map((d) => (
            <AlbumTile key={d.id} album={d} size="fill" onOpen={(from) => onOpen(d, from)} onLongPress={(info) => onLongPress(d, info)} />
          ))}
        </div>
      </div>
      <Header
        title={title}
        center
        left={
          <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Back" onClick={exit}>
            <Chevron dir="left" size={20} />
          </Glass>
        }
      />
      <ZoomCover cover={cover} face={zoom?.face} />
    </div>
    </>
  )
}
