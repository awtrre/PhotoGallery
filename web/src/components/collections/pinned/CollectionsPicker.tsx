import { useState } from 'react'
import type { AlbumSummary, Pin } from '../../../api/types'
import { CheckIcon } from '../../icons'
import { useLongPress } from '../../common/useLongPress'
import { DoneButton, Sheet } from '../shared/EditSheet'
import AlbumContextMenu, { type CtxTarget } from '../albums/AlbumContextMenu'
import { AlbumFace, type LongPressInfo, type TileSize } from '../albums/AlbumTile'
import { SIZE } from '../albums/tileSize'
import type { SizeMode } from '../home/CollectionsMenu'
import { SECTIONS, type SectionId } from '../home/sections'
import { EmptyCard, PillGrid } from '../home/SectionCards'
import { PILL_PIN, PIN_ALBUM, insertPin } from './pins'

/** People、Trips、Memories、Recent Days 这些栏里能选的:每一项的封面(id 就是 Pin 的 ID)和选中后加进去的 Pin */
export type PickItems = Partial<Record<SectionId, { face: AlbumSummary; pin: Pin }[]>>

/** 一个相册封面:点一下选中 / 取消(右下角蓝勾);按住浮起封面预览(和 Collections 页长按一样,只是没有菜单) */
function PickTile({ album, size, on, onToggle, onLongPress }: { album: AlbumSummary; size: TileSize; on: boolean; onToggle: () => void; onLongPress: (info: LongPressInfo) => void }) {
  const s = SIZE[size]
  const press = useLongPress((el) => onLongPress({ rect: el.getBoundingClientRect(), radius: s.radius, font: s.font }), onToggle)
  return (
    <button
      type="button"
      data-pick-tile={album.id}
      aria-label={album.name}
      aria-pressed={on}
      className="relative block shrink-0 self-start text-left"
      style={{ width: s.w, height: s.w, WebkitTouchCallout: 'none' }}
      {...press}
    >
      <AlbumFace album={album} radius={s.radius} font={s.font} style={{ width: '100%', height: '100%' }} />
      {on && (
        <span className="bg-primary absolute right-2.5 bottom-2.5 grid h-6 w-6 place-items-center rounded-full text-white shadow ring-2 ring-white">
          <CheckIcon size={14} />
        </span>
      )}
    </button>
  )
}

/**
 * Pinned 的 Edit → Any Collection or Album:就是 Collections 页本身(栏的顺序、封面大小和首页一样,都展开,没有 Pinned 这一栏),
 * 只是点了不进去看照片,而是选中 / 取消(右下角蓝勾,和选照片一样):相册封面、人物 / 旅行 / 回忆 / 某一天的封面、
 * Media Types 里能固定的横条(Videos、Live Photos、Screenshots)。
 * 没有 Featured Photos 这一栏(整页固定在 Suggestions 里)。已经固定的一开始就勾着,取消勾 = 取消固定。点右上角的勾才保存。长按封面浮起预览(点浮起来的封面同样是选中 / 取消)。
 * 还没做好的栏照样是灰色空状态卡片,横条里不能固定的灰掉
 */
