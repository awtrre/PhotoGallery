import type { CSSProperties } from 'react'
import FaceCover from '../../common/FaceCover'
import type { AlbumSummary } from '../../../api/types'
import type { LongPressInfo, OpenFrom } from './AlbumTile'
import { EMPTY_COVER } from '../shared/sheet'
import { useLongPress } from '../../common/useLongPress'
import PaintedThumb from '../../common/PaintedThumb'

const NO_CALLOUT: CSSProperties = { WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' }
const THUMB = 88
const RADIUS = 18 // 连续圆角(见 index.css 的 sq),比例照苹果相册的小封面

/** 一行的内容:左边小封面,右边名字和照片数。列表里和长按浮起来的整行都用它 */
export function AlbumRowFace({ album, paint = false }: { album: AlbumSummary; /** 长按浮起来的整行:底下垫一张立刻有画面的缩略图(见 PaintedThumb) */ paint?: boolean }) {
  return (
    <span className="flex w-full items-center gap-4 text-left">
      <span data-thumb data-album-tile={album.id} data-radius={RADIUS} className={`sq relative shrink-0 overflow-hidden ${album.cover ? 'bg-black/[0.05] dark:bg-white/10' : EMPTY_COVER}`} style={{ width: THUMB, height: THUMB, '--r': `${RADIUS}px` } as CSSProperties}>
        {album.cover?.crop ? (
          <FaceCover crop={album.cover.crop} paint={paint} />
        ) : (
          <>
            {paint && album.cover && <PaintedThumb src={album.cover.thumb} />}
            {album.cover && <img src={album.cover.thumb} alt="" draggable={false} decoding="async" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />}
          </>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[20px] leading-tight text-black dark:text-white">{album.name}</span>
        <span className="mt-0.5 block text-[20px] leading-tight text-black/45 dark:text-white/45">{album.count.toLocaleString('en-US')}</span>
      </span>
    </span>
  )
}

/** 列表视图的一行(Albums 页 ••• → List View):行与行之间一条细线。点一下进相册,长按出菜单(浮起来的是整行) */
export default function AlbumRow({ album, onOpen, onLongPress }: { album: AlbumSummary; onOpen: (from: OpenFrom) => void; onLongPress: (info: LongPressInfo) => void }) {
  const press = useLongPress((el) => {
    // 浮起来的那一层:左边贴着封面、上下和封面一样高、右边到行尾(照 iOS:紧紧包着封面,不是整行)
    const row = el.getBoundingClientRect()
    const t = (el.querySelector('[data-thumb]') as HTMLElement | null)?.getBoundingClientRect() ?? row
    onLongPress({ rect: new DOMRect(t.left, t.top, row.right - t.left, t.height), radius: RADIUS, font: 14, row: true })
  }, (el) => onOpen({ rect: ((el.querySelector('[data-thumb]') as HTMLElement | null) ?? el).getBoundingClientRect(), radius: RADIUS }))
  return (
    <div className="mx-6 border-b border-black/10 dark:border-white/15">
      <button type="button" data-album-row={album.id} className="flex w-full items-center py-4" style={NO_CALLOUT} {...press}>
        <AlbumRowFace album={album} />
      </button>
    </div>
  )
}
