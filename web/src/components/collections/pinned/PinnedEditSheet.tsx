import { useState } from 'react'
import type { AlbumSummary, Pin } from '../../../api/types'
import { CircleSign } from '../../icons'
import { Sheet } from '../shared/EditSheet'
import type { SizeMode } from '../home/CollectionsMenu'
import type { SectionId } from '../home/sections'
import CollectionsPicker, { type PickItems } from './CollectionsPicker'
import ReorderList from '../home/ReorderList'
import { SUGGESTIONS, insertPin, pinFace, pinTitle } from './pins'

const RED = 'text-[#ff3b30]'
const GREEN = 'text-[#34c759]'

/**
 * Pinned 的 Edit(照苹果):
 * - 上面是已经固定的,左边红色减号 = 取消固定(落到下面的 Suggestions 里),右边三条杠拖动排序
 * - SUGGESTIONS:还没固定的,绿色加号固定(按类别插到合适的位置,见 insertPin);还没做好的集合也列出来,但灰掉、加不了
 * - Any Collection or Album:再升起一页 Collections(order / size 和首页一样),勾选要固定的(取消勾 = 取消固定),右上角的勾保存
 * 每改一下就存(onChange 给出新的完整列表)
 */
export default function PinnedEditSheet({ pins, albums, items, order, size, onChange, onClose }: { pins: Pin[]; albums: AlbumSummary[]; /** Any Collection or Album 里各栏能选的(见 CollectionsPicker) */ items: PickItems; order: SectionId[]; size: SizeMode; onChange: (next: Pin[]) => void; onClose: () => void }) {
  const [picking, setPicking] = useState(false)
  const ids = pins.map((p) => p.id)
  const byId = new Map(pins.map((p) => [p.id, p]))
  const name = (id: string) => {
    const p = byId.get(id)
    return p ? pinFace(p).name : pinTitle(id)
  }
  const add = (p: Pin) => onChange(insertPin(pins, p))
  const suggestions = SUGGESTIONS.filter((s) => !byId.has(s.id))
  const row = 'flex h-[55px] w-full items-center gap-4 border-b border-black/10 text-left dark:border-white/15'

  return (
    <>
      <Sheet title="Pinned" onClose={onClose}>
        <div className="pb-10">
          {pins.length > 0 && (
            <ReorderList
              order={ids}
              onChange={(next) => onChange(next.map((id) => byId.get(id)!))}
              label={name}
              bg="bg-[#f2f2f7] dark:bg-black"
              leading={(id) => (
                <button type="button" aria-label={`Unpin ${name(id)}`} className={`-m-2 shrink-0 p-2 ${RED}`} onClick={() => onChange(pins.filter((p) => p.id !== id))}>
                  <CircleSign />
                </button>
              )}
            />
          )}
          <p className="px-6 pt-7 pb-1 text-[15px] font-semibold tracking-wide text-black/45 uppercase dark:text-white/45">Suggestions</p>
          <div className="px-6">
            {suggestions.map((s) => (
              <button
                key={s.id}
                type="button"
                disabled={!s.ready}
                aria-label={`Pin ${s.title}`}
                className={row}
                onClick={() => add({ id: s.id, cover: null })} // 封面存好后由后端给
              >
                <span className={`shrink-0 ${s.ready ? GREEN : 'text-neutral-400 opacity-40'}`}>
                  <CircleSign plus />
                </span>
                <span className={`min-w-0 flex-1 truncate text-[22px] font-bold ${s.ready ? 'text-black dark:text-white' : 'text-black/30 dark:text-white/30'}`}>{s.title}</span>
              </button>
            ))}
            <button type="button" className={`${row} border-b-0`} onClick={() => setPicking(true)}>
              <span className="text-primary shrink-0">
                <CircleSign plus />
              </span>
              <span className="min-w-0 flex-1 truncate text-[22px] font-bold text-black dark:text-white">Any Collection or Album</span>
            </button>
          </div>
        </div>
      </Sheet>

      {/* 选集合固定:和 Collections 页一样的样子,点了打勾 / 取消,右上角的勾保存(第 2 层,顶边比 Edit 低一点) */}
      {picking && <CollectionsPicker order={order} size={size} albums={albums} items={items} pins={pins} onDone={onChange} onClose={() => setPicking(false)} />}
    </>
  )
}
