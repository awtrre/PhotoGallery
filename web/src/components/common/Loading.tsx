import { useEffect, useState } from 'react'
/** 全站统一的 Loading:一个小胶囊,"Loading" 后面三个点依次跳起来 */
export function LoadingPill({ className = '' }: { className?: string }) {
  return (
    <div className={`flex h-9 items-center rounded-full bg-white/85 px-4 text-[14px] font-medium text-black/60 shadow-[0_2px_12px_rgba(0,0,0,0.12)] backdrop-blur-xl dark:bg-neutral-800/85 dark:text-white/70 ${className}`}>
      Loading
      <span className="ml-[1px] inline-flex">
        {[0, 1, 2].map((i) => (
          <span key={i} className="loading-dot" style={{ animationDelay: `${i * 0.14}s` }}>
            .
          </span>
        ))}
      </span>
    </div>
  )
}


/** 和主页瀑布流同一套(PhotoGrid 的 showLoading):等 220ms 还没到才显示(很快就到时不闪),胶囊在可视区域正中间。
 *  默认 absolute 盖满最近的定位祖先(sheet 的滚动区);fixed = 整页的正中间 */
export function LoadingCenter({ fixed = false }: { fixed?: boolean }) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const t = window.setTimeout(() => setOn(true), 220)
    return () => window.clearTimeout(t)
  }, [])
  if (!on) return null
  return (
    <div className={`pointer-events-none ${fixed ? 'fixed' : 'absolute'} inset-0 z-[4] flex items-center justify-center`}>
      <LoadingPill />
    </div>
  )
}
