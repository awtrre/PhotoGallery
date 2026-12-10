import type { ReactNode } from 'react'
import { TOP_X } from './KeyboardSafe'

type HeaderProps = {
  title: string
  subtitle?: string
  /** 列表已经往下滚、副标题在显示日期:文字变白,背景从白色渐变换成渐进模糊,像苹果相册那样压在照片上 */
  overlay?: boolean
  right?: ReactNode
  /** 标题左边的按钮(返回键) */
  left?: ReactNode
  /** 标题居中、17 号字(相册集页) */
  center?: boolean
  /** 标题缩小成 22 号,跟在返回键后面(相册里面) */
  compact?: boolean
}

/** 固定在最顶端的标题栏:标题在左(下面一行是副标题:总数或日期范围),右边可放按钮。
 *  overlay=true(列表已经往下滚、副标题在显示日期)时,文字变白,背景从白色渐变换成渐进模糊,像苹果相册那样压在照片上。
 *  Library、Collections、相册集页、相册里面共用 */
export default function Header({ title, subtitle, overlay = false, right, left, center = false, compact = false }: HeaderProps) {
  const fade = 'absolute inset-0 transition-opacity duration-200'
  // 大标题左边和下面各栏的标题对齐(20),上边和 Search 页的大标题一样高
  const titleCls = center ? 'text-[17px] leading-none font-semibold' : compact ? 'truncate text-[22px] leading-tight font-bold' : 'pl-1 pt-[3px] text-[34px] leading-none font-bold tracking-tight'
  return (
    <header data-chrome className="pointer-events-none fixed inset-x-0 top-0 z-30 pt-[var(--k-safe-area-top)] pb-5">
      {/* 静止时:白色(深色模式为黑色)渐变,盖住下面滚过的照片 */}
      <div className={`${fade} bg-gradient-to-b from-white via-white/85 to-transparent dark:from-black dark:via-black/85 ${overlay ? 'opacity-0' : 'opacity-100'}`} />
      {/* 滚动时(照苹果相册):状态栏一带模糊最明显,往下几十 pt 内逐渐清晰;再叠一层灰色暗罩,最上面最深、到日期那行淡没。
          高度都按安全区算,不同机型位置一致 */}
      <div className={`${fade} ${overlay ? 'opacity-100' : 'opacity-0'}`}>
        {[
          { blur: 12, solid: '-10px', end: '25px' },
          { blur: 5, solid: '0px', end: '45px' },
          { blur: 2, solid: '10px', end: '62px' },
        ].map(({ blur, solid, end }) => {
          const mask = `linear-gradient(to bottom, #000 calc(var(--k-safe-area-top) + ${solid}), transparent calc(var(--k-safe-area-top) + ${end}))`
          return <div key={blur} className="absolute inset-0" style={{ backdropFilter: `blur(${blur}px)`, WebkitBackdropFilter: `blur(${blur}px)`, maskImage: mask, WebkitMaskImage: mask }} />
        })}
        <div
          className="absolute inset-0"
          style={{ background: 'linear-gradient(to bottom, rgba(0,0,0,0.4) 0px, rgba(0,0,0,0.34) var(--k-safe-area-top), rgba(0,0,0,0.26) calc(var(--k-safe-area-top) + 55px), rgba(0,0,0,0) calc(var(--k-safe-area-top) + 88px))' }}
        />
      </div>
      <div className="relative flex h-[68px] items-start px-4 pt-2">
        {/* 两头的按钮外边和底部按钮、主页的大搜索按钮齐平(见 KeyboardSafe 的 EDGE_X);标题还是贴着 16 */}
        {left && <div className="pointer-events-auto relative z-10 mr-3 shrink-0" style={{ marginLeft: TOP_X - 16 }}>{left}</div>}
        <div
          className={`transition-colors duration-200 ${overlay ? 'text-white' : 'text-black dark:text-white'} ${
            center ? 'pointer-events-none absolute inset-x-0 top-2 flex h-11 items-center justify-center' : 'min-w-0 flex-1'
          } ${compact ? 'flex h-11 flex-col justify-center' : ''}`}
        >
          <h1 className={titleCls}>{title}</h1>
          {subtitle && !center && <p className={compact ? `text-[15px] leading-tight font-medium ${overlay ? 'text-white/80' : 'text-black/50 dark:text-white/50'}` : 'mt-1.5 pl-1 text-[17px] leading-tight font-semibold'}>{subtitle}</p>}
        </div>
        {right && <div className="pointer-events-auto relative z-10 ml-auto pl-2" style={{ marginRight: TOP_X - 16 }}>{right}</div>}
      </div>
    </header>
  )
}
