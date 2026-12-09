import { useRef, useState, type ReactNode } from 'react'
import { DragHandle } from '../../icons'


type Drag<T> = { id: T; from: number; to: number; dy: number; settling: boolean }

/** 按住每行右边的三条杠上下拖就能换位置;松手后落到新位置再调用 onChange。
 *  Collections 的 Reorder(各栏)和 Pinned 的 Edit 都用它;leading = 名字左边的东西(Pinned 里是红色减号);bg = 行的底色(拖起来时盖住别的行) */
export default function ReorderList<T extends string>({
  order,
  onChange,
  label,
  leading,
  bg = 'bg-white dark:bg-black',
  row: ROW = 55,
  labelClass = 'text-[22px] font-bold',
  className = 'px-6',
  border = 'border-b border-black/10 dark:border-white/15',
  gap = 'gap-4',
  handleClass = 'p-2',
}: {
  order: T[]
  onChange: (next: T[]) => void
  label: (id: T) => ReactNode
  leading?: (id: T) => ReactNode
  bg?: string
  /** 行高(px);拖动时靠它算该换到第几行 */
  row?: number
  /** 名字的字号字重 */
  labelClass?: string
  className?: string
  /** 行之间的分隔线 */
  border?: string
  /** 行里各块之间的间距 */
  gap?: string
  /** 三条杠的留白(列表页里往右收进去,和平时数字的右边对齐) */
  handleClass?: string
}) {
  const [drag, setDrag] = useState<Drag<T> | null>(null)
  const startY = useRef(0)
  const last = order.length - 1

  const finish = () => {
    if (!drag || drag.settling) return
    const { id, from, to } = drag
    // 先让被拖的那行滑到目标行的位置,滑完再真正换顺序
    setDrag({ ...drag, dy: (to - from) * ROW, settling: true })
    window.setTimeout(() => {
      if (to !== from) {
        const next = order.filter((x) => x !== id)
        next.splice(to, 0, id)
        onChange(next)
      }
      setDrag(null)
    }, 170)
  }

  return (
    <div className={className}>
      {order.map((id, i) => {
        let y = 0
        if (drag) {
          if (drag.id === id) y = drag.dy
          else if (drag.from < drag.to && i > drag.from && i <= drag.to) y = -ROW
          else if (drag.from > drag.to && i >= drag.to && i < drag.from) y = ROW
        }
        const dragging = drag?.id === id
        return (
          <div
            key={id}
            className={`relative flex items-center ${gap} ${border} ${bg} ${dragging ? 'z-10 shadow-[0_8px_24px_rgba(0,0,0,0.18)]' : ''}`}
            style={{
              height: ROW,
              transform: `translateY(${y}px)`,
              // 落下后(drag 清掉、顺序已经换好)不能再有过渡:每行这时已经排到新位置,带着过渡会从原来的偏移滑回来,看起来跳一下
              transition: !drag || (dragging && !drag.settling) ? 'none' : 'transform 170ms ease',
            }}
          >
            {leading?.(id)}
            <span className={`min-w-0 flex-1 truncate text-black dark:text-white ${labelClass}`}>{label(id)}</span>
            <span
              data-no-sheet-drag // 在 sheet 里(Pinned 的 Edit):往下拖三条杠是排序,不是把 sheet 拉下来关掉
              className={`touch-none text-black/30 dark:text-white/30 ${handleClass}`}
              onPointerDown={(e) => {
                if (drag) return
                e.currentTarget.setPointerCapture(e.pointerId)
                startY.current = e.clientY
                setDrag({ id, from: i, to: i, dy: 0, settling: false })
              }}
              onPointerMove={(e) => {
                if (!drag || drag.id !== id || drag.settling) return
                const dy = e.clientY - startY.current
                const to = Math.min(last, Math.max(0, Math.round(drag.from + dy / ROW)))
                setDrag({ ...drag, dy, to })
              }}
              onPointerUp={finish}
              onPointerCancel={finish}
            >
              <DragHandle size={26} />
            </span>
          </div>
        )
      })}
    </div>
  )
}
