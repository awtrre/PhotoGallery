import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Glass } from 'konsta/react'
import type { Item } from '../../api/types'
import { type TileRect } from '../PhotoGrid'
import { FavoriteBadge } from '../common/FavoriteBadge'
import { CheckBadge } from '../common/CheckBadge'
import { tapProps } from '../common/tap'
import { AddToAlbum, AllItemsIcon, ArchiveIcon, Copy, NotPersonIcon, HeartIcon, PhotoIcon, Share, TrashIcon } from '../icons'
import { softShadow } from '../glassStyle'
import { MenuDivider, MenuRow } from '../collections/shared/Overlays'
import PaintedThumb from '../common/PaintedThumb'
import { VIEWER_OPENED, VIEWER_START } from '../viewer/motion'
import { PREVIEW_BOTTOM, PREVIEW_GAP, PREVIEW_TOP, centerPreview, previewEdges, useHideOrigin, usePreviewEnter } from '../common/previewLayout'
import { useLatest } from '../../hooks/useLatest'

/** library = 瀑布流 / 搜索结果,album = 相册里面:都是第一行并排放 分享 / 收藏 / 归档,下面一行一项(有哪几项看传了哪些);preview = 只把照片放大,没有选项(选照片页) */
export type PhotoMenuVariant = 'library' | 'album' | 'preview'

export type PhotoMenuActions = {
  /** 复制到剪贴板(视频没有) */
  copy?: () => void
  share: () => void
  favorite: () => void
  archive: () => void
  addToAlbum: () => void
  /** 相册、搜索结果里才有:在瀑布流里把它显示出来;相册里才有:设为相册封面 / 移出相册 */
  showInLibrary?: () => void
  makeKey?: () => void
  removeFromAlbum?: () => void
  /** removeFromAlbum 那一行的字(精选里是 Remove from Featured) */
  removeLabel?: string
}

/** radius:被按的那格的圆角(首页精选那一排是封面的大圆角),浮起来从这个圆角开始变,不会一按下就跳一下 */
export type PhotoMenuTarget = { item: Item; rect: DOMRect; radius?: number }

const MENU_W = 280
const ROW = 48
const PAD = 12
const DIV = 9
const TOP_ROW = 72

/** 一行一项的那几行:没传的那项不显示(视频没有 Copy,智能集合里没有 Remove from Album) */
const count = (xs: unknown[]) => xs.filter(Boolean).length
const listRows = (a: PhotoMenuActions | null) => (a ? count([a.copy, a.showInLibrary, a.makeKey, a.addToAlbum, a.removeFromAlbum]) : 5)
const menuHeight = (v: PhotoMenuVariant, a: PhotoMenuActions | null) => (v === 'preview' ? 0 : PAD + TOP_ROW + DIV + listRows(a) * ROW)

/** 并排的三个按钮之一(图标在上、文字在下) */
/** 把框的四条边对齐到物理像素(宽高由对齐后的右边、下边减出来,不单独取整) */
function snapBox(b: { left: number; top: number; width: number; height: number }) {
  const d = window.devicePixelRatio || 1
  const px = (v: number) => Math.round(v * d) / d
  const left = px(b.left)
  const top = px(b.top)
  return { left, top, width: px(b.left + b.width) - left, height: px(b.top + b.height) - top }
}

export function TopButton({ icon, label, danger, onClick }: { icon: ReactNode; label: string; danger?: boolean; onClick: () => void }) {
  return (
    <button type="button" {...tapProps(onClick)} className={`flex h-[72px] flex-1 flex-col items-center justify-center gap-1 sq-16 text-[15px] font-medium active:bg-black/5 dark:active:bg-white/10 ${danger ? 'text-[#ff3b30]' : ''}`}>
      {icon}
      {label}
    </button>
  )
}

/**
 * 长按照片弹出的菜单(照 iOS):背景只是稍微暗一点,照片从原位置放大、飞到屏幕中间,菜单贴在照片下面(摆法见 previewLayout,
 * 照片先在原位置藏着,等缩略图解码好了才开始飞,同一帧原来的格子留成空位(照查看器打开照片的做法,见 usePreviewEnter);
 * 预览图加载好了再盖上去。图标和文字都是普通颜色(没有红色)。
 * 坐标按它自己所在的容器算(在带动画的 sheet 里 fixed 也是相对 sheet 的),所以放在哪里都对得上
 */
