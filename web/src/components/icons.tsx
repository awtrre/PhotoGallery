// 全站共用的图标(仿 SF Symbols 的线条图标,24×24,颜色跟随文字色)。所有图标都放在这一个文件里:
// 1) 通用(菜单、网格、徽标) 2) 查看器 / 菜单用的 3) Collections 页用的
// 照 SF Symbols 的做法:线条粗细统一,矩形的圆角很小(别画成胶囊),只有该圆的地方才圆。
// 网页里不能直接用 SF Symbols,所以用 SVG 手绘。
import type { ReactNode, SVGProps } from 'react'

export type IconProps = { size?: number; className?: string }

function Svg({ children, size = 24, className, fill = 'none' }: IconProps & { children: ReactNode; fill?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      {children}
    </svg>
  )
}

/** 线宽可调的版本(Collections 页的图标用) */
function Glyph({ size = 24, className, children, fill = 'none', sw = 1.8 }: IconProps & { children: ReactNode; fill?: string; sw?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" className={className}>
      {children}
    </svg>
  )
}

// =============================== 通用 ===============================

export const CheckIcon = ({ size = 18 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4.5 12.5l5 5L19.5 6.5" />
  </svg>
)

export const Chevron = ({ dir, size = 16, className }: IconProps & { dir: 'left' | 'right' | 'down' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className={className}>
    {dir === 'right' ? <path d="M9 4l8 8-8 8" /> : dir === 'left' ? <path d="M15 4l-8 8 8 8" /> : <path d="M4 9l8 8 8-8" />}
  </svg>
)

export const AllItemsIcon = (p: IconProps) => (
  <Svg {...p}>
    {[3, 9.5, 16].flatMap((x) => [3, 9.5, 16].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="5" height="5" rx="1" />))}
  </Svg>
)
export const HeartIcon = ({ filled, ...p }: IconProps & { filled?: boolean }) => (
  <Svg {...p} fill={filled ? 'currentColor' : 'none'}>
    <path d="M12 20.5s-7.8-4.8-9.5-9.6C1.3 7.4 3.4 4 6.9 4c2 0 3.6 1.1 5.1 3.1C13.5 5.1 15.1 4 17.1 4c3.5 0 5.6 3.4 4.4 6.9-1.7 4.8-9.5 9.6-9.5 9.6z" />
  </Svg>
)
export const ArchiveIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="3.5" width="19" height="5" rx="1.2" />
    <path d="M4.5 8.5V18a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8.5" />
    <path d="M9.5 12.5h5" />
  </Svg>
)
export const PhotoIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.2" />
    <circle cx="8.3" cy="9.2" r="1.5" fill="currentColor" stroke="none" />
    <path d="M3.8 19l4.4-5.2 3.4 3.2 2.6-2.4 6 4.4z" fill="currentColor" />
  </Svg>
)
export const LivePhotoIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9.5" strokeDasharray="1.6 2.13" />
    <circle cx="12" cy="12" r="5.6" />
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
  </Svg>
)
export const VideoIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="6" width="13.5" height="12" rx="2.2" />
    <path d="M16 10.5l4.7-2.8a.5.5 0 0 1 .8.4v7.8a.5.5 0 0 1-.8.4L16 13.5z" />
  </Svg>
)
export const ScreenshotIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 8V5.5A2.5 2.5 0 0 1 5.5 3H8M16 3h2.5A2.5 2.5 0 0 1 21 5.5V8M21 16v2.5a2.5 2.5 0 0 1-2.5 2.5H16M8 21H5.5A2.5 2.5 0 0 1 3 18.5V16" />
    <rect x="6.5" y="9" width="11" height="7.5" rx="1.6" />
    <circle cx="12" cy="12.75" r="2" />
    <path d="M10 9l.8-1.4h2.4L14 9" />
  </Svg>
)
// 仿 SF Symbols 的 rectangle.stack.slash:前面一张圆角卡片,上面露出两张叠着的卡片边,一道斜线从左上穿到右下
export const NotInAlbumIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 3.5h8M5.5 7h13" />
    <rect x="3" y="10" width="18" height="11" rx="2.2" />
    <path d="M3 3L21 21" />
  </Svg>
)
export const ZoomIcon = ({ plus, ...p }: IconProps & { plus: boolean }) => (
  <Svg {...p}>
    <circle cx="10.5" cy="10.5" r="7" />
    <path d="M15.5 15.5L21 21M7.5 10.5h6" />
    {plus && <path d="M10.5 7.5v6" />}
  </Svg>
)
export const SquareGridIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="5" y="8" width="14" height="8" rx="1.8" />
    <path d="M12 2.8l2.4 2.7H9.6z M12 21.2l-2.4-2.7h4.8z" fill="currentColor" />
  </Svg>
)

