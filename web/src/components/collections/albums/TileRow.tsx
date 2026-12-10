import type { ReactNode } from 'react'

/** Collections 首页每栏那一排横着滑的封面(搜索页的 Collections 结果也用这个,长得一样) */
export function TileRow({ children }: { children: ReactNode }) {
  return (
    <div data-hscroll className="-my-1 flex gap-3 overflow-x-auto overscroll-x-contain px-5 py-1 [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
      {children}
      <span className="w-3 shrink-0" />
    </div>
  )
}
