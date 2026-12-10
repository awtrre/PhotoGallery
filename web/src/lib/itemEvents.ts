import type { Item } from '../api/types'

// 改了照片(收藏、归档、时间、地点、加进相册)时广播出去:所有开着的照片列表(Library、相册、搜索……)先在本地跟着改,
// 不等后端;后端的结果由发件箱写进去,之后重新取的时候也是改过的。和换封面一样:先改界面,失败(被拒)才改回来
const ITEMS = 'pg:items-changed'
const ALBUM_ADD = 'pg:album-add'
const VIEWED = 'pg:viewed'

export type ItemsChange = { items: Item[]; changes: Partial<Item> }
export type AlbumAdd = { albumId: string; items: Item[] }

/** items:改之前的照片;changes:改了什么 */
export const broadcastItems = (items: Item[], changes: Partial<Item>) => {
  if (items.length) window.dispatchEvent(new CustomEvent<ItemsChange>(ITEMS, { detail: { items, changes } }))
}
/** 这些照片加进了这个相册 */
export const broadcastAlbumAdd = (albumId: string, items: Item[]) => {
  if (items.length) window.dispatchEvent(new CustomEvent<AlbumAdd>(ALBUM_ADD, { detail: { albumId, items } }))
}
export const onItemsChanged = (fn: (e: ItemsChange) => void) => {
  const h = (e: Event) => fn((e as CustomEvent<ItemsChange>).detail)
  window.addEventListener(ITEMS, h)
  return () => window.removeEventListener(ITEMS, h)
}
export const onAlbumAdd = (fn: (e: AlbumAdd) => void) => {
  const h = (e: Event) => fn((e as CustomEvent<AlbumAdd>).detail)
  window.addEventListener(ALBUM_ADD, h)
  return () => window.removeEventListener(ALBUM_ADD, h)
}

/** 在查看器里看了一张(记进了 Recently Viewed):开着的 Recently Viewed 列表重新排一遍,刚看的到最前面 */
export const broadcastViewed = () => window.dispatchEvent(new Event(VIEWED))
export const onViewed = (fn: () => void) => {
  window.addEventListener(VIEWED, fn)
  return () => window.removeEventListener(VIEWED, fn)
}