/** 圆形进度环(上传、分析按钮、查看器的分享按钮共用):progress 0..1。0 时只有淡淡的底圈,一点弧都没有(圆头线长度为 0 也会画出一个点,所以干脆不画) */
export const ProgressRing = ({ progress, size = 24, className }: IconProps & { progress: number }) => {
  const R = 8.5
  const C = 2 * Math.PI * R
  const p = Math.min(1, Math.max(0, progress))
  return (
    <svg className={className ?? 'pointer-events-none'} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
      <circle cx="12" cy="12" r={R} opacity="0.2" />
      {p > 0 && <circle cx="12" cy="12" r={R} transform="rotate(-90 12 12)" strokeDasharray={C} strokeDashoffset={C * (1 - p)} style={{ transition: 'stroke-dashoffset 0.3s' }} />}
    </svg>
  )
}

/** 圆形按钮里的结果标记(上传、分析按钮共用):失败 = 叉,完成 = 勾。颜色跟着文字色走(白底黑、深色模式白) */
export const StatusMark = ({ kind, size = 20 }: { kind: 'failed' | 'done'; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
    <path d={kind === 'failed' ? 'M6 6l12 12M18 6 6 18' : 'm5 12.5 4.5 4.5L19 7.5'} />
  </svg>
)

// =============================== 查看器 / 菜单 ===============================
// 下面这些接受 svg 的全部属性(stroke、fill、strokeWidth……)

type SvgProps = SVGProps<SVGSVGElement> & { size?: number }
const base = (size = 24): SVGProps<SVGSVGElement> => ({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' })

export const Ellipsis = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} stroke="none" fill="currentColor" {...p}>
    <circle cx="5.5" cy="12" r="1.7" />
    <circle cx="12" cy="12" r="1.7" />
    <circle cx="18.5" cy="12" r="1.7" />
  </svg>
)
export const XMark = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} strokeWidth={2.2} {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
)
export const Share = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} strokeWidth={1.7} {...p}>
    <path d="M12 3.2v11.6M8.2 6.9L12 3.1l3.8 3.8" />
    <path d="M8.3 9.4H6.9A2.4 2.4 0 0 0 4.5 11.8v6.3a2.4 2.4 0 0 0 2.4 2.4h10.2a2.4 2.4 0 0 0 2.4-2.4v-6.3a2.4 2.4 0 0 0-2.4-2.4h-1.4" />
  </svg>
)
export const Info = ({ size, filled, ...p }: SvgProps & { filled?: boolean }) => (
  <svg {...base(size)} {...p}>
    <circle cx="12" cy="12" r="9" fill={filled ? 'currentColor' : 'none'} />
    <path d="M12 11v5.2" stroke={filled ? 'var(--viewer-fill-contrast, #fff)' : 'currentColor'} />
    <circle cx="12" cy="7.9" r="0.6" fill={filled ? 'var(--viewer-fill-contrast, #fff)' : 'currentColor'} stroke={filled ? 'var(--viewer-fill-contrast, #fff)' : 'currentColor'} />
  </svg>
)
export const Copy = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <rect x="8.5" y="8.5" width="11" height="12" rx="2.2" />
    <path d="M15.5 5.5v-.3A1.7 1.7 0 0 0 13.8 3.5H6.2A1.7 1.7 0 0 0 4.5 5.2v9.6a1.7 1.7 0 0 0 1.7 1.7h.3" />
  </svg>
)
export const Slideshow = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <rect x="3.5" y="5" width="17" height="14" rx="2.4" />
    <path d="M10.2 9.2v5.6l4.6-2.8z" fill="currentColor" />
  </svg>
)
/** Add to Album:一摞相册(上面两条线隔开了距离,不再贴在一起)加右下角圆圈里的加号。
 *  卡片的轮廓在圆圈的位置是断开的,所以圆圈里不用填底色(以前填的是菜单底色,在夜间模式下会把加号盖住) */
