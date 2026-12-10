import type { ReactNode } from 'react'

/** 标题行右边的小灰底蓝字按钮(Pinned 的 Edit、搜索 Recents 的 Clear……):同一个大小、形状;按下没有效果(见 CLAUDE.md) */
export default function PillButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="text-primary h-7 shrink-0 rounded-full bg-black/[0.06] px-3 text-[15px] font-semibold dark:bg-white/10">
      {children}
    </button>
  )
}
