import type { RefObject } from 'react'
import FaceCover from '../../common/FaceCover'
import type { AlbumSummary } from '../../../api/types'
import PaintedThumb from '../../common/PaintedThumb'

/** 放大 / 缩回时页面后面的模糊底(放在页面前面,和页面同一层)。没有 zoom 时什么都不画 */
export function ZoomVeil({ veil }: { veil: RefObject<HTMLDivElement | null> | null }) {
  if (!veil) return null
  return <div ref={veil} className="pointer-events-none absolute inset-0 bg-white/55 backdrop-blur-2xl dark:bg-black/55" style={{ opacity: 0, visibility: 'hidden' }} />
}

/** 放大 / 缩回时盖在页面最上面的封面(放在页面里面,平时隐藏;位置大小由 useAlbumTransition 摆) */
export function ZoomCover({ cover, face }: { cover: RefObject<HTMLDivElement | null> | null; face?: AlbumSummary }) {
  if (!cover || !face) return null
  return (
    <div ref={cover} className="pointer-events-none absolute z-[90] overflow-hidden bg-black/[0.05] dark:bg-white/10" style={{ display: 'none' }}>
      {/* 底下垫一张 canvas 画的同一张缩略图(见 PaintedThumb):手机 Safari 新插进来的 <img> 动画开头有时没画出来,封面是白的 */}
      {face.cover?.crop ? (
        <FaceCover crop={face.cover.crop} paint />
      ) : (
        <>
          {face.cover && <PaintedThumb src={face.cover.thumb} />}
          {face.cover && <img decoding="async" src={face.cover.thumb} alt="" draggable={false} className="relative h-full w-full object-cover" />}
        </>
      )}
      <span data-cover-label className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/45 to-transparent font-medium text-white">
        {face.name}
      </span>
    </div>
  )
}
