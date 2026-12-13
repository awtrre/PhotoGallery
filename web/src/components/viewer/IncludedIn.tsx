import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AlbumRef } from '../../api/types'
import { Chevron } from '../icons'
import { Sheet } from '../collections/shared/EditSheet'

/** 点一下(手机和电脑都管用)。手机上详情栏在可滑动的容器里,浏览器 / 查看器的手势处理有时会吞掉 click,
 *  所以同时监听 touchend(手指没怎么动就算点了),再用时间戳避免和随后补发的 click 重复触发 */
function useTap(fn: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null)
  const last = useRef(0)
  const fire = () => {
    last.current = Date.now()
    fn()
  }
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0]
      start.current = { x: t.clientX, y: t.clientY }
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const s = start.current
      const t = e.changedTouches[0]
      start.current = null
      if (s && Math.hypot(t.clientX - s.x, t.clientY - s.y) < 10) {
        e.preventDefault() // 不再补发 click
        fire()
      }
    },
    onClick: () => {
      if (Date.now() - last.current > 600) fire()
    },
  }
}

function AlbumLine({ album, onPick }: { album: AlbumRef; onPick: () => void }) {
  const tap = useTap(onPick)
  return (
    <button type="button" className="flex w-full items-center gap-4 border-b border-black/10 py-3 text-left last:border-b-0 dark:border-white/15" {...tap}>
      <span className="sq-12 h-16 w-16 shrink-0 overflow-hidden bg-gradient-to-b from-[#ececf0] to-[#9a9aa1] dark:from-[#3b3b3f] dark:to-[#1c1c1e]">{album.cover && <img decoding="async" src={album.cover.thumb} alt="" className="h-full w-full object-cover" draggable={false} />}</span>
      <span className="min-w-0 flex-1 truncate text-[19px]">{album.name}</span>
    </button>
  )
}

const CARD = 'sq-14 bg-black/[0.055] dark:bg-white/[0.09]' // 和 DetailSheet 里其他卡片一致
const GRAY = 'text-neutral-500 dark:text-neutral-400'

/**
 * 照片详情里的 "Included in"(卡片样式和详情栏里其他卡片一致):
 * - 在 1 个相册里:[封面] Included in 名字 ›(箭头紧跟在名字后面,不再贴在卡片最右边),点一下直接跳到那个相册
 * - 在 2 个及以上:[封面] Included in N albums ›,点一下弹出一页(标题 Albums,下面 "Included in:" 一行一个相册),再选要去哪个
 */
export default function IncludedIn({ albums, onOpenAlbum }: { albums: AlbumRef[]; onOpenAlbum?: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const many = albums.length > 1
  const tap = useTap(() => (many ? setOpen(true) : albums[0] && onOpenAlbum?.(albums[0].id)))
  if (albums.length === 0) return null
  const first = albums[0]
  return (
    <>
      <button type="button" className={`mt-4 flex w-full items-center gap-3 p-2.5 text-left ${CARD}`} {...tap}>
        <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-neutral-300 dark:bg-neutral-700">{first.cover && <img decoding="async" src={first.cover.thumb} alt="" className="h-full w-full object-cover" draggable={false} />}</span>
        <span className={`flex min-w-0 items-center gap-1.5 text-[15px] ${GRAY}`}>
          <span className="shrink-0 whitespace-nowrap">Included in</span>
          <span className="min-w-0 truncate font-medium text-black dark:text-white">{many ? `${albums.length} albums` : first.name}</span>
          <Chevron dir="right" size={14} className="shrink-0" />
        </span>
      </button>
      {open &&
        // 弹出页要盖住整个查看器,而详情栏本身是个会滚动的容器,所以挂到查看器的根节点上
        createPortal(
          <Sheet title="Albums" onClose={() => setOpen(false)}>
            {(close) => (
              <div className="px-5 pb-8">
                <p className="py-4 text-[17px] font-medium text-neutral-400">Included in:</p>
                {albums.map((a) => (
                  <AlbumLine
                    key={a.id}
                    album={a}
                    onPick={() => {
                      close()
                      window.setTimeout(() => onOpenAlbum?.(a.id), 240) // 等页滑下去再跳
                    }}
                  />
                ))}
              </div>
            )}
          </Sheet>,
          (document.querySelector('.vwr-root') as HTMLElement | null) ?? document.body,
        )}
    </>
  )
}
