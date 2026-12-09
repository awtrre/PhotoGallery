import type { Item } from '../api/types'

/** 收藏和归档互斥(和后端 /api/assets/favorite、/archive 一致):收藏一张归档的照片会取消归档,归档一张收藏的照片会取消收藏 */
export const flagChanges = (kind: 'favorite' | 'archived', value: boolean): Partial<Item> =>
  kind === 'favorite' ? (value ? { favorite: true, archived: false } : { favorite: false }) : value ? { archived: true, favorite: false } : { archived: false }
