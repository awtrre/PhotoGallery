import { useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import Header from '../../common/Header'
import ScrollBar from '../../common/ScrollBar'
import { usePageShell, type PageZoom } from '../shared/usePageShell'
import { ZoomCover, ZoomVeil } from '../shared/ZoomParts'
import { CheckIcon, Chevron, Ellipsis, EyeSlashIcon, HeartIcon, MergeIcon, PlusIcon } from '../../icons'
import { softShadow } from '../../glassStyle'
import type { AlbumSummary, FaceCrop, Person } from '../../../api/types'
import FaceCover from '../../common/FaceCover'
import AlbumTile, { type LongPressInfo, type OpenFrom } from '../albums/AlbumTile'
import { ConfirmSheet, GlassMenu, MenuRow } from '../shared/Overlays'
import { EMPTY_COVER } from '../shared/sheet'

/** 一张人脸小图(圆角方形,和其他封面一致):网格小图 / 预览图按人脸框裁(见 FaceCover)。size 不传 = 撑满父元素 */
export function FaceThumb({ crop, size, radius = 14, lazy = false }: { crop: FaceCrop | null; size?: number; radius?: number; /** 长列表里用,见 FaceCover */ lazy?: boolean }) {
  return (
    <span className={`relative block shrink-0 overflow-hidden ${crop ? 'bg-black/[0.06] dark:bg-white/10' : EMPTY_COVER} ${size ? '' : 'h-full w-full'}`} style={{ width: size, height: size, borderRadius: radius }}>
      {crop && <FaceCover crop={crop} lazy={lazy} />}
    </span>
  )
}

/** 合并时留下谁(和后端 /api/people/merge 一样):"我",没有"我"留命名过的,都没命名留最早的 */
const keeperOf = (ps: Person[]) => [...ps].sort((a, b) => Number(b.isMe) - Number(a.isMe) || Number(!a.name) - Number(!b.name) || a.id - b.id)[0]

/**
 * 点 Collections 里的 "People" 标题进来的页面(6.9,照苹果):两列封面("我"在最前,收藏的置顶),底下露出 Library / Collections。
 * 右上角 Edit 进选择模式:封面右下角打蓝勾,底栏 ♡(收藏)/ 选了几个人 / •••(Merge、Hide)。从右边滑进来,返回 / 从左往右滑时往右滑出去
 */
export default function PeoplePage({
  people,
  persons,
  onBulk,
  onSelecting,
  onBack,
  onOpen,
  onLongPress,
  onAdd,
  blocked = () => false,
  zoom,
}: {
  people: AlbumSummary[]
  /** 和 people 一一对应的人(选择模式里收藏、合并要用) */
  persons: Person[]
  onBulk: (ids: number[], what: Person['visibility'] | 'merge') => Promise<unknown>
  /** 进 / 出选择模式(选择模式的底栏盖住 Library / Collections) */
  onSelecting: (on: boolean) => void
  onBack: () => void
  onOpen: (face: AlbumSummary, from: OpenFrom) => void
  onLongPress: (face: AlbumSummary, info: LongPressInfo) => void
  /** 右上角 +:把还没出现在 People 里的人加进来(出现得少的人不会自动显示) */
  onAdd?: () => void
  blocked?: () => boolean
  /** 从 Pinned 里的封面点进来:从封面放大出来(见 usePageShell) */
  zoom?: PageZoom
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Set<number>>(() => new Set())
  const [menuOpen, setMenuOpen] = useState(false)
  const [merging, setMerging] = useState(false)
  const [hiding, setHiding] = useState(false)
  const { root, exit, cover, veil } = usePageShell(zoom, onBack, () => selecting || blocked())
  const idOf = (face: AlbumSummary) => Number(face.id.slice(7)) // person:<id>
  const chosen = persons.filter((p) => picked.has(p.id))
  const stop = () => {
    setSelecting(false)
    onSelecting(false)
    setPicked(new Set())
    setMenuOpen(false)
  }
  const toggle = (id: number) => setPicked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)))
  const allFav = chosen.length > 0 && chosen.every((p) => p.visibility === 'favorite')
  const run = (what: Person['visibility'] | 'merge') => {
    const ids = chosen.map((p) => p.id)
    stop()
    void onBulk(ids, what)
  }
  const keeper = chosen.length >= 2 ? keeperOf(chosen) : null
  const names = new Set(chosen.map((p) => p.name).filter(Boolean))
  const circle = `pointer-events-auto grid h-12 w-12 place-items-center rounded-full text-black dark:text-white ${softShadow}`
  const pill = `grid h-11 place-items-center rounded-full px-5 text-[17px] font-medium text-black dark:text-white ${softShadow}`
  return (
    <>
    <ZoomVeil veil={veil} />
    <div ref={root} data-layer="people" className="absolute inset-0 bg-white select-none dark:bg-black" style={{ WebkitTouchCallout: 'none' }}>
      <ScrollBar scroller={scroller} />
      <div ref={scroller} className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain" style={{ paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)' }}>
        <div className="grid grid-cols-2 gap-3 px-6">
          {people.map((p) => (
            <div key={p.id} className="relative">
              <AlbumTile album={p} size="fill" onOpen={(from) => (selecting ? toggle(idOf(p)) : onOpen(p, from))} onLongPress={(info) => !selecting && onLongPress(p, info)} />
              {selecting && picked.has(idOf(p)) && (
                <span className="bg-primary pointer-events-none absolute right-2.5 bottom-2.5 grid h-7 w-7 place-items-center rounded-full text-white ring-2 ring-white">
                  <CheckIcon size={15} />
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      <Header
        title="People"
        center
        left={
          selecting ? undefined : (
            <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Back" onClick={exit}>
              <Chevron dir="left" size={20} />
            </Glass>
          )
        }
        right={
          <div className="flex items-center gap-2">
            <Glass component="button" highlight={false} className={pill} onClick={() => {
              if (selecting) return stop()
              setSelecting(true)
              onSelecting(true)
            }}>
              {selecting ? 'Cancel' : 'Edit'}
            </Glass>
            {!selecting && onAdd && (
              <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Add People" onClick={onAdd}>
                <PlusIcon size={22} />
              </Glass>
            )}
          </div>
        }
      />
      {/* 选择模式的底栏(照苹果):♡ 收藏选中的人 / 选了几个 / •••(Merge、Hide) */}
      {selecting && (
        // 和标签栏在同一个位置原地交叉淡入淡出(只动透明度):以前标签栏往下滑走、这条直接出现,看着像被挤下去;带毛玻璃的元素做位移在电脑上也卡
        <div className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--k-safe-area-bottom)+12px)] z-30 flex items-center justify-between px-5" style={{ animation: 'vwr-fade-in 200ms ease-out' }}>
          <Glass component="button" highlight={false} className={circle} aria-label={allFav ? 'Unfavorite' : 'Favorite'} aria-disabled={!chosen.length} onClick={() => chosen.length && run(allFav ? 'normal' : 'favorite')}>
            <HeartIcon filled={allFav} />
          </Glass>
          <span className="text-[16px] font-semibold text-black dark:text-white">{chosen.length ? `${chosen.length} ${chosen.length === 1 ? 'Person' : 'People'} Selected` : 'Select People'}</span>
          <Glass component="button" highlight={false} className={circle} aria-label="More" aria-disabled={!chosen.length} onClick={() => chosen.length && setMenuOpen((o) => !o)}>
            <Ellipsis size={22} />
          </Glass>
        </div>
      )}
      <GlassMenu open={menuOpen} onClose={() => setMenuOpen(false)} width={230} origin="calc(100% - 24px) calc(100% - 24px)" style={{ right: 20, bottom: 'calc(var(--k-safe-area-bottom) + 76px)' }}>
        {chosen.length >= 2 && (
          <MenuRow
            label="Merge"
            icon={<MergeIcon />}
            onClick={() => {
              setMenuOpen(false)
              setMerging(true)
            }}
          />
        )}
        <MenuRow
          label="Hide"
          icon={<EyeSlashIcon />}
          danger
          onClick={() => {
            setMenuOpen(false)
            setHiding(true)
          }}
        />
      </GlassMenu>
      <ConfirmSheet
        open={merging && !!keeper}
        title={`Merge ${chosen.length} People?`}
        message={names.size >= 2 && keeper?.name ? `These photos will all be identified as ${keeper.name}.` : 'These photos will all be identified as the same person.'}
        confirmLabel="Merge"
        destructive={false}
        onConfirm={() => {
          setMerging(false)
          run('merge')
        }}
        onCancel={() => setMerging(false)}
      />
      <ConfirmSheet
        open={hiding && chosen.length > 0}
        title={chosen.length === 1 ? `Hide ${chosen[0].name ?? 'This Person'}?` : `Hide ${chosen.length} People?`}
        message={chosen.length === 1 ? 'This person will no longer appear in People.' : 'These people will no longer appear in People.'}
        confirmLabel="Hide"
        onConfirm={() => {
          setHiding(false)
          run('hidden')
        }}
        onCancel={() => setHiding(false)}
      />
      <ZoomCover cover={cover} face={zoom?.face} />
    </div>
    </>
  )
}
