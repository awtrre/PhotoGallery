import { GlassMenu, MenuDivider, MenuRow } from '../shared/Overlays'
import { LayoutFeatured, LayoutMedium, LayoutSmall } from '../../icons'
import { TOP_X } from '../../common/KeyboardSafe'

/** 封面的三种大小:featured = 最上面一栏放大、其余最小;small = 全部最小;medium = 全部中等 */
export type SizeMode = 'featured' | 'small' | 'medium'

const SIZES: { id: SizeMode; label: string; icon: React.ReactNode }[] = [
  { id: 'featured', label: 'Enlarge the first section', icon: <LayoutFeatured /> },
  { id: 'small', label: 'Small', icon: <LayoutSmall /> },
  { id: 'medium', label: 'Medium', icon: <LayoutMedium /> },
]

/**
 * Collections 右上角三个点的菜单(做法同 FilterMenu):弹出时盖住三个点按钮自己的位置。
 * 顶上三个图标切换封面大小,下面是 Show All / Collapse All,最后是 Reorder
 */
export default function CollectionsMenu({
  open,
  onClose,
  size,
  onSize,
  onShowAll,
  onCollapseAll,
  onReorder,
}: {
  open: boolean
  onClose: () => void
  size: SizeMode
  onSize: (s: SizeMode) => void
  onShowAll: () => void
  onCollapseAll: () => void
  onReorder: () => void
  /** A/B 标注页 */
}) {
  const run = (fn: () => void) => () => {
    fn()
    onClose()
  }
  return (
    <GlassMenu open={open} onClose={onClose} width={260} origin="calc(100% - 22px) 22px" style={{ top: 'calc(var(--k-safe-area-top) + 8px)', right: TOP_X }}>
      <div className="flex gap-1 pb-1">
        {SIZES.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-label={s.label}
            aria-pressed={size === s.id}
            onClick={run(() => onSize(s.id))}
            className={`grid h-12 flex-1 place-items-center sq-16 active:bg-black/5 dark:active:bg-white/10 ${size === s.id ? 'bg-black/[0.07] dark:bg-white/15' : ''}`}
          >
            {s.icon}
          </button>
        ))}
      </div>
      <MenuRow label="Show All" onClick={run(onShowAll)} />
      <MenuRow label="Collapse All" onClick={run(onCollapseAll)} />
      <MenuDivider />
      <MenuRow label="Reorder" onClick={run(onReorder)} />
    </GlassMenu>
  )
}