export default function PhotoContextMenu({ target, variant, actions, onClose, onOpen, onPick, picked = false }: { target: PhotoMenuTarget | null; variant: PhotoMenuVariant; actions: PhotoMenuActions | null; onClose: () => void; /** 点放大的照片:打开查看器(从照片现在的位置飞过去) */ onOpen?: (item: Item, from: TileRect) => void; /** preview(选照片页)里点放大的照片:选中它 */ onPick?: (item: Item) => void; /** 这张已经勾上了:放大的照片上也有蓝勾 */ picked?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<DOMRect | null>(null)
  const [edges, setEdges] = useState({ top: PREVIEW_TOP, bottom: PREVIEW_BOTTOM })
  const floating = useRef<HTMLDivElement>(null)
  const [sharp, setSharp] = useState(false) // 预览图加载好了没有(没好之前只显示缩略图)
  // 点放大的照片打开查看器:opening = 已经叫查看器打开、它还在等缩略图解码(这期间预览和暗罩原样留着,不露出后面的页面);
  // launched = 查看器的照片已经起飞,浮起来的这张藏掉,暗罩和菜单留到查看器打开的动画走完(背景完全盖住)再关
  const [opening, setOpening] = useState<'no' | 'opening' | 'launched'>('no')
  const stopWaiting = useRef(() => {})
  const [prevTarget, setPrevTarget] = useState(target)
  const [fav, setFav] = useState<boolean | null>(null) // 菜单里点了收藏 / 取消收藏:缩回格子的照片上马上画上(去掉)小爱心
  const [picking, setPicking] = useState(false) // 选照片页:点了放大的照片,勾已经改了、正等着缩回去(再点不算)
  if (target !== prevTarget) {
    setPrevTarget(target)
    setSharp(false)
    setOpening('no')
    setFav(null)
    setPicking(false)
  }
  const onCloseRef = useLatest(onClose)

  useLayoutEffect(() => {
    setBox(target ? (root.current?.getBoundingClientRect() ?? null) : null)
    if (target && root.current) setEdges(previewEdges(root.current)) // 让开标题栏、标签栏
  }, [target])
  useEffect(() => {
    if (opening === 'no') return
    if (opening === 'launched') {
      const done = () => onCloseRef.current()
      window.addEventListener(VIEWER_OPENED, done)
      const t = window.setTimeout(done, 1200)
      return () => {
        window.removeEventListener(VIEWER_OPENED, done)
        window.clearTimeout(t)
      }
    }
    // 等起飞的监听在点的那一下就挂好了(见 onClick):缩略图现成时查看器在自己的 layout effect 里同步起飞,比这里的 effect 早
    const t = window.setTimeout(() => onCloseRef.current(), 1000) // 查看器没起来(比如出错)也别一直挂着
    return () => {
      window.clearTimeout(t)
      stopWaiting.current()
    }
  }, [opening, onCloseRef])
  // 量好容器、浮起来的照片挂上之后才开始等它的缩略图解码
  const { ready, on, leaving, dismiss } = usePreviewEnter(box ? target : null, floating)
  // 点空白处:照片沿原路缩回格子、菜单和暗罩淡掉,动画完了再真正关掉
  const close = () => dismiss(onClose, 260)
  useHideOrigin(target && ready && (on || leaving) ? `[data-photo-tile="${CSS.escape(target.item.id)}"]` : null)

  if (!target) return null
  const { item, rect } = target
  const tappable = variant === 'preview' ? !!onPick : !!onOpen
  // 点菜单里的按钮:和点空白处一样先让照片缩回格子,动画完了再关掉、执行操作
  const run = (fn?: () => void) => () =>
    dismiss(() => {
      onClose()
      fn?.()
    }, 260)
  // Copy:要在这次点击里就写剪贴板(Safari 过了这个手势就不让写),写完再和别的按钮一样收起
  const runNow = (fn: () => void) => () => {
    fn()
    run()()
  }

  // ----- 几何:全部换算成相对容器的坐标 -----
  let photo = { left: 0, top: 0, width: 0, height: 0 }
  let menu = { left: 0, top: 0, originX: 'center', originY: 'top' }
  if (box) {
    const W = box.width
    const H = box.height
    const mh = menuHeight(variant, actions)
    const aspect = item.width && item.height ? item.width / item.height : rect.width / rect.height
    const availH = H - edges.top - edges.bottom - (mh ? mh + PREVIEW_GAP : 0)
    const h = Math.max(120, Math.min(availH, (W - 56) / aspect, H * 0.62))
    const w = h * aspect
    if (variant === 'preview') {
      photo = { left: (W - w) / 2, top: edges.top + (H - edges.top - edges.bottom - h) / 2, width: w, height: h }
    } else {
      // 照片和菜单一整块放到屏幕中间(和长按相册封面一样)
      const at = centerPreview(W, H, w, h, MENU_W, mh, edges)
      photo = { left: at.left, top: at.top, width: w, height: h }
      menu = { left: at.menuLeft, top: at.menuTop, originX: 'center', originY: 'top' }
    }
  }
  // 从被按的那张的位置长出来
  const start = box ? { left: rect.left - box.left, top: rect.top - box.top, width: rect.width, height: rect.height } : photo
  // 停下来时四条边都对齐到物理像素:边落在像素中间时,那一行像素外框的底色和图片各盖一部分,底色会透出来,照片边上一条细浅线
  //(放大途中 CSS 过渡算出来的还是小数,会闪一下;试过逐帧对齐,手机上更卡,不值得)
  const g = snapBox(on ? photo : start)

  return (
    <>
    {/* 背景只是稍微暗一点,不模糊。在标题栏 / 标签栏(z-30)下面,它们不跟着变暗;点它(包括点标题栏、标签栏的位置)关掉 */}
    {/* 手指抬起就关(tapProps):刚弹出来的层 iOS 有时不补 click,第一下点了没反应 */}
    <div className="fixed inset-0 z-[28] select-none" style={{ WebkitTouchCallout: 'none' }} {...tapProps(close)} onContextMenu={(e) => e.preventDefault()}>
      <div className={`absolute inset-0 bg-black/20 transition-opacity duration-200 dark:bg-black/35 ${on ? 'opacity-100' : 'opacity-0'}`} />
    </div>
    {/* 浮起来的照片和菜单:起步时在标题栏 / 标签栏下面,飞出它们的范围才升上来(见 chrome.ts、usePreviewEnter) */}
    <div ref={root} data-preview-layer className="pointer-events-none fixed inset-0 z-[50] select-none" style={{ WebkitTouchCallout: 'none' }} onContextMenu={(e) => e.preventDefault()}>
      {box && (
        <>
          {/* 一层一层盖上去:最底下是和格子一样的灰色占位(网络很差、缩略图还没到时先用它占着),
              上面是 canvas 画的缩略图(见 PaintedThumb:手机 Safari 新插进来的 <img> 有时第一下没画出来,这时看到的是它),
              再上面是缩略图 <img>,最上面是预览图(完整加载好才显示) */}
          <div
            ref={floating}
            data-fly
            className={`${tappable ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'} absolute overflow-hidden bg-neutral-200 will-change-transform dark:bg-neutral-900`}
            // 手指抬起就算点(tapProps):iOS 判断"点下去时页面有东西冒出来"(比如预览图刚加载好淡入)就把这一下当成悬停,不发 click,
            // 看起来就是点了打不开 / 勾不上。网格格子不这么做:手指按住停下滚动再抬起,iOS 不算点,tapProps 会算
            // eslint-disable-next-line react-hooks/refs -- 只在点到时调用,不是在渲染时读 ref
            {...tapProps(() => {
              if (!box) return
              if (variant === 'preview') {
                // 选照片页:放大的照片上先打上勾(或去掉),停一下再缩回格子
                if (!onPick || picking) return
                setPicking(true)
                onPick(item)
                window.setTimeout(close, 250)
                return
              }
              if (!onOpen || opening !== 'no') return
              setOpening('opening')
              const launch = () => setOpening((o) => (o === 'opening' ? 'launched' : o))
              window.addEventListener(VIEWER_START, launch, { once: true })
              stopWaiting.current = () => window.removeEventListener(VIEWER_START, launch)
              onOpen(item, { x: box.left + photo.left, y: box.top + photo.top, w: photo.width, h: photo.height, r: 22 })
            })}
            style={{
              ...g,
              visibility: ready && opening !== 'launched' ? undefined : 'hidden',
              borderRadius: on ? 22 : (target.radius ?? 6),
              boxShadow: on ? '0 14px 44px rgba(0,0,0,0.38)' : 'none',
              transition: 'left 260ms cubic-bezier(0.22,1,0.36,1), top 260ms cubic-bezier(0.22,1,0.36,1), width 260ms cubic-bezier(0.22,1,0.36,1), height 260ms cubic-bezier(0.22,1,0.36,1), border-radius 260ms ease, box-shadow 260ms ease',
            }}
          >
            {/* 预览图完整加载好再盖到缩略图上(没好之前不显示,免得只画了一半) */}
            <PaintedThumb src={item.thumb} />
            <img src={item.thumb} alt="" draggable={false} decoding="sync" className="absolute inset-0 h-full w-full object-cover" />
            <img
              src={item.preview}
              alt=""
              draggable={false}
              ref={(el) => {
                if (el?.complete && el.naturalWidth && !sharp) setSharp(true)
              }}
              onLoad={() => setSharp(true)}
              className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-150 ${sharp ? 'opacity-100' : 'opacity-0'}`}
            />
            {leaving && (fav ?? item.favorite) && <FavoriteBadge />}
            {picked && <CheckBadge big={on} />}
          </div>
          {variant !== 'preview' && actions && (
            <Glass
              data-fly
              highlight={false}
              className={`pointer-events-auto absolute rounded-[26px] p-1.5 text-black transition duration-200 dark:text-white ${softShadow} ${on ? 'scale-100 opacity-100' : 'scale-90 opacity-0'}`}
              style={{ left: menu.left, top: menu.top, width: MENU_W, transformOrigin: `${menu.originX} ${menu.originY}` }}
              onClick={(e: React.MouseEvent) => e.stopPropagation()}
            >
              <>
                  <div className="flex">
                    <TopButton icon={<Share size={26} />} label="Share" onClick={run(actions.share)} />
                    <TopButton icon={<HeartIcon size={26} filled={item.favorite} />} label={item.favorite ? 'Unfavorite' : 'Favorite'} onClick={() => {
                      // 缩回去的照片上马上有 / 没有小爱心;真正改等照片缩回格子再做(和别的按钮一样):
                      // 在 Favorites 里取消收藏时先缩回去,这张再消失、后面的往前补,不会一边缩一边挤
                      setFav(!item.favorite)
                      run(actions.favorite)()
                    }} />
                    <TopButton icon={<ArchiveIcon size={26} />} label={item.archived ? 'Unarchive' : 'Archive'} danger={!item.archived} onClick={run(actions.archive)} />
                  </div>
                  <MenuDivider />
                  {actions.copy && <MenuRow label="Copy" icon={<Copy size={24} />} onClick={runNow(actions.copy)} />}
                  {actions.showInLibrary && <MenuRow label="Show in All Photos" icon={<AllItemsIcon size={24} />} onClick={run(actions.showInLibrary)} />}
                  {actions.makeKey && <MenuRow label="Make Key Photo" icon={<PhotoIcon size={24} />} onClick={run(actions.makeKey)} />}
                  <MenuRow label="Add to Album" icon={<AddToAlbum size={24} />} onClick={run(actions.addToAlbum)} />
                  {actions.removeFromAlbum && <MenuRow label={actions.removeLabel ?? 'Remove from Album'} icon={actions.removeLabel?.startsWith('This Is Not') ? <NotPersonIcon size={24} /> : <TrashIcon size={24} />} danger onClick={run(actions.removeFromAlbum)} />}
              </>
            </Glass>
          )}
        </>
      )}
    </div>
    </>
  )
}
