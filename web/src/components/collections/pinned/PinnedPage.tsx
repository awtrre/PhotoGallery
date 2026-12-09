import { useRef } from 'react'
import { Glass } from 'konsta/react'
import Header from '../../common/Header'
import ScrollBar from '../../common/ScrollBar'
import { useSwipeBack } from '../../common/useSwipeBack'
import { Chevron } from '../../icons'
import { softShadow } from '../../glassStyle'
import type { AlbumSummary, Pin } from '../../../api/types'
import AlbumTile, { type LongPressInfo, type OpenFrom } from '../albums/AlbumTile'
import { pinFace } from './pins'

/** 点 Collections 里的 "Pinned" 进来的页面:固定的集合排成两列大封面(和所有相册集页一样);右上角 Edit 打开编辑列表。右滑 / 返回键回 Collections */
export default function PinnedPage({
  pins,
  onBack,
  onOpen,
  onLongPress,
  onEdit,
  covered = false,
  blocked = () => false,
}: {
  pins: Pin[]
  onBack: () => void
  onOpen: (face: AlbumSummary, from: OpenFrom) => void
  onLongPress: (face: AlbumSummary, info: LongPressInfo) => void
  onEdit: () => void
  /** 所有相册集页盖在上面:isolate,自己的顶栏(fixed)只在这一层里叠,不从上面那页的玻璃按钮后面透出来(和首页一样) */
  covered?: boolean
  /** 上面还盖着别的页面(相册页、长按菜单、编辑列表)时不响应右滑 */
  blocked?: () => boolean
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const { root: swipeRoot, exit } = useSwipeBack(onBack, blocked)
  return (
    <div ref={swipeRoot} data-layer="pinned" className={`absolute inset-0 bg-white select-none dark:bg-black ${covered ? 'isolate' : ''}`} style={{ WebkitTouchCallout: 'none' }}>
      <ScrollBar scroller={scroller} />
      <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)' }}>
        {pins.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 px-6">
            {pins.map((p) => {
              const face = pinFace(p)
              return <AlbumTile key={p.id} album={face} size="fill" onOpen={(from) => onOpen(face, from)} onLongPress={(info) => onLongPress(face, info)} />
            })}
          </div>
        ) : (
          <div className="py-24 text-center text-black/50 dark:text-white/50">No Pinned Collections</div>
        )}
      </div>

      <Header
        title="Pinned"
        center
        left={
          <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Back" onClick={exit}>
            <Chevron dir="left" size={20} />
          </Glass>
        }
        right={
          <Glass component="button" highlight={false} className={`grid h-11 place-items-center rounded-full px-5 text-[17px] font-medium text-black dark:text-white ${softShadow}`} onClick={onEdit}>
            Edit
          </Glass>
        }
      />
    </div>
  )
}