export const AddToAlbum = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <path d="M8 2.8h8M5.5 5.8h13" />
    <path d="M10 19.5H6.4a1.9 1.9 0 0 1-1.9-1.9V10.9A1.9 1.9 0 0 1 6.4 9h11.2a1.9 1.9 0 0 1 1.9 1.9V12" />
    {/* 右下角:实心圆点,中间镂空一个加号 */}
    <path
      fill="currentColor"
      stroke="none"
      fillRule="evenodd"
      d="M16.5 13.2a4.3 4.3 0 1 1 0 8.6a4.3 4.3 0 1 1 0-8.6zM15.8 15.2h1.4v1.6h1.6v1.4h-1.6v1.6h-1.4v-1.6h-1.6v-1.4h1.6z"
    />
  </svg>
)
export const CalendarClock = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <path d="M19.5 11V7.4a2 2 0 0 0-2-2h-12a2 2 0 0 0-2 2v10.1a2 2 0 0 0 2 2h5.2" />
    <path d="M3.5 9.5h16M8 3.5v3M15 3.5v3" />
    <circle cx="17" cy="17" r="4.3" />
    <path d="M17 14.9V17l1.5 1" />
  </svg>
)
export const LocationPin = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="9.6" r="1.7" />
    <path d="M12 11.5v5.2" />
  </svg>
)
export const CloudCheck = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <path d="M7 18.5a4.2 4.2 0 0 1-.5-8.4 5.6 5.6 0 0 1 10.8 1.3 3.7 3.7 0 0 1-.6 7.1z" />
    <path d="M9.3 13.6l2 2 3.6-3.8" />
  </svg>
)
export const PlayFill = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} fill="currentColor" stroke="none" {...p}>
    <path d="M7 4.6v14.8a.7.7 0 0 0 1.1.6l12-7.4a.7.7 0 0 0 0-1.2L8.1 4a.7.7 0 0 0-1.1.6z" />
  </svg>
)
export const PauseFill = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} fill="currentColor" stroke="none" {...p}>
    <rect x="5.5" y="4.5" width="4.4" height="15" rx="1.2" />
    <rect x="14.1" y="4.5" width="4.4" height="15" rx="1.2" />
  </svg>
)
export const SpeakerWave = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <path d="M4 9.5v5h3.4l4.6 3.8V5.7L7.4 9.5z" fill="currentColor" />
    <path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.6a7.6 7.6 0 0 1 0 10.8" />
  </svg>
)
export const SpeakerSlash = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <path d="M4 9.5v5h3.4l4.6 3.8V5.7L7.4 9.5z" fill="currentColor" />
    <path d="M16 9.5l5 5M21 9.5l-5 5" />
  </svg>
)
export const Magnifier = ({ size, ...p }: SvgProps) => (
  <svg {...base(size)} {...p}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M15.5 15.5L20 20" />
  </svg>
)

// =============================== Collections 页 ===============================

// ---------- 菜单 / 按钮 ----------

/** 三种大小的图标:首栏放大 / 全部最小 / 全部中等 */
export const LayoutFeatured = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    <rect x="3" y="3" width="18" height="11" rx="3" />
    {[3, 9.5, 16].map((x) => (
      <rect key={x} x={x} y="16.5" width="5" height="4.5" rx="1.4" />
    ))}
  </Glyph>
)
export const LayoutSmall = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    {[3, 9.6, 16.2].flatMap((x) => [3, 9.6, 16.2].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="4.8" height="4.8" rx="1.3" />))}
  </Glyph>
)
export const LayoutMedium = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    {[3, 12.6].flatMap((x) => [3, 12.6].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="8.4" height="8.4" rx="2.2" />))}
  </Glyph>
)
export const DragHandle = (p: IconProps) => (
  <Glyph {...p} sw={1.5}>
    <path d="M3 7h18M3 12h18M3 17h18" />
  </Glyph>
)
export const PlusIcon = (p: IconProps) => (
  <Glyph {...p} sw={2.2}>
    <path d="M12 4.5v15M4.5 12h15" />
  </Glyph>
)
export const PencilIcon = (p: IconProps) => (
  <Glyph {...p}>
    <path d="M16.2 4.3l3.5 3.5L8.4 19.1l-4.4 1 1-4.4z" />
  </Glyph>
)
export const EditSquareIcon = (p: IconProps) => (
  <Glyph {...p}>
    <path d="M11 4.5H7A2.5 2.5 0 0 0 4.5 7v10A2.5 2.5 0 0 0 7 19.5h10a2.5 2.5 0 0 0 2.5-2.5v-4" />
    <path d="M17.6 3.6l2.9 2.9L12 15l-4 1 1-4z" />
  </Glyph>
)
export const TrashIcon = (p: IconProps) => (
  <Glyph {...p}>
    <path d="M4 7h16M9.5 7V4.5h5V7M6 7l1 13h10l1-13M10 11v6M14 11v6" />
  </Glyph>
)
export const PinIcon = (p: IconProps) => (
  <Glyph {...p}>
    <path d="M9 3.5h6M10 3.5v6.2L7 14h10l-3-4.3V3.5M12 14v6.5" />
  </Glyph>
)
/** Unpin:图钉加一道斜线 */
export const UnpinIcon = (p: IconProps) => (
  <Glyph {...p}>
    <path d="M9 3.5h6M10 3.5v6.2L7 14h10l-3-4.3V3.5M12 14v6.5M4 4l16 16" />
  </Glyph>
)
/** 编辑列表里的红色减号 / 绿色加号 / 蓝色加号:实心圆 + 白色横线(加号再加一竖) */
export const CircleSign = ({ size = 26, plus = false, className }: IconProps & { plus?: boolean }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" className={className}>
    <circle cx="12" cy="12" r="11" fill="currentColor" />
    <path d={plus ? 'M12 6.8v10.4M6.8 12h10.4' : 'M6.8 12h10.4'} stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
  </svg>
)
/** "这不是他":空心圆圈 + 中间一道横线(颜色跟文字走,菜单里红色、查看器底栏白色) */
export const NotPersonIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.9}>
    <circle cx="12" cy="12" r="9" />
    <path d="M7.5 12h9" />
  </Glyph>
)
/** 空相册的占位图案 */
export const AlbumStackIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.6}>
    <rect x="6.5" y="3.5" width="14" height="12" rx="2.2" />
    <path d="M3.5 7.5v10a2.5 2.5 0 0 0 2.5 2.5h10" />
    <circle cx="11.2" cy="8" r="1.2" />
    <path d="M7 15l3.6-3.6 3 3 2-2 3.4 3.4" />
  </Glyph>
)

