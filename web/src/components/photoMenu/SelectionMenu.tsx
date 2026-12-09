import { Glass } from 'konsta/react'
import type { Item } from '../../api/types'
import { softShadow } from '../glassStyle'
import { AddToAlbum, ArchiveIcon, HeartIcon, NotPersonIcon, Share, Slideshow, TrashIcon } from '../icons'
import { GlassMenu, MenuDivider, MenuRow } from '../collections/shared/Overlays'
import { TopButton } from './PhotoContextMenu'
import { TOP_X } from '../common/KeyboardSafe'

export type SelectionActions = {
  share: () => void
  /** value = 要把所选的全部改成"已收藏"(true)还是"未收藏"(false) */
  favorite: (value: boolean) => void
  archive: (value: boolean) => void
  slideshow: () => void
  addToAlbum: () => void
  /** 不给就没有这一行(Pinned 里的智能集合) */
  removeFromAlbum?: () => void
  removeLabel?: string // 移出的那一行的字(默认 Remove from Album;精选里是 Remove from Featured)
}

/**
 * 相册里 Select 之后右上角三个点的菜单(盖住三个点按钮自己的位置,右边缘停在叉的左边)。
 * 和长按照片的菜单大体一致:第一行并排 分享 / 收藏 / 归档,下面是 Slideshow(先只放着,没有功能)、Add to Album、Remove from Album;没有 Show in All Photos 和 Make Key Photo。
 * 收藏 / 归档按"所选的多数"决定:多数已经收藏 → 全部改成未收藏,否则全部改成收藏;归档同理。一张都没选时三个点按钮本身就不显示,所以菜单里不用做灰掉的样子
 */
export default function SelectionMenu({ open, onClose, items, actions }: { open: boolean; onClose: () => void; items: Item[]; actions: SelectionActions }) {
  const favMajority = items.filter((i) => i.favorite).length * 2 > items.length
  const archMajority = items.filter((i) => i.archived).length * 2 > items.length
  const run = (fn: () => void) => () => {
    onClose()
    fn()
  }
  return (
    <GlassMenu open={open} onClose={onClose} width={280} origin="calc(100% - 22px) 22px" style={{ top: 'calc(var(--k-safe-area-top) + 8px)', right: TOP_X + 44 + 8 }}>
      <div>
        <div className="flex">
          <TopButton icon={<Share size={26} />} label="Share" onClick={run(actions.share)} />
          <TopButton icon={<HeartIcon size={26} filled={favMajority} />} label={favMajority ? 'Unfavorite' : 'Favorite'} onClick={run(() => actions.favorite(!favMajority))} />
          <TopButton icon={<ArchiveIcon size={26} />} label={archMajority ? 'Unarchive' : 'Archive'} danger={!archMajority} onClick={run(() => actions.archive(!archMajority))} />
        </div>
        <MenuDivider />
        <MenuRow label="Slideshow" icon={<Slideshow size={24} />} onClick={run(actions.slideshow)} />
        <MenuRow label="Add to Album" icon={<AddToAlbum size={24} />} onClick={run(actions.addToAlbum)} />
        {actions.removeFromAlbum && <MenuRow label={actions.removeLabel ?? 'Remove from Album'} icon={actions.removeLabel?.startsWith('This Is Not') ? <NotPersonIcon size={24} /> : <TrashIcon size={24} />} danger onClick={run(actions.removeFromAlbum)} />}
      </div>
    </GlassMenu>
  )
}

/** 选择模式底部中间:选了几张(玻璃胶囊,压在照片上也看得清) */
export function SelectCount({ n }: { n: number }) {
  return (
    <span className="flex min-w-0 flex-1 justify-center">
      <Glass highlight={false} className={`pointer-events-none flex h-12 max-w-full items-center truncate rounded-full px-5 text-[15px] font-semibold text-black dark:text-white ${softShadow}`}>
        {n === 0 ? 'Select Items' : `${n} ${n === 1 ? 'Photo' : 'Photos'} Selected`}
      </Glass>
    </span>
  )
}
