import { CheckIcon, ListIcon, PhotoIcon } from '../../icons'
import type { AlbumSort } from '../../../api/types'
import { GlassMenu, MenuDivider } from '../shared/Overlays'
import { TOP_X } from '../../common/KeyboardSafe'
import type { MenuSpot } from '../../common/menuSpot'

/** Key Photo = 大封面网格(默认);List View = 一行一个相册 */
export type AlbumsView = 'grid' | 'list'

function ViewButton({ active, label, icon, onClick }: { active: boolean; label: string; icon: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={`flex h-[72px] flex-1 flex-col items-center justify-center gap-1 sq-16 text-[15px] font-medium active:bg-black/5 dark:active:bg-white/10 ${active ? 'bg-black/[0.07] dark:bg-white/15' : ''}`}>
      {icon}
      {label}
    </button>
  )
}

function SortRow({ label, checked, onClick }: { label: string; checked: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-[17px] active:bg-black/5 dark:active:bg-white/10">
      <span className="grid w-[18px] shrink-0 place-items-center">{checked && <CheckIcon />}</span>
      <span className="min-w-0 flex-1">{label}</span>
    </button>
  )
}

/**
 * 相册集页右上角三个点的菜单:右上角和三个点按钮的右上角对齐,从按钮的位置长出来(盖住按钮自己)。
 * 上面两个大按钮切换 Key Photo / List View,下面排序只有 Sort by Date Modified 和 Sort by Name(没有 Custom Order、没有 Filter)
 */
export default function AlbumsMenu({ open, anchor, onClose, view, onView, sort, onSort }: { open: boolean; /** 三个点按钮的位置(没量到就贴右上角) */ anchor: MenuSpot | null; onClose: () => void; view: AlbumsView; onView: (v: AlbumsView) => void; sort: AlbumSort; onSort: (s: AlbumSort) => void }) {
  const run = (fn: () => void) => () => {
    fn()
    onClose()
  }
  return (
    <GlassMenu open={open} onClose={onClose} width={260} origin="calc(100% - 22px) 22px" style={anchor ?? { top: 'calc(var(--k-safe-area-top) + 8px)', right: TOP_X }}>
      <div className="flex gap-1 pb-1">
        <ViewButton active={view === 'grid'} label="Key Photo" icon={<PhotoIcon size={26} />} onClick={run(() => onView('grid'))} />
        <ViewButton active={view === 'list'} label="List View" icon={<ListIcon size={26} />} onClick={run(() => onView('list'))} />
      </div>
      <MenuDivider />
      <SortRow label="Sort by Date Modified" checked={sort === 'modified'} onClick={run(() => onSort('modified'))} />
      <SortRow label="Sort by Name" checked={sort === 'name'} onClick={run(() => onSort('name'))} />
    </GlassMenu>
  )
}