export default function CollectionsPicker({
  order,
  size,
  albums,
  items,
  pins,
  onDone,
  onClose,
}: {
  order: SectionId[]
  size: SizeMode
  albums: AlbumSummary[]
  items: PickItems
  pins: Pin[]
  /** 点了右上角的勾:新的完整列表 */
  onDone: (next: Pin[]) => void
  onClose: () => void
}) {
  const listed = Object.values(items).flat()
  const itemIds = new Set(listed.map((x) => x.face.id))
  /** 这一页能选的固定入口:相册、各栏里的人物 / 旅行 / 回忆……,和 Media Types 里能固定的几项(下了架的回忆不在这里,勾不掉,照样留着) */
  const pickable = (id: string) => id.startsWith(PIN_ALBUM) || itemIds.has(id) || Object.values(PILL_PIN).includes(id)
  /** 封面 ID → Pin 的 ID(相册的封面 ID 是相册 ID) */
  const pinId = (tile: string) => (itemIds.has(tile) ? tile : PIN_ALBUM + tile)
  const [sel, setSel] = useState<Set<string>>(() => new Set(pins.map((p) => p.id).filter(pickable)))
  const [peek, setPeek] = useState<CtxTarget | null>(null)
  // 没有 Pinned 这一栏;Featured Photos 只能整页固定,在 Suggestions 里加,这里不列
  const ids = order.filter((id) => id !== 'pinned' && id !== 'featured')
  const tileSize = (index: number): TileSize => (index === 0 && size === 'featured' ? 'large' : size === 'medium' ? 'medium' : 'small')
  const toggle = (id: string) =>
    setSel((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const had = new Set(pins.map((p) => p.id))
  const changed = [...sel].some((id) => !had.has(id)) || pins.some((p) => pickable(p.id) && !sel.has(p.id))
  // 取消勾的拿掉;新勾上的按页面上的顺序(相册在前,Media Types 按横条顺序)一个个插到合适的位置(见 insertPin)
  const result = () => {
    let next = pins.filter((p) => !pickable(p.id) || sel.has(p.id))
    for (const a of albums) if (sel.has(PIN_ALBUM + a.id) && !had.has(PIN_ALBUM + a.id)) next = insertPin(next, { id: PIN_ALBUM + a.id, album: a })
    for (const id of ids) for (const x of items[id] ?? []) if (sel.has(x.face.id) && !had.has(x.face.id)) next = insertPin(next, x.pin)
    for (const id of Object.values(PILL_PIN)) if (sel.has(id) && !had.has(id)) next = insertPin(next, { id, cover: null })
    return next
  }

  const body = (id: SectionId, index: number) => {
    const def = SECTIONS[id]
    const ts = tileSize(index)
    const list = items[id]
    if (list?.length)
      return (
        <div data-hscroll className="-my-1 flex gap-3 overflow-x-auto overscroll-x-contain px-6 py-1 [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
          {list.map(({ face }) => (
            <PickTile key={face.id} album={face} size={ts} on={sel.has(face.id)} onToggle={() => toggle(face.id)} onLongPress={(info) => setPeek({ ...info, album: face })} />
          ))}
          <span className="w-3 shrink-0" />
        </div>
      )
    if (def.kind === 'empty') return <EmptyCard icon={def.icon} heading={def.heading} text={def.text} />
    if (def.kind === 'pills')
      return <PillGrid pills={def.pills} canPick={(label) => !!PILL_PIN[label]} picked={(label) => !!PILL_PIN[label] && sel.has(PILL_PIN[label])} onPick={(label) => toggle(PILL_PIN[label])} />
    if (albums.length === 0) return <div className="mx-6 py-8 text-center text-[15px] text-black/45 dark:text-white/45">No Albums</div>
    return (
      <div data-hscroll className="-my-1 flex gap-3 overflow-x-auto overscroll-x-contain px-6 py-1 [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
        {albums.map((a) => (
          <PickTile key={a.id} album={a} size={ts} on={sel.has(PIN_ALBUM + a.id)} onToggle={() => toggle(PIN_ALBUM + a.id)} onLongPress={(info) => setPeek({ ...info, album: a })} />
        ))}
        <span className="w-3 shrink-0" />
      </div>
    )
  }

  return (
    <>
      <Sheet
        title="Collections"
        level={2}
        onClose={onClose}
        action={(close) => (
          <DoneButton
            enabled={changed}
            onClick={() => {
              onDone(result())
              close()
            }}
          />
        )}
      >
        <div className="pb-10 select-none" style={{ containerType: 'inline-size', WebkitTouchCallout: 'none' } as React.CSSProperties}>
          {ids.map((id, index) => (
            <section key={id}>
              <div className="flex h-[55px] items-center px-6 text-[22px] font-bold text-black dark:text-white">
                <span className="truncate">{SECTIONS[id].title}</span>
              </div>
              <div className="pb-6">{body(id, index)}</div>
            </section>
          ))}
        </div>
      </Sheet>
      {/* 长按的封面预览(比 sheet 高);点浮起来的封面 = 选中 / 取消 */}
      <AlbumContextMenu target={peek} onClose={() => setPeek(null)} onOpen={(a) => toggle(pinId(a.id))} origin={(a) => `[data-pick-tile="${CSS.escape(a.id)}"]`} z={[55, 56]} />
    </>
  )
}
