import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Glass } from 'konsta/react'
import type { AlbumSummary } from '../../../api/types'
import { softShadow } from '../../glassStyle'
import { AlbumRowFace } from './AlbumRow'
import { AlbumFace, type LongPressInfo, type OpenFrom } from './AlbumTile'
import { MenuDivider, MenuRow } from '../shared/Overlays'
import { EditSquareIcon, PinIcon, PlusIcon, TrashIcon, UnpinIcon } from '../../icons'
import { PREVIEW_BOTTOM, PREVIEW_GAP, PREVIEW_TOP, centerPreview, previewEdges, useHideOrigin, usePreviewEnter } from '../../common/previewLayout'
import { tapProps } from '../../common/tap'

/** pill:长按的是 Media Types / Utilities 的长条,浮起来的是长条本身(图标 + 名字),不是封面 */
export type CtxTarget = LongPressInfo & { album: AlbumSummary; pill?: ReactNode }
/** 自定义的菜单行(人物封面:人物菜单);divider = 这一行上面有分隔线 */
export type CtxRow = { label: string; icon?: ReactNode; danger?: boolean; divider?: boolean; run: () => void }

const MENU_W = 270
const PAD = 12 // 菜单上下内边距
const ROW = 48
const DIV = 9

/**
 * 长按相册封面出来的菜单(照苹果):背景稍微变暗,封面原地放大一点,菜单永远在封面下面;原来的封面留成空位。
 * - 封面左右被切掉一块(横着滚动那排的最右边):往左 / 右平移到完整露出来;上下不动
 * - 菜单左右:封面在屏幕正中间就居中,偏左和封面左边对齐,偏右和封面右边对齐(整行一律左对齐)
 * - 菜单在下面放不下:封面只往上移,连同菜单一起放到屏幕中间的高度(左右还是上面说的位置)
 * 封面等缩略图解码好了才浮起来(见 usePreviewEnter),飞的过程中不会是空的。Add Photos / Edit Title and Photos / Delete Album / Pin(已固定是红色的 Unpin)。
 * Pinned 里的智能集合(Favorites、Videos……)只有一行 Unpin
 */
