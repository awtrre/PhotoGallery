import type { AlbumSummary, Pin, PhotoQuery } from '../../../api/types'
import type { LibraryOptions } from '../../FilterMenu'
import { buildQuery } from '../../../hooks/useLibraryOptions'
import { dayFace, memoryFace, personFace, tripFace } from '../faces'
import { logicalToday } from '../../../lib/format'

/** 相册集固定后在 Pinned 里的 ID 前缀(和后端一致) */
export const PIN_ALBUM = 'album:'

/** 智能集合(点进去 = 按条件现算的照片):筛选里始终勾着的那一项(lock),用户只能在它的基础上再筛。
 *  query = 筛选菜单里没有的条件,直接加进请求(大类、文档子类、自拍、最近查看);noSort = 顺序固定(最近查看按查看时间),菜单里不显示排序 */
export type Lock = Pick<Partial<LibraryOptions>, 'collection' | 'types'> & { query?: Partial<PhotoQuery>; noSort?: boolean; /** 没选过排序时用哪个(默认 New;回忆按时间从旧到新) */ defaultSort?: 'new' | 'old'; /** 里面不会有截图(精选):菜单里不出现 Screenshots */ noScreenshots?: boolean }
export type SmartId =
  | 'favorites' | 'videos' | 'screenshots' | 'live' | 'archive'
  | 'selfies' | 'screenRecordings' | 'documents' | 'receipts' | 'handwriting' | 'illustrations' | 'qrCodes' | 'recentlyViewed'
export const SMART: Record<SmartId, { title: string; lock: Lock }> = {
  favorites: { title: 'Favorites', lock: { collection: 'favorite' } },
  videos: { title: 'Videos', lock: { types: ['video'] } },
  screenshots: { title: 'Screenshots', lock: { types: ['screenshot'] } },
  live: { title: 'Live Photos', lock: { types: ['live'] } },
  archive: { title: 'Archive', lock: { collection: 'archive' } },
  selfies: { title: 'Selfies', lock: { query: { selfie: true } } },
  screenRecordings: { title: 'Screen Recordings', lock: { types: ['video'], query: { category: '录屏' } } },
  documents: { title: 'Documents', lock: { query: { category: '文档' } } },
  receipts: { title: 'Receipts', lock: { query: { docKind: 'receipt' } } },
  handwriting: { title: 'Handwriting', lock: { query: { docKind: 'handwriting' } } },
  illustrations: { title: 'Illustrations', lock: { query: { docKind: 'illustration' } } },
  qrCodes: { title: 'QR Codes', lock: { query: { docKind: 'qrcode' } } },
  recentlyViewed: { title: 'Recently Viewed', lock: { query: { recent: true }, noSort: true } },
}
export const isSmart = (id: string): id is SmartId => id in SMART

/** 智能集合里实际用的筛选:始终勾着的那项盖在用户选的上面(类型锁住时别的类型不显示;截图集合里不能隐藏截图)。
 *  收藏和归档互斥,Favorites / Archive 里不显示另一个。menu = 给筛选菜单显示的 */
export function lockedOptions(chosen: LibraryOptions, lock: Lock, q?: string) {
  const opts: LibraryOptions = {
    ...chosen,
    collection: lock.collection ?? chosen.collection,
    types: lock.types ?? chosen.types,
    showScreenshots: lock.types?.includes('screenshot') || chosen.showScreenshots,
  }
  const query = buildQuery(opts, { q: q || undefined, ...lock.query })
  return { opts, query, menu: opts }
}

/** Edit 里 Suggestions 的顺序(照苹果)。ready = 已经做好、能固定;没做好的列出来但灰掉,不能加进 Pinned。
 *  苹果的 Recently Deleted、Hidden 换成 Archive;没有 Shared Albums;没有宠物,People 只是人 */
