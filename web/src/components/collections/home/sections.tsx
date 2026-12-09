import type { ReactNode } from 'react'
import { ArchiveIcon, CalendarFillIcon, DocumentIcon, EyeIcon, HandwritingIcon, HeartIcon, IllustrationIcon, LivePhotoIcon, MapIcon, MemoriesIcon, PersonFillIcon, PinFillIcon, QrCodeIcon, ReceiptIcon, ScreenRecordingIcon, ScreenshotIcon, SelfieIcon, StarPhotoIcon, SuitcaseFillIcon, VideoIcon } from '../../icons'

/** Collections 页的九栏(去掉了苹果相册里的 Shared Albums 和 Wallpaper Suggestions) */
export type SectionId = 'memories' | 'pinned' | 'albums' | 'people' | 'featured' | 'recent' | 'trips' | 'media' | 'utilities'

/** 默认顺序(和苹果相册一致) */
export const DEFAULT_ORDER: SectionId[] = ['memories', 'pinned', 'albums', 'people', 'featured', 'recent', 'trips', 'media', 'utilities']

/** 按用户排过的顺序(名字列表,见 Media Types / Utilities 列表页的 Edit)排长条;记着的名字里没有的(新加的)接在最后,已经去掉的跳过 */
export function arrangePills(pills: Pill[], order?: string[]): Pill[] {
  if (!order?.length) return pills
  const byLabel = new Map(pills.map((p) => [p.label, p]))
  const picked = order.map((l) => byLabel.get(l)).filter((p): p is Pill => !!p)
  return [...picked, ...pills.filter((p) => !order.includes(p.label))]
}

/** 长条在页面上的标记(data-album-tile):点开的集合从这里放大出来、返回时缩回这里 */
export const pillTile = (label: string) => `pill:${label}`

/** 点了打开什么见 pins.ts 的 PILL_PIN */
export type Pill = { label: string; icon: ReactNode }

export type SectionDef = { title: string } & (
  | { kind: 'albums' }
  /** 还没做 / 要定期计算的栏:一张灰色的空状态卡片 */
  | { kind: 'empty'; icon: ReactNode; heading: string; text: string }
  /** Media Types / Utilities:横条每列 3 个(先排满一列再排下一列),多了往右横着滑,没有小中大 */
  | { kind: 'pills'; pills: Pill[] }
)

const AUTO = 'will appear here when more photos and videos are added to the library.'

export const SECTIONS: Record<SectionId, SectionDef> = {
  memories: { title: 'Memories', kind: 'empty', icon: <MemoriesIcon size={40} />, heading: 'No Memories Available', text: `Memories ${AUTO}` },
  pinned: { title: 'Pinned', kind: 'empty', icon: <PinFillIcon size={40} />, heading: 'No Pinned Collections', text: 'Pin your favorite albums and other collections to keep them here.' },
  albums: { title: 'Albums', kind: 'albums' },
  people: { title: 'People', kind: 'empty', icon: <PersonFillIcon size={40} />, heading: 'No People Available', text: `People ${AUTO}` },
  featured: { title: 'Featured Photos', kind: 'empty', icon: <StarPhotoIcon size={40} />, heading: 'No Featured Photos Available', text: `Featured photos ${AUTO}` },
  recent: { title: 'Recent Days', kind: 'empty', icon: <CalendarFillIcon size={40} />, heading: 'No Recent Days Available', text: `Recent days ${AUTO}` },
  trips: { title: 'Trips', kind: 'empty', icon: <SuitcaseFillIcon size={40} />, heading: 'No Trips Available', text: `Trips ${AUTO}` },
  // 和苹果相册一样的顺序;苹果的 Portrait、Animated 不做
  media: {
    title: 'Media Types',
    kind: 'pills',
    pills: [
      { label: 'Videos', icon: <VideoIcon size={22} /> },
      { label: 'Selfies', icon: <SelfieIcon size={22} /> },
      { label: 'Live Photos', icon: <LivePhotoIcon size={22} /> },
      { label: 'Screenshots', icon: <ScreenshotIcon size={22} /> },
      { label: 'Screen Recordings', icon: <ScreenRecordingIcon size={22} /> },
    ],
  },
  // 照苹果的顺序:Hidden、Recently Deleted 换成 Archive;Duplicates、Recently Saved / Edited / Shared、Imports 不做。
  // Receipts、Handwriting、Illustrations、QR Codes 打算让 AI 在"文档"大类下面再分小类
  utilities: {
    title: 'Utilities',
    kind: 'pills',
    pills: [
      { label: 'Archive', icon: <ArchiveIcon size={22} /> },
      { label: 'Favorites', icon: <HeartIcon size={22} /> },
      { label: 'Receipts', icon: <ReceiptIcon size={22} /> },
      { label: 'Handwriting', icon: <HandwritingIcon size={22} /> },
      { label: 'Illustrations', icon: <IllustrationIcon size={22} /> },
      { label: 'QR Codes', icon: <QrCodeIcon size={22} /> },
      { label: 'Recently Viewed', icon: <EyeIcon size={22} /> },
      { label: 'Documents', icon: <DocumentIcon size={22} /> },
      { label: 'Map', icon: <MapIcon size={22} /> },
    ],
  },
}