export default function AlbumContextMenu({
  target,
  onClose,
  onAddPhotos,
  onEdit,
  onDelete,
  deleteLabel = 'Delete Album',
  pinned,
  onTogglePin,
  onOpen,
  origin,
  z,
  rows,
}: {
  target: CtxTarget | null
  /** 点浮起来的封面:进相册(从封面现在的位置放大出来);Add to Album 里是把照片加进这个相册 */
  onOpen?: (a: AlbumSummary, from: OpenFrom) => void
  onClose: () => void
  /** 下面三个都不给:只浮起封面,不出菜单(Add to Album 里的长按预览) */
  onAddPhotos?: (a: AlbumSummary) => void
  onEdit?: (a: AlbumSummary) => void
  onDelete?: (a: AlbumSummary) => void
  /** 删除那一行的字(旅行是 Delete Trip:只有这一行) */
  deleteLabel?: string
  /** 现在是不是已经固定在 Pinned 里(决定是 Pin 还是 Unpin) */
  pinned?: boolean
  /** 不给就没有 Pin / Unpin 这一行 */
  onTogglePin?: (a: AlbumSummary) => void
  /** 原来那个封面的选择器(浮起来时留成空位);默认是相册页 / 首页上的封面 */
  origin?: (album: AlbumSummary) => string
  /** [暗罩, 封面和菜单] 的 z-index。不给:在标题栏 / 标签栏(z-30)上下,跟着外框换层(见 chrome.ts);在 sheet 里用时给一个比 sheet 高的,不管外框 */
  z?: [number, number]
  /** 给了就只显示这些行(人物封面长按:人物菜单),不显示相册的那几行 */
  rows?: CtxRow[]
}) {
  const floating = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  // 上下要让开标题栏、标签栏(放大后不压在它们上面)
  const [edges, setEdges] = useState({ top: PREVIEW_TOP, bottom: PREVIEW_BOTTOM })
  useLayoutEffect(() => {
    if (target && layer.current) setEdges(previewEdges(layer.current))
  }, [target])
  const { ready, on, leaving, dismiss } = usePreviewEnter(target, floating, !z)
  // 点空白处 / Pin:封面缩回原位、菜单和暗罩淡掉,动画完了再真正关掉
  const close = () => dismiss(onClose, 220)
  // 浮起来的那张显示出来的同一帧,原来的封面(列表视图是整行)留成空位
  useHideOrigin(target && ready && (on || leaving) ? origin ? origin(target.album) : (target.row ? `[data-album-row="${CSS.escape(target.album.id)}"]` : `[data-album-tile="${CSS.escape(target.album.id)}"]`) : null)
  if (!target) return null
  const albumRows = !!(onAddPhotos || onEdit) // 相册:Add Photos、Edit、Delete 三行
  const upper = albumRows || !!onDelete
  const menu = rows ? rows.length > 0 : upper || !!onTogglePin
  // 内边距 + 相册的三行和一条分隔线(旅行只有 Delete 一行) + (分隔线 +) Pin 一行;自定义的行按行数和分隔线算
  const menuH = rows ? PAD + rows.length * ROW + rows.filter((r, i) => i > 0 && r.divider).length * DIV : menu ? PAD + (albumRows ? DIV + 3 * ROW : onDelete ? ROW : 0) + (onTogglePin ? (upper ? DIV : 0) + ROW : 0) : 0

  const { rect, album, radius, font, label, row, pill } = target
  const W = window.innerWidth
  const H = window.innerHeight
  // 浮起来的封面(整行)从中心放大到 1.05 倍;下面按放大后的边算。
  // 封面太大(连同菜单在标题栏和标签栏之间放不下)就缩小到正好放得下:不然它会一直压着标题栏 / 标签栏,只能和它们交叉
  const fitH = (H - edges.top - edges.bottom - (menu ? PREVIEW_GAP : 0) - menuH) / rect.height
  const fitW = row ? Infinity : (W - 32) / rect.width
  const S = Math.max(0.3, Math.min(1.05, fitH, fitW))
  const sw = rect.width * S
  const sh = rect.height * S
  const sl = rect.left - (sw - rect.width) / 2
  const st = rect.top - (sh - rect.height) / 2
  // 左右:被切掉就平移进来,左右各留 16(比屏幕还宽的整行就居中)
  const M = 16
  const tl = sw > W - 2 * M ? (W - sw) / 2 : Math.min(Math.max(sl, M), W - M - sw)
  // 上下:原地;顶上被标题栏挡住一点就往下挪到露出来;菜单在下面放不下就只往上移,封面连同菜单放到屏幕中间的高度
  const stay = Math.max(st, edges.top)
  const tt = stay + sh + PREVIEW_GAP + menuH <= H - edges.bottom ? stay : centerPreview(W, H, sw, sh, menu ? MENU_W : 0, menuH, edges).top
  // 菜单:封面在正中间就居中,偏左和封面左边对齐,偏右和封面右边对齐(整行一律左对齐)
  const cx = tl + sw / 2
  const align = row ? 'left' : Math.abs(cx - W / 2) < W * 0.12 ? 'center' : cx < W / 2 ? 'left' : 'right'
  const rawLeft = align === 'left' ? tl : align === 'right' ? tl + sw - MENU_W : cx - MENU_W / 2
  const menuLeft = Math.min(Math.max(rawLeft, 8), W - MENU_W - 8)
  const menuTop = tt + sh + PREVIEW_GAP
  // 浮起来:平移到位再放大
  const lift = on ? `translate(${tl - sl}px, ${tt - st}px) scale(${S})` : 'none'
  const open = (e: React.MouseEvent) => {
    if (!onOpen) return
    e.stopPropagation()
    onClose()
    onOpen(album, { rect: new DOMRect(tl, tt, row ? sh : sw, sh), radius: radius * S })
  }
  // 点菜单里的按钮:同样先缩回原位,动画完了再关掉、执行操作
  const run = (fn?: (a: AlbumSummary) => void) => () =>
    dismiss(() => {
      onClose()
      fn?.(album)
    }, 220)

  return (
    <>
    {/* 背景只是稍微暗一点(像 iOS 的上下文菜单),不模糊。在标题栏 / 标签栏(z-30)下面;点它(包括点标题栏、标签栏的位置)关掉 */}
    <div className="fixed inset-0 select-none" style={{ zIndex: z?.[0] ?? 28, WebkitTouchCallout: 'none' }} {...tapProps(close)} onContextMenu={(e) => e.preventDefault()}>
      <div className={`absolute inset-0 bg-black/20 transition-opacity duration-200 dark:bg-black/35 ${on ? 'opacity-100' : 'opacity-0'}`} />
    </div>
    {/* 浮起来的封面和菜单:起步时在标题栏 / 标签栏下面,离开它们的范围才升上来(见 chrome.ts、usePreviewEnter)。
        z-45 必须放在 class 上:换层时 chrome.ts 写 / 清的是 style.zIndex,清掉后要落回 45(写在 style 上就会被清成 auto,压到暗罩下面) */}
    <div ref={layer} data-preview-layer className={`pointer-events-none fixed inset-0 select-none ${z ? '' : 'z-[45]'}`} style={{ zIndex: z?.[1], WebkitTouchCallout: 'none' }} onContextMenu={(e) => e.preventDefault()}>
      {/* 浮起来的:网格 / 首页是封面,列表视图是整行;在原位置放大一点。缩略图解码好之前先藏着(原来的封面还在原位) */}
      {pill ? (
        <div
          ref={floating}
          data-fly
          onClick={open}
          // 起步时和原来的长条一样是浅灰(页面上的 5% 黑),浮起来的同时慢慢变白,不会一按下就突然一块白
          className={`sq-8 pointer-events-auto absolute flex cursor-pointer items-center gap-3 px-3 text-[17px] text-black transition-[transform,box-shadow,background-color] duration-200 will-change-transform dark:text-white ${on ? 'bg-white shadow-[0_12px_40px_rgba(0,0,0,0.3)] dark:bg-neutral-800' : 'bg-[#f2f2f2] shadow-[0_12px_40px_rgba(0,0,0,0)] dark:bg-[#1a1a1a]'}`}
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, transform: lift, visibility: ready ? undefined : 'hidden' }}
        >
          {pill}
        </div>
      ) : row ? (
        <div
          ref={floating}
          data-fly
          onClick={open}
          className={`pointer-events-auto absolute flex cursor-pointer items-center bg-white pr-4 transition-[transform,box-shadow] duration-200 will-change-transform dark:bg-neutral-900 ${on ? 'shadow-[0_12px_40px_rgba(0,0,0,0.3)]' : 'shadow-[0_12px_40px_rgba(0,0,0,0)]'}`}
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, borderRadius: radius, transform: lift, visibility: ready ? undefined : 'hidden' }}
        >
          <AlbumRowFace album={album} paint />
        </div>
      ) : (
        <div ref={floating} data-fly onClick={open} className="pointer-events-auto absolute cursor-pointer transition-transform duration-200 will-change-transform" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, transform: lift, visibility: ready ? undefined : 'hidden' }}>
          {/* 阴影单独一层、封面也单独一层(translateZ):这一层在外框上下换层(z-index 变)时手机 Safari 会重建合成层,
              没有自己图层的名字、渐变和阴影会被重画,掉一帧(封面图是 canvas,不受影响),看起来名字和阴影闪一下 */}
          {/* 阴影跟着浮起来淡入;缩回去时一开始就淡掉(比缩回快一点),不然封面已经落回原位、阴影还在,最后才一下子没了 */}
          <div aria-hidden className="absolute inset-0" style={{ borderRadius: radius, boxShadow: '0 12px 40px rgba(0,0,0,0.35)', transform: 'translateZ(0)', opacity: on ? 1 : 0, transition: on ? 'opacity 200ms ease-out' : 'opacity 140ms ease-out' }} />
          <AlbumFace album={album} radius={radius} font={font} label={label !== false} paint style={{ width: '100%', height: '100%', transform: 'translateZ(0)' }} />
        </div>
      )}
      {menu && (
      <Glass
        data-fly
        highlight={false}
        className={`pointer-events-auto absolute rounded-[26px] p-1.5 text-black transition duration-200 dark:text-white ${softShadow} ${on ? 'scale-100 opacity-100' : 'scale-90 opacity-0'}`}
        style={{ left: menuLeft, top: menuTop, width: MENU_W, transformOrigin: `top ${align}` }}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        {rows?.map((r, i) => (
          <div key={r.label}>
            {i > 0 && r.divider && <MenuDivider />}
            <MenuRow label={r.label} icon={r.icon} danger={r.danger} onClick={run(r.run)} />
          </div>
        ))}
        {!rows && albumRows && (
          <>
            <MenuRow label="Add Photos" icon={<PlusIcon />} onClick={run(onAddPhotos)} />
            <MenuDivider />
            <MenuRow label="Edit Title and Photos" icon={<EditSquareIcon />} onClick={run(onEdit)} />
          </>
        )}
        {!rows && onDelete && <MenuRow label={deleteLabel} icon={<TrashIcon />} danger onClick={run(onDelete)} />}
        {!rows && upper && onTogglePin && <MenuDivider />}
        {!rows && onTogglePin && (pinned ? <MenuRow label="Unpin" icon={<UnpinIcon />} danger onClick={run(onTogglePin)} /> : <MenuRow label="Pin" icon={<PinIcon />} onClick={run(onTogglePin)} />)}
      </Glass>
      )}
    </div>
    </>
  )
}
