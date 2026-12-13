import type { CSSProperties } from 'react'
import FaceCover from '../../common/FaceCover'
import type { AlbumSummary } from '../../../api/types'
import { EMPTY_COVER } from '../shared/sheet'
import { HeartIcon } from '../../icons'
import { useLongPress } from '../../common/useLongPress'
import PaintedThumb from '../../common/PaintedThumb'
import MapCover from '../../map/MapCover'
import { SIZE, type TileSize } from './tileSize'

export type { TileSize } from './tileSize'

/** 长按时交给菜单的信息:被按的封面在屏幕上的位置(菜单据此摆放)、圆角、字号;label=false 表示浮起来的封面上不显示名字(列表视图的小缩略图) */
export type LongPressInfo = { rect: DOMRect; radius: number; font: number; label?: boolean; /** 列表视图:浮起来的是整行(封面 + 名字 + 数量),不只是封面 */ row?: boolean }

const NO_CALLOUT: CSSProperties = { WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' }

/** 封面 + 左下角的名字。没有封面(空相册)时是浅灰底加一个相册图案。
 *  长按菜单里的"悬浮封面"、查看器里的 Add to Album 也用它。label=false 不显示名字;wrap=true 名字最多两行 */
export function AlbumFace({ album, radius, font, label = true, wrap = false, paint = false, style }: { album: AlbumSummary; radius: number; font: number; label?: boolean; wrap?: boolean; /** 长按浮起来的那张:底下垫一张立刻有画面的缩略图(见 PaintedThumb) */ paint?: boolean; style?: CSSProperties }) {
  const isMap = album.id === 'map'
  return (
    <div
      className={`sq relative overflow-hidden ${isMap ? '' : album.cover ? 'bg-black/[0.05] dark:bg-white/10' : EMPTY_COVER}`}
      style={{ '--r': `${radius}px`, ...style } as CSSProperties}
    >
      {/* Pinned 里的 Map:封面是一张地图,画好之前是灰色占位(地图画好后底下什么都不垫,圆角边上不会透出一圈浅色) */}
      {isMap ? (
        <MapCover coverId={album.cover?.id} />
      ) : (
        <>
          {album.cover?.crop ? (
            <FaceCover crop={album.cover.crop} paint={paint} />
          ) : (
            <>
              {paint && album.cover && <PaintedThumb src={album.cover.thumb} />}
              {album.cover && <img src={album.cover.thumb} alt="" draggable={false} decoding="async" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />}
            </>
          )}
        </>
      )}
      {/* 名字为空的(精选那一排的单张照片)不画名字和阴影 */}
      {label && (album.name || album.favorite) && (
        <span className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/45 to-transparent pt-8 pb-3 pl-3.5 font-medium text-white ${album.favorite ? 'pr-9' : 'pr-3.5'} ${wrap ? 'line-clamp-2 leading-tight break-all' : 'truncate'}`} style={{ fontSize: font, transform: paint ? 'translateZ(0)' : undefined }}>
          {album.name}
          {album.subtitle && <span className="block truncate font-normal opacity-85" style={{ fontSize: Math.round(font * 0.8) }}>{album.subtitle}</span>}
        </span>
      )}
      {/* 收藏的人:右下角一个白色爱心(和照片网格里收藏的标记同一个样子;名字在左下角) */}
      {label && album.favorite && (
        <HeartIcon filled size={Math.round(font * 0.95)} className="pointer-events-none absolute right-3 bottom-3 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.6)]" />
      )}
    </div>
  )
}

/** 相册封面:点一下 onOpen;按住不动 0.4 秒 onLongPress(带封面在屏幕上的位置) */
/** 点开相册时交给相册页的:封面在屏幕上的位置和圆角(相册页从这里放大出来,返回时缩回这里) */
export type OpenFrom = { rect: DOMRect; radius: number; /** 封面左下角名字的字号(列表视图的小缩略图没有名字,不传):相册页缩回 / 放大时盖着的封面图上也画同样的名字和渐变阴影 */ font?: number }

export default function AlbumTile({ album, size, onOpen, onLongPress }: { album: AlbumSummary; size: TileSize; onOpen: (from: OpenFrom) => void; onLongPress: (info: LongPressInfo) => void }) {
  const s = SIZE[size]
  const press = useLongPress((el) => onLongPress({ rect: el.getBoundingClientRect(), radius: s.radius, font: s.font }), (el) => onOpen({ rect: el.getBoundingClientRect(), radius: s.radius, font: s.font }))
  return (
    <button type="button" className={`block shrink-0 self-start text-left ${size === 'fill' ? 'aspect-square w-full' : ''}`}
      // 横向滚动的一排里,按钮会被 flex 拉伸、aspect-ratio 不管用,所以宽和高都明确写成同一个值(正方形)
      style={{ width: s.w, height: s.w, ...NO_CALLOUT }}
      data-album-tile={album.id}
      data-radius={s.radius}
      data-font={s.font}
      {...press}
    >
      <AlbumFace album={album} radius={s.radius} font={s.font} style={{ width: '100%', height: '100%' }} />
    </button>
  )
}

/** Add to Album / Add to Person 里的一格:点一下选它;按住 0.4 秒浮起封面(长按菜单找它用 data-pick-tile) */
export function PickTile({ album, onTap, onLongPress, label = `Add to ${album.name}` }: { album: AlbumSummary; onTap: () => void; onLongPress: (info: LongPressInfo) => void; /** 读屏念的名字;默认是选相册用的 "Add to 名字" */ label?: string }) {
  const press = useLongPress((el) => onLongPress({ rect: el.getBoundingClientRect(), radius: PICK_R, font: PICK_FONT }), onTap)
  return (
    <button type="button" data-pick-tile={album.id} className="aspect-square text-left" aria-label={label} style={NO_CALLOUT} {...press}>
      <AlbumFace album={album} radius={PICK_R} font={PICK_FONT} wrap style={{ width: '100%', height: '100%' }} />
    </button>
  )
}
const PICK_R = 18
const PICK_FONT = 15