// ---------- 空状态卡片左上角的图标(实心灰色) ----------
export const MemoriesIcon = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    <rect x="7" y="2.5" width="10" height="1.8" rx=".9" />
    <rect x="5" y="5.6" width="14" height="2" rx="1" />
    <path fillRule="evenodd" d="M6.4 9h11.2A3.4 3.4 0 0 1 21 12.4v5.2a3.4 3.4 0 0 1-3.4 3.4H6.4A3.4 3.4 0 0 1 3 17.6v-5.2A3.4 3.4 0 0 1 6.4 9zM10.2 12v5.6l4.8-2.8z" />
  </Glyph>
)
export const PinFillIcon = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    <path d="M8.5 2.5h7a.8.8 0 0 1 0 1.6h-.9v5.4L18 13.8a.8.8 0 0 1-.6 1.3h-4.6v5.7a.8.8 0 0 1-1.6 0v-5.7H6.6a.8.8 0 0 1-.6-1.3l3.4-4.3V4.1h-.9a.8.8 0 0 1 0-1.6z" />
  </Glyph>
)
export const PersonFillIcon = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    <circle cx="12" cy="8" r="4.2" />
    <path d="M4 20.5c.6-4 3.8-6.2 8-6.2s7.4 2.2 8 6.2z" />
  </Glyph>
)
export const StarPhotoIcon = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    <path fillRule="evenodd" d="M6 3.5h12A2.5 2.5 0 0 1 20.5 6v12a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18V6A2.5 2.5 0 0 1 6 3.5zm6 3.4l1.5 3.1 3.4.5-2.5 2.4.6 3.4-3-1.6-3 1.6.6-3.4-2.5-2.4 3.4-.5z" />
  </Glyph>
)
export const CalendarFillIcon = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    <path fillRule="evenodd" d="M7.5 2.8a.9.9 0 0 1 .9.9V5h7.2V3.7a.9.9 0 0 1 1.8 0V5H18A2.5 2.5 0 0 1 20.5 7.5v10A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5v-10A2.5 2.5 0 0 1 6 5h.6V3.7a.9.9 0 0 1 .9-.9zM5.3 9.5v8A.7.7 0 0 0 6 18.2h12a.7.7 0 0 0 .7-.7v-8z" />
    {/* 日期格:两行三列的小方块,中间不再空着 */}
    {[8.2, 12, 15.8].flatMap((x) => [11.4, 15].map((y) => <rect key={`${x}-${y}`} x={x - 1.1} y={y - 1.1} width="2.2" height="2.2" rx=".6" />))}
  </Glyph>
)
export const SuitcaseFillIcon = (p: IconProps) => (
  <Glyph {...p} fill="currentColor" sw={0}>
    {/* 一整块箱体(不再被两条背带切成三段)+ 顶上的提手;两条背带是箱体里的细缝,不碰到箱体的边 */}
    <path
      fillRule="evenodd"
      d="M10 3h4a1.6 1.6 0 0 1 1.6 1.6V6.5H18A2.5 2.5 0 0 1 20.5 9v8.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5V9A2.5 2.5 0 0 1 6 6.5h2.4V4.6A1.6 1.6 0 0 1 10 3zm0 1.5V6.5h4V4.5zM7.45 8.6a.55.55 0 0 0-.55.55v8.7a.55.55 0 0 0 1.1 0v-8.7a.55.55 0 0 0-.55-.55zm9.1 0a.55.55 0 0 0-.55.55v8.7a.55.55 0 0 0 1.1 0v-8.7a.55.55 0 0 0-.55-.55z"
    />
  </Glyph>
)