export const SUGGESTIONS: { id: string; title: string; ready: boolean }[] = [
  { id: 'people', title: 'People', ready: true },
  { id: 'albums', title: 'Albums', ready: true },
  { id: 'trips', title: 'Trips', ready: true },
  { id: 'memories', title: 'Memories', ready: true },
  { id: 'featured', title: 'Featured Photos', ready: true },
  { id: 'recentDays', title: 'Recent Days', ready: true },
  { id: 'mediaTypes', title: 'Media Types', ready: true },
  { id: 'utilities', title: 'Utilities', ready: true },
  { id: 'selfies', title: 'Selfies', ready: true },
  { id: 'favorites', title: 'Favorites', ready: true },
  { id: 'map', title: 'Map', ready: true },
  { id: 'videos', title: 'Videos', ready: true },
  { id: 'screenshots', title: 'Screenshots', ready: true },
  { id: 'live', title: 'Live Photos', ready: true },
  { id: 'screenRecordings', title: 'Screen Recordings', ready: true },
  { id: 'archive', title: 'Archive', ready: true },
]

/** 固定入口的名字 */
export const pinTitle = (id: string) => (isSmart(id) ? SMART[id].title : id === 'albums' ? 'Albums' : (SUGGESTIONS.find((s) => s.id === id)?.title ?? id))

/** Pinned 里一个人 / 一次旅行 / 一条回忆 / 某一天的封面 ID 前面加的(Pin 的 ID 和 People、Trips、Memories 那几排里的封面一样,要区分开) */
const PIN_TILE = 'pin:'
const isItem = (id: string) => /^(person|trip|memory|day):/.test(id)

/** Pinned 里的封面:当成一个相册来画(AlbumTile / 长按菜单都能直接用)。id 换成 Pin 的 ID(人物 / 旅行 / 回忆再加 pin: 前缀),
 *  这样和 Albums、People……那几排里同一个的封面区分开(打开 / 返回时找的是 Pinned 里的这一张) */
export const pinFace = (p: Pin): AlbumSummary => {
  if ('album' in p) return { ...p.album, id: p.id }
  if ('person' in p) return { ...personFace(p.person), id: PIN_TILE + p.id }
  if ('trip' in p) return { ...tripFace(p.trip), id: PIN_TILE + p.id }
  if ('memory' in p) return { ...memoryFace(p.memory), id: PIN_TILE + p.id }
  if ('day' in p) return { ...dayFace(p.day, logicalToday()), id: PIN_TILE + p.id }
  return { id: p.id, name: pinTitle(p.id), count: 0, createdAt: 0, updatedAt: 0, cover: p.cover }
}
/** 封面 ID(pinFace 的 id)→ 是 Pinned 里的哪一项 */
export const pinOf = (pins: Pin[], tile: string) => pins.find((p) => (isItem(p.id) ? PIN_TILE + p.id : p.id) === tile)

/** 这个相册集有没有被固定 */
export const albumPinned = (pins: Pin[], albumId: string) => pins.some((p) => p.id === PIN_ALBUM + albumId)

/** 新固定的放在哪:Favorites 最前,用户选的相册(人物、旅行、回忆)其次,各种类型(Videos、Screenshots、Albums……)再次,Archive 最后。
 *  用户自己拖过的顺序不动,新的这项插在同类(和排在它前面的类)的最后一个后面 */
const rank = (id: string) => (id === 'favorites' ? 0 : id.startsWith(PIN_ALBUM) || isItem(id) ? 1 : id === 'archive' ? 3 : 2)
export function insertPin(list: Pin[], pin: Pin): Pin[] {
  const r = rank(pin.id)
  let at = 0
  list.forEach((p, i) => {
    if (rank(p.id) <= r) at = i + 1
  })
  return [...list.slice(0, at), pin, ...list.slice(at)]
}

/** Collections 页 Media Types / Utilities 横条里的每一项 → Pin 的 ID(点开就是这个智能集合 / 地图,也都能固定) */
export const PILL_PIN: Record<string, string> = {
  Videos: 'videos', Selfies: 'selfies', 'Live Photos': 'live', Screenshots: 'screenshots', 'Screen Recordings': 'screenRecordings',
  Archive: 'archive', Favorites: 'favorites', Receipts: 'receipts', Handwriting: 'handwriting', Illustrations: 'illustrations',
  'QR Codes': 'qrCodes', 'Recently Viewed': 'recentlyViewed', Documents: 'documents', Map: 'map',
}
