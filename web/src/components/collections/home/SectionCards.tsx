import type { MouseEvent, ReactNode } from 'react'
import { CheckIcon } from '../../icons'
import { useLongPress } from '../../common/useLongPress'
import { pillTile, type Pill } from './sections'
import type { OpenFrom } from '../albums/AlbumTile'
import { pageW } from '../albums/tileSize'
const PILL_R = 8

/** 灰色空状态卡片:左上角灰色图标,左下角标题和说明(和苹果相册里的 "No Trips Available" 一样) */
export function EmptyCard({ icon, heading, text }: { icon: ReactNode; heading: string; text: string }) {
  return (
    <div className="sq-22 mx-6 flex h-[172px] flex-col justify-between bg-black/[0.05] p-6 dark:bg-white/10">
      <span className="text-black/20 dark:text-white/20">{icon}</span>
      <div>
        <p className="text-[17px] leading-tight font-semibold text-black/40 dark:text-white/40">{heading}</p>
        <p className="mt-1 text-[15px] leading-snug text-black/35 dark:text-white/35">{text}</p>
      </div>
    </div>
  )
}

/** 横条每列 3 个,先排满一列再排下一列,多了往右横着滑(和苹果相册一样:一列占页宽 57.5%,右边露出下一列,停下时对齐到列);
 *  名字太长就截断("Screen Recor…")。尺寸量自苹果相册录屏:高 36、列间距 12、行间距 8、连续圆角半径 8。
 *  onPick(Pinned 的选集合页):能选的(canPick)点了就选,不能选的灰掉;picked = 已经固定了,右边打勾、点了没反应 */
export function PillGrid({ pills, onPick, canPick, picked, onOpen, onLongPress, pad = 'px-6' }: { pills: Pill[]; /** 左右边距(搜索页是 px-5) */ pad?: string; onPick?: (label: string) => void; canPick?: (label: string) => boolean; picked?: (label: string) => boolean; onOpen?: (label: string, from: OpenFrom) => void; /** 长按长条:浮起来出菜单(Pin / Unpin) */ onLongPress?: (pill: Pill, from: OpenFrom) => void }) {
  return (
    <div data-hscroll className={`grid grid-flow-col grid-rows-3 gap-x-3 gap-y-2 overflow-x-auto overscroll-x-contain ${pad} [&::-webkit-scrollbar]:hidden`} style={{ gridAutoColumns: pageW(57.5, 374), scrollbarWidth: 'none' }}>
      {pills.map((p) => {
        const off = !!onPick && !canPick?.(p.label)
        const on = !!picked?.(p.label)
        if (!onPick && onOpen && onLongPress) return <PressPill key={p.label} pill={p} onOpen={onOpen} onLongPress={onLongPress} />
        const act = !onPick && onOpen ? (e: MouseEvent<HTMLButtonElement>) => onOpen(p.label, { rect: e.currentTarget.getBoundingClientRect(), radius: PILL_R }) : undefined
        const tap = onPick && !off ? () => onPick(p.label) : act
        return (
          <button
            key={p.label}
            data-album-tile={onOpen ? pillTile(p.label) : undefined}
            data-radius={PILL_R}
            data-cover-clone
            type="button"
            disabled={!tap}
            onClick={tap}
            className={`${PILL_CLASS} disabled:cursor-default ${off ? 'opacity-40' : ''}`}
          >
            <PillFace pill={p} />
            {on && (
              <span className="text-primary shrink-0">
                <CheckIcon size={18} />
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

const PILL_CLASS = 'sq-8 flex h-9 min-w-0 items-center gap-3 bg-black/[0.05] px-3 text-left text-[17px] text-black dark:bg-white/10 dark:text-white'
const NO_CALLOUT = { WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' } as const

/** 长条里面:灰色图标 + 名字 */
export function PillFace({ pill }: { pill: Pill }) {
  return (
    <>
      <span className="shrink-0 text-black/45 dark:text-white/45">{pill.icon}</span>
      <span className="min-w-0 flex-1 truncate">{pill.label}</span>
    </>
  )
}

/** 首页上的长条:点一下打开,长按浮起来出菜单 */
function PressPill({ pill, onOpen, onLongPress }: { pill: Pill; onOpen: (label: string, from: OpenFrom) => void; onLongPress: (pill: Pill, from: OpenFrom) => void }) {
  const press = useLongPress(
    (el) => onLongPress(pill, { rect: el.getBoundingClientRect(), radius: PILL_R }),
    (el) => onOpen(pill.label, { rect: el.getBoundingClientRect(), radius: PILL_R }),
  )
  return (
    <button type="button" data-album-tile={pillTile(pill.label)} data-radius={PILL_R} data-cover-clone className={PILL_CLASS} style={NO_CALLOUT} {...press}>
      <PillFace pill={pill} />
    </button>
  )
}