// ---------- 药丸(Media Types / Utilities)左边的图标 ----------
export const SelfieIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <rect x="4" y="3.5" width="16" height="17" rx="2.6" />
    <circle cx="12" cy="10" r="2.6" />
    <path d="M6.8 18.2c.8-2.3 2.8-3.5 5.2-3.5s4.4 1.2 5.2 3.5" />
  </Glyph>
)
export const ScreenRecordingIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="3.3" fill="currentColor" stroke="none" />
  </Glyph>
)
export const MapIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M3.5 6.2 9 4l6 2.2 5.5-2.2v13.8L15 20l-6-2.2-5.5 2.2Z" />
    <path d="M9 4v13.8M15 6.2V20" />
  </Glyph>
)
/** Recently Viewed:一只眼睛 */
export const EyeIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12z" />
    <circle cx="12" cy="12" r="2.8" />
  </Glyph>
)
/** 隐藏:睁开的眼睛加一道斜线(照苹果的 eye.slash) */
export const EyeSlashIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12z" />
    <circle cx="12" cy="12" r="2.8" />
    <path d="M4 4l16 16" />
  </Glyph>
)
/** 少显示这样的:朝下的大拇指(照苹果的 hand.thumbsdown) */
export const ThumbsDownIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M7.5 4.5h8.3a2 2 0 0 1 1.9 1.4l1.8 6.2a2 2 0 0 1-1.9 2.6h-4.3l.7 3.2a1.9 1.9 0 0 1-3.5 1.4L7.5 14V4.5z" />
    <path d="M7.5 4.5H4.5v9.5h3" />
  </Glyph>
)
/** 合并:两条线从下面汇成一条、往上的箭头(照苹果的 arrow.triangle.merge) */
export const MergeIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.8}>
    <path d="M12 3v8M8.5 6.5 12 3l3.5 3.5" />
    <path d="M12 11c0 4-6 4.5-6 10M12 11c0 4 6 4.5 6 10" />
  </Glyph>
)
/** QR Codes:三个定位方块 + 右下角几个小点 */
export const QrCodeIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <rect x="4" y="4" width="6" height="6" rx="1" />
    <rect x="14" y="4" width="6" height="6" rx="1" />
    <rect x="4" y="14" width="6" height="6" rx="1" />
    <path d="M14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5zM14 19.5h.01M19.5 14h.01" />
  </Glyph>
)
export const DocumentIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M6.5 3.5h7l4 4v11a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z" />
    <path d="M9 12h6M9 15.5h6" />
  </Glyph>
)
export const ReceiptIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M6 3.5h12v17l-3-1.6-3 1.6-3-1.6-3 1.6z" />
    <path d="M9 8.5h6M9 12h6" />
  </Glyph>
)
export const HandwritingIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M4 16.5c2-5 3.5-9 5-9s0 6 2 6 2-4 3.5-4 .5 3 1.5 3 2-1 3-3" />
    <path d="M4 20.5h16" />
  </Glyph>
)
export const IllustrationIcon = (p: IconProps) => (
  <Glyph {...p} sw={1.7}>
    <path d="M4 20l1-4 10.5-10.5 3 3L8 19z" />
    <path d="M13.5 7.5l3 3" />
  </Glyph>
)

/** List View:三行,每行前面一个点 */
export const ListIcon = (p: IconProps) => (
  <Glyph {...p} sw={2}>
    <path d="M9 6.5h11.5M9 12h11.5M9 17.5h11.5" />
    <path d="M3.8 6.5h.01M3.8 12h.01M3.8 17.5h.01" strokeWidth="2.6" />
  </Glyph>
)
