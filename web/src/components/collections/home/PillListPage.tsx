import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Glass } from 'konsta/react'
import Header from '../../common/Header'
import ScrollBar from '../../common/ScrollBar'
import { usePageShell, type PageZoom } from '../shared/usePageShell'
import { ZoomCover, ZoomVeil } from '../shared/ZoomParts'
import { Chevron } from '../../icons'
import { DoneButton } from '../shared/EditSheet'
import ReorderList from './ReorderList'
import { useLatest } from '../../../hooks/useLatest'
import { softShadow } from '../../glassStyle'
import { api } from '../../../api/client'
import type { OpenFrom } from '../albums/AlbumTile'
import { PILL_PIN } from '../pinned/pins'
import { pillTile, type Pill } from './sections'

const ROW_R = 10

/** 点 Collections 里的 "Media Types" / "Utilities" 标题进来的页面(和苹果相册一样):一张灰色圆角卡片里一行一项,右边是张数;
 *  点一行从这一行放大出那个集合。从右边滑进来,右滑 / 返回键回 Collections。
 *  右上角 Edit:按住右边的三条杠上下拖排顺序(首页的长条跟着变),左上角 Reset 恢复默认顺序,右上角对勾完成 */
export default function PillListPage({
  title,
  pills,
  onBack,
  onOpen,
  onReorder,
  onReset,
  covered = false,
  blocked = () => false,
  zoom,
}: {
  /** 从 Pinned 里的封面点进来:从封面放大出来(见 usePageShell) */
  zoom?: PageZoom
  title: string
  pills: Pill[]
  onBack: () => void
  onOpen: (label: string, from: OpenFrom) => void
  /** 拖完排好的新顺序(名字列表) */
  onReorder: (labels: string[]) => void
  onReset: () => void
  /** 上面盖着打开的集合:isolate,自己的顶栏只在这一层里叠 */
  covered?: boolean
  /** 上面还盖着别的页面时不响应右滑 */
  blocked?: () => boolean
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState(false)
  const editingRef = useLatest(editing)
  const { root, exit, cover, veil } = usePageShell(zoom, onBack, () => editingRef.current || blocked())
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  useEffect(() => {
    let live = true
    api
      .collectionCounts()
      .then((r) => live && setCounts(r.counts))
      .catch(() => {}) // 数不出来就不显示张数
    return () => {
      live = false
    }
  }, [])
  const open = (label: string) => (e: MouseEvent<HTMLButtonElement>) => onOpen(label, { rect: e.currentTarget.getBoundingClientRect(), radius: ROW_R })

  return (
    <>
    <ZoomVeil veil={veil} />
    <div ref={root} data-layer="pills" className={`absolute inset-0 bg-white select-none dark:bg-black ${covered ? 'isolate' : ''}`} style={{ WebkitTouchCallout: 'none' }}>
      <ScrollBar scroller={scroller} />
      <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)' }}>
        {editing ? (
          <div className="sq-14 mx-6 bg-[#f2f2f2] py-1 dark:bg-[#1c1c1e]">
            <ReorderList
              order={pills.map((p) => p.label)}
              onChange={onReorder}
              row={44}
              className="px-4"
              border=""
              bg="bg-[#f2f2f2] dark:bg-[#1c1c1e]"
              labelClass="text-[17px]"
              leading={(label) => <span className="shrink-0 text-black/45 dark:text-white/45">{pills.find((p) => p.label === label)?.icon}</span>}
              gap="gap-3"
              handleClass="-my-2 -mr-2 p-2"
              label={(label) => label}
            />
          </div>
        ) : (
        <div className="sq-14 mx-6 bg-black/[0.05] py-1 dark:bg-white/10">
          {pills.map((p) => {
            const n = counts?.[PILL_PIN[p.label]]
            return (
              <button
                key={p.label}
                type="button"
                data-album-tile={pillTile(p.label)}
                data-radius={ROW_R}
                data-cover-clone
                onClick={open(p.label)}
                className="flex h-11 w-full items-center gap-3 px-4 text-left text-[17px] text-black dark:text-white"
              >
                <span className="shrink-0 text-black/45 dark:text-white/45">{p.icon}</span>
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                {n !== undefined && <span className="shrink-0 text-[15px] text-black/40 tabular-nums dark:text-white/40">{n.toLocaleString('en-US')}</span>}
              </button>
            )
          })}
        </div>
        )}
      </div>

      <Header
        title={title}
        center
        left={
          editing ? (
            <Glass component="button" highlight={false} className={`grid h-11 place-items-center rounded-full px-5 text-[17px] font-medium text-black dark:text-white ${softShadow}`} onClick={onReset}>
              Reset
            </Glass>
          ) : (
            <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Back" onClick={exit}>
              <Chevron dir="left" size={20} />
            </Glass>
          )
        }
        right={
          editing ? (
            <DoneButton onClick={() => setEditing(false)} />
          ) : (
            <Glass component="button" highlight={false} className={`grid h-11 place-items-center rounded-full px-5 text-[17px] font-medium text-black dark:text-white ${softShadow}`} onClick={() => setEditing(true)}>
              Edit
            </Glass>
          )
        }
      />
      <ZoomCover cover={cover} face={zoom?.face} />
    </div>
    </>
  )
}
