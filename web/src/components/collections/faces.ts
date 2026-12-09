import type { AlbumSummary, Day, Memory, Person, Trip } from '../../api/types'
import { dayTitle, tripRange } from '../../lib/format'

/** 人物、旅行、回忆当成一个相册来画(AlbumTile / 长按菜单 / 选封面网格都能直接用)。Collections 首页的几排、列表页、Pinned 里固定的都用这几个 */

/** 人物封面:网格小图按人脸框裁(见 FaceCover),不用等另外裁好;收藏的人名字前面一个小爱心 */
export const personFace = (p: Person): AlbumSummary => ({
  id: `person:${p.id}`,
  name: p.name ?? (p.isMe ? 'Me' : 'Unnamed'),
  count: p.count,
  createdAt: 0,
  updatedAt: 0,
  cover: p.cover ? { id: p.cover.assetId, thumb: p.cover.thumb, crop: p.cover } : null,
  favorite: p.visibility === 'favorite',
})

/** 旅行:标题是目的地,下面一行是日期范围(可能的旅行没有标题:标题是日期,下面一行是张数) */
export const tripFace = (t: Trip): AlbumSummary => ({
  id: `trip:${t.id}`,
  name: t.title ?? tripRange(t.start, t.end),
  subtitle: t.title ? tripRange(t.start, t.end) : `${t.count.toLocaleString('en-US')} Photos`,
  count: t.count,
  createdAt: 0,
  updatedAt: 0,
  cover: t.cover,
})

/** 回忆:标题 + 下面一行小字;收藏的有小爱心 */
export const memoryFace = (m: Memory): AlbumSummary => ({ id: `memory:${m.id}`, name: m.title, subtitle: m.subtitle ?? undefined, count: 0, createdAt: 0, updatedAt: 0, cover: m.cover, favorite: m.favorite })

/** Recent Days 的一天:标题 Today / Yesterday / 星期几 / 日期,下面一行是地点或标签 */
export const dayFace = (d: Day, today: number): AlbumSummary => ({ id: `day:${d.day}`, name: dayTitle(d.day, today), subtitle: d.place ?? d.tag ?? undefined, count: d.count, createdAt: 0, updatedAt: 0, cover: d.cover })
