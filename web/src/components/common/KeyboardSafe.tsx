import { type CSSProperties, type ReactNode, type Ref } from 'react'
import { sheetTop } from '../collections/shared/sheet'

/**
 * 键盘弹出时页面怎么摆。全站统一一个规则(底层见 viewport.ts 和 index.css 的 .kb-dock):
 * 页面、sheet 都不跟着键盘缩,键盘直接盖在上面;贴底的东西(底部搜索栏、按钮、联想栏)加 KB_DOCK,和键盘一起升降、停在键盘上方。
 * 能滚动的区域底部留 var(--kb-pad) 的空白(只在 ViewportLayer 里有值),键盘弹着也滚得到最后一行。
 *
 * - ViewportLayer:有输入框的整页 / sheet 的外壳(铺满屏幕的不透明底 / 暗罩 + 内容)
 * - SheetPanel:放在 ViewportLayer 里的 sheet,顶边位置见 sheetTop,底边贴着屏幕底
 * - BAR_BOTTOM:底部悬浮的搜索栏 / 按钮离底边的距离;键盘弹出时靠 KB_DOCK 抬起来
 */

/** 贴底、要跟着键盘升降的东西加这个 class(见 index.css),加在外层容器上。它只做位移,不改透明度(外层透明度不是 1 时里面玻璃的背景模糊会失效) */
export const KB_DOCK = 'kb-dock'

/**
 * 全站按钮的对齐,照主页底部那排(标签栏左边、64 的大搜索按钮右边离屏幕边都是 20,大搜索按钮底边离底部安全区 12):
 * - 左右按外边对齐:顶栏两头的按钮、底部一排的按钮,不管大小,最外侧的边离屏幕边都是 EDGE_X
 * - 上下按中心对齐:底部一排按钮的中心和大搜索按钮的中心一样高,离底部安全区 ICON_Y(= 12 + 64 / 2)
 */
export const EDGE_X = 20
export const ICON_Y = 44
/** 底部一排按钮的高度(圆形按钮、搜索栏、中间的胶囊都是 48) */
const BAR_H = 48

/** 底部悬浮的搜索栏 / 按钮离底边的距离(中心和主页大搜索按钮一样高);键盘弹出时由 KB_DOCK 抬到键盘上方 12px(改这里的 20 要同步改 index.css 的 .kb-dock) */
export const BAR_BOTTOM = `calc(var(--k-safe-area-bottom) + ${ICON_Y - BAR_H / 2}px)`
/** 同上(照片查看器用:安全区直接取 env) */
export const BAR_BOTTOM_STATIC = `calc(env(safe-area-inset-bottom) + ${ICON_Y - BAR_H / 2}px)`

/** 底部按钮离屏幕左右边的距离:照片查看器、相册里、选照片页、底部搜索栏都用它。
 *  BAR_X 是像素数(菜单从按钮位置长出来时要用),BAR_PX 是同一个距离的 class */
export const BAR_X = EDGE_X
export const BAR_PX = 'px-5'

/** 顶栏两头的按钮离屏幕左右边的距离:标题栏、照片查看器顶栏、从这些按钮长出来的菜单都用它 */
export const TOP_X = EDGE_X

/**
 * 整页或 sheet 的外壳,见文件开头。
 * - contained:在查看器这类带变换的容器里用 absolute(fixed 会被带变换的祖先影响)
 * - className / style / layerRef:给外层(z-index、不透明底色、动画用的 ref)
 * - backdrop:放在外层、铺满全屏的东西(sheet 的暗罩)
 * - innerClassName / innerStyle:给内层(铺满外层);children 放在内层
 * 外层 overflow: clip:滑出去的 sheet 不会撑大外面的容器(否则 iOS 聚焦输入框时会去滚外面的容器,把下面的页顶上去)。
 * 外层把 --kb-pad 设成键盘高度:里面能滚动的区域底部留这么多空白;层外面(比如后面的瀑布流)不受影响
 */
export function ViewportLayer({
  contained = false,
  className = '',
  style,
  layerRef,
  backdrop,
  innerClassName = '',
  innerStyle,
  children,
}: {
  contained?: boolean
  className?: string
  style?: CSSProperties
  layerRef?: Ref<HTMLDivElement>
  backdrop?: ReactNode
  innerClassName?: string
  innerStyle?: CSSProperties
  children: ReactNode
}) {
  return (
    <div ref={layerRef} data-overlay className={`${contained ? 'absolute' : 'fixed'} inset-0 overflow-clip ${className}`} style={{ ...style, '--kb-pad': 'var(--kb)' } as CSSProperties}>
      {backdrop}
      <div className={`absolute inset-0 ${innerClassName}`} style={innerStyle}>
        {children}
      </div>
    </div>
  )
}

/**
 * 放在 ViewportLayer 里的 sheet:从底部升起、顶部圆角,顶边位置见 sheetTop,底边贴着屏幕底(键盘弹出时也不动,键盘盖在上面)。
 * panelRef 给 useSheetDrag(往下拉关闭时整块一起移动)。bg 是背景色的 class,className / style 给 sheet 本身。
 * 顶栏的按钮离 sheet 顶边 16、离左右 20:上面再叠一层(低 14px,见 sheetTop)时,这层的按钮连圆角处都被它盖住,不会露出来
 */
export function SheetPanel({
  panelRef,
  level = 1,
  on,
  bg,
  className = '',
  style,
  children,
}: {
  panelRef?: Ref<HTMLDivElement>
  level?: number
  /** 升起来了没有(useEntered) */
  on: boolean
  bg: string
  className?: string
  style?: CSSProperties
  children: ReactNode
}) {
  return (
    // will-change:整块一直放在单独的图层里(和右滑返回的页一样)。不这样的话手指一往下拉,Safari 要先给它建图层、把里面几百张照片重画进去,
    // 正好卡在拉的开头;升起来的动画放完它又会把图层丢掉,下次再拉还得重建
    <div ref={panelRef} className={`absolute inset-x-0 bottom-0 transition-transform duration-300 ease-out will-change-transform ${on ? 'translate-y-0' : 'translate-y-full'}`} style={{ top: sheetTop(level) }}>
      {/* contain: paint:里面 fixed 定位的东西(长按预览的暗罩、浮起来的照片)也以这块为准、被圆角裁掉,不会露到 sheet 外面 */}
      <div className={`absolute inset-0 overflow-hidden rounded-t-[40px] [contain:paint] ${bg} ${className}`} style={style}>
        {children}
      </div>
    </div>
  )
}
