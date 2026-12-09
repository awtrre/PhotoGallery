/// <reference types="@cloudflare/workers-types" />

import { Hono, type Context } from 'hono'
import exifr from 'exifr'
import { stageZip, ZipLimitError, ZipFormatError, ZipCorruptError } from './zip'
import { authRoutes, requireAuth, type AuthEnv } from './auth'
import { buildStats, D, dayContribs, packOf, repack, unpackMoments, type Pack, type PrevDerive, decodeVec, deriveDays, dot, encodeVec, hexToBytes, loadSql, logicalDay, MOMENTS_SQL, percentiler, quantile, toDAsset, type LoadRow, type MomentLoadRow } from './derive'
import { Dist, distsFrom, type DenseHist, type Edges, type SparseHist } from './hist'
import { faceSharpDist, Rebuild, rebuildEdges, type FaceSharpDist, REBUILD_RANGE_ASSETS_SQL, REBUILD_RANGE_MOMENTS_SQL, REBUILD_SAMPLE_ASSETS_SQL, REBUILD_SAMPLE_FACES_SQL, REBUILD_SAMPLE_MOMENTS_SQL, type RebuildAsset, type RebuildMoment } from './stats'
import { batchSize, buildPool, centered, drawBatch, F, poolSize, type FeaturedCand } from './featured'
import { assignAndCluster, assignCost, coherence, personShown, simToPerson, personPicks, type LightFace, P as PEOPLE, rankPeople, type AssignResult, type FaceSharp, type PFace } from './people'
import {
  addHist, bestTheme, buildSpecs, decodeSims, encodeSims, examined, feedbackKey, M, mmrPick, plan, poolFor, scoreAll, shelve, specSig, statsOf, summarizeDay, themeCuts, timeliness,
  type Candidate, type DayHist, type DaySum, type Existing, type MemoryStats, type MMoment, type Plan, type Spec, type SPhoto, type ThemeTotals,
} from './memories'
import { detectTrips, EXCLUDED, isTicket, summarizeDays, type DaySummary, type DetectedTrip, type DayPlace, type TripPhoto } from './trips'
import { 
  CONFIG,
  ALL_CATEGORIES,
  CATEGORY_DEFS,
  DOC_CATEGORY,
  DOC_KIND_DEFS,
  DOC_KINDS,
  SCREENSHOT_CATEGORY,
  SCREEN_RECORDING_CATEGORY,
  parseKey,
  parseAppKey,
  derivedKeys,
  publicUrl,
  encodeKeyForUrl,
  hasConflict,
  halves,
  otherHalfIn,
  pickTakenAt,
  pickTakenAtSrc,
  parseTzOffset,
  type TimeSrc,
  plausibleTime,
  videoWallTime,
  wallClockUtc,
  imageSize,
  orientDims,
  probeVideo,
  uploadType,
  parseUploadId,
  sniffCover,
  parseDateParam,
  todayLocal,
  uploadPrefix,
  nextSeq,
  isUploadKey,
  inboxKey,
  isInboxKey,
  assetUrls,
  coverThumb,
  buildPhotoMeta,
  buildVideoMeta,
  type PhotoMeta,
  parseSearch,
  makeCursor,
  parseCursor,
  normalizeTag,
  normalizeLocation,
  parseLocation,
  areaCandidates,
  inShape,
  voteArea,
  meters,
  AREA_TAGS,
  locationFromGeocoding,
  pickPlaceName,
  gpsOf,
  type Location,
  parseAiResult,
  parseAiDocKinds,
  extractAiText,
  isScreenshotBytes,
  coverTime,
  normalizeAlbumName,
  isMediaKey,
  isCanonicalKey,
  isVideoKey,
  fileExt,
  dayFromMs,
  type ExistingRow,
  type KeyInfo,
} from './media'

type Bindings = AuthEnv & {
  photogallery_d1: D1Database
  R2_BUCKET: R2Bucket
  photogallery_queue: Queue
  AI: Ai
  IMAGES: ImagesBinding // 照片封面(见 makeCover)
  MEDIA: MediaBinding // 视频转 MP4、截帧(见 transformVideo)
}

/** 重试也不会成功的错误(原文件被删、格式不支持等),记录后直接结束,不再重试 */
class PermanentError extends Error {}

const app = new Hono<{ Bindings: Bindings }>()
// 访问口令(可选,没设 PASSCODE 时什么都不拦,见 auth.ts)
app.use('/api/*', requireAuth)
app.use('/media/*', requireAuth)
authRoutes(app)
app.get('/', (c) => c.text('Photo Gallery API is running!'))

// ---------------------------------------------------------------------------
// 浏览接口: 列表、详情、标签列表
// ---------------------------------------------------------------------------

type AssetRow = {
  id: string
  kind: string
  key_original: string
  key_video: string | null
  taken_at: number
  width: number | null
  height: number | null
  duration_ms: number | null
  still_ms?: number | null
  favorite: number
  archived: number
  category: string | null
  location?: string | null
}

// location 也带上:查看器顶部一打开就要显示地名,不用等详情
const ASSET_COLUMNS = 'id, kind, key_original, key_video, taken_at, width, height, duration_ms, still_ms, favorite, archived, category, location'

function toItem(row: AssetRow) {
  return {
    id: row.id,
    kind: row.kind,
    takenAt: row.taken_at,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    stillMs: row.still_ms != null && row.still_ms >= 0 ? row.still_ms : null, // Live 图的封面在视频里的哪一刻
    favorite: row.favorite === 1,
    archived: row.archived === 1,
    category: row.category, // 大类(含"截图""录屏");还没分类时为 null
    location: parseLocation(row.location), // 地点(没有 / 没解析时为 null)
    ...assetUrls(row),
  }
}

async function readJson(c: { req: { json: () => Promise<any> } }): Promise<any | null> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

function readIds(body: any): string[] | null {
  const ids = Array.isArray(body?.ids) ? body.ids : typeof body?.id === 'string' ? [body.id] : null
  if (!ids || ids.length < 1 || ids.length > 100 || !ids.every((x: unknown) => typeof x === 'string' && x)) return null
  return [...new Set<string>(ids)]
}

// 照片列表,主页、收藏页、归档页共用。view=home|favorite|archived;q=搜索(日期、标签前缀、大类前缀或地点前缀);tag=按标签精确筛选;category=按大类精确筛选(含"截图");country、province、place=按地点精确筛选;noLocation=1 只看没有地点的;favorite=1 只看收藏的(可以和 view=archived 一起用);archived=1 让主页的结果也包含已归档的照片(默认任何筛选和搜索都不含归档);types=photo,live,video,screenshot 逗号分隔取并集(photo 不含实况,live 是实况,screenshot 即大类"截图",不传不限类型);hideScreenshots=1 排除截图;notInAlbum=1 只看不属于任何手动创建的相册集的照片(自动生成的相册集不算;和其他条件取交集);order=asc 按拍摄时间从旧到新(默认从新到旧);cursor=翻页游标;limit=每页数量。总数不在这里返回,见 /api/photos/total
type PhotoFilter = { where: string[]; args: (string | number)[]; arg: (v: string | number) => string; asc: boolean; added: AddedOrder | null }

/** order=added(Sort by Added):按加入的先后,最近加入的在前。sort = ORDER BY 用的表达式,key = 比较先后用的(没有记录的当 -1,排在最后)。
 *  相册:照片加进相册的先后(album_assets 的 rowid,插入时自增);Favorites / Archive:收藏 / 归档的时间(assets.flagged_at,见 0022,之前收藏 / 归档的没有记录,排在最后、按拍摄时间) */
type AddedOrder = { sort: string; key: string }
const ADDED_FLAGGED: AddedOrder = { sort: 'flagged_at', key: 'COALESCE(flagged_at, -1)' }
const ADDED_ALBUM: AddedOrder = { sort: '(SELECT rowid FROM album_assets WHERE album_id = ?1 AND asset_id = assets.id)', key: '(SELECT rowid FROM album_assets WHERE album_id = ?1 AND asset_id = assets.id)' }
/** Recently Viewed:按最近一次查看的时间排,最近看的在前(见 0025) */
/** Recently Viewed:最近看过的前 1000 张(asset_usage.viewed_at 从新到旧,走 idx_asset_usage_viewed) */
const RECENT_VIEWED = '(SELECT asset_id FROM asset_usage WHERE viewed_at IS NOT NULL ORDER BY viewed_at DESC LIMIT 1000)'
const ADDED_VIEWED: AddedOrder = { sort: '(SELECT viewed_at FROM asset_usage WHERE asset_id = assets.id)', key: 'COALESCE((SELECT viewed_at FROM asset_usage WHERE asset_id = assets.id), -1)' }
/** 精选网格:最近 30 天加进队列的(没被移除的),按加入队列的先后排,新加的在前。张数随每天加的多少变,不写死 */
const FEATURED_SHOWN = `(SELECT asset_id FROM featured WHERE removed = 0 AND added_at > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) - ${F.SHOW_DAYS * 86_400_000})`
const ADDED_FEATURED: AddedOrder = { sort: '(SELECT added_at FROM featured WHERE asset_id = assets.id)', key: 'COALESCE((SELECT added_at FROM featured WHERE asset_id = assets.id), -1)' }
const DAY_START_MS = 4 * 3_600_000
/** 按加入先后排的时间线没有月份:整条时间线是一个桶,月份写成这个 */
const ADDED_BUCKET = 'added'

type QueryCtx = { req: { query: (key: string) => string | undefined } }

// 按类型筛选:types=photo,live,video,screenshot 取并集(photo 不含实况,screenshot 即大类"截图");hideScreenshots=1 排除截图。
// /api/photos 和 /api/albums/photos 共用
function addTypeFilters(c: QueryCtx, where: string[], arg: (v: string | number) => string) {
  const types = (c.req.query('types') ?? '').split(',').filter((t) => ['photo', 'live', 'video', 'screenshot'].includes(t))
  if (types.length) {
    const parts: string[] = []
    if (types.includes('photo')) parts.push(`kind = 'photo'`)
    if (types.includes('live')) parts.push(`kind = 'live'`)
    if (types.includes('video')) parts.push(`kind = 'video'`)
    if (types.includes('screenshot')) parts.push(`category = ${arg(SCREENSHOT_CATEGORY)}`)
    where.push(`(${parts.join(' OR ')})`)
  }
  if (c.req.query('hideScreenshots') === '1') where.push(`(category IS NULL OR category != ${arg(SCREENSHOT_CATEGORY)})`)
}

// 搜索框的 q:日期(按拍摄时间的范围)、或标签 / 大类 / 国家 / 省 / 地点的前缀匹配。/api/photos 和 /api/albums/photos 共用
function addSearchFilter(c: QueryCtx, where: string[], arg: (v: string | number) => string) {
  const q = c.req.query('q')
  const search = q ? parseSearch(q) : null
  if (search?.kind === 'date') where.push(`taken_at >= ${arg(search.from)} AND taken_at < ${arg(search.to)}`)
  if (search?.kind === 'tag') {
    // 前缀搜索:标签、大类、国家、省、地点各走一个索引范围查询,再 UNION。
    // 写成一个 OR(关联子查询 + json_extract)时 SQLite 用不了索引,每次全表扫描。
    // COLLATE NOCASE 保持不区分大小写,和原来的 LIKE 一致;对应的索引见 0009
    const lo = arg(search.prefix)
    const hi = arg(search.prefix + '\u{10FFFF}')
    const range = (expr: string) => `${expr} COLLATE NOCASE >= ${lo} AND ${expr} COLLATE NOCASE < ${hi}`
    const branches = [
      `SELECT asset_id FROM asset_tags WHERE ${range('tag')}`,
      `SELECT id FROM assets WHERE ${range('category')}`,
      ...['country', 'province', 'place', 'district', 'area', 'name'].map((f) => `SELECT id FROM assets WHERE ${range(`json_extract(location, '$.${f}')`)}`),
    ]
    // D1 一个复合 SELECT 最多 5 段(UNION 第 6 段起报 too many terms),每 5 段一组,组之间用 OR
    const groups: string[] = []
    for (let i = 0; i < branches.length; i += 5) groups.push(`assets.id IN (${branches.slice(i, i + 5).join(' UNION ')})`)
    where.push(groups.length > 1 ? `(${groups.join(' OR ')})` : groups[0])
  }
}

// /api/photos 和 /api/photos/total 共用的筛选条件(不含翻页游标)。调用前要先校验过 view
function photoFilter(c: { req: { query: (key: string) => string | undefined } }): PhotoFilter {
  const view = c.req.query('view') ?? 'home'
  const where: string[] = []
  if (view === 'archived') where.push('archived = 1')
  else if (view === 'favorite' || c.req.query('archived') !== '1') where.push('archived = 0') // 归档的照片默认不出现在任何结果里,只有 view=archived 或 archived=1 才会
  // favorite=1:只看收藏的,可以和 view=archived 一起用(收藏了又归档了的;Pinned 里的 Favorites / Archive 两项都勾上)
  if (view === 'favorite' || c.req.query('favorite') === '1') where.push('favorite = 1')
  const args: (string | number)[] = []
  const arg = (v: string | number) => `?${args.push(v)}`
  const tagExists = (cond: string) =>
    `EXISTS (SELECT 1 FROM asset_tags at WHERE at.asset_id = assets.id AND ${cond})`
  addSearchFilter(c, where, arg)
  for (const field of ['country', 'province', 'place']) {
    const v = c.req.query(field)
    if (v) where.push(`json_extract(location, '$.${field}') = ${arg(v)}`)
  }
  if (c.req.query('noLocation') === '1') where.push(`(location IS NULL OR location = '{}')`)
  const tag = normalizeTag(c.req.query('tag'))
  if (tag) where.push(tagExists(`at.tag = ${arg(tag)}`))
  // category=大类名精确筛选,截图的大类名就是"截图"
  const category = c.req.query('category')
  if (category) where.push(`category = ${arg(category)}`)
  // docKind=文档子类;selfie=1 前置摄像头拍的(见 0024);recent=1 最近查看过的(只按查看时间排,不分月)
  const docKind = c.req.query('docKind')
  if (docKind) where.push(`id IN (SELECT asset_id FROM asset_doc_kinds WHERE kind = ${arg(DOC_KINDS.includes(docKind) ? docKind : '-')})`)
  if (c.req.query('selfie') === '1') where.push('selfie = 1')
  const recent = c.req.query('recent') === '1'
  if (recent) where.push(`id IN ${RECENT_VIEWED}`)
  // featured=1 精选队列里最新的 60 张(按加入先后排);day=逻辑日编号,这一天拍的(凌晨 4 点到次日 4 点,Recent Days 点进去)
  const featured = c.req.query('featured') === '1'
  if (featured) where.push(`id IN ${FEATURED_SHOWN}`)
  const day = Number(c.req.query('day'))
  // dayTo=到哪一天(含),和 day 一起用 = 一段日期(Trips 点进去);noDocs=1 不要截图 / 文档 / 录屏
  const dayTo = Number(c.req.query('dayTo'))
  const lastDay = c.req.query('dayTo') && Number.isInteger(dayTo) && dayTo >= day ? dayTo : day
  if (c.req.query('day') && Number.isInteger(day)) where.push(`taken_at >= ${arg(day * DAY_MS + DAY_START_MS)} AND taken_at < ${arg((lastDay + 1) * DAY_MS + DAY_START_MS)}`)
  // trip=旅行 id:去掉从这次旅行里移出的照片(日期范围还是用 day / dayTo)
  const trip = c.req.query('trip')
  if (trip) where.push(`id NOT IN (SELECT value FROM json_each(COALESCE((SELECT excluded FROM trips WHERE id = ${arg(trip)}), '[]')))`)
  // person=人物 id:有他的脸的照片
  const person = Number(c.req.query('person'))
  const byPerson = !!c.req.query('person') && Number.isInteger(person)
  if (byPerson) where.push(`id IN (SELECT asset_id FROM faces WHERE person_id = ${arg(person)})`)
  // memory=回忆 id:回忆选的照片,去掉从回忆里移出的
  const memory = c.req.query('memory')
  if (memory) where.push(`id IN (SELECT value FROM json_each(COALESCE((SELECT asset_ids FROM memories WHERE id = ${arg(memory)}), '[]'))) AND id NOT IN (SELECT value FROM json_each(COALESCE((SELECT excluded FROM memories WHERE id = ${arg(memory)}), '[]')))`)
  if (c.req.query('noDocs') === '1') where.push(`(category IS NULL OR category NOT IN (${EXCLUDED.map((x) => arg(x)).join(', ')}))`)
  // 文档子类、最近查看、精选、某个人的照片都是小集合:archived 前加 +,让 SQLite 从这几十几百张出发逐张查,不沿 archived 索引扫全库再过滤
  if (docKind || recent || featured || byPerson || memory) for (let i = 0; i < where.length; i++) where[i] = where[i].replace(/^archived = /, '+archived = ')
  addTypeFilters(c, where, arg)
  // notInAlbum=1:只看不在任何相册集里的照片,和上面所有条件用 AND 取交集。靠 idx_album_assets_asset(0010)按 asset_id 查
  if (c.req.query('notInAlbum') === '1') {
    where.push('NOT EXISTS (SELECT 1 FROM album_assets aa WHERE aa.asset_id = assets.id)')
  }
  return { where, args, arg, asc: c.req.query('order') === 'asc', added: recent ? ADDED_VIEWED : featured ? ADDED_FEATURED : c.req.query('order') === 'added' ? ADDED_FLAGGED : null }
}

const VIEWS = ['home', 'favorite', 'archived']
const whereSql = (where: string[]) => (where.length ? `WHERE ${where.join(' AND ')}` : '')

// 一次取到某个位置:不带 cursor 的第一页,可以带 until(照片 id)或 untilTime(毫秒时间),返回从最前面一直到那个位置、再多一页的全部,
// 最多 UNTIL_MAX_ROWS 张(超过就只返回这么多,之后照常用 nextCursor 往后翻)。用在「Show in All Photos」和「滚在中间时改筛选,接着看原来的位置」,
// 省得为了找到那个位置一页页请求。后面的翻页(带 cursor)和 /api/photos/total 都不看这两个参数
const UNTIL_MAX_ROWS = 3000

app.get('/api/photos', async (c) => {
  if (!VIEWS.includes(c.req.query('view') ?? 'home')) return c.json({ success: false, error: 'view 不合法' }, 400)
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || CONFIG.PAGE_SIZE_DEFAULT, 1), CONFIG.PAGE_SIZE_MAX)
  const { where, args, arg, asc } = photoFilter(c)
  const cursorRaw = c.req.query('cursor')
  const cursor = parseCursor(cursorRaw)
  if (cursorRaw && !cursor) return c.json({ success: false, error: 'cursor 不合法' }, 400)
  if (cursor) {
    // 多写一个 taken_at 的范围条件(和 OR 等价),让索引能直接定位到游标位置,不用从头扫
    const t = arg(cursor.takenAt)
    const i = arg(cursor.id)
    where.push(asc ? `taken_at >= ${t} AND (taken_at > ${t} OR id > ${i})` : `taken_at <= ${t} AND (taken_at < ${t} OR id > ${i})`)
  }
  try {
    const db = c.env.photogallery_d1
    let rows = limit // 这一页实际取多少张
    const untilId = cursor ? undefined : c.req.query('until')
    const untilTimeRaw = cursor ? undefined : c.req.query('untilTime')
    const untilTime = untilTimeRaw === undefined ? NaN : Number(untilTimeRaw)
    if (untilId || Number.isFinite(untilTime)) {
      // 先数出"最前面到那个位置"一共多少张(只用筛选条件),再一次取够。照片 id 不在当前筛选结果里就当没传
      let cond: string | null = null
      const extra: (string | number)[] = []
      const n0 = args.length
      if (untilId) {
        const hit = await db.prepare(`SELECT taken_at FROM assets ${whereSql([...where, `id = ?${n0 + 1}`])} LIMIT 1`).bind(...args, untilId).first<{ taken_at: number }>()
        if (hit) {
          extra.push(hit.taken_at, untilId)
          cond = asc ? `(taken_at < ?${n0 + 1} OR (taken_at = ?${n0 + 1} AND id <= ?${n0 + 2}))` : `(taken_at > ?${n0 + 1} OR (taken_at = ?${n0 + 1} AND id <= ?${n0 + 2}))`
        }
      } else {
        extra.push(untilTime)
        cond = asc ? `taken_at <= ?${n0 + 1}` : `taken_at >= ?${n0 + 1}`
      }
      if (cond) {
        const row = await db.prepare(`SELECT COUNT(*) AS n FROM assets ${whereSql([...where, cond])}`).bind(...args, ...extra).first<{ n: number }>()
        rows = Math.min((row?.n ?? 0) + limit, UNTIL_MAX_ROWS)
      }
    }
    const { results } = await db
      .prepare(`SELECT ${ASSET_COLUMNS} FROM assets ${whereSql(where)} ORDER BY taken_at ${asc ? 'ASC' : 'DESC'}, id ASC LIMIT ${arg(rows + 1)}`)
      .bind(...args)
      .all<AssetRow>()
    const page = results.slice(0, rows)
    const last = page[page.length - 1]
    return c.json({ success: true, items: page.map(toItem), nextCursor: results.length > rows && last ? makeCursor(last.taken_at, last.id) : null })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 当前筛选条件下的照片总数,参数和 /api/photos 相同(order、cursor、limit 无关)。COUNT 要逐行数,是最贵的查询,所以单独成接口:排序、翻页都不用重数,浏览器再缓存 1 分钟
app.get('/api/photos/total', async (c) => {
  if (!VIEWS.includes(c.req.query('view') ?? 'home')) return c.json({ success: false, error: 'view 不合法' }, 400)
  const { where, args } = photoFilter(c)
  try {
    const row = await c.env.photogallery_d1.prepare(`SELECT COUNT(*) AS n FROM assets ${whereSql(where)}`).bind(...args).first<{ n: number }>()
    c.header('Cache-Control', 'private, max-age=60')
    return c.json({ success: true, total: row?.n ?? 0 })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 单张照片的详情:基本信息 + 说明(caption)+ 标签列表 + 拍摄信息(设备、镜头、光圈快门、经纬度等,没读取过为 null)+ 地点(没有为 null)+ 所在的相册集(含自动生成的,按创建时间从新到旧)。照片还在入库中时返回 404
/** 照片详情里的人脸(查看器详情栏左下角的头像):这张照片的脸和它们归属的人 */
/** 用户动过的人(手动换过封面或手动归过脸):总在 People 里显示(见 personShown) */
const KEPT_SQL = "(p.cover_user = 1 OR EXISTS (SELECT 1 FROM faces k WHERE k.person_id = p.id AND k.src = 'user'))"
const PHOTO_FACES_SQL = `SELECT f.id, f.person_id, f.src, hex(f.emb) AS emb, f.x, f.y, f.w, f.h, f.px, f.det, f.yaw, p.name, p.is_me, p.visibility, p.group_count, p.own_days, p.photo_count, p.exemplars, ${KEPT_SQL} AS kept
  FROM faces f LEFT JOIN people p ON p.id = f.person_id WHERE f.asset_id = ?1 ORDER BY f.x`
type PhotoFaceRow = { id: number; person_id: number | null; src: string; emb: string | null; x: number; y: number; w: number; h: number; px: number; det: number; yaw: number | null; name: string | null; is_me: number | null; visibility: string | null; group_count: number | null; own_days: number | null; photo_count: number | null; exemplars: ArrayBuffer | number[] | null; kept: number | null }
/**
 * 三种:named 已命名(或"我")/ unnamed 没命名、但在 People 里显示的人 / new 还没归属、或归在不显示的簇里的脸(只取够大够正、能聚类的那种,背景里的小脸不给)。
 * 隐藏的人不给。从左到右,最多 8 个
 */
function photoFaces(rows: PhotoFaceRow[], width: number | null, height: number | null, /** 截图、文档这类照片里的脸不给 + */ allowNew: boolean) {
  const out: { id: number; kind: 'named' | 'unnamed' | 'new'; person: { id: number; name: string | null; isMe: boolean; visibility: string } | null; box: [number, number, number, number]; width: number | null; height: number | null }[] = []
  // 大脸先挑:和已挑的框是同一张脸(存量里切块检出两次的)的不要
  const picked: PhotoFaceRow[] = []
  for (const r of [...rows].sort((a, b) => b.px - a.px)) if (!picked.some((k) => sameFace(k, r))) picked.push(r)
  // 一张照片里一个人只认一张脸(12.4):你确认过的优先,其次最像这个人范例的;其余的当没归属的脸显示成 +(不藏起来,方便你给他起名)
  const owner = new Map<number, PhotoFaceRow>()
  const fit = (r: PhotoFaceRow) => {
    const v = r.emb ? decodeVec(hexToBytes(r.emb)) : null
    return (r.src === 'user' ? 10 : 0) + (v ? simToPerson(v, unpackVecs(r.exemplars)) : -1)
  }
  for (const r of picked) {
    if (r.person_id === null) continue
    const k = owner.get(r.person_id)
    if (!k || fit(r) > fit(k)) owner.set(r.person_id, r)
  }
  for (const r of rows.filter((x) => picked.includes(x))) {
    const extra = r.person_id !== null && owner.get(r.person_id) !== r // 同一个人在这张照片里的第二张脸
    if (r.visibility === 'hidden' && !extra) continue
    const shown = !extra && r.person_id !== null && (r.photo_count ?? 0) > 0 && personShown({ isMe: !!r.is_me, name: r.name, visibility: r.visibility, kept: !!r.kept, groups: r.group_count ?? 0, ownDays: r.own_days ?? 0, exemplars: unpackVecs(r.exemplars) })
    const kind = shown ? (r.name || r.is_me ? 'named' : 'unnamed') : 'new'
    if (kind === 'new' && !extra && (!allowNew || r.px < PEOPLE.NEW_PX || r.det < PEOPLE.NEW_DET || Math.abs(r.yaw ?? 0) > PEOPLE.NEW_YAW)) continue
    out.push({ id: r.id, kind, person: shown ? { id: r.person_id!, name: r.name, isMe: !!r.is_me, visibility: r.visibility ?? 'normal' } : null, box: [r.x, r.y, r.w, r.h], width, height })
  }
  return out.slice(0, 8)
}

app.get('/api/assets/detail', async (c) => {
  const id = c.req.query('id')
  if (!id) return c.json({ success: false, error: '缺少 id' }, 400)
  try {
    const db = c.env.photogallery_d1
    const row = await db.prepare(`SELECT ${ASSET_COLUMNS}, meta, caption, geo_lat, geo_lon FROM assets WHERE id = ?1`).bind(id).first<AssetRow & { meta: string | null; location: string | null; caption: string | null; geo_lat: number | null; geo_lon: number | null }>()
    if (!row) return c.json({ success: false, error: '资产不存在或还在入库中' }, 404)
    const [tagRes, albumRes, faceRes] = await db.batch([
      db.prepare("SELECT tag AS name FROM asset_tags WHERE asset_id = ?1 AND tag != '' ORDER BY tag").bind(id),
      db.prepare(`SELECT al.id, al.name,
          COALESCE((SELECT id FROM assets WHERE id = al.cover_asset_id),
            (SELECT asset_id FROM album_assets WHERE album_id = al.id ORDER BY rowid LIMIT 1)) AS cover_id
        FROM album_assets aa JOIN albums al ON al.id = aa.album_id
        WHERE aa.asset_id = ?1 ORDER BY al.created_at DESC, al.id`).bind(id),
      db.prepare(PHOTO_FACES_SQL).bind(id),
    ])
    let info: PhotoMeta | null = null
    try {
      info = row.meta ? JSON.parse(row.meta) : null
    } catch {}
    const albums = (albumRes.results as { id: string; name: string; cover_id: string | null }[]).map((r) => ({ id: r.id, name: r.name, cover: coverOf(r.cover_id) }))
    const faces = photoFaces(faceRes.results as PhotoFaceRow[], row.width, row.height, !EXCLUDED.includes(row.category ?? ''))
    return c.json({ success: true, item: toItem(row), caption: row.caption ?? '', tags: tagRes.results, info, location: parseLocation(row.location), coords: row.geo_lat !== null && row.geo_lon !== null ? { lat: row.geo_lat, lon: row.geo_lon } : null, albums, faces })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 记一次查看(查看器里停在这张照片上)。body: { id }。只记最后一次查看的时间(Recently Viewed 和照片分的偏好都只看"看过没有",不数次数)。
// Recently Viewed 是按 viewed_at 从新到旧的前 RECENT_VIEWED 张(见 0029,沿 idx_asset_usage_viewed 读)
/** 分享或下载过:只记有没有,不数次数 */
const markShared = (db: D1Database, id: string) =>
  db.prepare('INSERT INTO asset_usage (asset_id, shares) SELECT id, 1 FROM assets WHERE id = ?1 ON CONFLICT(asset_id) DO UPDATE SET shares = 1').bind(id)
app.post('/api/assets/viewed', async (c) => {
  const body = await readJson(c)
  if (typeof body?.id !== 'string' || !body.id) return c.json({ success: false, error: '缺少 id' }, 400)
  try {
    const db = c.env.photogallery_d1
    await db
      .prepare('INSERT INTO asset_usage (asset_id, views, viewed_at) SELECT id, 1, ?2 FROM assets WHERE id = ?1 ON CONFLICT(asset_id) DO UPDATE SET views = 1, viewed_at = excluded.viewed_at')
      .bind(body.id, Date.now())
      .run()
    return c.json({ success: true })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// ---------------------------------------------------------------------------
// 照片分析(回忆 / 人物 / 精选的基础,见README「算法」)
// 浏览器算图片向量、人脸和清晰度曝光,这里只负责收、存、给进度;美学分和实用图分由这里用向量现算
// ---------------------------------------------------------------------------

/** 向量 BLOB:4 字节小端 float32 scale + DIM 字节 int8。解出来再 L2 归一化;格式不对返回 null */
const b64ToBytes = (s: unknown): Uint8Array | null => {
  if (typeof s !== 'string' || s.length > 4096) return null
  try {
    return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0))
  } catch {
    return null
  }
}
/** D1 读出来的 BLOB 是字节数组(number[]),也可能是 ArrayBuffer:统一成 Uint8Array */
const blobBytes = (b: ArrayBuffer | number[]) => (b instanceof ArrayBuffer ? new Uint8Array(b) : Uint8Array.from(b))
const vdot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/**
 * 当前图片模型的打分常量,存在 prototypes 表里(vec 都是小端 float32):
 * aes = 美学头的 w(DIM 个)+ b;photo = "生活照片"原型;utility:* = 各实用图原型(聊天截图、文档、票据……)
 * 还没上传时 aes / utility 为 null,上传后调 /api/admin/analysis/rescore 补算
 */
async function loadScorers(db: D1Database) {
  const rows = (await db.prepare("SELECT key, vec FROM prototypes WHERE model = ?1 AND (key IN ('aes', 'photo') OR key LIKE 'utility:%')").bind(CONFIG.ANALYSIS_CLIP_MODEL).all<{ key: string; vec: ArrayBuffer | number[] }>()).results
  const f32 = (b: ArrayBuffer | number[]) => new Float32Array(blobBytes(b).slice().buffer)
  let aes: Float32Array | null = null
  let photo: Float32Array | null = null
  const utility: Float32Array[] = []
  for (const r of rows) {
    const v = f32(r.vec)
    if (r.key === 'aes' && v.length === CONFIG.ANALYSIS_DIM + 1) aes = v
    else if (r.key === 'photo' && v.length === CONFIG.ANALYSIS_DIM) photo = v
    else if (r.key.startsWith('utility:') && v.length === CONFIG.ANALYSIS_DIM) utility.push(v)
  }
  return (v: Float32Array) => ({
    aes: aes ? vdot(v, aes.subarray(0, CONFIG.ANALYSIS_DIM)) + aes[CONFIG.ANALYSIS_DIM] : null,
    utility: photo && utility.length ? Math.max(...utility.map((u) => vdot(v, u))) - vdot(v, photo) : null,
  })
}

// 进度:全部照片(含已归档、视频封面)里,当前模型分析过的有多少。
// 读量:全部张数取 month_counts 计数表(几百行),已分析的读 analysis_counts 的一行(触发器维护,0035),不再数整个 asset_analysis。
// 浏览器只在打开 App、打开面板、待分析取完时调一次,平时自己扣减
app.get('/api/analysis/status', async (c) => {
  try {
    const row = await c.env.photogallery_d1
      .prepare('SELECT (SELECT COALESCE(SUM(n), 0) FROM month_counts) AS total, (SELECT COALESCE(SUM(n), 0) FROM analysis_counts WHERE clip_model = ?1 AND face_model = ?2) AS done')
      .bind(CONFIG.ANALYSIS_CLIP_MODEL, CONFIG.ANALYSIS_FACE_MODEL)
      .first<{ total: number; done: number }>()
    const total = row?.total ?? 0
    return c.json({ success: true, total, pending: Math.max(0, total - (row?.done ?? 0)), clipModel: CONFIG.ANALYSIS_CLIP_MODEL, faceModel: CONFIG.ANALYSIS_FACE_MODEL })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/**
 * 待分析的照片:先未归档、再已归档,各自按拍摄时间从新到旧。?limit= 默认 20;?skip= 逗号分隔的 id(这次已经失败过的);
 * ?cursor= 上一批返回的 next,从那里接着往下找。next 为 null 表示找完了。
 * 读 tasks('analyze')(触发器维护,payload 是排序键,倒序读,12.1 第 3 条),只读到下一批为止;换了分析模型时先整库补一次任务
 */
async function ensureAnalyzeTasks(db: D1Database) {
  const models = `${CONFIG.ANALYSIS_CLIP_MODEL}|${CONFIG.ANALYSIS_FACE_MODEL}`
  if ((await readState<string>(db, 'analyze_models')) === models) return
  await db.batch([
    db.prepare("DELETE FROM tasks WHERE type = 'analyze'"),
    db
      .prepare(`INSERT OR IGNORE INTO tasks (type, target, payload, created_at)
        SELECT 'analyze', a.id, printf('%d:%015d:%s', 1 - a.archived, a.taken_at, a.id), ?3 FROM assets a
        WHERE NOT EXISTS (SELECT 1 FROM asset_analysis x WHERE x.asset_id = a.id AND x.clip_model = ?1 AND x.face_model = ?2)`)
      .bind(CONFIG.ANALYSIS_CLIP_MODEL, CONFIG.ANALYSIS_FACE_MODEL, Date.now()),
    writeState(db, 'analyze_models', models),
  ])
}

app.get('/api/analysis/pending', async (c) => {
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || 20, 1), CONFIG.ANALYSIS_PENDING_MAX)
  const skip = JSON.stringify((c.req.query('skip') ?? '').split(',').filter(Boolean).slice(0, 200))
  // 游标是上一批最后一条的排序键;旧格式(archived:taken_at:id)换算过来
  const raw = c.req.query('cursor') ?? ''
  const m = raw.match(/^([01]):(\d+):(.+)$/)
  const cursor = m ? `${1 - Number(m[1])}:${m[2].padStart(15, '0')}:${m[3]}` : '~'
  try {
    const db = c.env.photogallery_d1
    await ensureAnalyzeTasks(db)
    const rows = (
      await db
        .prepare(
          `SELECT ${ASSET_COLUMNS}, t.payload AS sort_key FROM tasks t CROSS JOIN assets a ON a.id = t.target
           WHERE t.type = 'analyze' AND t.payload < ?1 AND a.id NOT IN (SELECT value FROM json_each(?2))
           ORDER BY t.payload DESC LIMIT ?3`,
        )
        .bind(cursor, skip, limit)
        .all<AssetRow & { sort_key: string }>()
    ).results
    if (!rows.length) return c.json({ success: true, items: [], next: null })
    const last = rows[rows.length - 1].sort_key.match(/^([01]):0*(\d+):(.+)$/)
    return c.json({ success: true, items: rows.map(toItem), next: last ? `${1 - Number(last[1])}:${last[2]}:${last[3]}` : null })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

type FaceIn = { x: number; y: number; w: number; h: number; px: number; det: number; yaw: number | null; sharp: number | null; emb: string }
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const numOrNull = (x: unknown) => (finite(x) ? x : null)
const iou = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  const inter = ix * iy
  return inter / (a.w * a.h + b.w * b.h - inter || 1)
}
/**
 * 同一张照片里两个框是不是同一张脸(切块检测时相邻块各检出一个):IoU > 0.3,或小框一半以上落在大框里、而且面积不小于大框的 1/4。
 * 和浏览器端 analysis/worker.ts 的 nms 同一条规则;入库时再筛一遍,存量用 POST /api/admin/faces/dedupe 清
 */
const sameFace = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  const inter = ix * iy
  const small = Math.min(a.w * a.h, b.w * b.h), big = Math.max(a.w * a.h, b.w * b.h)
  // 小框落在大框里时还要大小差不多(面积 ≥ 1/4):大脸旁边露出一角的远处小脸不算
  return inter / (a.w * a.h + b.w * b.h - inter || 1) > 0.3 || (inter / (small || 1) > 0.5 && small / (big || 1) >= 0.25)
}

/**
 * 上报分析结果。body: { items: [{ asset_id, clip_model, face_model, clip, sharp, bright, dark_frac, over_frac, faces: [{ x, y, w, h, px, det, yaw, sharp, emb }] }] }
 * clip / emb 是向量 BLOB 的 base64。模型版本和服务器当前的不一致就拒收(浏览器还在用旧版本的代码)。
 * 人脸整体替换:新脸和旧脸框的 IoU > 0.5 时继承旧脸的人物和 src;你确认过(src = 'user')但这次没找到对应的旧脸保留不删
 */
app.post('/api/analysis', async (c) => {
  const body = await readJson(c)
  const items: any[] = Array.isArray(body?.items) ? body.items.slice(0, CONFIG.ANALYSIS_POST_MAX) : []
  if (!items.length) return c.json({ success: false, error: '缺少 items' }, 400)
  const db = c.env.photogallery_d1
  try {
    const score = await loadScorers(db)
    const now = Date.now()
    const rejected: { id: string; error: string }[] = []
    let saved = 0
    for (const it of items) {
      const id = typeof it?.asset_id === 'string' ? it.asset_id : ''
      const bad = (error: string) => rejected.push({ id, error })
      if (!id) { bad('缺少 asset_id'); continue }
      if (it.clip_model !== CONFIG.ANALYSIS_CLIP_MODEL || it.face_model !== CONFIG.ANALYSIS_FACE_MODEL) { bad('模型版本不是当前版本'); continue }
      const clipBytes = b64ToBytes(it.clip)
      const v = clipBytes && decodeVec(clipBytes)
      if (!clipBytes || !v) { bad('clip 向量格式不对'); continue }
      const facesIn: FaceIn[] = Array.isArray(it.faces) ? it.faces.slice(0, CONFIG.ANALYSIS_FACES_MAX) : []
      const faces = facesIn
        .map((f) => ({ f, bytes: b64ToBytes(f?.emb) }))
        .filter(({ f, bytes }) => bytes && decodeVec(bytes) && [f.x, f.y, f.w, f.h, f.px, f.det].every(finite) && f.w > 0 && f.h > 0)
      if (faces.length !== facesIn.length) { bad('人脸数据格式不对'); continue }
      // 同一张脸检出两个框的,留检测分高的(旧版本页面没有更严的去重)
      faces.sort((p, q) => q.f.det - p.f.det)
      for (let i = faces.length - 1; i > 0; i--) if (faces.slice(0, i).some((k) => sameFace(k.f, faces[i].f))) faces.splice(i, 1)
      const { aes, utility } = score(v)
      const old = (await db.prepare('SELECT id, x, y, w, h, person_id, src FROM faces WHERE asset_id = ?1').bind(id).all<{ id: number; x: number; y: number; w: number; h: number; person_id: number | null; src: string }>()).results
      const used = new Set<number>()
      const stmts = [
        db.prepare(
          `INSERT INTO asset_analysis (asset_id, clip_model, clip, aes, utility, face_model, sharp, bright, dark_frac, over_frac, face_count, computed_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 WHERE EXISTS (SELECT 1 FROM assets WHERE id = ?1)
           ON CONFLICT(asset_id) DO UPDATE SET clip_model = excluded.clip_model, clip = excluded.clip, aes = excluded.aes, utility = excluded.utility,
             face_model = excluded.face_model, sharp = excluded.sharp, bright = excluded.bright, dark_frac = excluded.dark_frac,
             over_frac = excluded.over_frac, face_count = excluded.face_count, computed_at = excluded.computed_at`,
        ).bind(id, it.clip_model, clipBytes, aes, utility, it.face_model, numOrNull(it.sharp), numOrNull(it.bright), numOrNull(it.dark_frac), numOrNull(it.over_frac), faces.length, now),
      ]
      const inserts = faces.map(({ f, bytes }) => {
        let best: (typeof old)[number] | null = null
        let bestIou = 0.5
        for (const o of old) {
          const s = iou(o, f)
          if (!used.has(o.id) && s > bestIou) [best, bestIou] = [o, s]
        }
        if (best) used.add(best.id)
        return db
          .prepare('INSERT INTO faces (asset_id, x, y, w, h, px, det, yaw, sharp, emb, person_id, src, seen) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0 WHERE EXISTS (SELECT 1 FROM assets WHERE id = ?1)')
          .bind(id, f.x, f.y, f.w, f.h, Math.round(f.px), f.det, numOrNull(f.yaw), numOrNull(f.sharp), bytes, best?.person_id ?? null, best?.src ?? 'auto')
      })
      // 旧脸:被继承的和自动的都删掉;你确认过、这次又没对上的留着
      const drop = old.filter((o) => used.has(o.id) || o.src !== 'user').map((o) => o.id)
      if (drop.length) stmts.push(db.prepare('DELETE FROM faces WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(drop)))
      await db.batch([...stmts, ...inserts])
      saved++
    }
    // 不马上派生:触发器把那几天标脏,早上那批一起算(12.2)。Recent Days 不等派生(第 8 节"不等分析")
    return c.json({ success: true, saved, rejected })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/**
 * 回填存量照片的 time_src / tz_min(0026 之前入库的)。每次处理 ?limit= 张(默认 30)还没有 time_src 的,返回还剩多少。
 * 判断:重新读文件自带的时间(Live 和照片读照片的 EXIF,视频读创建时间),
 * - 和库里的 taken_at 一致(差不到 2 秒)→ exif,时区取文件里记的;
 * - 文件有时间但和库里不一致 → 你手动改过 → manual;
 * - 文件没有时间 → name(当初用的是文件名日期 + 上传时刻;ID 都带日期,分不出 upload,统一记 name)。
 * 视频以前固定按 +8 换算,这里也按 +8 比对;拍摄地时区不是 +8 的视频只回填两列、不改 taken_at,数量在 tzOther 里报告
 */
app.post('/api/admin/backfill-time', async (c) => {
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || 30, 1), 100)
  const env = c.env
  const db = env.photogallery_d1
  try {
    const rows = (await db.prepare('SELECT id, kind, key_original, key_video, taken_at FROM assets WHERE time_src IS NULL ORDER BY id LIMIT ?1').bind(limit).all<{ id: string; kind: string; key_original: string; key_video: string | null; taken_at: number }>()).results
    const counts = { exif: 0, manual: 0, name: 0, failed: 0, tzOther: 0 }
    const stmts: D1PreparedStatement[] = []
    const one = async (r: (typeof rows)[number]) => {
      let own: number | null = null
      let tz: number | null = null
      try {
        if (r.kind === 'video') {
          const key = r.key_video ?? r.key_original
          const head = await env.R2_BUCKET.head(key)
          const probe = head ? await probeVideo(env.R2_BUCKET, key, head.size) : null
          // 有 creationdate 用它;没有的按以前的口径(mvhd + 8 小时)比对
          own = probe?.wallMs ?? (probe?.createdAtUtc != null ? probe.createdAtUtc + CONFIG.VIDEO_UTC_OFFSET_MINUTES * 60000 : null)
          tz = probe?.tzMin ?? null
        } else {
          const exif = await readExif(env, r.key_original)
          own = exif.takenAt
          tz = exif.tzMin
        }
      } catch (e) {
        console.warn(`[回填时间来源失败] ${r.id}`, e)
        counts.failed++
      }
      let src: TimeSrc = 'name'
      if (plausibleTime(own)) src = Math.abs(own - r.taken_at) < 2000 ? 'exif' : 'manual'
      if (src === 'exif' && tz !== null && tz !== CONFIG.VIDEO_UTC_OFFSET_MINUTES && r.kind === 'video') counts.tzOther++
      counts[src as 'exif' | 'manual' | 'name']++
      stmts.push(db.prepare('UPDATE assets SET time_src = ?2, tz_min = ?3 WHERE id = ?1 AND time_src IS NULL').bind(r.id, src, src === 'exif' ? tz : null))
    }
    for (let i = 0; i < rows.length; i += 6) await Promise.all(rows.slice(i, i + 6).map(one))
    if (stmts.length) await db.batch(stmts)
    const left = await db.prepare('SELECT COUNT(*) AS n FROM assets WHERE time_src IS NULL').first<{ n: number }>()
    return c.json({ success: true, done: rows.length, counts, left: left?.n ?? 0 })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// ---------- 共用底层的派生结果(0027,算法见 derive.ts)----------
// 按逻辑日增量:触发器把有变化的天记进 derive_dirty,这里每次取最多 DERIVE_DAYS_PER_RUN 天重算,还有剩的再投一条队列消息接着做

const DERIVE_DAYS_PER_RUN = 60
/** 一批最多算这么多张(按每天的照片数凑天数,至少 1 天):免费版每次调用 CPU 很紧(超了被平台掐掉),一批的计算量跟张数走,不跟天数走 */
const DERIVE_ASSETS_PER_RUN = 100
/** 独特性要拿一批里的每张照片和全库每个瞬间比,计算量 = 张数 × 瞬间数。瞬间多了就少算几张(最少 DERIVE_ASSETS_MIN 张),
 *  每次调用的 CPU 不随库变大;结果和一次算 100 张完全一样,只是多跑几次(每天新进的照片本来就有上限) */
const DERIVE_UNIQ_BUDGET = 300_000
const DERIVE_ASSETS_MIN = 10
/** 每天第一步做完后过多久再跑派生计算(等新照片打完标签、解析完地点) */
const DAILY_DERIVE_DELAY_S = 1800
/** 一批只取最新的脏日期往前 180 天内的:前后各读 180 天的瞬间,读量和库多大无关(12.1 第 2 条) */
const DERIVE_SPAN_DAYS = 180
/** 派生计算每个 UTC 日最多写这么多行(免费额度 10 万的一半),超了第二天的 cron 接着跑(12.1 第 8 条) */
const DERIVE_WRITES_PER_DAY = 50_000

const CACHE_MAX_AGE_MS = 86_400_000
const readState = async <T,>(db: D1Database, key: string): Promise<T | null> => {
  const row = await db.prepare('SELECT value FROM app_state WHERE key = ?1').bind(key).first<{ value: string }>()
  try {
    return row ? (JSON.parse(row.value) as T) : null
  } catch {
    return null
  }
}
const writeState = (db: D1Database, key: string, value: unknown) =>
  db.prepare('INSERT INTO app_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value))

const f32 = (b: ArrayBuffer | number[] | null): Float32Array | null => {
  if (!b) return null
  const u = blobBytes(b)
  return u.byteLength === 4 * 512 ? new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)) : null
}
const f64 = (b: ArrayBuffer | number[] | null): Float64Array => {
  const u = b ? blobBytes(b) : new Uint8Array(0)
  return u.byteLength === 8 * 512 ? new Float64Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)) : new Float64Array(512)
}
const hexOf = (b: Uint8Array | null) => (b ? Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('') : null)
const bytesOf = (v: Float32Array | Float64Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
const meanOf = (n: number, vsum: Float64Array) => {
  const m = new Float32Array(512)
  if (n > 0) for (let i = 0; i < 512; i++) m[i] = vsum[i] / n
  return m
}

/** 全库总和(stat_totals('all'))和格子;还没建过、或者图片向量模型换了,返回 null(派生计算会先整库重建一次,见 startStatsRebuild) */
type Totals = { n: number; vsum: Float64Array; hist: DenseHist; edges: Edges }
async function readTotals(db: D1Database): Promise<Totals | null> {
  const [row, edges] = await Promise.all([
    db.prepare("SELECT model, n, vsum, hist FROM stat_totals WHERE k = 'all'").first<{ model: string; n: number; vsum: ArrayBuffer | number[] | null; hist: string }>(),
    readState<Edges>(db, 'derive_edges'),
  ])
  if (!row || !edges || row.model !== CONFIG.ANALYSIS_CLIP_MODEL) return null
  return { n: row.n, vsum: f64(row.vsum), hist: JSON.parse(row.hist) as DenseHist, edges }
}

/** 全库均值向量(去均值余弦用)= 每天向量之和加起来 / 张数(12.1 第 1 条),读一行 */
async function libraryMean(db: D1Database): Promise<Float32Array> {
  const row = await db.prepare("SELECT n, vsum FROM stat_totals WHERE k = 'all' AND model = ?1").bind(CONFIG.ANALYSIS_CLIP_MODEL).first<{ n: number; vsum: ArrayBuffer | number[] | null }>()
  return row ? meanOf(row.n, f64(row.vsum)) : new Float32Array(512)
}

/** 同一时间只跑一个派生计算(队列和手动触发撞在一起时,后来的直接返回,前面那个跑完会接着投队列):app_state('derive_lock') 记开始时间,超过 2 分钟当它已经死了 */
const DERIVE_LOCK_MS = 120_000
async function deriveLock(db: D1Database, on: boolean) {
  if (!on) return void (await db.prepare("DELETE FROM app_state WHERE key = 'derive_lock'").run())
  const now = Date.now()
  const r = await db
    .prepare("INSERT INTO app_state (key, value) VALUES ('derive_lock', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE CAST(app_state.value AS INTEGER) < ?2")
    .bind(String(now), now - DERIVE_LOCK_MS)
    .run()
  return r.meta.changes > 0
}

type DeriveRun = { days: number; left: number; busy?: true; budget?: true; notReady?: true; rebuilding?: RebuildStep }
/** 重算一批脏日期的重复组、瞬间、地点补全、照片分。一批的删除和写入在同一个 batch(事务)里 */
async function runDerive(env: Bindings): Promise<DeriveRun> {
  const db = env.photogallery_d1
  if (!(await deriveLock(db, true))) return { days: 0, left: 0, busy: true }
  try {
    // 整库重建每天摘要没做完时先接着做(这时不能派生:每天摘要和全库总和要对得上);新装的库、换了图片模型时从这里开始建
    let st = await readState<RebuildState>(db, 'stats_rebuild')
    if (!st && !(await readTotals(db))) st = await startStatsRebuild(db)
    if (st) return { days: 0, left: await dirtyLeft(db), rebuilding: await statsRebuildStep(db, st) }
    return await deriveBatch(db)
  } finally {
    await deriveLock(db, false)
  }
}

/** 主题原型(按 key 排序、归一化);same = 和存的顺序(app_state('theme_keys'))一样 */
async function loadThemes(db: D1Database) {
  const [rows, stored] = await Promise.all([
    db.prepare("SELECT key, vec FROM prototypes WHERE model = ?1 AND key LIKE 'theme:%' ORDER BY key").bind(CONFIG.ANALYSIS_CLIP_MODEL).all<{ key: string; vec: ArrayBuffer | number[] }>(),
    readState<string[]>(db, 'theme_keys'),
  ])
  const keys: string[] = []
  const vecs: Float32Array[] = []
  for (const r of rows.results) {
    const v = f32(r.vec)
    if (!v) continue
    let n = 0
    for (let i = 0; i < v.length; i++) n += v[i] * v[i]
    n = Math.sqrt(n) || 1
    keys.push(r.key)
    vecs.push(v.map((x) => x / n))
  }
  return { keys, vecs, same: JSON.stringify(stored ?? null) === JSON.stringify(keys) }
}

/**
 * 整库重算参与照片的主题相似度(asset_derived.theme_sims)并记下主题顺序。第一次装、改了主题提示词或换模型时跑一次
 * (派生计算发现顺序变了会自己调);按 asset_id 分页读向量,每页 1000 张,只写变了的
 */
async function backfillThemeSims(db: D1Database, themes?: Awaited<ReturnType<typeof loadThemes>>) {
  const t = themes ?? (await loadThemes(db))
  let n = 0
  let written = 0
  for (let last = ''; ; ) {
    const page = (
      await db
        .prepare(`SELECT d.asset_id AS id, hex(x.clip) AS clip FROM asset_derived d CROSS JOIN asset_analysis x ON x.asset_id = d.asset_id
          WHERE d.eligible = 1 AND d.is_rep = 1 AND d.asset_id > ?2 AND x.clip_model = ?1 ORDER BY d.asset_id LIMIT 1000`)
        .bind(CONFIG.ANALYSIS_CLIP_MODEL, last)
        .all<{ id: string; clip: string }>()
    ).results
    const items = page.flatMap((r) => {
      const v = decodeVec(hexToBytes(r.clip))
      return v ? [[r.id, hexOf(encodeSims(v, t.vecs))]] : []
    })
    const stmts: D1PreparedStatement[] = []
    for (let i = 0; i < items.length; i += 300)
      stmts.push(
        db
          .prepare(`UPDATE asset_derived SET theme_sims = unhex(json_extract(j.value, '$[1]')) FROM json_each(?1) j
            WHERE asset_derived.asset_id = json_extract(j.value, '$[0]') AND asset_derived.theme_sims IS NOT unhex(json_extract(j.value, '$[1]'))`)
          .bind(JSON.stringify(items.slice(i, i + 300))),
      )
    if (stmts.length) written += (await db.batch(stmts)).reduce((s, r) => s + (r.meta.changes ?? 0), 0)
    n += page.length
    if (page.length < 1000) break
    last = page[page.length - 1].id
  }
  await writeState(db, 'theme_keys', t.keys).run()
  return { photos: n, written, themes: t.keys.length }
}

app.post('/api/admin/theme-sims', async (c) => {
  const db = c.env.photogallery_d1
  if (!(await deriveLock(db, true))) return c.json({ success: false, error: '派生计算正在跑,稍后再试' }, 409)
  try {
    return c.json({ success: true, ...(await backfillThemeSims(db)) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  } finally {
    await deriveLock(db, false)
  }
})

/** 还剩几天要算 */
const dirtyLeft = async (db: D1Database) => (await db.prepare('SELECT COUNT(*) AS n FROM derive_dirty').first<{ n: number }>())?.n ?? 0

async function deriveBatch(db: D1Database): Promise<DeriveRun> {
  const started = Date.now()
  const utcDay = Math.floor(started / DAY_MS)
  const [writes, firstTotals] = await Promise.all([readState<{ day: number; n: number }>(db, 'derive_writes'), readTotals(db)])
  const written = writes?.day === utcDay ? writes.n : 0
  if (written >= DERIVE_WRITES_PER_DAY) return { days: 0, left: await dirtyLeft(db), budget: true }
  const totals = firstTotals
  if (!totals) return { days: 0, left: await dirtyLeft(db), notReady: true } // runDerive 会先整库重建,正常到不了这里
  // 从最新的脏日期往前凑,凑到 perRun 张为止(还没有每天摘要的新日子按资产数算)。全库瞬间数 = 全库总和里"瞬间大小"分布的个数
  const moments = totals.hist.groups?.n.reduce((a, b) => a + b, 0) ?? 0
  const perRun = Math.max(DERIVE_ASSETS_MIN, Math.min(DERIVE_ASSETS_PER_RUN, Math.floor(DERIVE_UNIQ_BUDGET / Math.max(1, moments))))
  const cand = (
    await db
      .prepare(`SELECT d.day, COALESCE(s.n, (SELECT COUNT(*) FROM assets a WHERE a.taken_at >= d.day * ${DAY_MS} + ${DAY_START_MS} AND a.taken_at < (d.day + 1) * ${DAY_MS} + ${DAY_START_MS})) AS n
        FROM derive_dirty d LEFT JOIN day_stats s ON s.day = d.day WHERE d.day >= (SELECT MAX(day) FROM derive_dirty) - ?2 ORDER BY d.day DESC LIMIT ?1`)
      .bind(DERIVE_DAYS_PER_RUN, DERIVE_SPAN_DAYS)
      .all<{ day: number; n: number }>()
  ).results
  const days: number[] = []
  let take = 0
  for (const r of cand) {
    if (days.length && take + r.n > perRun) break
    days.push(r.day)
    take += r.n
  }
  if (!days.length) return { days: 0, left: 0 }
  const dj = JSON.stringify(days)
  const model = CONFIG.ANALYSIS_CLIP_MODEL
  type PackRow = { block: number; ids: string; days: string; cens: ArrayBuffer | number[] }
  const batchBlocks = JSON.stringify([...new Set(days.map(packOf))])
  const [rows, momentRows, packRows, oldRows, themes, prevRows, prevMoments] = await Promise.all([
    db.prepare(loadSql(true, true)).bind(model, dj).all<LoadRow>(),
    db.prepare(MOMENTS_SQL).bind(Math.min(...days) - D.RECENT_DAYS, Math.max(...days), dj).all<MomentLoadRow>(), // 显著性只看前 90 天
    // 先只读这批天所在的块(重新打包要用);有照片要重算独特性时再读其余的块
    db.prepare('SELECT block, ids, days, cens FROM moment_packs WHERE block IN (SELECT value FROM json_each(?1))').bind(batchBlocks).all<PackRow>(),
    db.prepare('SELECT day, n, vsum, hist FROM day_stats WHERE day IN (SELECT value FROM json_each(?1))').bind(dj).all<{ day: number; n: number; vsum: ArrayBuffer | number[] | null; hist: string }>(),
    loadThemes(db),
    // 这批天上次的结果:瞬间没变的天沿用独特性(derive.ts UNIQ_REUSE)
    db.prepare("SELECT asset_id AS id, moment_id AS moment, uniq, json_extract(parts, '$.vh') AS vh FROM asset_derived WHERE day IN (SELECT value FROM json_each(?1))").bind(dj).all<{ id: string; moment: string; uniq: number | null; vh: string | null }>(),
    db.prepare('SELECT id, day, hex(centroid) AS cen FROM moments WHERE day IN (SELECT value FROM json_each(?1))').bind(dj).all<{ id: string; day: number; cen: string | null }>(),
  ])
  const prev: PrevDerive = { assets: new Map(prevRows.results.map((r) => [r.id, { moment: r.moment, uniq: r.uniq, vh: r.vh }])), moments: new Map(days.map((d) => [d, new Map()])) }
  for (const m of prevMoments.results) prev.moments.get(m.day)?.set(m.id, m.cen)
  const assets = rows.results.map(toDAsset)
  const old = oldRows.results.map((r) => ({ n: r.n, vsum: f32(r.vsum), hist: JSON.parse(r.hist) as SparseHist }))
  // 其他天 = 总和 − 这批天的旧贡献;均值、各项百分位都在"其他天 + 这批新算的"上算
  const dists = distsFrom(totals.edges, totals.hist, old.map((o) => ({ hist: o.hist, w: -1 })))
  const vsum = Float64Array.from(totals.vsum)
  let n = totals.n
  for (const o of old) {
    n -= o.n
    if (o.vsum) for (let i = 0; i < 512; i++) vsum[i] -= o.vsum[i]
  }
  const withBatch = Float64Array.from(vsum)
  let nb = n
  for (const a of assets)
    if (a.analyzed && a.vec) {
      nb++
      for (let i = 0; i < 512; i++) withBatch[i] += a.vec[i]
    }
  const stats = buildStats(dists, assets)
  const batchDays = new Set(days)
  /** deriveDays 会把这批新算的值加进 ctx.dists;先试的那一次可能作废,给它一份副本 */
  const cloneDists = (ds: typeof dists) => Object.fromEntries(Object.entries(ds).map(([k, d]) => [k, new Dist(d.edges, { n: Array.from(d.n), eq: Array.from(d.eq) })])) as typeof dists
  const toPack = (p: PackRow): Pack => ({ ids: JSON.parse(p.ids) as string[], days: JSON.parse(p.days) as number[], cens: blobBytes(p.cens) })
  const packs = new Map(packRows.results.map((p) => [p.block, toPack(p)]))
  const ctx = { stats, mu: meanOf(nb, withBatch), moments: momentRows.results, prev }
  // 先不给全库瞬间中心:瞬间都没变的话独特性全部沿用,不用读;有要重算的再读全部的块、重算一遍(结果和一开始就给一样)
  let r = deriveDays(assets, { ...ctx, dists: cloneDists(dists) })
  let refsRead = 0
  if (r.needRefs) {
    const others = (await db.prepare('SELECT block, ids, days, cens FROM moment_packs WHERE block NOT IN (SELECT value FROM json_each(?1))').bind(batchBlocks).all<PackRow>()).results
    const refs = [...packs.values(), ...others.map(toPack)].flatMap((p) => unpackMoments(p).filter((m) => !batchDays.has(m.day)))
    refsRead = refs.length
    r = deriveDays(assets, { ...ctx, refs, dists })
  }
  const contribs = dayContribs(assets, r, totals.edges, days)
  // 新的总和 = 其他天 + 这批新的贡献
  const fresh = [...contribs].map(([day, c]) => ({ day, ...c }))
  const newHist = distsFrom(totals.edges, totals.hist, [...old.map((o) => ({ hist: o.hist, w: -1 })), ...fresh.map((c) => ({ hist: c.hist, w: 1 }))])
  for (const c of fresh) {
    n += c.n
    for (let i = 0; i < 512; i++) vsum[i] += c.vsum[i]
  }

  const col = (i: number) => `json_extract(value, '$[${i}]')`
  // 一条语句带一批行(json_each 展开),避开 D1 每条语句最多 100 个参数的限制
  const insert = (sql: string, items: unknown[][], size: number) => {
    const out: D1PreparedStatement[] = []
    for (let i = 0; i < items.length; i += size) out.push(db.prepare(sql).bind(JSON.stringify(items.slice(i, i + size))))
    return out
  }
  /** UPSERT 只在有一列不一样时才更新:值没变的行不写(也不动索引),D1 不计写入(派生写入优化) */
  const changed = (cols: string[]) => cols.map((c) => `${c} IS NOT excluded.${c}`).join(' OR ')
  /** cols 第一列是主键;exprs 和 cols 一一对应;compare 是"变了才写"要比较的列(默认除主键外全部) */
  const upsert = (table: string, cols: string[], exprs: string[], where = 'true', compare = cols.slice(1)) =>
    `INSERT INTO ${table} (${cols.join(', ')}) SELECT ${exprs.join(', ')} FROM json_each(?1) WHERE ${where}
      ON CONFLICT(${cols[0]}) DO UPDATE SET ${cols.slice(1).map((c) => `${c} = excluded.${c}`).join(', ')} WHERE ${changed(compare)}`
  const live = `${col(0)} IN (SELECT id FROM assets)` // 读完到写入之间删掉的照片不写(外键)
  const kept = fresh.filter((c) => c.n > 0 || Object.keys(c.hist).length > 0)
  const DERIVED_COLS = ['asset_id', 'moment_id', 'day', 'group_id', 'is_rep', 'place_inferred', 'photo_score', 'eligible', 'uniq', 'parts', 'theme_sims']
  // 参与的照片(每组代表)和各主题的相似度,回忆用(0047)
  const vecOf = new Map(assets.map((a) => [a.id, a.vec]))
  const simsHex = (d: { asset_id: string; eligible: number; is_rep: number }) => {
    const v = d.eligible && d.is_rep ? vecOf.get(d.asset_id) : null
    return v && themes.vecs.length ? hexOf(encodeSims(v, themes.vecs)) : null
  }
  const MOMENT_COLS = ['id', 'day', 'start_at', 'end_at', 'photo_count', 'group_count', 'dated', 'place', 'centroid', 'novelty', 'score']
  const plain = (k: number) => Array.from({ length: k }, (_, i) => col(i))
  // 这批天所在的块重新打包:原来的去掉这些天,加上新算的瞬间;和原来一样的块不写
  const sameBytes = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i])
  const blocks = [...new Set(days.map(packOf))]
    .map((b) => ({ b, old: packs.get(b), p: repack(packs.get(b), batchDays, r.moments.filter((m) => packOf(m.day) === b)) }))
    .filter(({ old, p }) => (old ? !(JSON.stringify(old.ids) === JSON.stringify(p.ids) && JSON.stringify(old.days) === JSON.stringify(p.days) && sameBytes(old.cens, p.cens)) : p.ids.length > 0))
  const res = await db.batch([
    // 先删这些天里已经不在了的旧结果(照片删了、改日期移走了),其余按主键 UPSERT;从别的天移进来的照片 UPSERT 时连 day 一起改
    db.prepare('DELETE FROM asset_derived WHERE day IN (SELECT value FROM json_each(?1)) AND asset_id NOT IN (SELECT value FROM json_each(?2))').bind(dj, JSON.stringify(r.derived.map((d) => d.asset_id))),
    db.prepare('DELETE FROM moments WHERE day IN (SELECT value FROM json_each(?1)) AND id NOT IN (SELECT value FROM json_each(?2))').bind(dj, JSON.stringify(r.moments.map((m) => m.id))),
    ...insert(upsert('moments', MOMENT_COLS, [...plain(8), `unhex(${col(8)})`, col(9), col(10)]),
      r.moments.map((m) => [m.id, m.day, m.start_at, m.end_at, m.photo_count, m.group_count, m.dated, m.place, hexOf(m.centroid), m.novelty, m.score]), 60),
    ...insert(upsert('asset_derived', DERIVED_COLS, [...plain(10), `unhex(${col(10)})`], live),
      r.derived.map((d) => [d.asset_id, d.moment_id, d.day, d.group_id, d.is_rep, d.place_inferred, d.photo_score, d.eligible, d.uniq, d.parts, simsHex(d)]), 300),
    // 每天摘要和全库总和(12.1):这几天换成新的贡献(没有贡献的天删掉,其余变了才写)
    db.prepare('DELETE FROM day_stats WHERE day IN (SELECT value FROM json_each(?1)) AND day NOT IN (SELECT value FROM json_each(?2))').bind(dj, JSON.stringify(kept.map((c) => c.day))),
    ...insert(upsert('day_stats', ['day', 'n', 'vsum', 'hist', 'updated_at'], [col(0), col(1), `unhex(${col(2)})`, col(3), String(started)], 'true', ['n', 'vsum', 'hist']),
      kept.map((c) => [c.day, c.n, hexOf(bytesOf(c.vsum)), JSON.stringify(c.hist)]), 20),
    ...blocks.map(({ b, p }) =>
      p.ids.length
        ? db.prepare('INSERT INTO moment_packs (block, ids, days, cens) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(block) DO UPDATE SET ids = excluded.ids, days = excluded.days, cens = excluded.cens').bind(b, JSON.stringify(p.ids), JSON.stringify(p.days), p.cens)
        : db.prepare('DELETE FROM moment_packs WHERE block = ?1').bind(b),
    ),
    db
      .prepare("UPDATE stat_totals SET n = ?1, vsum = ?2, hist = ?3, updated_at = ?4 WHERE k = 'all'")
      .bind(n, bytesOf(vsum), JSON.stringify(Object.fromEntries(Object.entries(newHist).map(([k, d]) => [k, d.toDense()]))), started),
    // 重算开始之后又被标记的天留着,下一轮再算
    db.prepare('DELETE FROM derive_dirty WHERE day IN (SELECT value FROM json_each(?1)) AND marked_at <= ?2').bind(dj, started),
  ])
  const rowsWritten = res.reduce((s, x) => s + (x.meta.rows_written ?? 0), 0)
  await writeState(db, 'derive_writes', { day: utcDay, n: written + rowsWritten }).run()
  await refreshTripDays(db, days) // 这些天的旅行日摘要(9.1)跟着刷新
  if (!themes.same) console.log('[主题相似度] 主题原型变了,整库重算', await backfillThemeSims(db, themes)) // 只在改了提示词 / 换模型时
  const left = await dirtyLeft(db)
  const read = [rows, momentRows, oldRows, packRows].reduce((x, y) => x + (y.meta?.rows_read ?? 0), 0) // 这批读了多少行(和库多大无关,12.1)
  const result = { at: started, ms: Date.now() - started, days: days.length, left, read, written: rowsWritten, window: momentRows.results.length, refs: refsRead, ...r.stats }
  await db.prepare("INSERT INTO app_state (key, value) VALUES ('last_derive', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(result)).run()
  console.log('[派生计算]', result)
  return result
}

// ---------- 整库重建每天摘要(12.1),分几次调用做完 ----------
// 新装的库、换了图片模型、某个分布比定格子时多了一倍时重建:重新定格子,再算每天的贡献、全库总和、瞬间中心的打包;不重算照片分。
// 一次调用只做一段(约 REBUILD_PAGE 张照片,块对齐),进度存在 app_state('stats_rebuild')。没做完时派生计算不跑,
// 派生那一步每隔 DAILY_PACE_S 接着做下一段;最后一段把全库总和、格子一起写进去(和最后一段的每天摘要在同一个事务里)。
// 开始那一次读抽样定格子:库再大,进 Worker 的也只有约 REBUILD_SAMPLE 行(以前是一次调用读完全库的向量,库大了 CPU 超时)
const REBUILD_SAMPLE = 20_000
const REBUILD_PAGE = 2_000
type RebuildState = {
  started: number
  edges: Edges
  faceSharp: FaceSharpDist
  /** 下一段从这一块开始;last = 开始时最晚一张照片所在的块(块 = packOf,32 天) */
  next: number
  last: number
  /** 已经做完的那些天的总和 */
  n: number
  vsum: number[]
  hist: DenseHist
  pages: number
}
type RebuildStep = { page: number; days: number; from: number; to: number; done: boolean }

/** 开始重建:读抽样定格子、人脸清晰度分布,记下要走的块范围。不写每天摘要 */
async function startStatsRebuild(db: D1Database): Promise<RebuildState> {
  const model = CONFIG.ANALYSIS_CLIP_MODEL
  const c = (await db
    .prepare(`SELECT (SELECT COUNT(*) FROM assets) AS a, (SELECT COUNT(*) FROM moments) AS m, (SELECT COUNT(*) FROM faces) AS f,
      (SELECT MIN(taken_at) FROM assets WHERE archived IN (0, 1)) AS lo, (SELECT MAX(taken_at) FROM assets WHERE archived IN (0, 1)) AS hi`)
    .first<{ a: number; m: number; f: number; lo: number | null; hi: number | null }>())!
  const every = (n: number) => Math.max(1, Math.floor(n / REBUILD_SAMPLE))
  const [assets, moments, faces] = await db.batch([
    db.prepare(REBUILD_SAMPLE_ASSETS_SQL).bind(model, every(c.a)),
    db.prepare(REBUILD_SAMPLE_MOMENTS_SQL).bind(every(c.m)),
    db.prepare(REBUILD_SAMPLE_FACES_SQL).bind(every(c.f)),
  ])
  const edges = rebuildEdges(assets.results as RebuildAsset[], moments.results as RebuildMoment[])
  const st: RebuildState = {
    started: Date.now(),
    edges,
    faceSharp: faceSharpDist((faces.results as { sharp: number | null }[]).map((f) => f.sharp)),
    next: c.lo === null ? 0 : packOf(logicalDay(c.lo)),
    last: c.hi === null ? -1 : packOf(logicalDay(c.hi)),
    n: 0,
    vsum: Array.from({ length: 512 }, () => 0),
    hist: Object.fromEntries(Object.entries(edges).map(([k, e]) => [k, new Dist(e).toDense()])) as DenseHist,
    pages: 0,
  }
  await writeState(db, 'stats_rebuild', st).run()
  console.log('[每天摘要] 开始重建', { assets: c.a, moments: c.m, faces: c.f, sampled: { assets: assets.results.length, moments: moments.results.length, faces: faces.results.length }, blocks: st.last - st.next + 1 })
  return st
}

/** 重建的一段:从 st.next 块往后,凑到约 REBUILD_PAGE 张照片为止(一块不拆开)。这些块里的每天摘要、瞬间中心整个换掉 */
async function statsRebuildStep(db: D1Database, st: RebuildState): Promise<RebuildStep> {
  const model = CONFIG.ANALYSIS_CLIP_MODEL
  const blockStart = (b: number) => b * D.PACK_DAYS * DAY_MS + DAY_START_MS // 这一块第一天的开始(逻辑日从凌晨 4 点算)
  let to = st.last
  if (st.next < st.last) {
    // 第 REBUILD_PAGE 张(只按没归档的数,走索引)落在哪一块:这一段到它前一块为止;一块就超了的,这一块单独一段
    const nth = await db
      .prepare('SELECT taken_at AS t FROM assets WHERE archived = 0 AND taken_at >= ?1 ORDER BY taken_at LIMIT 1 OFFSET ?2')
      .bind(blockStart(st.next), REBUILD_PAGE - 1)
      .first<{ t: number }>()
    if (nth) to = Math.min(st.last, Math.max(st.next, packOf(logicalDay(nth.t)) - 1))
  }
  const done = to >= st.last
  const lo = st.next * D.PACK_DAYS
  const hi = (to + 1) * D.PACK_DAYS - 1
  const empty = st.next > st.last // 一张照片都没有
  const [assets, moments] = empty
    ? [[] as RebuildAsset[], [] as RebuildMoment[]]
    : await Promise.all([
        db.prepare(REBUILD_RANGE_ASSETS_SQL).bind(model, blockStart(st.next), blockStart(to + 1)).all<RebuildAsset>().then((r) => r.results),
        db.prepare(REBUILD_RANGE_MOMENTS_SQL).bind(lo, hi).all<RebuildMoment>().then((r) => r.results),
      ])
  const rb = new Rebuild(assets, moments, st.edges)
  for (const a of assets) {
    const v = a.clip ? decodeVec(hexToBytes(a.clip)) : null
    if (v) rb.addVec(a.t, v)
  }
  const { days } = rb.result()
  // 这一段的总和加进去(和以前一次算完的加法顺序一样:天从早到晚)
  const hist = Object.fromEntries(Object.entries(st.edges).map(([k, e]) => [k, new Dist(e, st.hist[k as keyof DenseHist])])) as Record<keyof DenseHist, Dist>
  for (const d of days) {
    st.n += d.n
    for (let i = 0; i < 512; i++) st.vsum[i] += d.vsum[i]
  }
  for (const k of Object.keys(hist) as (keyof DenseHist)[]) for (const d of days) hist[k].addSparse(d.hist[k])
  st.hist = Object.fromEntries(Object.entries(hist).map(([k, d]) => [k, d.toDense()])) as DenseHist
  st.pages++
  const now = Date.now()
  const stmts: D1PreparedStatement[] = []
  if (st.pages === 1) stmts.push(db.prepare('DELETE FROM day_stats WHERE day < ?1').bind(lo), db.prepare('DELETE FROM moment_packs WHERE block < ?1').bind(st.next))
  if (empty) stmts.push(db.prepare('DELETE FROM day_stats'), db.prepare('DELETE FROM moment_packs'))
  else stmts.push(db.prepare('DELETE FROM day_stats WHERE day BETWEEN ?1 AND ?2').bind(lo, hi), db.prepare('DELETE FROM moment_packs WHERE block BETWEEN ?1 AND ?2').bind(st.next, to))
  if (done && !empty) stmts.push(db.prepare('DELETE FROM day_stats WHERE day > ?1').bind(hi), db.prepare('DELETE FROM moment_packs WHERE block > ?1').bind(to))
  // 瞬间中心按块打包(12.1 第 2 条)
  const byBlock = new Map<number, { id: string; day: number; centroid: Uint8Array | null }[]>()
  for (const m of moments) {
    const b = packOf(m.day)
    byBlock.set(b, [...(byBlock.get(b) ?? []), { id: m.id, day: m.day, centroid: m.centroid ? hexToBytes(m.centroid) : null }])
  }
  for (const [b, ms] of byBlock) {
    const p = repack(undefined, new Set(), ms)
    if (p.ids.length) stmts.push(db.prepare('INSERT INTO moment_packs (block, ids, days, cens) VALUES (?1, ?2, ?3, ?4)').bind(b, JSON.stringify(p.ids), JSON.stringify(p.days), p.cens))
  }
  const items = days.map((d) => [d.day, d.n, hexOf(bytesOf(d.vsum)), JSON.stringify(d.hist)])
  for (let i = 0; i < items.length; i += 20)
    stmts.push(
      db
        .prepare(`INSERT INTO day_stats (day, n, vsum, hist, updated_at) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), unhex(json_extract(value, '$[2]')), json_extract(value, '$[3]'), ?2 FROM json_each(?1)`)
        .bind(JSON.stringify(items.slice(i, i + 20)), now),
    )
  if (done) {
    stmts.push(
      db
        .prepare(`INSERT INTO stat_totals (k, model, n, vsum, hist, updated_at) VALUES ('all', ?1, ?2, ?3, ?4, ?5)
          ON CONFLICT(k) DO UPDATE SET model = excluded.model, n = excluded.n, vsum = excluded.vsum, hist = excluded.hist, updated_at = excluded.updated_at`)
        .bind(model, st.n, bytesOf(Float64Array.from(st.vsum)), JSON.stringify(st.hist), now),
      writeState(db, 'derive_edges', st.edges),
      writeState(db, 'derive_edges_n', Object.fromEntries(Object.entries(st.hist).map(([k, d]) => [k, d.n.reduce((a, b) => a + b, 0)]))),
      writeState(db, 'face_sharp', st.faceSharp),
      db.prepare("DELETE FROM app_state WHERE key = 'stats_rebuild'"),
    )
  } else stmts.push(writeState(db, 'stats_rebuild', { ...st, next: to + 1 }))
  await db.batch(stmts)
  const step: RebuildStep = { page: st.pages, days: days.length, from: lo, to: hi, done }
  console.log('[每天摘要] 重建', done ? { ...step, analyzed: st.n, ms: now - st.started } : step)
  return step
}

/** 格子是重建时按当时的数据定的:哪个分布的值比那时多了一倍(且 ≥ 200 个),就开始整库重建一次重新定格子(返回 true,派生那一步接着做)。
 *  每次翻倍才读一遍全库,摊到每张照片上是常数(12.1 第 1 条);第一次装、换模型后从空库长起来也不会一直用着空库的格子 */
async function refreezeIfGrown(db: D1Database): Promise<boolean> {
  const [n0, row] = await Promise.all([readState<Record<string, number>>(db, 'derive_edges_n'), db.prepare("SELECT hist FROM stat_totals WHERE k = 'all'").first<{ hist: string }>()])
  if (!row) return false
  const hist = JSON.parse(row.hist) as DenseHist
  const grown = Object.entries(hist).filter(([k, d]) => {
    const n = d.n.reduce((a, b) => a + b, 0)
    return n >= 200 && n >= 2 * (n0?.[k] ?? 0)
  })
  if (!grown.length || !(await deriveLock(db, true))) return false
  try {
    console.log('[每天摘要] 重新定格子', grown.map(([k]) => k))
    if (!(await readState(db, 'stats_rebuild'))) await startStatsRebuild(db)
    return true
  } finally {
    await deriveLock(db, false)
  }
}

app.post('/api/admin/stats/rebuild', async (c) => {
  const db = c.env.photogallery_d1
  try {
    if (!(await readState(db, 'stats_rebuild'))) {
      if (!(await deriveLock(db, true))) return c.json({ success: false, error: '派生计算正在跑,稍后再试' }, 409)
      try {
        await startStatsRebuild(db)
      } finally {
        await deriveLock(db, false)
      }
    }
    await runDailyStep(c.env, { type: 'daily', step: 'derive' }) // 做第一段;后面的派生那一步隔 DAILY_PACE_S 接着做,做完照常往下走
    return c.json({ success: true, ...(await readState<object>(db, 'daily_derive')) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// ---------- 每日流程:补投入库 → (等半小时)派生 → 人物 → 精选 → 旅行 → 回忆,每步一条队列消息 ----------
// cron 只投第一步(cron 被掐掉没有重试,所以它自己什么重活都不干)。
// 每步单独一次调用(各自有 128MB 内存、CPU 预算),一步被掐掉不连累后面的;队列会重试这一步,做完了再投下一步。
// 每步开始写 daily_<步骤> = { at, running },做完写结果、出错写 error;开始时发现上一次停在 running(被平台掐掉,catch 都没跑到)就记进失败列表。
// 失败的步骤在 failed_jobs 里是 type = 'daily'、target = 步骤名,/api/admin/status 能看到,/api/admin/retry 能重试(从这一步接着往下走)。

/** 每步(和派生的每批)之间隔这么久:免费版的 CPU 是允许偶尔超一点、连着超就掐,隔开让额度回一回 */
const DAILY_PACE_S = 20
const DAILY_STEPS = ['scan', 'derive', 'people', 'featured', 'trips', 'memories'] as const
type DailyStep = (typeof DAILY_STEPS)[number]
/** force:今天跑过的也再跑(人物整个重算、回忆重算;精选不多加一批);looped:人物让派生回头重算过一次,这一轮人物不再 force(免得来回转) */
/** wait:扫描完过多久再派生(秒;默认 DAILY_DERIVE_DELAY_S,手动重跑可以传 0) */
type DailyMsg = { type: 'daily'; step: DailyStep; force?: boolean; looped?: boolean; wait?: number }
const isDailyStep = (x: unknown): x is DailyStep => typeof x === 'string' && (DAILY_STEPS as readonly string[]).includes(x)
/** 队列消息 → 每日步骤(老的 {type:'derive'} / {type:'memories'} 也认) */
function dailyOf(body: any): DailyMsg | null {
  if (body?.type === 'derive' || body?.type === 'memories') return { type: 'daily', step: body.type, force: !!body.force }
  if (body?.type === 'daily' && isDailyStep(body.step))
    return { type: 'daily', step: body.step, force: !!body.force, looped: !!body.looped, ...(typeof body.wait === 'number' ? { wait: body.wait } : {}) }
  return null
}
const sendDaily = (env: Bindings, step: DailyStep, opts: { force?: boolean; looped?: boolean; wait?: number; delaySeconds?: number } = {}) =>
  env.photogallery_queue.send(
    { type: 'daily', step, ...(opts.force ? { force: true } : {}), ...(opts.looped ? { looped: true } : {}), ...(opts.wait !== undefined ? { wait: opts.wait } : {}) },
    opts.delaySeconds ? { delaySeconds: opts.delaySeconds } : undefined,
  )

/** 跑一步,返回这一步的结果和下一步(null = 到头了 / 这一步自己投了消息) */
async function dailyStep(env: Bindings, msg: DailyMsg): Promise<{ result: object; next: DailyStep | null; again?: number; delay?: number }> {
  const db = env.photogallery_d1
  const force = !!msg.force
  const looped = !!msg.looped
  switch (msg.step) {
    case 'scan':
      // 派生晚半小时(cron 8:30,派生 9:00):刚扫进来的照片(快捷指令每天直接传进 R2 的)先打完标签、解析完地点再算;那时还没分析的,分析结果写入后标脏,第二天早上再算(12.2)
      return { result: await runScanJobs(env), next: 'derive', delay: msg.wait ?? DAILY_DERIVE_DELAY_S }
    case 'derive': {
      // 跑一批脏日期;还有剩的再投一条派生接着做
      await settlePeople(db)
      const r = await runDerive(env)
      if (r.busy) return { result: r, next: null, again: 60 } // 另一个正在跑:一分钟后再看一眼
      if (r.rebuilding) return { result: r, next: null, again: DAILY_PACE_S } // 整库重建每天摘要做了一段,接着做(做完再派生)
      if (r.budget || r.notReady) return { result: r, next: null } // 今天的写入预算用完了:等明天的 cron(12.1)
      if (r.left > 0) return { result: r, next: null, again: DAILY_PACE_S }
      if (await refreezeIfGrown(db)) return { result: r, next: null, again: DAILY_PACE_S } // 分布长了一倍:重建一遍再往下走
      return { result: r, next: 'people' }
    }
    case 'people': {
      // 人物(要用重复组和逻辑日,所以在派生之后):脸的归属、关键人物变了 → 那几天又脏了,先回去把照片分重算完
      const r = await runPeople(env, force && !looped)
      const settled = await settlePeople(db)
      return { result: { ...r, settled }, next: r.changed || settled ? 'derive' : 'featured' }
    }
    case 'featured':
      return { result: await runFeatured(env), next: 'trips' } // 今天还没加过精选就加一批(不跟 force:重跑不多加一批)
    case 'trips':
      return { result: await runTrips(env), next: 'memories' } // 只重算日摘要变了的那几天附近的旅行
    case 'memories': {
      // 每天一次:重算变了的摘要、重新选片、按节奏上架;一次做不完的隔 20 秒接着做
      const r = await runMemories(env, force)
      return { result: r, next: null, ...(r.again ? { again: DAILY_PACE_S } : {}) }
    }
  }
}

/** 开始超过这么久还是 running:被平台中断了(队列一次调用最长 15 分钟) */
const DAILY_STUCK_MS = 16 * 60_000
const KILLED = '上次运行没有做完就停了(多半是超出内存 / CPU 限制被平台中断)'

async function runDailyStep(env: Bindings, msg: DailyMsg) {
  const db = env.photogallery_d1
  const key = `daily_${msg.step}`
  const prev = await readState<{ running?: boolean; at: number }>(db, key)
  const job: Job = { type: 'daily', target: msg.step }
  if (prev?.running) await recordFailure(env, job, KILLED, 1, false, false)
  const at = Date.now()
  await writeState(db, key, { at, running: true, ...(msg.force ? { force: true } : {}) }).run()
  console.log(`[每日 ${msg.step}] 开始`, msg.force ? '(force)' : '')
  try {
    const { result, next, again, delay } = await dailyStep(env, msg)
    await writeState(db, key, { ...result, at, ms: Date.now() - at, ...(next ? { next } : {}) }).run()
    await clearFailure(env, job)
    console.log(`[每日 ${msg.step}] 完成 ${Date.now() - at}ms`, next ? `→ ${next}` : '', result)
    const looped = msg.looped || (msg.step === 'people' && next === 'derive')
    if (again !== undefined) await sendDaily(env, msg.step, { force: msg.force, looped, delaySeconds: again })
    else if (next) await sendDaily(env, next, { force: msg.force, looped, delaySeconds: delay ?? DAILY_PACE_S })
  } catch (e) {
    await writeState(db, key, { at, ms: Date.now() - at, error: String(e).slice(0, 500) }).run().catch(() => {})
    throw e
  }
}

/** 照片分人物项用到的人物状态(12.2):和 derive.ts 的 FACE_WHO 同一个分法(隐藏 0 / 命名或收藏 4 / "我" 3 / 没起名 2) */
const SCORE_SIG = "CASE WHEN visibility = 'hidden' THEN 0 WHEN name IS NOT NULL OR visibility = 'favorite' THEN 4 WHEN is_me = 1 THEN 3 ELSE 2 END"
/** 早上比对:现在的状态和照片分上次用的不一样的人,把他出现过的天标脏(不急)、记下新状态。来回改过又改回去的不算。返回几个人 */
async function settlePeople(db: D1Database) {
  const ids = (await db.prepare(`SELECT id FROM people WHERE kind = 'person' AND score_sig != ${SCORE_SIG}`).all<{ id: number }>()).results.map((r) => r.id)
  if (!ids.length) return 0
  const j = JSON.stringify(ids)
  await db.batch([
    db.prepare(`INSERT INTO derive_dirty (day, marked_at) SELECT DISTINCT (a.taken_at - ${DAY_START_MS}) / ${DAY_MS}, ?2 FROM faces f CROSS JOIN assets a ON a.id = f.asset_id
      WHERE f.person_id IN (SELECT value FROM json_each(?1)) ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at`).bind(j, Date.now()),
    db.prepare(`UPDATE people SET score_sig = ${SCORE_SIG} WHERE id IN (SELECT value FROM json_each(?1))`).bind(j),
  ])
  return ids.length
}

const DAY_MS = 86_400_000
/** 现在是哪个逻辑日(按默认时区 +8 的墙上时间,凌晨 4 点前算前一天) */
const todayDay = () => logicalDay(Date.now() + CONFIG.VIDEO_UTC_OFFSET_MINUTES * 60_000)

/** 精选队列(第 7 节,算法见 featured.ts):今天还没加过就加一批;队列是空的(第一次)补 SEED_BATCHES 批,added_at 往前错开几天,网格里最新的一批在最前。
 *  force=true 不管今天加没加过都再加一批(手动触发、调参看效果用) */
async function runFeatured(env: Bindings, force = false) {
  const db = env.photogallery_d1
  const now = Date.now()
  // 最近一批的时间(沿 idx_featured_added 读一行,不数整张表)
  const last = await db.prepare('SELECT added_at AS t, 1 AS n FROM featured WHERE removed = 0 ORDER BY added_at DESC LIMIT 1').first<{ t: number | null; n: number }>()
  const offset = CONFIG.VIDEO_UTC_OFFSET_MINUTES * 60_000
  if (!force && last?.t != null && logicalDay(last.t + offset) === todayDay()) return { added: 0 }
  const batches = last?.n ? 1 : F.SEED_BATCHES
  const model = CONFIG.ANALYSIS_CLIP_MODEL
  // 每天加几张、池子多大按库的大小(已分析的照片数,一行)
  const analyzed = (await db.prepare("SELECT n FROM stat_totals WHERE k = 'all' AND model = ?1").bind(model).first<{ n: number }>())?.n ?? 0
  const batch = batchSize(analyzed)
  const size = poolSize(batch)
  // 候选:参与的、每组的代表,去掉被移除的和 30 天内进过队列的;多取一些给每瞬间 / 每月的上限筛
  const [cands, recent, mu] = await Promise.all([
    db
      .prepare(`SELECT d.asset_id AS id, d.photo_score AS score, d.moment_id AS moment, strftime('%Y-%m', a.taken_at / 1000, 'unixepoch') AS month, hex(x.clip) AS clip
        FROM asset_derived d CROSS JOIN assets a ON a.id = d.asset_id CROSS JOIN asset_analysis x ON x.asset_id = d.asset_id
        WHERE d.eligible = 1 AND d.is_rep = 1 AND d.photo_score IS NOT NULL AND x.clip_model = ?1 AND a.archived = 0
          AND d.asset_id NOT IN (SELECT asset_id FROM featured WHERE removed = 1 OR added_at > ?2)
        ORDER BY d.photo_score DESC LIMIT ?3`)
      .bind(model, now - F.REPEAT_DAYS * DAY_MS, size * 3)
      .all<{ id: string; score: number; moment: string; month: string; clip: string }>(),
    // 最近展示过的(精选网格里最近 30 天的):新抽的别和它们太像
    db
      .prepare(`SELECT hex(x.clip) AS clip FROM (SELECT asset_id FROM featured WHERE removed = 0 AND added_at > ?2) f CROSS JOIN asset_analysis x ON x.asset_id = f.asset_id WHERE x.clip_model = ?1`)
      .bind(model, now - F.SHOW_DAYS * DAY_MS)
      .all<{ clip: string }>(),
    libraryMean(db),
  ])
  const pool = buildPool(
    cands.results.flatMap((r) => {
      const vec = decodeVec(hexToBytes(r.clip))
      return vec ? [{ id: r.id, score: r.score, moment: r.moment, month: r.month, vec } satisfies FeaturedCand] : []
    }),
    size,
  )
  const seen = recent.results.flatMap((r) => {
    const v = decodeVec(hexToBytes(r.clip))
    return v ? [centered(v, mu)] : []
  })
  const picked = drawBatch(pool, batch * batches, mu, seen)
  if (!picked.length) return { added: 0, pool: pool.length, batch }
  // 一批内 added_at 依次减 1 毫秒:同一批里照片分高的排前面;第一次补的几批每批往前错开一天
  const rows = picked.map((c, i) => [c.id, now - Math.floor(i / batch) * DAY_MS - (i % batch)])
  await db
    .prepare(`INSERT INTO featured (asset_id, added_at) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1) WHERE true
      ON CONFLICT(asset_id) DO UPDATE SET added_at = excluded.added_at`)
    .bind(JSON.stringify(rows))
    .run()
  const result = { added: picked.length, pool: pool.length, batch }
  console.log('[精选]', result)
  return result
}

// ---------- Memories(第 10 节,算法见 memories.ts)----------

type MemoryWeights = Record<string, number>
/** 重算时的封面:你换过的、还在新选的照片里就留着,否则用新选的 */
const MEMORY_COVER = `CASE WHEN memories.cover_user = 1 AND EXISTS (SELECT 1 FROM json_each(excluded.asset_ids) WHERE value = memories.cover_id) THEN memories.cover_id ELSE excluded.cover_id END`
const MEMORY_SUM_PHOTOS = 1500 // 摘要一次最多读这么多张照片(一次调用的 CPU 预算内,Free 计划)
const MEMORY_PICK_PHOTOS = 2500 // 重新选片一次最多读这么多张

const memoryCity = (s: string | null) => {
  const l = parseLocation(s)
  return l ? (l.place ?? l.province ?? l.country ?? null) : null
}

// 回忆读参与照片的条件(asset_derived d 上;?2 是参数,?1 是图片向量模型)
const BY_DAYS = 'd.day IN (SELECT value FROM json_each(?2))'
const BY_PERSON = 'd.asset_id IN (SELECT asset_id FROM faces WHERE person_id = ?2)'
const BY_IDS = 'd.asset_id IN (SELECT value FROM json_each(?2))'
/** 读参与的照片(每个重复组的代表),带上每张照片里有谁、脸多大、最像的主题。
 *  eligible / is_rep 前面的 + 让 SQLite 不走 (eligible, is_rep, photo_score) 索引:那样会把全库参与的照片扫一遍再按 cond 筛;
 *  要先按 cond(天、人、id)走它自己的索引,读量只是这些照片 */
async function loadMemoryPhotos(db: D1Database, cond: string, arg: string | number, nThemes: number): Promise<SPhoto[]> {
  const [rows, faces] = await db.batch([
    db
      .prepare(`SELECT d.asset_id AS id, a.taken_at AS at, d.day, d.moment_id AS moment, d.photo_score AS score, a.kind = 'video' AS video,
          COALESCE(a.location, d.place_inferred) AS loc, x.face_count AS faces, hex(d.theme_sims) AS sims
        FROM asset_derived d CROSS JOIN assets a ON a.id = d.asset_id CROSS JOIN asset_analysis x ON x.asset_id = d.asset_id
        WHERE +d.eligible = 1 AND +d.is_rep = 1 AND d.photo_score IS NOT NULL AND x.clip_model = ?1 AND a.archived = 0 AND ${cond}`)
      .bind(CONFIG.ANALYSIS_CLIP_MODEL, arg),
    db
      .prepare(`SELECT f.asset_id AS a, f.person_id AS p, f.w * f.h AS area FROM faces f
        WHERE ?1 IS NOT NULL AND f.person_id IS NOT NULL AND f.asset_id IN (SELECT d.asset_id FROM asset_derived d WHERE +d.eligible = 1 AND +d.is_rep = 1 AND ${cond})`)
      .bind(CONFIG.ANALYSIS_CLIP_MODEL, arg),
  ])
  const areas = new Map<string, Map<number, number>>()
  for (const f of faces.results as { a: string; p: number; area: number }[]) {
    const m = areas.get(f.a) ?? new Map<number, number>()
    m.set(f.p, Math.max(m.get(f.p) ?? 0, f.area))
    areas.set(f.a, m)
  }
  return (rows.results as { id: string; at: number; day: number; moment: string; score: number; video: number; loc: string | null; faces: number; sims: string | null }[]).map((r) => {
    const sims = r.sims ? decodeSims(hexToBytes(r.sims)) : null
    const [best, sim] = bestTheme(sims, nThemes)
    const area = areas.get(r.id) ?? new Map<number, number>()
    return { id: r.id, at: r.at, day: r.day, moment: r.moment, score: r.score, video: !!r.video, city: memoryCity(r.loc), faces: r.faces ?? 0, sims, persons: [...area.keys()].sort((a, b) => a - b), area, best, sim }
  })
}

/** 图片向量(选片 MMR 用),400 张一条语句 */
async function loadVecs(db: D1Database, ids: string[]): Promise<Map<string, Float32Array>> {
  const vecs = new Map<string, Float32Array>()
  if (!ids.length) return vecs
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += 400) chunks.push(ids.slice(i, i + 400))
  const res = await db.batch(chunks.map((c) => db.prepare('SELECT asset_id AS id, hex(clip) AS clip FROM asset_analysis WHERE asset_id IN (SELECT value FROM json_each(?1)) AND clip_model = ?2').bind(JSON.stringify(c), CONFIG.ANALYSIS_CLIP_MODEL)))
  for (const r of res)
    for (const row of r.results as { id: string; clip: string }[]) {
      const v = decodeVec(hexToBytes(row.clip))
      if (v) vecs.set(row.id, v)
    }
  return vecs
}

const groupBy = <T, K>(xs: T[], key: (x: T) => K) => {
  const m = new Map<K, T[]>()
  for (const x of xs) {
    const k = key(x)
    const arr = m.get(k)
    if (arr) arr.push(x)
    else m.set(k, [x])
  }
  return m
}

/**
 * 第一步:重算标脏的那几天的摘要(memory_dirty,触发器标的;迁移 0051),一次最多 MEMORY_SUM_PHOTOS 张。
 * 全库的主题相似度分布 = 各天之和:减去这几天旧的贡献、加上新的。主题换了(theme_keys 变了)全部天重算
 */
async function refreshMemoryDays(db: D1Database): Promise<{ days: number; left: number }> {
  const keys = (await readState<string[]>(db, 'theme_keys')) ?? []
  let totals = await readState<ThemeTotals>(db, 'memory_themes')
  if (!totals || JSON.stringify(totals.keys) !== JSON.stringify(keys)) {
    totals = { keys, n: 0, h: {} }
    await db.batch([
      db.prepare('DELETE FROM memory_days'),
      db.prepare('INSERT INTO memory_dirty (day, marked_at) SELECT day, 0 FROM asset_derived UNION SELECT day, 0 FROM moments WHERE true ON CONFLICT(day) DO NOTHING'),
      writeState(db, 'memory_themes', totals),
    ])
  }
  const dirty = (
    await db.prepare('SELECT m.day, m.marked_at, (SELECT count(*) FROM asset_derived d WHERE d.day = m.day) AS n FROM memory_dirty m ORDER BY m.day LIMIT 2000').all<{ day: number; marked_at: number; n: number }>()
  ).results
  if (!dirty.length) return { days: 0, left: 0 }
  const batch: typeof dirty = []
  let n = 0
  for (const r of dirty) {
    if (batch.length && n + r.n > MEMORY_SUM_PHOTOS) break
    batch.push(r)
    n += r.n
  }
  const dj = JSON.stringify(batch.map((r) => r.day))
  const [photos, momentRows, oldRows] = await Promise.all([
    loadMemoryPhotos(db, BY_DAYS, dj, keys.length),
    db
      .prepare('SELECT id, day, start_at, end_at, group_count, score, place, novelty FROM moments WHERE day IN (SELECT value FROM json_each(?1))')
      .bind(dj)
      .all<{ id: string; day: number; start_at: number; end_at: number; group_count: number; score: number; place: string | null; novelty: number | null }>(),
    db.prepare('SELECT hist FROM memory_days WHERE day IN (SELECT value FROM json_each(?1))').bind(dj).all<{ hist: string }>(),
  ])
  for (const o of oldRows.results) addHist(totals, JSON.parse(o.hist) as DayHist, -1)
  const byDay = groupBy(photos, (p) => p.day)
  const momentsByDay = groupBy(
    momentRows.results.map((m): MMoment => ({ id: m.id, day: m.day, start: m.start_at, end: m.end_at, groups: m.group_count, score: m.score, city: memoryCity(m.place), novelty: m.novelty })),
    (m) => m.day,
  )
  const rows: [number, string, string, string][] = []
  const gone: number[] = []
  for (const { day } of batch) {
    const ps = byDay.get(day) ?? []
    const ms = momentsByDay.get(day) ?? []
    if (!ps.length && !ms.length) {
      gone.push(day)
      continue
    }
    const r = summarizeDay(ps, ms, keys.length)
    addHist(totals, r.hist, 1)
    rows.push([day, r.fp, JSON.stringify(r.sum), JSON.stringify(r.hist)])
  }
  const stmts: D1PreparedStatement[] = []
  for (let i = 0; i < rows.length; i += 50)
    stmts.push(
      db
        .prepare(`INSERT INTO memory_days (day, fp, data, hist)
          SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?1) WHERE true
          ON CONFLICT(day) DO UPDATE SET fp = excluded.fp, data = excluded.data, hist = excluded.hist
          WHERE memory_days.fp IS NOT excluded.fp OR memory_days.data IS NOT excluded.data OR memory_days.hist IS NOT excluded.hist`)
        .bind(JSON.stringify(rows.slice(i, i + 50))),
    )
  stmts.push(
    db.prepare('DELETE FROM memory_days WHERE day IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(gone)),
    // 读完之后又被标脏的(marked_at 变了)留着,下次再算。按主键逐个找(读量 = 这一批的天数);
    // 不要写成 WHERE EXISTS (… json_each …):那样是整张表逐行对比,读量 = 待办天数 × 批大小,整库重算时随天数平方涨
    db
      .prepare(`DELETE FROM memory_dirty WHERE (day, marked_at) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1))`)
      .bind(JSON.stringify(batch.map((r) => [r.day, r.marked_at]))),
    writeState(db, 'memory_themes', totals),
  )
  await db.batch(stmts)
  return { days: batch.length, left: dirty.length - batch.length }
}

type MemoryRow = {
  id: string; type: string; ref: string | null; subtitle: string | null; status: string; shown_at: number | null; start_day: number; end_day: number; score: number
  cover_id: string | null; asset_ids: string; excluded: string; favorite: number; pool_sig: string | null; stats: string | null; unpinned_at: number | null; pinned: number
}
const MEMORY_ROWS_SQL = `SELECT id, type, ref, subtitle, status, shown_at, start_day, end_day, score, cover_id, asset_ids, excluded, favorite, pool_sig, stats, unpinned_at,
  EXISTS (SELECT 1 FROM pins WHERE pins.id = 'memory:' || memories.id) AS pinned FROM memories`

/** 写候选:在架的(上架不满 30 天)、收藏的、固定在 Pinned 里的、隐藏的、刚取消固定的不改;内容没变的不写 */
const upsertMemories = (db: D1Database, rows: unknown[][], now: number, frozenAt: number) =>
  db
    .prepare(`INSERT INTO memories (id, type, ref, title, subtitle, start_day, end_day, score, cover_id, asset_ids, pool_sig, stats, updated_at)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'),
        json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), json_extract(value, '$[9]'),
        json_extract(value, '$[10]'), json_extract(value, '$[11]'), ?2
      FROM json_each(?1) WHERE true
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, subtitle = excluded.subtitle, start_day = excluded.start_day, end_day = excluded.end_day,
        score = excluded.score, cover_id = ${MEMORY_COVER}, cover_user = ${MEMORY_COVER} IS NOT excluded.cover_id, asset_ids = excluded.asset_ids,
        pool_sig = excluded.pool_sig, stats = excluded.stats, updated_at = excluded.updated_at
      WHERE memories.status != 'hidden' AND memories.favorite = 0 AND NOT (memories.status = 'shown' AND memories.shown_at > ?3)
        AND NOT EXISTS (SELECT 1 FROM pins WHERE pins.id = 'memory:' || memories.id) AND COALESCE(memories.unpinned_at, 0) <= ?3
        AND (memories.asset_ids != excluded.asset_ids OR memories.title IS NOT excluded.title OR memories.subtitle IS NOT excluded.subtitle
          OR memories.cover_id IS NOT ${MEMORY_COVER} OR abs(memories.score - excluded.score) >= 0.01 OR memories.pool_sig IS NOT excluded.pool_sig
          OR memories.stats IS NOT excluded.stats)`)
    .bind(JSON.stringify(rows), now, frozenAt)

/**
 * 每天派生计算、人物、旅行做完后跑(可能分几次调用,每次隔 20 秒):
 * 1. 重算变了的那几天的摘要;2. 从摘要列出候选,用到的日子指纹变了的才读照片重新选片(一次最多 MEMORY_PICK_PHOTOS 张);
 * 3. 全部候选按存好的打分材料重新打分,没再生成的候选删掉(上过架的留着,冷却和 180 天后再出要用),按节奏上架。
 * 在架的(上架不满 30 天)、收藏的、固定的、你隐藏的不改;你换的封面只要还在回忆里就保留。force = 今天跑过也再跑;dry = 只看候选和要重新选片的,不写
 */
async function runMemories(env: Bindings, force = false, dry = false): Promise<Record<string, unknown> & { again?: true }> {
  const db = env.photogallery_d1
  const now = Date.now()
  const today = todayDay()
  if (!force && !dry && (await readState<number>(db, 'memories_day')) === today) return { skipped: true }
  let summarized = 0
  if (!dry) {
    const r = await refreshMemoryDays(db)
    if (r.left > 0) return { summarized: r.days, left: r.left, again: true }
    summarized = r.days
  }
  const [dayRows, peopleRows, tripRows, existingRows, weights, totals, savedRejects] = await Promise.all([
    db.prepare('SELECT day, fp, data FROM memory_days').all<{ day: number; fp: string; data: string }>(),
    db.prepare(`SELECT id, kind, name, is_me FROM people WHERE kind = 'person' AND visibility != 'hidden' AND (name IS NOT NULL OR visibility = 'favorite' OR is_me = 1)`).all<{ id: number; kind: string; name: string | null; is_me: number }>(),
    db.prepare(`SELECT id, start_day, end_day, title, excluded, ongoing FROM trips WHERE status = 'trip' AND title IS NOT NULL`).all<{ id: string; start_day: number; end_day: number; title: string; excluded: string; ongoing: number }>(),
    db.prepare(MEMORY_ROWS_SQL).all<MemoryRow>(),
    readState<MemoryWeights>(db, 'memory_weights'),
    readState<ThemeTotals>(db, 'memory_themes'),
    readState<Record<string, string>>(db, 'memory_rejects'),
  ])
  if (!totals) return { notReady: true } // 摘要还没算过(dry 在第一次之前)
  const days = new Map(dayRows.results.map((r) => [r.day, JSON.parse(r.data) as DaySum]))
  const fps = new Map(dayRows.results.map((r) => [r.day, r.fp]))
  const prev = new Map(existingRows.results.map((r) => [r.id, r]))
  const excludedOf = (id: string) => {
    const e = prev.get(id)
    return e?.excluded && e.excluded !== '[]' ? new Set<string>(JSON.parse(e.excluded)) : undefined
  }
  const shownRecently = existingRows.results.filter((e) => e.status === 'shown' && e.shown_at != null && now - e.shown_at < M.OVERLAP_DAYS * DAY_MS)
  const specs = buildSpecs({
    today,
    days,
    people: peopleRows.results.map((p) => ({ id: p.id, kind: p.kind, name: p.name, isMe: !!p.is_me })),
    trips: tripRows.results.map((t) => ({ id: t.id, start: t.start_day, end: t.end_day, title: t.title, excluded: JSON.parse(t.excluded || '[]'), ongoing: !!t.ongoing })),
    themeKeys: totals.keys,
    cut90: themeCuts(totals, 0.9),
    cut97: themeCuts(totals, M.THEME_PCT),
    // 上过架(或被你删掉)的 Recent Highlights 里最晚的结束日:新的一条从它后面接着
    recentEnd: existingRows.results.filter((r) => r.type === 'recent' && r.status !== 'candidate').reduce<number | null>((x, r) => (x === null || r.end_day > x ? r.end_day : x), null),
    recentlyUsed: new Set(shownRecently.flatMap((e) => JSON.parse(e.asset_ids || '[]') as string[])),
  })
  const sigs = new Map(specs.map((s) => [s.id, specSig(s, fps, excludedOf(s.id))]))
  const rejects = savedRejects ?? {} // 读了照片才发现凑不够的:签名没变就不再读
  const frozenAt = now - M.SHELF_DAYS * DAY_MS
  const isFrozen = (e: MemoryRow) => e.status === 'hidden' || !!e.favorite || !!e.pinned || (e.unpinned_at ?? 0) > frozenAt || (e.status === 'shown' && (e.shown_at ?? 0) > frozenAt)
  // 要重新选片的:签名变了、新出的;不改的(在架、收藏……)只在还没有打分材料时补一下
  const todo = specs.filter((s) => {
    if (rejects[s.id] === sigs.get(s.id)) return false
    const e = prev.get(s.id)
    if (!e) return true
    return isFrozen(e) ? !e.stats : e.pool_sig !== sigs.get(s.id) || !e.stats
  })
  if (dry) return { days: days.size, specs: specs.length, todo: todo.map((s) => s.id) }

  let picked = 0
  if (todo.length) {
    const nThemes = totals.keys.length
    const nOf = (d: number) => days.get(d)?.n ?? 0
    const statsOnly = (s: Spec) => {
      const e = prev.get(s.id)
      return !!e && isFrozen(e)
    }
    // 分批:按日子读的算没读过的那几天的张数,按人读的算这个人的张数
    const loadDays = new Set<number>()
    const chosen: Spec[] = []
    let est = 0
    for (const s of todo) {
      const cost = statsOnly(s) ? (JSON.parse(prev.get(s.id)!.asset_ids || '[]') as string[]).length : s.person !== undefined ? s.est : s.days.reduce((x, d) => x + (loadDays.has(d) ? 0 : nOf(d)), 0)
      if (chosen.length && est + cost > MEMORY_PICK_PHOTOS) break
      chosen.push(s)
      est += cost
      if (!statsOnly(s) && s.person === undefined) for (const d of s.days) loadDays.add(d)
    }
    const persons = [...new Set(chosen.filter((s) => !statsOnly(s) && s.person !== undefined).map((s) => s.person!))]
    const keptIds = [...new Set(chosen.filter(statsOnly).flatMap((s) => JSON.parse(prev.get(s.id)!.asset_ids || '[]') as string[]))]
    const [dayPhotos, personPhotos, keptPhotos] = await Promise.all([
      loadDays.size ? loadMemoryPhotos(db, BY_DAYS, JSON.stringify([...loadDays]), nThemes) : Promise.resolve([]),
      Promise.all(persons.map((p) => loadMemoryPhotos(db, BY_PERSON, p, nThemes))),
      keptIds.length ? loadMemoryPhotos(db, BY_IDS, JSON.stringify(keptIds), nThemes) : Promise.resolve([]),
    ])
    const byDay = groupBy(dayPhotos, (p) => p.day)
    const byPerson = new Map(persons.map((p, i) => [p, personPhotos[i]]))
    const photoById = new Map([...dayPhotos, ...personPhotos.flat(), ...keptPhotos].map((p) => [p.id, p]))
    const momentScores = new Map<string, number>()
    for (const sm of days.values()) for (const m of sm.m) momentScores.set(m[0], m[3])
    const momentScore = (id: string) => momentScores.get(id) ?? 0
    const plans: { s: Spec; pl: Plan; ps: SPhoto[]; subtitle: string | null }[] = []
    const statsRows: [string, string][] = []
    for (const s of chosen) {
      const e = prev.get(s.id)
      if (e && isFrozen(e)) {
        const st = statsOf((JSON.parse(e.asset_ids || '[]') as string[]).flatMap((id) => photoById.get(id) ?? []), (p) => p.score, momentScore)
        statsRows.push([s.id, JSON.stringify(st ?? [0, 0, 0, e.cover_id ?? ''])])
        continue
      }
      const pool = poolFor(s, s.person !== undefined ? (byPerson.get(s.person) ?? []) : s.days.flatMap((d) => byDay.get(d) ?? []), excludedOf(s.id))
      const pl = pool && plan(pool.ps, s.max, s.bonus)
      if (!pool || !pl) rejects[s.id] = sigs.get(s.id)!
      else plans.push({ s, pl, ps: pool.ps, subtitle: pool.subtitle })
    }
    // 图片向量只读 MMR 会看的那些
    const need = [...new Set(plans.flatMap((x) => examined(x.pl).map((p) => p.id)))]
    const vecs = await loadVecs(db, need)
    const mu = need.length ? await libraryMean(db) : new Float32Array(512)
    const rows: unknown[][] = []
    for (const { s, pl, ps, subtitle } of plans) {
      const ids = mmrPick(pl, vecs, mu)
      const st = statsOf(ids.flatMap((id) => photoById.get(id) ?? []), (p) => pl.val.get(p.id) ?? p.score, momentScore)
      if (!st) {
        rejects[s.id] = sigs.get(s.id)!
        continue
      }
      delete rejects[s.id]
      let start = Infinity
      let end = -Infinity
      for (const p of ps) (start = Math.min(start, p.day)), (end = Math.max(end, p.day))
      rows.push([s.id, s.type, s.ref, s.title, subtitle, start, end, prev.get(s.id)?.score ?? 0, st[3], JSON.stringify(ids), sigs.get(s.id), JSON.stringify(st)])
    }
    await db.batch([
      upsertMemories(db, rows, now, frozenAt),
      db.prepare(`UPDATE memories SET stats = json_extract(j.value, '$[1]') FROM json_each(?1) j WHERE memories.id = json_extract(j.value, '$[0]')`).bind(JSON.stringify(statsRows)),
      writeState(db, 'memory_rejects', rejects),
    ])
    picked = chosen.length
    if (chosen.length < todo.length) return { summarized, picked, left: todo.length - chosen.length, photos: photoById.size, vectors: vecs.size, again: true }
  }

  // 打分、上架:全部候选用存好的打分材料(刚选完的要重新读一遍)
  const rowsNow = picked ? (await db.prepare(MEMORY_ROWS_SQL).all<MemoryRow>()).results : existingRows.results
  const cur = new Map(rowsNow.map((r) => [r.id, r]))
  const items = specs.flatMap((s) => {
    const e = cur.get(s.id)
    if (!e?.stats || rejects[s.id] === sigs.get(s.id) || (!isFrozen(e) && e.pool_sig !== sigs.get(s.id))) return []
    const assets = JSON.parse(e.asset_ids || '[]') as string[]
    if (!assets.length) return []
    return [{ s, e, assets, stats: JSON.parse(e.stats) as MemoryStats, time: s.time ?? timeliness(e.start_day, e.end_day, today) }]
  })
  const scores = scoreAll(items.map(({ s, stats, time }) => ({ id: s.id, type: s.type, ref: s.ref, time, stats })), weights ?? {})
  const cands: Candidate[] = items.map(({ s, e, assets, stats }) => ({ id: s.id, type: s.type, ref: s.ref, title: s.title, subtitle: s.subtitle ?? e.subtitle, start: e.start_day, end: e.end_day, score: scores.get(s.id)!, cover: stats[3], assets }))
  const existing: Existing[] = rowsNow.map((r) => ({ id: r.id, type: r.type, ref: r.ref, status: r.status, shownAt: r.shown_at, assets: JSON.parse(r.asset_ids || '[]') }))
  const shelved = shelve(cands, existing, now)
  const specIds = new Set(specs.map((s) => s.id))
  const res = await db.batch([
    upsertMemories(db, items.map(({ s, e }, i) => [s.id, s.type, s.ref, cands[i].title, cands[i].subtitle, e.start_day, e.end_day, cands[i].score, cands[i].cover, e.asset_ids, e.pool_sig, e.stats]), now, frozenAt),
    db.prepare(`DELETE FROM memories WHERE status = 'candidate' AND id NOT IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM pins WHERE pins.id = 'memory:' || memories.id)`).bind(JSON.stringify(cands.map((c) => c.id))),
    // 第一次一次上几条:上架时间往前错开一天,最新的在最前
    ...shelved.map((id, i) => db.prepare(`UPDATE memories SET status = 'shown', shown_at = ?2 WHERE id = ?1`).bind(id, now - i * DAY_MS)),
    writeState(db, 'memories_day', today),
    writeState(db, 'memory_rejects', Object.fromEntries(Object.entries(rejects).filter(([id]) => specIds.has(id)))),
  ])
  const result = { summarized, days: days.size, specs: specs.length, picked, candidates: cands.length, written: res[0].meta.changes ?? 0, deleted: res[1].meta.changes ?? 0, shelved }
  console.log('[回忆]', result)
  return result
}

// 手动跑一次(今天跑过也跑;没做完的照常接着投队列);?dry=1 只看候选和要重新选片的,不写;?rebuild=1 每天的摘要全部重算
app.post('/api/admin/memories', async (c) => {
  try {
    const db = c.env.photogallery_d1
    if (c.req.query('dry') === '1') return c.json({ success: true, ...(await runMemories(c.env, true, true)) })
    if (c.req.query('rebuild') === '1') await db.prepare("DELETE FROM app_state WHERE key = 'memory_themes'").run()
    await runDailyStep(c.env, { type: 'daily', step: 'memories', force: true })
    return c.json({ success: true, ...(await readState<object>(db, 'daily_memories')) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/** 回忆的操作。body: { id, hide?: true(删除这条回忆,同一个人 / 主题 / 类型以后的回忆分 ×0.7)| fewer?: true(少显示这样的:这条留着,以后的回忆分 ×0.5)| exclude?: 照片 id[](从回忆里移出)
 *  | favorite?: boolean(收藏的一直留着)| cover?: 照片 id(换封面,要是这条回忆里的照片) } */
app.post('/api/memories/update', async (c) => {
  const body = await readJson(c)
  const id = typeof body?.id === 'string' ? body.id : ''
  const hide = body?.hide === true
  const fewer = body?.fewer === true
  const exclude = Array.isArray(body?.exclude) && body.exclude.length <= 5000 && body.exclude.every((x: unknown) => typeof x === 'string' && x) ? (body.exclude as string[]) : null
  const favorite = typeof body?.favorite === 'boolean' ? body.favorite : null
  const newCover = typeof body?.cover === 'string' && body.cover ? body.cover : null
  if (!id || (!hide && !fewer && !exclude?.length && favorite === null && !newCover)) return c.json({ success: false, error: '参数不合法' }, 400)
  try {
    const db = c.env.photogallery_d1
    const m = await db.prepare('SELECT type, ref, asset_ids, excluded, cover_id FROM memories WHERE id = ?1').bind(id).first<{ type: string; ref: string | null; asset_ids: string; excluded: string; cover_id: string | null }>()
    if (!m) return c.json({ success: false, error: '没有这条回忆' }, 404)
    const stmts: D1PreparedStatement[] = []
    if (hide) stmts.push(db.prepare(`UPDATE memories SET status = 'hidden', updated_at = ?2 WHERE id = ?1`).bind(id, Date.now()))
    if (fewer || hide) {
      const w = (await readState<MemoryWeights>(db, 'memory_weights')) ?? {}
      const key = feedbackKey(m.type, m.ref) // 这个人 / 这个主题;没有更细分法的记在整个类型上
      w[key] = Math.max(0.1, (w[key] ?? 1) * (fewer ? 0.5 : 1) * (hide ? M.HIDE_WEIGHT : 1))
      stmts.push(writeState(db, 'memory_weights', w))
    }
    if (exclude?.length) {
      const out = new Set<string>([...JSON.parse(m.excluded || '[]'), ...exclude])
      const left = (JSON.parse(m.asset_ids || '[]') as string[]).filter((x) => !out.has(x))
      // 封面被移出了:换成剩下的第一张
      const cover = m.cover_id && !out.has(m.cover_id) ? m.cover_id : (left[0] ?? null)
      stmts.push(
        db.prepare('UPDATE memories SET excluded = ?2, cover_id = ?3, cover_user = cover_user AND cover_id IS ?3, updated_at = ?4 WHERE id = ?1').bind(id, JSON.stringify([...out]), cover, Date.now()),
      )
    }
    if (favorite !== null) stmts.push(db.prepare('UPDATE memories SET favorite = ?2, updated_at = ?3 WHERE id = ?1').bind(id, favorite ? 1 : 0, Date.now()))
    if (newCover) {
      if (!(JSON.parse(m.asset_ids || '[]') as string[]).includes(newCover) || (JSON.parse(m.excluded || '[]') as string[]).includes(newCover)) return c.json({ success: false, error: '这张照片不在这条回忆里' }, 400)
      stmts.push(db.prepare('UPDATE memories SET cover_id = ?2, cover_user = 1, updated_at = ?3 WHERE id = ?1').bind(id, newCover, Date.now()))
    }
    await db.batch(stmts)
    return c.json({ success: true })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

app.post('/api/admin/derive', async (c) => {
  try {
    await runDailyStep(c.env, { type: 'daily', step: 'derive' }) // 跑一批,后面的步骤照常投队列
    return c.json({ success: true, ...(await readState<object>(c.env.photogallery_d1, 'daily_derive')) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 从精选里移除:以后不再抽到;照片分的隐式偏好记 0、所在瞬间的显著性 ×0.7(5.7),所以把这些照片所在的逻辑日标记重算。body: { ids }
app.post('/api/featured/remove', async (c) => {
  const ids = readIds(await c.req.json().catch(() => null))
  if (!ids) return c.json({ success: false, error: 'ids 不合法' }, 400)
  try {
    const db = c.env.photogallery_d1
    const j = JSON.stringify(ids)
    const [res] = await db.batch([
      db.prepare('UPDATE featured SET removed = 1 WHERE removed = 0 AND asset_id IN (SELECT value FROM json_each(?1))').bind(j),
      db.prepare(`INSERT INTO derive_dirty (day, marked_at) SELECT DISTINCT (taken_at - 14400000) / 86400000, ?2 FROM assets WHERE id IN (SELECT value FROM json_each(?1))
        ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at`).bind(j, Date.now()),
    ])
    // 照片分、显著性的扣分等早上那批一起算(12.2)
    return c.json({ success: true, removed: res.meta.changes ?? 0 })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/** Trips(第 9 节,算法见 trips.ts):用全库(没归档的)照片重算一遍。自动检出的整批替换;你确认、改名或否掉过的(src = user)不动,
 *  和它们日期重叠的自动结果丢掉。读一遍全库的日期、坐标、大类、时区、票据标签,写几十行 */
type UserTrip = { id: string; start_day: number; end_day: number; title: string | null; named: number; excluded: string }
type TripDayRow = { day: number; photos: number; shots: number; scenery: number; abroad: number; ticket: number; last_city: string | null; cover_id: string | null; cover_score: number | null; places: string }

const TRIP_PHOTO_SQL = `SELECT a.id, a.taken_at AS t, a.time_src AS ts, a.tz_min AS tz, a.category AS cat, a.location AS loc, a.geo_lat AS lat, a.geo_lon AS lon,
    CASE WHEN d.eligible = 1 AND d.is_rep = 1 THEN d.photo_score END AS score,
    (SELECT group_concat(kind, '|') FROM asset_doc_kinds k WHERE k.asset_id = a.id) AS dk,
    CASE WHEN EXISTS (SELECT 1 FROM asset_doc_kinds k WHERE k.asset_id = a.id AND k.kind = 'receipt') THEN (SELECT group_concat(tag, '|') FROM asset_tags g WHERE g.asset_id = a.id) END AS tags`
type TripPhotoRow = { id: string; t: number; ts: string | null; tz: number | null; cat: string | null; loc: string | null; lat: number | null; lon: number | null; score: number | null; dk: string | null; tags: string | null }

/** 刷新这些逻辑日的日摘要(9.1);days = null 时整库重建(第一次填表、手动全量重算)。照片全没了的天也留一行(photos = 0) */
async function refreshTripDays(db: D1Database, days: number[] | null) {
  const rows = days
    ? await db
        .prepare(`${TRIP_PHOTO_SQL} FROM json_each(?1) j CROSS JOIN assets a ON a.archived = 0 AND a.taken_at >= j.value * ${DAY_MS} + ${DAY_START_MS} AND a.taken_at < (j.value + 1) * ${DAY_MS} + ${DAY_START_MS}
          LEFT JOIN asset_derived d ON d.asset_id = a.id`)
        .bind(JSON.stringify(days))
        .all<TripPhotoRow>()
    : await db.prepare(`${TRIP_PHOTO_SQL} FROM assets a LEFT JOIN asset_derived d ON d.asset_id = a.id WHERE a.archived = 0`).all<TripPhotoRow>()
  const photos: TripPhoto[] = rows.results.map((r) => {
    const l = parseLocation(r.loc)
    return {
      id: r.id,
      day: logicalDay(r.t),
      t: r.t,
      lat: r.lat,
      lon: r.lon,
      country: l?.country ?? null,
      province: l?.province ?? null,
      city: l?.place || l?.province || null,
      tz: r.ts === 'exif' ? r.tz : null,
      cat: r.cat,
      ticket: isTicket(r.dk, r.tags),
      score: r.score,
    }
  })
  const sums = new Map(summarizeDays(photos).map((x) => [x.day, x]))
  for (const d of days ?? []) if (!sums.has(d)) sums.set(d, { day: d, photos: 0, shots: 0, scenery: 0, abroad: false, ticket: false, last: null, cover: null, coverScore: null, places: [] })
  const now = Date.now()
  const r3 = (x: number) => Math.round(x * 1000) / 1000
  const items = [...sums.values()].map((x) => [x.day, x.photos, x.shots, x.scenery, x.abroad ? 1 : 0, x.ticket ? 1 : 0, x.last, x.cover, x.coverScore, JSON.stringify(x.places.map((p) => [p[0], p[1], p[2], p[3], r3(p[4]), r3(p[5])]))])
  const col = (i: number) => `json_extract(value, '$[${i}]')`
  const stmts: D1PreparedStatement[] = days ? [] : [db.prepare('DELETE FROM trip_days')]
  for (let i = 0; i < items.length; i += 200)
    stmts.push(
      db
        .prepare(`INSERT INTO trip_days (day, photos, shots, scenery, abroad, ticket, last_city, cover_id, cover_score, places, updated_at)
          SELECT ${col(0)}, ${col(1)}, ${col(2)}, ${col(3)}, ${col(4)}, ${col(5)}, ${col(6)}, ${col(7)}, ${col(8)}, ${col(9)}, ?2 FROM json_each(?1) WHERE true
          ON CONFLICT(day) DO UPDATE SET photos = excluded.photos, shots = excluded.shots, scenery = excluded.scenery, abroad = excluded.abroad, ticket = excluded.ticket,
            last_city = excluded.last_city, cover_id = excluded.cover_id, cover_score = excluded.cover_score, places = excluded.places, updated_at = excluded.updated_at`)
        .bind(JSON.stringify(items.slice(i, i + 200)), now),
    )
  if (stmts.length) await db.batch(stmts)
  return sums.size
}

/** 一次旅行去掉移出的照片后:摄影类张数、照片分最高的当封面(只在有移出的照片时用,读那几天的照片) */
async function tripStats(db: D1Database, start: number, end: number, excluded: Set<string>) {
  const rows = await db
    .prepare(`SELECT a.id, CASE WHEN d.eligible = 1 AND d.is_rep = 1 THEN d.photo_score END AS score FROM assets a LEFT JOIN asset_derived d ON d.asset_id = a.id
      WHERE a.archived = 0 AND a.taken_at >= ?1 AND a.taken_at < ?2 AND a.category IS NOT NULL AND a.category NOT IN (SELECT value FROM json_each(?3))`)
    .bind(start * DAY_MS + DAY_START_MS, (end + 1) * DAY_MS + DAY_START_MS, JSON.stringify(EXCLUDED))
    .all<{ id: string; score: number | null }>()
  const kept = rows.results.filter((r) => !excluded.has(r.id)).sort((x, y) => (y.score ?? -1) - (x.score ?? -1))
  return { count: kept.length, cover: kept[0]?.id ?? null }
}

/** 旅行(第 9 节)增量重算:只看上次之后日摘要变了的天(trip_days.updated_at),读它们前后 400 天的日摘要(常驻地 ±90、常去的地方 ±91 都够),
 *  只替换碰到这些天(前后 6 天内)的旅行。full = true 先整库重建日摘要。
 *  你改过的旅行(src = user)按日期重叠认回原来那条,只更新日期、地点、数量、封面;状态、移出的照片、你起的名字保留 */
async function runTrips(env: Bindings, full = false) {
  const db = env.photogallery_d1
  const started = Date.now()
  if (full) await refreshTripDays(db, null)
  const since = (await db.prepare("SELECT value FROM app_state WHERE key = 'trips_at'").first<{ value: string }>())?.value
  // 还没整库建过日摘要(?full=1)时不算:只有一部分天的摘要会让常驻地算错
  if (since === undefined && !full) return { changed: 0 }
  const changed = (await db.prepare('SELECT day FROM trip_days WHERE updated_at > ?1 ORDER BY day').bind(Number(since ?? 0)).all<{ day: number }>()).results.map((r) => r.day)
  const markDone = db.prepare("INSERT INTO app_state (key, value) VALUES ('trips_at', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(started - 1))
  if (!changed.length) return { changed: 0 }
  const lo = changed[0] - 400
  const hi = changed[changed.length - 1] + 400
  const [dayRows, user, autos] = await Promise.all([
    db.prepare('SELECT day, photos, shots, scenery, abroad, ticket, last_city, cover_id, cover_score, places FROM trip_days WHERE day BETWEEN ?1 AND ?2 AND photos > 0').bind(lo, hi).all<TripDayRow>(),
    db.prepare(`SELECT id, start_day, end_day, title, named, excluded FROM trips WHERE src = 'user'`).all<UserTrip>(),
    db.prepare(`SELECT id, start_day, end_day FROM trips WHERE src = 'auto' AND end_day >= ?1 AND start_day <= ?2`).bind(lo, hi).all<{ id: string; start_day: number; end_day: number }>(),
  ])
  const days: DaySummary[] = dayRows.results.map((r) => ({
    day: r.day,
    photos: r.photos,
    shots: r.shots,
    scenery: r.scenery,
    abroad: r.abroad === 1,
    ticket: r.ticket === 1,
    last: r.last_city,
    cover: r.cover_id,
    coverScore: r.cover_score,
    places: JSON.parse(r.places || '[]') as DayPlace[],
  }))
  // 碰到变了的天(前后 6 天内:可能连上或断开)
  const touched = (s: number, e: number) => {
    let a = 0
    let b = changed.length - 1
    while (a < b) {
      const m = (a + b) >> 1
      if (changed[m] < s - 6) a = m + 1
      else b = m
    }
    return changed[a] >= s - 6 && changed[a] <= e + 6
  }
  const fresh = detectTrips(days, todayDay()).filter((t) => touched(t.start, t.end))
  const users = user.results.map((u) => ({ ...u, used: false }))
  const inserts: DetectedTrip[] = []
  const updates: D1PreparedStatement[] = []
  const now = Date.now()
  for (const t of fresh) {
    const u = users.find((x) => !x.used && t.start <= x.end_day && t.end >= x.start_day)
    if (!u) {
      inserts.push(t)
      continue
    }
    u.used = true
    const out = new Set<string>(JSON.parse(u.excluded || '[]'))
    const st = out.size ? await tripStats(db, t.start, t.end, out) : { count: t.count, cover: t.cover }
    updates.push(
      db
        .prepare(`UPDATE trips SET start_day = ?2, end_day = ?3, title = ?4, places = ?5, photo_count = ?6, cover_id = ?7, ongoing = ?8, updated_at = ?9 WHERE id = ?1`)
        .bind(u.id, t.start, t.end, u.named ? u.title : (t.title ?? u.title), JSON.stringify(t.places), st.count, st.cover, t.ongoing ? 1 : 0, now),
    )
  }
  const gone = autos.results.filter((a) => touched(a.start_day, a.end_day) || fresh.some((t) => t.start <= a.end_day && t.end >= a.start_day)).map((a) => a.id)
  const j = JSON.stringify(inserts.map((t) => [`t-${t.start}`, t.start, t.end, t.status, t.title, JSON.stringify(t.places), t.count, t.cover, t.ongoing ? 1 : 0]))
  await db.batch([
    ...updates,
    db.prepare(`DELETE FROM trips WHERE src = 'auto' AND id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(gone)),
    db
      .prepare(`INSERT INTO trips (id, start_day, end_day, status, src, title, places, photo_count, cover_id, ongoing, updated_at)
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), 'auto', json_extract(value, '$[4]'),
          json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), ?2
        FROM json_each(?1) WHERE true ON CONFLICT(id) DO NOTHING`)
      .bind(j, now),
    markDone,
  ])
  const result = { changed: changed.length, inserted: inserts.length, updated: updates.length, removed: gone.length }
  console.log('[旅行]', result)
  return result
}

// 手动重算旅行:默认只算日摘要变了的天;?full=1 先整库重建日摘要(第一次填表)
// ================================ People(第 6 节,6.9)================================

/** People 只用这些照片里的脸:截图、文档、录屏里的(聊天头像、画像、证件)不算(6.1) */
const PEOPLE_PHOTO = `(a.category IS NULL OR a.category NOT IN (${EXCLUDED.map((x) => `'${x}'`).join(', ')}))`
const FACE_DAY = `COALESCE(d.day, (a.taken_at - ${DAY_START_MS}) / ${DAY_MS})`
const FACE_OWN = `json_extract(a.meta, '$.make') IS NOT NULL`
const FACE_COLS = `f.id, f.asset_id AS asset, hex(f.emb) AS emb, f.person_id AS person, f.src, f.det, f.px, f.yaw, f.sharp, f.suggest_id AS suggest,
    ${FACE_DAY} AS day, COALESCE(d.group_id, a.id) AS grp, a.selfie, ${FACE_OWN} AS own`
/** 还没分配过的新脸(归档、非 People 照片里的也读出来,只标 seen);?1 = 一次最多几张 */
const NEW_FACES_SQL = `SELECT ${FACE_COLS}, (a.archived = 0 AND ${PEOPLE_PHOTO}) AS ok
  FROM faces f INDEXED BY idx_faces_unseen CROSS JOIN assets a ON a.id = f.asset_id LEFT JOIN asset_derived d ON d.asset_id = a.id WHERE f.seen = 0 LIMIT ?1`
/** 聚类池:(?2, ?3) = (拍摄时间, 照片 id) 这张之后(更早)的 ?1 张没归属的脸,不给就从最新的开始。沿拍摄时间索引从新往旧走,
 *  只读到够数为止;最多往回走到最新照片之前两年 */
const POOL_SQL = `SELECT ${FACE_COLS}, 1 AS ok, a.taken_at AS t
  FROM assets a CROSS JOIN faces f ON f.asset_id = a.id LEFT JOIN asset_derived d ON d.asset_id = a.id
  WHERE a.archived = 0 AND a.taken_at >= (SELECT MAX(taken_at) FROM assets WHERE archived = 0) - ${2 * 365} * ${DAY_MS} AND ${PEOPLE_PHOTO} AND f.person_id IS NULL
    AND (?2 IS NULL OR a.taken_at < ?2 OR (a.taken_at = ?2 AND a.id > ?3))
  ORDER BY a.taken_at DESC, a.id LIMIT ?1`
type PoolCursor = { t: number; id: string }
/** 这些人的脸(?1 = 人的 id 列表;向量完好的、没归档的 People 照片里的):统计在 SQL 里数,挑范例只读轻量列,挑中的再读向量。
 *  一个人有几万张脸也不用把向量全读进 Worker */
const PERSON_FACES_FROM = `FROM faces f CROSS JOIN assets a ON a.id = f.asset_id LEFT JOIN asset_derived d ON d.asset_id = a.id
  WHERE f.person_id IN (SELECT value FROM json_each(?1)) AND length(f.emb) = 516 AND a.archived = 0 AND ${PEOPLE_PHOTO}`
/** ?2 = 从哪天起算"最近" */
const PERSON_STATS_SQL = `SELECT f.person_id AS person, COUNT(DISTINCT COALESCE(d.group_id, a.id)) AS groups, COUNT(DISTINCT ${FACE_DAY}) AS days,
    COUNT(DISTINCT CASE WHEN ${FACE_OWN} THEN ${FACE_DAY} END) AS own_days, MAX(${FACE_DAY}) AS last_day,
    COUNT(DISTINCT CASE WHEN ${FACE_DAY} > ?2 THEN ${FACE_DAY} END) AS recent_days, COUNT(DISTINCT f.asset_id) AS photos
  ${PERSON_FACES_FROM} GROUP BY f.person_id`
const PERSON_LIGHT_SQL = `SELECT f.id, f.person_id AS person, f.src, f.det, f.px, f.sharp, ${FACE_DAY} AS day ${PERSON_FACES_FROM}`
const NEW_FACES_PER_RUN = 600
/** 一次人物任务分配脸最多算这么多次点积(脸数 × assignCost(人数)):人多了就少读几张新脸、聚类池也小一点,多跑几次 */
const PEOPLE_DOT_BUDGET = 100_000
type FaceRow = { id: number; asset: string; emb: string; person: number | null; src: string; det: number; px: number; yaw: number | null; sharp: number | null; suggest: number | null; day: number; grp: string; selfie: number; own: number; ok: number }
const toPFace = (r: FaceRow): PFace | null => {
  const vec = decodeVec(hexToBytes(r.emb))
  return vec ? { id: r.id, asset: r.asset, vec, person: r.person, src: r.src, det: r.det, px: r.px, yaw: r.yaw, sharp: r.sharp, suggest: r.suggest, day: r.day, group: r.grp, selfie: !!r.selfie, own: !!r.own } : null
}

/** 人脸清晰度分布(回填时存的 app_state('face_sharp'));还没有时用手上这批脸现算 */
async function faceSharpOf(db: D1Database, fallback: PFace[] = []): Promise<FaceSharp> {
  const fs = await readState<FaceSharpDist>(db, 'face_sharp')
  if (fs?.edges?.length) {
    const d = new Dist(fs.edges, fs)
    return { pct: (x) => d.pct(x), min: d.quantile(PEOPLE.NEW_SHARP_PCT) }
  }
  const vs = fallback.map((f) => f.sharp ?? NaN)
  return { pct: percentiler(vs), min: quantile(vs, PEOPLE.NEW_SHARP_PCT) }
}

/** 范例脸拼成一个 BLOB(每个 516 字节,同 clip 列的格式) */
const packVecs = (vs: Float32Array[]) => {
  const out = new Uint8Array(vs.length * (4 + 512))
  vs.forEach((v, i) => out.set(encodeVec(v), i * (4 + 512)))
  return out
}
const unpackVecs = (b: ArrayBuffer | number[] | null): Float32Array[] => {
  if (!b) return []
  const u = b instanceof ArrayBuffer ? new Uint8Array(b) : Uint8Array.from(b)
  const out: Float32Array[] = []
  for (let i = 0; i + 516 <= u.length; i += 516) {
    const v = decodeVec(u.subarray(i, i + 516))
    if (v) out.push(v)
  }
  return out
}

/** 合并两个人的语句:from 的脸、建议都归 into,from 删掉("我"、收藏这些跟着 into;into 没名字时用 from 的) */
const mergeStmts = (db: D1Database, from: number, into: number) => [
  db.prepare('UPDATE faces SET person_id = ?2 WHERE person_id = ?1').bind(from, into),
  db.prepare('UPDATE faces SET suggest_id = ?2 WHERE suggest_id = ?1').bind(from, into),
  db.prepare('UPDATE people SET name = COALESCE(name, (SELECT name FROM people WHERE id = ?1)), is_me = MAX(is_me, (SELECT is_me FROM people WHERE id = ?1)), dirty = 1, updated_at = ?3 WHERE id = ?2').bind(from, into, Date.now()),
  // 固定了 from 的话改成固定 into(into 已经固定了就把 from 这一项拿掉)
  db.prepare(`UPDATE OR IGNORE pins SET id = 'person:' || ?2 WHERE id = 'person:' || ?1`).bind(from, into),
  db.prepare(`DELETE FROM pins WHERE id = 'person:' || ?1`).bind(from),
  db.prepare('DELETE FROM people WHERE id = ?1').bind(from),
]

/**
 * 重算这些人(默认:标脏的,和统计超过 7 天、近 90 天出现过的)的范例、封面、重复组数、天数、照片数(12.1 第 5 条):
 * 只读他们自己的脸。没有脸、也没命名的删掉
 */
async function refreshPeople(db: D1Database, q: FaceSharp, today: number, only?: number[]) {
  const ids =
    only ??
    (
      await db
        .prepare("SELECT id FROM people WHERE kind = 'person' AND (dirty = 1 OR (stats_day <= ?1 AND last_day >= ?2))")
        .bind(today - PEOPLE.STATS_MAX_AGE, today - PEOPLE.RECENT_DAYS - PEOPLE.STATS_MAX_AGE)
        .all<{ id: number }>()
    ).results.map((r) => r.id)
  let refreshed = 0
  const removed: number[] = []
  for (let i = 0; i < ids.length; i += 20) {
    const chunk = JSON.stringify(ids.slice(i, i + 20))
    const [meta, statRows, lightRows] = await Promise.all([
      db.prepare('SELECT id, name, cover_face_id, cover_user FROM people WHERE id IN (SELECT value FROM json_each(?1))').bind(chunk).all<{ id: number; name: string | null; cover_face_id: number | null; cover_user: number }>(),
      db.prepare(PERSON_STATS_SQL).bind(chunk, today - PEOPLE.RECENT_DAYS).all<{ person: number; groups: number; days: number; own_days: number; last_day: number; recent_days: number; photos: number }>(),
      db.prepare(PERSON_LIGHT_SQL).bind(chunk).all<LightFace & { person: number }>(),
    ])
    const stats = new Map(statRows.results.map((r) => [r.person, r]))
    const byPerson = new Map<number, LightFace[]>()
    for (const f of lightRows.results) {
      const l = byPerson.get(f.person)
      if (l) l.push(f)
      else byPerson.set(f.person, [f])
    }
    const picks = new Map(meta.results.flatMap((m) => (byPerson.has(m.id) ? [[m.id, personPicks(byPerson.get(m.id)!, q, m.cover_face_id, !!m.cover_user)] as const] : [])))
    byPerson.clear()
    // 只读挑中的范例的向量
    const exIds = [...picks.values()].flatMap((p) => p.exemplars.map((f) => f.id))
    const vecs = new Map<number, Float32Array>()
    for (let j = 0; j < exIds.length; j += 200) {
      const rows = await db.prepare('SELECT id, hex(emb) AS emb FROM faces WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(exIds.slice(j, j + 200))).all<{ id: number; emb: string }>()
      for (const r of rows.results) {
        const v = decodeVec(hexToBytes(r.emb))
        if (v) vecs.set(r.id, v)
      }
    }
    const now = Date.now()
    const stmts: D1PreparedStatement[] = []
    for (const m of meta.results) {
      const st = stats.get(m.id)
      const pk = picks.get(m.id)
      if (!st || !pk) {
        if (!m.name) removed.push(m.id)
        stmts.push(
          db
            .prepare('UPDATE people SET group_count = 0, day_count = 0, own_days = 0, recent_days = 0, photo_count = 0, stats_day = ?2, dirty = 0, updated_at = ?3 WHERE id = ?1')
            .bind(m.id, today, now),
        )
        continue
      }
      const ex = pk.exemplars.flatMap((f) => vecs.get(f.id) ?? [])
      stmts.push(
        db
          .prepare(`UPDATE people SET exemplars = ?2, group_count = ?3, day_count = ?4, own_days = ?5, last_day = ?6, recent_days = ?7, photo_count = ?8, cover_face_id = ?9,
              stats_day = ?10, dirty = 0, updated_at = ?11 WHERE id = ?1`)
          .bind(m.id, packVecs(ex), st.groups, st.days, st.own_days, st.last_day, st.recent_days, st.photos, pk.cover, today, now),
      )
      refreshed++
    }
    if (removed.length) stmts.push(db.prepare("DELETE FROM people WHERE id IN (SELECT value FROM json_each(?1)) AND name IS NULL AND NOT EXISTS (SELECT 1 FROM faces WHERE person_id = people.id)").bind(JSON.stringify(removed)))
    if (stmts.length) await db.batch(stmts)
  }
  return { refreshed, removed: removed.length }
}

/** 只重数这几个人有几张照片(和 refreshPeople 的 photo_count 同一口径);人物操作后马上做,其余统计等早上(12.2) */
const recountPhotos = (db: D1Database, ids: number[]) =>
  db
    .prepare(`UPDATE people SET photo_count = (SELECT COUNT(DISTINCT f.asset_id) FROM faces f CROSS JOIN assets a ON a.id = f.asset_id WHERE f.person_id = people.id AND a.archived = 0 AND ${PEOPLE_PHOTO})
      WHERE id IN (SELECT value FROM json_each(?1))`)
    .bind(JSON.stringify(ids))
    .run()

/** 所有人的排名(6.7)、前 10 名关键人物;还没有"我"时,自拍里最大那张脸出现最多的人(6.6)。只读 people 表,只写变了的 */
async function rankAll(db: D1Database) {
  const rows = (
    await db
      .prepare(`SELECT p.id, p.name, p.is_me, p.visibility, p.day_count, p.recent_days, p.group_count, p.own_days, p.exemplars, p.rank, p.is_key, ${KEPT_SQL} AS kept FROM people p WHERE p.kind = 'person' AND p.day_count > 0`)
      .all<{ id: number; name: string | null; is_me: number; visibility: string; day_count: number; recent_days: number; group_count: number | null; own_days: number; exemplars: ArrayBuffer | number[] | null; rank: number | null; is_key: number; kept: number }>()
  ).results
  const stmts: D1PreparedStatement[] = []
  if (!rows.some((r) => r.is_me)) {
    const me = await db
      .prepare(`SELECT f.person_id AS p, COUNT(*) AS n FROM assets a INDEXED BY idx_assets_selfie CROSS JOIN faces f ON f.asset_id = a.id
        WHERE a.selfie = 1 AND a.archived = 0 AND f.person_id IS NOT NULL AND f.px = (SELECT MAX(g.px) FROM faces g WHERE g.asset_id = a.id AND g.person_id IS NOT NULL)
        GROUP BY f.person_id ORDER BY n DESC LIMIT 1`)
      .first<{ p: number; n: number }>()
    const r = me && me.n >= PEOPLE.ME_MIN_SELFIES ? rows.find((x) => x.id === me.p) : undefined
    if (r) {
      r.is_me = 1
      stmts.push(db.prepare('UPDATE people SET is_me = 1 WHERE id = ?1').bind(r.id))
    }
  }
  const ranks = rankPeople(
    rows.map((r) => ({ id: r.id, name: r.name, isMe: !!r.is_me, visibility: r.visibility, kept: !!r.kept, days: r.day_count, recentDays: r.recent_days, groups: r.group_count ?? 0, ownDays: r.own_days, exemplars: unpackVecs(r.exemplars) })),
  )
  const r3 = (x: number) => Math.round(x * 1000) / 1000
  const changed = rows.flatMap((r) => {
    const x = ranks.get(r.id)!
    return r3(x.rank) !== r.rank || Number(x.isKey) !== r.is_key ? [[r.id, r3(x.rank), x.isKey ? 1 : 0]] : []
  })
  if (changed.length)
    stmts.push(
      db
        .prepare(`UPDATE people SET rank = json_extract(j.value, '$[1]'), is_key = json_extract(j.value, '$[2]') FROM json_each(?1) AS j WHERE people.id = json_extract(j.value, '$[0]')`)
        .bind(JSON.stringify(changed)),
    )
  if (stmts.length) await db.batch(stmts)
  return changed.length
}

/**
 * People 任务(6.9、12.1 第 5 条),接在派生计算之后。增量:新脸每次都分配;每天第一次(或 force)再拿聚类池(最近 500 张没归属的 + 更早轮到的 500 张)重试、聚类。
 * 然后重算标脏的人、所有人的排名。脸的归属变了会由触发器把那几天记进 derive_dirty
 */
async function runPeople(env: Bindings, force = false) {
  const db = env.photogallery_d1
  const today = todayDay()
  const last = await readState<number>(db, 'people_day')
  const full = force || last !== today
  const peopleRows = await db.prepare("SELECT id, name, exemplars, dirty FROM people WHERE kind = 'person'").all<{ id: number; name: string | null; exemplars: ArrayBuffer | number[] | null; dirty: number }>()
  // 这次读几张脸:按人数估的计算量定(人少时就是 600 张新脸、聚类池 500 + 500)
  const faceBudget = Math.floor(PEOPLE_DOT_BUDGET / Math.max(1, assignCost(peopleRows.results.filter((p) => p.exemplars).length)))
  const newLimit = Math.max(50, Math.min(NEW_FACES_PER_RUN, faceBudget))
  const half = (n: number) => Math.max(100, Math.min(n, Math.floor(faceBudget / 2)))
  const poolRecent = half(PEOPLE.POOL_RECENT), poolSlice = half(PEOPLE.POOL_SLICE)
  // 聚类池:最近的 poolRecent 张 + 从上次停下的地方再往前 poolSlice 张(走到头了下次从"最近的"后面重新开始)
  const noPool = { results: [] as (FaceRow & { t: number })[] }
  const [recentRows, cursor] = full ? await Promise.all([db.prepare(POOL_SQL).bind(poolRecent, null, null).all<FaceRow & { t: number }>(), readState<PoolCursor>(db, 'people_pool')]) : [noPool, null]
  const tail = (rs: (FaceRow & { t: number })[]): PoolCursor | null => (rs.length ? { t: rs[rs.length - 1].t, id: rs[rs.length - 1].asset } : null)
  const edge = recentRows.results.length >= poolRecent ? tail(recentRows.results) : null
  const from = edge && cursor && (cursor.t < edge.t || (cursor.t === edge.t && cursor.id > edge.id)) ? cursor : edge
  const sliceRows = from ? await db.prepare(POOL_SQL).bind(poolSlice, from.t, from.id).all<FaceRow & { t: number }>() : noPool
  const nextCursor = sliceRows.results.length >= poolSlice ? tail(sliceRows.results) : null
  const poolRows = { results: [...recentRows.results, ...sliceRows.results], meta: { rows_read: ((recentRows as { meta?: { rows_read?: number } }).meta?.rows_read ?? 0) + ((sliceRows as { meta?: { rows_read?: number } }).meta?.rows_read ?? 0) } }
  const [newRows, pairRows] = await Promise.all([
    db.prepare(NEW_FACES_SQL).bind(newLimit).all<FaceRow>(),
    db.prepare('SELECT a, b FROM person_pairs WHERE answer IS NOT NULL').all<{ a: number; b: number }>(),
  ])
  const seen = newRows.results.map((r) => r.id)
  const byId = new Map<number, PFace>()
  for (const r of [...newRows.results.filter((x) => x.ok), ...poolRows.results]) {
    const f = toPFace(r)
    if (f) byId.set(f.id, f)
  }
  const faces = [...byId.values()]
  const touched = new Set(peopleRows.results.filter((p) => p.dirty).map((p) => p.id))
  const q = await faceSharpOf(db, faces)
  const now = Date.now()
  const stmts: D1PreparedStatement[] = []
  let r: AssignResult = { faces: [], created: [], merged: [] }
  if (faces.length || touched.size) {
    // 一张照片里一个人最多一张脸:这批照片里库里已经归属的脸;一起出现过的未命名的人(不自动合并)
    const [rejectRows, takenRows, togetherRows] = await Promise.all([
      faces.length
        ? db.prepare('SELECT face_id, person_id FROM face_rejects WHERE face_id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(faces.map((f) => f.id))).all<{ face_id: number; person_id: number }>()
        : Promise.resolve({ results: [] as { face_id: number; person_id: number }[] }),
      faces.length
        ? db.prepare('SELECT asset_id AS asset, person_id AS person FROM faces WHERE asset_id IN (SELECT value FROM json_each(?1)) AND person_id IS NOT NULL').bind(JSON.stringify([...new Set(faces.map((f) => f.asset))])).all<{ asset: string; person: number }>()
        : Promise.resolve({ results: [] as { asset: string; person: number }[] }),
      db.prepare(`WITH u AS (SELECT id FROM people WHERE kind = 'person' AND name IS NULL)
        SELECT DISTINCT a.person_id AS a, b.person_id AS b FROM faces a JOIN faces b ON b.asset_id = a.asset_id AND b.person_id > a.person_id
        WHERE a.person_id IN (SELECT id FROM u) AND b.person_id IN (SELECT id FROM u)`).all<{ a: number; b: number }>(),
    ])
    const rejects = rejectRows.results
    r = assignAndCluster(
      faces,
      peopleRows.results.map((p) => ({ id: p.id, name: p.name, exemplars: unpackVecs(p.exemplars) })),
      new Set(rejects.map((x) => `${x.face_id}:${x.person_id}`)),
      new Set(pairRows.results.map((x) => `${x.a}:${x.b}`)),
      q,
      full,
      touched,
      { taken: takenRows.results, together: new Set(togetherRows.results.map((x) => `${x.a}:${x.b}`)) },
    )
    for (const c of r.created) stmts.push(db.prepare("INSERT INTO people (id, kind, exemplars, dirty, updated_at) VALUES (?1, 'person', ?2, 1, ?3)").bind(c.id, packVecs(c.exemplars), now))
    for (let i = 0; i < r.faces.length; i += 500)
      stmts.push(
        db
          .prepare(`UPDATE faces SET person_id = json_extract(j.value, '$[1]'), suggest_id = json_extract(j.value, '$[2]') FROM json_each(?1) AS j WHERE faces.id = json_extract(j.value, '$[0]')`)
          .bind(JSON.stringify(r.faces.slice(i, i + 500).map((f) => [f.id, f.person, f.suggest]))),
      )
    for (const m of r.merged) stmts.push(...mergeStmts(db, m.from, m.into))
  }
  for (let i = 0; i < seen.length; i += 2000) stmts.push(db.prepare('UPDATE faces SET seen = 1 WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(seen.slice(i, i + 2000))))
  if (full) stmts.push(writeState(db, 'people_day', today), writeState(db, 'people_pool', nextCursor))
  if (stmts.length) await db.batch(stmts)
  const refreshed = await refreshPeople(db, q, today)
  const ranked = await rankAll(db)
  const before = new Map(faces.map((f) => [f.id, f.person]))
  const result = {
    full,
    pool: full ? { recent: recentRows.results.length, older: sliceRows.results.length, wrapped: !nextCursor } : undefined,
    read: [newRows, poolRows, peopleRows].reduce((x, y) => x + ((y as { meta?: { rows_read?: number } }).meta?.rows_read ?? 0), 0),
    faces: faces.length,
    changed: r.faces.filter((f) => before.get(f.id) !== f.person).length + r.merged.length + (newRows.results.length >= newLimit ? 1 : 0), // 新脸没读完:再来一轮
    created: r.created.length,
    merged: r.merged.length,
    suggest: r.faces.filter((f) => f.suggest != null).length,
    ...refreshed,
    ranked,
  }
  console.log('[人物]', result)
  return result
}

app.post('/api/admin/people', async (c) => {
  try {
    const r = await runPeople(c.env, true)
    if (r.changed) await sendDaily(c.env, 'derive') // 人物项变了:照片分重算
    return c.json({ success: true, ...r })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/** 人脸附近的一块(前端用预览图裁封面):预览图地址、人脸框(0~1)、照片宽高 */
type FaceCrop = { assetId: string; preview: string; thumb: string; box: [number, number, number, number]; width: number | null; height: number | null }
const FACE_CROP_COLS = 'f.asset_id, f.x, f.y, f.w, f.h, a.width, a.height'
/** People 页 + 里候选的脸:短边至少这么大(1600 预览图上),太小的脸认不清 */
const CANDIDATE_PX = 80
const faceCrop = (r: { asset_id: string; x: number; y: number; w: number; h: number; width: number | null; height: number | null }): FaceCrop => ({
  assetId: r.asset_id,
  preview: publicUrl(derivedKeys(r.asset_id).preview),
  thumb: publicUrl(derivedKeys(r.asset_id).thumb),
  box: [r.x, r.y, r.w, r.h],
  width: r.width,
  height: r.height,
})

/** People 页 / 栏:过显示门槛的人(6.4 第 4 步;"我"总显示),隐藏的不给。顺序:"我"、收藏的、按排名,少显示的最后 */
app.get('/api/people', async (c) => {
  const db = c.env.photogallery_d1
  const rows = (
    await db
      .prepare(
        `SELECT p.id, p.name, p.is_me, p.visibility, p.rank, p.group_count, p.own_days, p.exemplars, ${KEPT_SQL} AS kept, ${FACE_CROP_COLS}, p.photo_count AS count
        FROM people p LEFT JOIN faces f ON f.id = p.cover_face_id LEFT JOIN assets a ON a.id = f.asset_id
        WHERE p.kind = 'person' AND p.visibility != 'hidden' AND p.photo_count > 0 AND (p.is_me = 1 OR p.name IS NOT NULL OR p.visibility = 'favorite' OR p.cover_user = 1 OR EXISTS (SELECT 1 FROM faces k WHERE k.person_id = p.id AND k.src = 'user') OR (p.group_count >= ?1 AND p.own_days >= ?2))
        ORDER BY p.is_me DESC, p.visibility = 'favorite' DESC, p.rank DESC`,
      )
      .bind(PEOPLE.SHOW_GROUPS, PEOPLE.SHOW_OWN_DAYS)
      .all<{ id: number; name: string | null; is_me: number; visibility: string; rank: number; group_count: number | null; own_days: number; exemplars: ArrayBuffer | number[] | null; kept: number; asset_id: string | null; x: number; y: number; w: number; h: number; width: number | null; height: number | null; count: number }>()
  ).results
  // 6.4 第 5 步:没命名的人还要自己像自己(杂项簇不显示)
  const shown = rows.filter((r) => personShown({ isMe: !!r.is_me, name: r.name, visibility: r.visibility, kept: !!r.kept, groups: r.group_count ?? 0, ownDays: r.own_days, exemplars: unpackVecs(r.exemplars) }))
  return c.json({
    success: true,
    people: shown.map((r) => ({ id: r.id, name: r.name, isMe: !!r.is_me, visibility: r.visibility, count: r.count, cover: r.asset_id ? faceCrop(r as Parameters<typeof faceCrop>[0]) : null })),
  })
})

/** Review Photos 保存(6.5)。body: { id, yes?: 脸 id[](归他,标 src = user), no?: 脸 id[](不是他:记进 face_rejects,归他的放掉,对他的建议去掉) } */
app.post('/api/people/review', async (c) => {
  const db = c.env.photogallery_d1
  const body = await readJson(c)
  const id = body?.id
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x: unknown) => Number.isInteger(x)) : [])
  const yes = ids(body?.yes), no = ids(body?.no)
  if (!Number.isInteger(id) || (!yes.length && !no.length)) return c.json({ success: false, error: '参数不对' }, 400)
  const stmts: D1PreparedStatement[] = []
  // 原来归别人的脸:那些人的统计也要跟着重算
  const owners = yes.length
    ? (await db.prepare('SELECT DISTINCT person_id AS p FROM faces WHERE id IN (SELECT value FROM json_each(?1)) AND person_id IS NOT NULL AND person_id != ?2').bind(JSON.stringify(yes), id).all<{ p: number }>()).results.map((r) => r.p)
    : []
  if (yes.length) stmts.push(db.prepare("UPDATE faces SET person_id = ?1, src = 'user', suggest_id = NULL WHERE id IN (SELECT value FROM json_each(?2))").bind(id, JSON.stringify(yes)))
  if (no.length) {
    const j = JSON.stringify(no)
    stmts.push(db.prepare('INSERT INTO face_rejects (face_id, person_id) SELECT value, ?1 FROM json_each(?2) WHERE true ON CONFLICT DO NOTHING').bind(id, j))
    stmts.push(db.prepare("UPDATE faces SET person_id = NULL, src = 'auto' WHERE person_id = ?1 AND id IN (SELECT value FROM json_each(?2))").bind(id, j))
    stmts.push(db.prepare('UPDATE faces SET suggest_id = NULL WHERE suggest_id = ?1 AND id IN (SELECT value FROM json_each(?2))').bind(id, j))
  }
  await db.batch(stmts)
  await recountPhotos(db, [id, ...owners]) // 照片数马上对;代表脸、排名、照片分等早上(12.2,这些人已被触发器标脏)
  return c.json({ success: true })
})

/** People 页 Edit 里选几个人 Merge(6.9)。body: { ids: number[] }。留下"我",没有"我"留命名过的,都没命名留最早的(id 最小) */
app.post('/api/people/merge', async (c) => {
  const db = c.env.photogallery_d1
  const body = await readJson(c)
  const ids: number[] = Array.isArray(body?.ids) ? [...new Set<number>(body.ids.filter((x: unknown) => Number.isInteger(x)))] : []
  if (ids.length < 2 || ids.length > 50) return c.json({ success: false, error: '参数不对' }, 400)
  const rows = (await db.prepare("SELECT id FROM people WHERE id IN (SELECT value FROM json_each(?1)) ORDER BY is_me DESC, name IS NULL, id").bind(JSON.stringify(ids)).all<{ id: number }>()).results
  if (rows.length < 2) return c.json({ success: false, error: '参数不对' }, 400)
  const into = rows[0].id
  await db.batch(rows.slice(1).flatMap((r) => mergeStmts(db, r.id, into)))
  await recountPhotos(db, [into])
  return c.json({ success: true, into })
})

/** 改一个人。body: { id, name?: string | null, visibility?, isMe?: true, coverAsset?: 照片 id(用这张照片里他的脸当封面) } */
app.post('/api/people/update', async (c) => {
  const db = c.env.photogallery_d1
  const body = await readJson(c)
  const id = body?.id
  if (!Number.isInteger(id)) return c.json({ success: false, error: '参数不对' }, 400)
  const stmts: D1PreparedStatement[] = []
  const now = Date.now()
  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : ''
    stmts.push(db.prepare('UPDATE people SET name = ?2, updated_at = ?3 WHERE id = ?1').bind(id, name || null, now))
  }
  if (['normal', 'favorite', 'hidden'].includes(body.visibility)) stmts.push(db.prepare('UPDATE people SET visibility = ?2, updated_at = ?3 WHERE id = ?1').bind(id, body.visibility, now))
  if (body.isMe === true) stmts.push(db.prepare('UPDATE people SET is_me = (id = ?1), is_key = CASE WHEN id = ?1 THEN 0 ELSE is_key END').bind(id))
  if (typeof body.coverAsset === 'string')
    stmts.push(db.prepare('UPDATE people SET cover_face_id = (SELECT id FROM faces WHERE person_id = ?1 AND asset_id = ?2 ORDER BY px DESC LIMIT 1), cover_user = 1, updated_at = ?3 WHERE id = ?1 AND EXISTS (SELECT 1 FROM faces WHERE person_id = ?1 AND asset_id = ?2)').bind(id, body.coverAsset, now))
  if (stmts.length) await db.batch(stmts)
  return c.json({ success: true })
})

/**
 * 给脸起名 / 归到已有的人(查看器里的人物头像、People 页的 +)。body: { faces: 脸 id[](或 face: 一个), name?, person?, whole?: true }
 * - person:归给这个已有的人;name:给新的人起名(已经有同名的人就归给他,不分大小写)
 * - whole:这些脸所在的那个没命名的人整个处理(起名,或并进 person / 同名的人)
 * - 否则只动这些脸:归给 person / 同名的人,都没有就新建一个(范例、封面、统计早上重算)。
 *   只有一张脸时是你点的,标 src = user;一组(People 页 + 里临时归的一堆)标 auto,早上的聚类还能纠正
 * 返回归到的人
 */
app.post('/api/people/name-face', async (c) => {
  const db = c.env.photogallery_d1
  const body = await readJson(c)
  const faceIds: number[] = (Array.isArray(body?.faces) ? body.faces : [body?.face]).filter((x: unknown) => Number.isInteger(x)).slice(0, 500)
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 40) : ''
  const personId = Number.isInteger(body?.person) ? (body.person as number) : null
  if (!faceIds.length || (!name && personId === null)) return c.json({ success: false, error: '参数不对' }, 400)
  const first = await db.prepare('SELECT f.person_id, p.name FROM faces f LEFT JOIN people p ON p.id = f.person_id WHERE f.id = ?1').bind(faceIds[0]).first<{ person_id: number | null; name: string | null }>()
  if (!first) return c.json({ success: false, error: '这张脸不存在' }, 404)
  if (personId !== null && !(await db.prepare("SELECT 1 FROM people WHERE id = ?1 AND kind = 'person'").bind(personId).first())) return c.json({ success: false, error: '这个人不存在' }, 404)
  const same =
    personId ??
    (await db
      .prepare("SELECT id FROM people WHERE kind = 'person' AND name = ?1 COLLATE NOCASE AND id IS NOT ?2 ORDER BY visibility = 'hidden', id LIMIT 1")
      .bind(name, first.person_id)
      .first<{ id: number }>())?.id ??
    null
  const now = Date.now()
  if (body.whole === true && first.person_id !== null && !first.name) {
    if (same !== null && same !== first.person_id) {
      await db.batch(mergeStmts(db, first.person_id, same))
      await recountPhotos(db, [same])
      return c.json({ success: true, person: same })
    }
    await db.prepare('UPDATE people SET name = ?2, updated_at = ?3 WHERE id = ?1').bind(first.person_id, name, now).run()
    return c.json({ success: true, person: first.person_id })
  }
  let into = same
  if (into === null) {
    const created = await db
      .prepare("INSERT INTO people (kind, name, cover_face_id, dirty, updated_at) VALUES ('person', ?1, ?2, 1, ?3) RETURNING id")
      .bind(name, faceIds[0], now)
      .first<{ id: number }>()
    into = created!.id
  }
  const j = JSON.stringify(faceIds)
  const owners = (await db.prepare('SELECT DISTINCT person_id AS p FROM faces WHERE id IN (SELECT value FROM json_each(?1)) AND person_id IS NOT NULL AND person_id != ?2').bind(j, into).all<{ p: number }>()).results.map((r) => r.p)
  await db.prepare('UPDATE faces SET person_id = ?2, src = ?3, suggest_id = NULL WHERE id IN (SELECT value FROM json_each(?1))').bind(j, into, faceIds.length === 1 ? 'user' : 'auto').run()
  await recountPhotos(db, [into, ...owners])
  return c.json({ success: true, person: into })
})

/**
 * People 页 + 里一个候选(簇 person,或临时的一堆脸 faces)的照片,给新建人物面板的 Select Photos:
 * 前面是他自己的照片(checked,预先勾上),后面是可能是他的照片(没勾):没归给已命名的人、和他够像(SUGGEST 以上)的脸所在的照片,最多 80 张。
 * 两段都按和他的相似度从高到低。不含归档、截图这类照片
 */
app.get('/api/people/candidate-photos', async (c) => {
  const db = c.env.photogallery_d1
  const pq = Number(c.req.query('person'))
  const person = Number.isInteger(pq) && pq > 0 ? pq : null
  const pile = (c.req.query('faces') ?? '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 500)
  if (person === null && !pile.length) return c.json({ success: false, error: '参数不对' }, 400)
  type Row = { id: number; asset_id: string; emb: string | null }
  const mineSql = person !== null ? 'f.person_id = ?1' : 'f.id IN (SELECT value FROM json_each(?1))'
  const [mine, ex, others] = await Promise.all([
    db.prepare(`SELECT f.id, f.asset_id, hex(f.emb) AS emb FROM faces f CROSS JOIN assets a ON a.id = f.asset_id AND a.archived = 0 WHERE ${mineSql}`).bind(person ?? JSON.stringify(pile)).all<Row>(),
    person !== null ? db.prepare('SELECT exemplars FROM people WHERE id = ?1').bind(person).first<{ exemplars: ArrayBuffer | number[] | null }>() : Promise.resolve(null),
    // 可能是他的:没归属的脸、没命名的(别的)人的脸;他否掉过的不要
    db.prepare(`SELECT f.id, f.asset_id, hex(f.emb) AS emb FROM faces f CROSS JOIN assets a ON a.id = f.asset_id AND a.archived = 0 LEFT JOIN people p ON p.id = f.person_id
      WHERE f.px >= ?2 AND ${PEOPLE_PHOTO} AND (f.person_id IS NULL OR (p.name IS NULL AND p.is_me = 0 AND f.person_id IS NOT ?1))
        AND NOT EXISTS (SELECT 1 FROM face_rejects r WHERE r.face_id = f.id AND r.person_id = ?1)
      ORDER BY f.px DESC LIMIT 3000`).bind(person ?? -1, PEOPLE.NEW_PX).all<Row>(),
  ])
  const vecOf = (r: Row) => (r.emb ? decodeVec(hexToBytes(r.emb)) : null)
  let refs = unpackVecs(ex?.exemplars ?? null)
  if (!refs.length) refs = mine.results.map(vecOf).filter((v): v is Float32Array => !!v).slice(0, 20)
  const best = new Map<string, number>() // 照片 → 里面最像他的脸的相似度
  const take = (rows: Row[], min: number) => {
    const out = new Map<string, number>()
    for (const r of rows) {
      const v = vecOf(r)
      const sim = v && refs.length ? simToPerson(v, refs) : 0
      if (sim < min) continue
      if (!out.has(r.asset_id) || sim > out.get(r.asset_id)!) out.set(r.asset_id, sim)
    }
    return out
  }
  const checked = take(mine.results, -Infinity)
  for (const [a, sim] of take(others.results.filter((r) => !checked.has(r.asset_id)), PEOPLE.SUGGEST)) best.set(a, sim)
  const order = [
    ...[...checked].sort((a, b) => b[1] - a[1]).map(([a]) => a),
    ...[...best].sort((a, b) => b[1] - a[1]).slice(0, 80).map(([a]) => a),
  ]
  const cols = ASSET_COLUMNS.split(', ').map((x) => `a.${x}`).join(', ')
  const rows: AssetRow[] = []
  for (let k = 0; k < order.length; k += 300)
    rows.push(...(await db.prepare(`SELECT ${cols} FROM assets a WHERE a.id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(order.slice(k, k + 300))).all<AssetRow>()).results)
  const byId = new Map(rows.map((r) => [r.id, r]))
  return c.json({ success: true, items: order.map((a) => byId.get(a)).filter((r): r is AssetRow => !!r).map(toItem), checked: [...checked.keys()] })
})

/**
 * 新建人物面板保存(People 页的 +)。body: { person?: 簇的 id, faces?: 临时一堆的脸 id[], assets: 最后勾着的照片 id[], name?: 可以不写, cover?: 封面照片 id }
 * - 每张勾着的照片取一张脸:候选自己的脸优先,没有就取这张照片里和候选最像的脸(别人已命名的脸往后排)
 * - 都标 src = user(手动确认过,以后总在 People 里显示,不会因为门槛没过消失)
 * - 簇:没勾的照片里他的脸放掉,并记进 face_rejects;一堆:新建一个人(写了名字且已有同名的人就归给他)
 * - 写了名字、已有同名的别人:并进那个人
 */
app.post('/api/people/create', async (c) => {
  const db = c.env.photogallery_d1
  const body = await readJson(c)
  const person = Number.isInteger(body?.person) ? (body.person as number) : null
  const pile: number[] = Array.isArray(body?.faces) ? body.faces.filter((x: unknown) => Number.isInteger(x)).slice(0, 500) : []
  const assets: string[] = Array.isArray(body?.assets) ? [...new Set<string>(body.assets.filter((x: unknown) => typeof x === 'string' && x))].slice(0, 2000) : []
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 40) : ''
  const coverAsset = typeof body?.cover === 'string' ? body.cover : null
  if ((person === null && !pile.length) || !assets.length) return c.json({ success: false, error: '参数不对' }, 400)
  const own = new Set(pile)
  // 拿来比相似度的向量:簇用范例,一堆用这些脸
  let refs: Float32Array[] = []
  if (person !== null) {
    const p = await db.prepare("SELECT exemplars FROM people WHERE id = ?1 AND kind = 'person'").bind(person).first<{ exemplars: ArrayBuffer | number[] | null }>()
    if (!p) return c.json({ success: false, error: '这个人不存在' }, 404)
    refs = unpackVecs(p.exemplars)
  }
  type Row = { id: number; asset_id: string; person_id: number | null; emb: string | null; px: number; named: number }
  const rows: Row[] = []
  for (let i = 0; i < assets.length; i += 300) {
    const part = JSON.stringify(assets.slice(i, i + 300))
    rows.push(...(await db.prepare(`SELECT f.id, f.asset_id, f.person_id, hex(f.emb) AS emb, f.px, (p.name IS NOT NULL OR p.is_me = 1) AS named
      FROM faces f LEFT JOIN people p ON p.id = f.person_id WHERE f.asset_id IN (SELECT value FROM json_each(?1))`).bind(part).all<Row>()).results)
  }
  const vec = new Map<number, Float32Array>()
  for (const r of rows) {
    const v = r.emb ? decodeVec(hexToBytes(r.emb)) : null
    if (v) vec.set(r.id, v)
  }
  if (!refs.length) refs = rows.filter((r) => own.has(r.id) || (person !== null && r.person_id === person)).map((r) => vec.get(r.id)).filter((v): v is Float32Array => !!v).slice(0, 20)
  const byAsset = new Map<string, Row[]>()
  for (const r of rows) byAsset.set(r.asset_id, [...(byAsset.get(r.asset_id) ?? []), r])
  const chosen: Row[] = []
  for (const list of byAsset.values()) {
    const mine = list.filter((r) => own.has(r.id) || (person !== null && r.person_id === person))
    if (mine.length) {
      chosen.push(mine.sort((a, b) => b.px - a.px)[0])
      continue
    }
    let best: Row | null = null, bestS = -Infinity
    for (const r of list) {
      const v = vec.get(r.id)
      if (!v || !refs.length) continue
      const s = simToPerson(v, refs) - (r.named && r.person_id !== person ? 1 : 0)
      if (s > bestS) { bestS = s; best = r }
    }
    if (best) chosen.push(best)
  }
  if (!chosen.length) return c.json({ success: false, error: '选的照片里没有找到人脸' }, 400)
  const now = Date.now()
  const same = name
    ? (await db.prepare("SELECT id FROM people WHERE kind = 'person' AND name = ?1 COLLATE NOCASE AND id IS NOT ?2 ORDER BY visibility = 'hidden', id LIMIT 1").bind(name, person).first<{ id: number }>())?.id ?? null
    : null
  const coverFace = (coverAsset && chosen.find((r) => r.asset_id === coverAsset)) || [...chosen].sort((a, b) => b.px - a.px)[0]
  let into = person
  if (into === null) {
    into = same ?? (await db.prepare("INSERT INTO people (kind, name, cover_face_id, cover_user, dirty, updated_at) VALUES ('person', ?1, ?2, ?3, 1, ?4) RETURNING id").bind(name || null, coverFace.id, coverAsset ? 1 : 0, now).first<{ id: number }>())!.id
  }
  const ids = JSON.stringify(chosen.map((r) => r.id))
  const owners = [...new Set(chosen.map((r) => r.person_id).filter((p): p is number => p !== null && p !== into))]
  const stmts: D1PreparedStatement[] = []
  if (person !== null) {
    // 簇:没勾的照片里他的脸放掉,以后不再分回来
    const keep = new Set(chosen.map((r) => r.id))
    const drop = (await db.prepare('SELECT id FROM faces WHERE person_id = ?1').bind(person).all<{ id: number }>()).results.map((r) => r.id).filter((id) => !keep.has(id))
    if (drop.length) {
      const dj = JSON.stringify(drop)
      stmts.push(db.prepare('INSERT INTO face_rejects (face_id, person_id) SELECT value, ?1 FROM json_each(?2) WHERE true ON CONFLICT DO NOTHING').bind(person, dj))
      stmts.push(db.prepare("UPDATE faces SET person_id = NULL, src = 'auto', suggest_id = NULL WHERE person_id = ?1 AND id IN (SELECT value FROM json_each(?2))").bind(person, dj))
    }
  }
  stmts.push(db.prepare('DELETE FROM face_rejects WHERE person_id = ?1 AND face_id IN (SELECT value FROM json_each(?2))').bind(into, ids))
  stmts.push(db.prepare("UPDATE faces SET person_id = ?1, src = 'user', suggest_id = NULL WHERE id IN (SELECT value FROM json_each(?2))").bind(into, ids))
  if (person !== null && !same) stmts.push(db.prepare(`UPDATE people SET name = COALESCE(?3, name), cover_face_id = ?2, cover_user = cover_user OR ?4, updated_at = ?5 WHERE id = ?1`).bind(person, coverFace.id, name || null, coverAsset ? 1 : 0, now))
  if (same !== null && coverAsset) stmts.push(db.prepare('UPDATE people SET cover_face_id = ?2, cover_user = 1, updated_at = ?3 WHERE id = ?1').bind(same, coverFace.id, now))
  await db.batch(stmts)
  if (person !== null && same !== null) {
    await db.batch(mergeStmts(db, person, same))
    into = same
  }
  await recountPhotos(db, [into, ...owners])
  return c.json({ success: true, person: into })
})

/**
 * People 页的 +:还没在 People 里的人,给你挑出来起名。
 * - 没过显示门槛、但自己像自己的簇(出现得少的人)
 * - 没归属的脸里够大够清楚的,按相似度临时归成一堆一堆(贪心:和一堆的第一张够像就进去),一堆里同一张照片只算一次
 * 按照片数从多到少,最多 60 堆;每堆给封面(最大的那张脸)和全部脸 id
 */
app.get('/api/people/candidates', async (c) => {
  const db = c.env.photogallery_d1
  const [clusters, loose] = await Promise.all([
    db
      .prepare(`SELECT p.id, p.group_count, p.own_days, p.exemplars, p.photo_count, ${FACE_CROP_COLS} FROM people p JOIN faces f ON f.id = p.cover_face_id JOIN assets a ON a.id = f.asset_id
        WHERE p.kind = 'person' AND p.name IS NULL AND p.is_me = 0 AND p.visibility = 'normal' AND p.photo_count > 0 AND NOT ${KEPT_SQL}`)
      .all<{ id: number; group_count: number | null; own_days: number; exemplars: ArrayBuffer | number[] | null; photo_count: number; asset_id: string; x: number; y: number; w: number; h: number; width: number | null; height: number | null }>(),
    db
      .prepare(`SELECT f.id, f.px, hex(f.emb) AS emb, ${FACE_CROP_COLS} FROM faces f CROSS JOIN assets a ON a.id = f.asset_id AND a.archived = 0
        WHERE f.person_id IS NULL AND f.px >= ?1 AND f.det >= ?2 AND abs(COALESCE(f.yaw, 0)) <= ?3 AND ${PEOPLE_PHOTO} ORDER BY f.px DESC LIMIT 1500`)
      .bind(CANDIDATE_PX, PEOPLE.NEW_DET, PEOPLE.NEW_YAW)
      .all<{ id: number; px: number; emb: string; asset_id: string; x: number; y: number; w: number; h: number; width: number | null; height: number | null }>(),
  ])
  type Cand = { key: string; person: number | null; faces: number[]; photos: number; cover: FaceCrop }
  const out: Cand[] = []
  for (const r of clusters.results) {
    const ex = unpackVecs(r.exemplars)
    if (personShown({ isMe: false, name: null, groups: r.group_count ?? 0, ownDays: r.own_days, exemplars: ex }) || coherence(ex) < PEOPLE.COHERE) continue
    out.push({ key: `p${r.id}`, person: r.id, faces: [], photos: r.photo_count, cover: faceCrop(r) })
  }
  const piles: { seed: Float32Array; faces: number[]; assets: Set<string>; cover: FaceCrop }[] = []
  for (const r of loose.results) {
    const v = decodeVec(hexToBytes(r.emb))
    if (!v) continue
    // "不是某某"只说明不是那个人,照样可以起名;一堆里一张照片只放一张脸(一个人在一张照片里只有一张脸)
    const pile = piles.find((p) => !p.assets.has(r.asset_id) && dot(p.seed, v) >= PEOPLE.CLUSTER)
    if (pile) {
      pile.faces.push(r.id)
      pile.assets.add(r.asset_id)
    } else piles.push({ seed: v, faces: [r.id], assets: new Set([r.asset_id]), cover: faceCrop(r) })
  }
  for (const p of piles) out.push({ key: `f${p.faces[0]}`, person: null, faces: p.faces, photos: p.assets.size, cover: p.cover })
  out.sort((a, b) => b.photos - a.photos)
  return c.json({ success: true, candidates: out.slice(0, 60) })
})

/**
 * 清掉存量里同一张脸检出两次的(sameFace)。默认只数不删;?apply=1 才删。
 * 留哪张:你确认过的 > 有归属的 > 检测分高的。删完重数涉及的人的照片数
 */
app.post('/api/admin/faces/dedupe', async (c) => {
  const db = c.env.photogallery_d1
  const rows = (
    await db
      .prepare('SELECT id, asset_id, x, y, w, h, det, person_id, src FROM faces WHERE asset_id IN (SELECT asset_id FROM faces GROUP BY asset_id HAVING COUNT(*) > 1) ORDER BY asset_id')
      .all<{ id: number; asset_id: string; x: number; y: number; w: number; h: number; det: number; person_id: number | null; src: string }>()
  ).results
  const rank = (f: (typeof rows)[number]) => (f.src === 'user' ? 4 : 0) + (f.person_id !== null ? 2 : 0) + f.det
  const drop: number[] = []
  const touched = new Set<number>()
  for (let i = 0; i < rows.length; ) {
    let j = i
    while (j < rows.length && rows[j].asset_id === rows[i].asset_id) j++
    const keep: typeof rows = []
    for (const f of rows.slice(i, j).sort((a, b) => rank(b) - rank(a))) {
      if (keep.some((k) => sameFace(k, f))) {
        drop.push(f.id)
        if (f.person_id !== null) touched.add(f.person_id)
      } else keep.push(f)
    }
    i = j
  }
  if (c.req.query('apply') === '1' && drop.length) {
    for (let i = 0; i < drop.length; i += 500) await db.prepare('DELETE FROM faces WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(drop.slice(i, i + 500))).run()
    if (touched.size) await recountPhotos(db, [...touched])
  }
  return c.json({ success: true, duplicates: drop.length, people: [...touched], applied: c.req.query('apply') === '1' })
})

/**
 * 存量修正(12.4):一张照片里一个人只留一张脸。同一个人在一张照片里有两张以上(不是同一张脸检出两次的)时,
 * 留你确认过的,没有就留最像他范例的那张;其余的取消归属并记进 face_rejects(以后不会再分回来),之后可以在 People 的 + 里起名。
 * 默认只看不改;?apply=1 才写。先跑 /api/admin/faces/dedupe?apply=1 去掉重复框
 */
app.post('/api/admin/faces/one-per-person', async (c) => {
  const db = c.env.photogallery_d1
  const rows = (
    await db
      .prepare(`SELECT f.id, f.asset_id, f.person_id, f.src, f.x, f.y, f.w, f.h, hex(f.emb) AS emb, p.exemplars FROM faces f JOIN people p ON p.id = f.person_id
        WHERE (f.asset_id, f.person_id) IN (SELECT asset_id, person_id FROM faces WHERE person_id IS NOT NULL GROUP BY asset_id, person_id HAVING COUNT(*) > 1)
        ORDER BY f.asset_id, f.person_id`)
      .all<{ id: number; asset_id: string; person_id: number; src: string; x: number; y: number; w: number; h: number; emb: string | null; exemplars: ArrayBuffer | number[] | null }>()
  ).results
  const exOf = new Map<number, Float32Array[]>()
  const fit = (r: (typeof rows)[number]) => {
    if (!exOf.has(r.person_id)) exOf.set(r.person_id, unpackVecs(r.exemplars))
    const v = r.emb ? decodeVec(hexToBytes(r.emb)) : null
    return (r.src === 'user' ? 10 : 0) + (v ? simToPerson(v, exOf.get(r.person_id)!) : -1)
  }
  const drop: { id: number; person: number }[] = []
  const photos = new Set<string>()
  for (let i = 0; i < rows.length; ) {
    let j = i
    while (j < rows.length && rows[j].asset_id === rows[i].asset_id && rows[j].person_id === rows[i].person_id) j++
    const keep: typeof rows = []
    for (const f of rows.slice(i, j).sort((a, b) => fit(b) - fit(a))) {
      if (keep.some((k) => sameFace(k, f))) continue // 重复框:dedupe 去掉
      if (keep.length && f.src !== 'user') {
        drop.push({ id: f.id, person: f.person_id })
        photos.add(f.asset_id)
      } else keep.push(f)
    }
    i = j
  }
  const people = [...new Set(drop.map((d) => d.person))]
  const apply = c.req.query('apply') === '1'
  if (apply && drop.length) {
    for (let i = 0; i < drop.length; i += 500) {
      const part = JSON.stringify(drop.slice(i, i + 500).map((d) => [d.id, d.person]))
      await db.batch([
        db.prepare(`INSERT INTO face_rejects (face_id, person_id) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1) WHERE true ON CONFLICT DO NOTHING`).bind(part),
        db.prepare(`UPDATE faces SET person_id = NULL, suggest_id = NULL WHERE id IN (SELECT json_extract(value, '$[0]') FROM json_each(?1))`).bind(part),
      ])
    }
    await recountPhotos(db, people)
  }
  const byPerson = Object.fromEntries(people.map((p) => [p, drop.filter((d) => d.person === p).length]))
  return c.json({ success: true, faces: drop.length, photos: photos.size, byPerson, applied: apply })
})

/** 这些照片里不是他(Not This Person / 检查此人里点掉的):他在这些照片里的脸不再归他,记进 face_rejects。body: { id, assets?: 照片 id[], faces?: 脸 id[] } */
app.post('/api/people/remove', async (c) => {
  const db = c.env.photogallery_d1
  const body = await readJson(c)
  const id = body?.id
  const assets = Array.isArray(body?.assets) ? body.assets.filter((x: unknown) => typeof x === 'string') : []
  const faceIds = Array.isArray(body?.faces) ? body.faces.filter((x: unknown) => Number.isInteger(x)) : []
  if (!Number.isInteger(id) || (!assets.length && !faceIds.length)) return c.json({ success: false, error: '参数不对' }, 400)
  const target = `person_id = ?1 AND (asset_id IN (SELECT value FROM json_each(?2)) OR id IN (SELECT value FROM json_each(?3)))`
  await db.batch([
    db.prepare(`INSERT INTO face_rejects (face_id, person_id) SELECT id, ?1 FROM faces WHERE ${target} ON CONFLICT DO NOTHING`).bind(id, JSON.stringify(assets), JSON.stringify(faceIds)),
    db.prepare(`UPDATE faces SET person_id = NULL, src = 'auto', suggest_id = NULL WHERE ${target}`).bind(id, JSON.stringify(assets), JSON.stringify(faceIds)),
  ])
  await recountPhotos(db, [id])
  return c.json({ success: true })
})

/** Review Photos(6.5):他的脸(suggest=1 时是"可能是他"的脸),按和他范例的相似度排:他的脸从低到高(最可能认错的在前),可能是他的从高到低 */
app.get('/api/people/faces', async (c) => {
  const db = c.env.photogallery_d1
  const id = Number(c.req.query('id'))
  const suggest = c.req.query('suggest') === '1'
  if (!Number.isInteger(id)) return c.json({ success: false, error: '参数不对' }, 400)
  const [p, rows] = await Promise.all([
    db.prepare('SELECT exemplars FROM people WHERE id = ?1').bind(id).first<{ exemplars: ArrayBuffer | number[] | null }>(),
    db.prepare(`SELECT f.id, hex(f.emb) AS emb, f.src, ${FACE_CROP_COLS} FROM faces f CROSS JOIN assets a ON a.id = f.asset_id AND a.archived = 0 WHERE ${suggest ? 'f.suggest_id' : 'f.person_id'} = ?1`).bind(id).all<{ id: number; emb: string; src: string; asset_id: string; x: number; y: number; w: number; h: number; width: number | null; height: number | null }>(),
  ])
  const ex = unpackVecs(p?.exemplars ?? null)
  const faces = rows.results.map((r) => {
    const v = decodeVec(hexToBytes(r.emb))
    const top = v ? ex.map((e) => dot(v, e)).sort((a, b) => b - a).slice(0, PEOPLE.TOP_K) : []
    return { id: r.id, sim: top.length ? top.reduce((a, b) => a + b, 0) / top.length : 0, confirmed: r.src === 'user', ...faceCrop(r) }
  })
  faces.sort((a, b) => (suggest ? b.sim - a.sim : a.sim - b.sim))
  return c.json({ success: true, faces })
})

app.post('/api/admin/trips', async (c) => {
  try {
    return c.json({ success: true, ...(await runTrips(c.env, c.req.query('full') === '1')) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/** 确认 / 否掉(删除)/ 起名 / 移出照片。body: { id, status?: 'trip' | 'hidden', title?, exclude?: 照片 id[] }。
 *  改过的标成 src = user:以后重算只更新日期、地点、数量、封面,状态、移出的照片、起的名字保留。移出照片后重新数数量、挑封面 */
app.post('/api/trips/update', async (c) => {
  const body = await readJson(c)
  const id = typeof body?.id === 'string' ? body.id : ''
  const status = body?.status === 'trip' || body?.status === 'hidden' ? body.status : null
  const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 60) : null
  const exclude = Array.isArray(body?.exclude) && body.exclude.length <= 5000 && body.exclude.every((x: unknown) => typeof x === 'string' && x) ? (body.exclude as string[]) : null
  if (!id || (!status && !title && !exclude?.length)) return c.json({ success: false, error: '参数不合法' }, 400)
  try {
    const db = c.env.photogallery_d1
    const trip = await db.prepare(`SELECT start_day, end_day, excluded FROM trips WHERE id = ?1`).bind(id).first<{ start_day: number; end_day: number; excluded: string }>()
    if (!trip) return c.json({ success: false, error: '没有这次旅行' }, 404)
    let excluded: string | null = null
    let count: number | null = null
    let cover: string | null = null
    if (exclude?.length) {
      const out = new Set<string>([...JSON.parse(trip.excluded || '[]'), ...exclude])
      excluded = JSON.stringify([...out])
      const st = await tripStats(db, trip.start_day, trip.end_day, out)
      count = st.count
      cover = st.cover
    }
    const r = await db
      .prepare(`UPDATE trips SET status = COALESCE(?2, status), title = COALESCE(?3, title), named = CASE WHEN ?3 IS NULL THEN named ELSE 1 END,
          excluded = COALESCE(?4, excluded), photo_count = COALESCE(?5, photo_count), cover_id = CASE WHEN ?4 IS NULL THEN cover_id ELSE ?6 END, src = 'user', updated_at = ?7 WHERE id = ?1`)
      .bind(id, status, title || null, excluded, count, cover, Date.now())
      .run()
    return c.json({ success: true, updated: r.meta.changes ?? 0 })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 手动加一批精选(不管今天加没加过)
app.post('/api/admin/featured', async (c) => {
  try {
    return c.json({ success: true, ...(await runFeatured(c.env, true)) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 美学头 / 实用图原型更新后,用库里存的向量重算所有照片的 aes 和 utility(当前模型的)。分批:?after= 上一批最后的 asset_id,?limit= 默认 500
app.post('/api/admin/analysis/rescore', async (c) => {
  const after = c.req.query('after') ?? ''
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || 500, 1), 2000)
  const db = c.env.photogallery_d1
  try {
    const score = await loadScorers(db)
    const rows = (await db.prepare('SELECT asset_id, clip FROM asset_analysis WHERE clip_model = ?1 AND asset_id > ?2 ORDER BY asset_id LIMIT ?3').bind(CONFIG.ANALYSIS_CLIP_MODEL, after, limit).all<{ asset_id: string; clip: ArrayBuffer | number[] }>()).results
    const stmts = []
    for (const r of rows) {
      const v = decodeVec(blobBytes(r.clip))
      if (!v) continue
      const s = score(v)
      stmts.push(db.prepare('UPDATE asset_analysis SET aes = ?2, utility = ?3 WHERE asset_id = ?1').bind(r.asset_id, s.aes, s.utility))
    }
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100))
    return c.json({ success: true, updated: stmts.length, next: rows.length === limit ? rows[rows.length - 1].asset_id : null })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 改说明(caption)。body: { id, caption }。caption 传空串或 null 表示清空;首尾空白会去掉,最长 CAPTION_MAX_LENGTH 个字
app.put('/api/assets/caption', async (c) => {
  const body = await readJson(c)
  if (typeof body?.id !== 'string' || !body.id) return c.json({ success: false, error: '缺少 id' }, 400)
  if (body.caption !== null && typeof body.caption !== 'string') return c.json({ success: false, error: 'caption 必须是文字或 null' }, 400)
  const text = (body.caption ?? '').trim()
  if (text.length > CONFIG.CAPTION_MAX_LENGTH) return c.json({ success: false, error: `说明最长 ${CONFIG.CAPTION_MAX_LENGTH} 个字` }, 400)
  try {
    const res = await c.env.photogallery_d1.prepare('UPDATE assets SET caption = ?2 WHERE id = ?1').bind(body.id, text || null).run()
    if (!res.meta.changes) return c.json({ success: false, error: '资产不存在或还在入库中' }, 404)
    return c.json({ success: true, caption: text })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 改拍摄时间(Adjust Date & Time)。body: { id, takenAt },takenAt 是毫秒,和 taken_at 一样按「拍摄地墙上时间当作 UTC」记。只改 taken_at,原文件路径(id)不动
app.put('/api/assets/taken-at', async (c) => {
  const body = await readJson(c)
  if (typeof body?.id !== 'string' || !body.id) return c.json({ success: false, error: '缺少 id' }, 400)
  if (!plausibleTime(body.takenAt)) return c.json({ success: false, error: 'takenAt 不合法(要在 1990 年到明天之间的毫秒时间戳)' }, 400)
  try {
    // 手动改的时间:时间来源记 manual,拍摄地时区不再可信,清掉
    const res = await c.env.photogallery_d1.prepare("UPDATE assets SET taken_at = ?2, time_src = 'manual', tz_min = NULL WHERE id = ?1").bind(body.id, Math.round(body.takenAt)).run()
    if (!res.meta.changes) return c.json({ success: false, error: '资产不存在或还在入库中' }, 404)
    return c.json({ success: true, takenAt: Math.round(body.takenAt) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/** 下载原文件。普通视频默认下载视频原文件;照片和 Live Photo 默认下载静态照片,Live Photo 需要视频时传 part=video。
 *  记下「分享或下载过」(asset_usage.shares 只记 0 / 1,照片分的偏好用;苹果设备分享也是先经这里下原文件;记失败不影响下载) */
app.get('/api/assets/download', async (c) => {
  const id = c.req.query('id')?.trim()
  if (!id) return c.json({ success: false, error: '缺少 id' }, 400)
  const requestedPart = c.req.query('part')
  if (requestedPart !== undefined && requestedPart !== 'photo' && requestedPart !== 'video') {
    return c.json({ success: false, error: 'part 只能是 photo 或 video' }, 400)
  }
  try {
    const row = await c.env.photogallery_d1.prepare(`SELECT ${ASSET_COLUMNS} FROM assets WHERE id = ?1`).bind(id).first<AssetRow>()
    if (!row) return c.json({ success: false, error: '资产不存在或还在入库中' }, 404)
    const part = requestedPart ?? (row.kind === 'video' ? 'video' : 'photo')
    const key = part === 'photo' ? (isVideoKey(row.key_original) ? null : row.key_original) : row.key_video
    if (!key) return c.json({ success: false, error: part === 'photo' ? '该资产没有静态照片原图' : '该资产没有视频原图' }, 404)
    // 只允许通过 D1 中的资产 key 读取对象,不接受客户端直接传入 R2 key。
    const object = await c.env.R2_BUCKET.get(key)
    if (!object) return c.json({ success: false, error: '原文件不存在' }, 404)
    const filename = key.split('/').pop() || `asset-${id}`
    const fallbackName = filename.replace(/[^\x20-\x7E]|["\\;]/g, '_')
    const encodedName = encodeURIComponent(filename).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    const contentType = object.httpMetadata?.contentType ?? uploadType(key)?.contentType ?? 'application/octet-stream'
    c.executionCtx.waitUntil(markShared(c.env.photogallery_d1, id).run().catch((e) => console.warn('[记分享 / 下载失败]', e)))
    return c.body(object.body, 200, {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
      'Content-Length': String(object.size),
      'X-Content-Type-Options': 'nosniff',
    })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// ---------------------------------------------------------------------------
// 收藏和归档
// ---------------------------------------------------------------------------

async function setFlag(c: any, column: 'favorite' | 'archived') {
  const body = await readJson(c)
  const ids = readIds(body)
  if (!ids || typeof body?.value !== 'boolean') return c.json({ success: false, error: '需要 ids(1 到 100 个)或 id,以及布尔值 value' }, 400)
  try {
    const res = await c.env.photogallery_d1
      // 收藏和归档互斥:收藏时顺带取消归档,归档时顺带取消收藏
      // flagged_at:收藏 / 归档的时间,Favorites / Archive 按加入先后排序用(见 0022);只在这次真的从没有变成有时记(重复点不改时间)
      .prepare(
        `UPDATE assets SET ${column} = ?1${body.value ? `, ${column === 'favorite' ? 'archived' : 'favorite'} = 0, flagged_at = CASE WHEN ${column} = 1 THEN flagged_at ELSE ?3 END` : ''} WHERE id IN (SELECT value FROM json_each(?2))`,
      )
      .bind(body.value ? 1 : 0, JSON.stringify(ids), ...(body.value ? [Date.now()] : []))
      .run()
    return c.json({ success: true, updated: res.meta.changes })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
}

// 批量收藏/取消收藏。收藏会顺带取消归档(收藏和归档互斥)。body: { ids 或 id, value }
app.post('/api/assets/favorite', (c) => setFlag(c, 'favorite'))
// 批量归档/取消归档。归档会顺带取消收藏(收藏和归档互斥)。归档的照片只是不出现在主页瀑布流和收藏页里,搜索、标签、地点筛选仍能查到,相册集和归档页也能看到。body: { ids 或 id, value }
app.post('/api/assets/archive', (c) => setFlag(c, 'archived'))

// ---------------------------------------------------------------------------
// 标签
// ---------------------------------------------------------------------------

// 全部标签和各自的照片数,用于标签筛选和搜索建议。默认不统计已归档的照片(和筛选结果一致),archived=1 才统计。可选 category=大类名,只列这个大类下的标签
app.get('/api/tags', async (c) => {
  try {
    const where: string[] = ["at.tag != ''"] // 空字符串是"已处理、没有标签"的占位
    const args: string[] = []
    if (c.req.query('archived') !== '1') where.push('a.archived = 0')
    const category = c.req.query('category')
    if (category) where.push(`a.category = ?${args.push(category)}`)
    const db = c.env.photogallery_d1
    const col = c.req.query('archived') === '1' ? 'total' : 'active'
    // 没按大类筛选时直接读 tag_counts(由触发器随 asset_tags 和 assets.archived 的变化自动维护),只给前 200 个(12.1 第 4 条);
    // ?prefix= 给以它开头的(走主键,最多 50 个,搜索联想补上不在前 200 里的);按大类筛选要看每张照片的大类,仍然现算
    const prefix = c.req.query('prefix')?.trim()
    const stmt = category
      ? db.prepare(`SELECT at.tag AS name, COUNT(*) AS count FROM asset_tags at JOIN assets a ON a.id = at.asset_id WHERE ${where.join(' AND ')} GROUP BY at.tag ORDER BY count DESC, at.tag`).bind(...args)
      : prefix
        ? db.prepare(`SELECT tag AS name, ${col} AS count FROM tag_counts WHERE tag >= ?1 AND tag < ?1 || char(1114111) AND ${col} > 0 LIMIT 50`).bind(prefix)
        : col === 'active'
          ? db.prepare('SELECT tag AS name, active AS count FROM tag_counts INDEXED BY idx_tag_counts_active WHERE active > 0 ORDER BY active DESC LIMIT 200')
          : db.prepare(`SELECT tag AS name, total AS count FROM tag_counts WHERE total > 0 ORDER BY total DESC, tag`)
    const { results } = await stmt.all<{ name: string; count: number }>()
    c.header('Cache-Control', 'private, max-age=300') // 标签只在打标签、手动编辑时才变,浏览器缓存 5 分钟,省掉每次打开搜索页的全表统计
    return c.json({ success: true, tags: results })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 全部大类(含"截图""录屏")和各自的照片数,按固定顺序;pending 是有空缺、在等 AI 处理的照片数(没有大类,或一个标签都没有)。默认不统计已归档的照片,archived=1 才统计
app.get('/api/categories', async (c) => {
  try {
    const db = c.env.photogallery_d1
    const archived = c.req.query('archived') === '1' ? '' : 'AND archived = 0'
    const [cats, todo] = await db.batch([
      // 各大类张数由触发器维护(category_counts,0054):只读几十行,不用扫全库
      db.prepare(`SELECT category AS name, SUM(n) AS count FROM category_counts WHERE true ${archived} GROUP BY category`),
      // 待打标签的 = tag 任务(触发器维护,和 NEEDS_TAG 同一口径):只读待办的几行,不用扫全库
      db.prepare(`SELECT COUNT(*) AS n FROM tasks t CROSS JOIN assets a ON a.id = t.target WHERE t.type = 'tag' ${archived.replace('archived', 'a.archived')}`),
    ])
    const count = new Map((cats.results as { name: string; count: number }[]).map((r) => [r.name, r.count]))
    c.header('Cache-Control', 'private, max-age=60')
    return c.json({
      success: true,
      categories: ALL_CATEGORIES.map((name) => ({ name, count: count.get(name) ?? 0 })),
      pending: (todo.results[0] as { n: number }).n,
    })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 整体替换一张照片的标签(手动编辑)。body: { id, tags, category? }。tags 可以为空数组(清空标签):库里记一条空字符串标签占位,AI 不会再补;
// category 可选:不传则不改大类(还没有大类的,留空由 AI 补);传 null 或空字符串表示清掉大类,记为"其他"占位。
app.put('/api/assets/tags', async (c) => {
  const body = await readJson(c)
  const id = body?.id
  if (typeof id !== 'string' || !id || !Array.isArray(body?.tags)) return c.json({ success: false, error: '需要 id 和 tags 数组' }, 400)
  // category:不传 = 不改;传 null 或空 = 清掉大类,记为"其他"占位(AI 不会再补);否则必须是大类之一
  const category: string | null = 'category' in body ? body.category || '其他' : null
  if (category !== null && !ALL_CATEGORIES.includes(category)) return c.json({ success: false, error: `category 只能是:${ALL_CATEGORIES.join('、')}` }, 400)
  const tags = [...new Set(body.tags.map(normalizeTag))]
  if (tags.includes(null)) return c.json({ success: false, error: `标签需要 1 到 ${CONFIG.TAG_MAX_LENGTH} 个字` }, 400)
  if (tags.length > CONFIG.TAG_MAX_PER_ASSET) return c.json({ success: false, error: `一张照片最多 ${CONFIG.TAG_MAX_PER_ASSET} 个标签` }, 400)
  const names = tags as string[]
  const db = c.env.photogallery_d1
  try {
    if (!(await db.prepare('SELECT 1 FROM assets WHERE id = ?1').bind(id).first())) return c.json({ success: false, error: '资产不存在' }, 404)
    await db.batch([
      db.prepare('DELETE FROM asset_tags WHERE asset_id = ?1').bind(id),
      ...names.map((n) => db.prepare('INSERT INTO asset_tags (asset_id, tag) VALUES (?1, ?2)').bind(id, n)),
      // 清空标签:记一条空字符串标签占位,AI 不会再补
      db.prepare("INSERT INTO asset_tags (asset_id, tag) SELECT ?1, '' WHERE ?2 = 0").bind(id, names.length),
      // 传了 category 就用它;没传则不改
      db.prepare('UPDATE assets SET category = COALESCE(?2, category) WHERE id = ?1').bind(id, category),
    ])
    return c.json({ success: true, tags: names })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 手动给还没打标签的照片投递打标签任务。参数 limit=最多投递几张
app.post('/api/admin/retag', async (c) => {
  try {
    const limit = parseInt(c.req.query('limit') ?? '') || CONFIG.AI_DAILY_LIMIT
    return c.json({ success: true, totalSent: await queuePendingTags(c.env, limit) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 缺基本标注:没有大类,或者一个标签都没有(含截图/录屏:大类已有,但还没有标签)
const NEEDS_BASIC_TAG = `(assets.category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = assets.id))`
// 缺文档子类:大类是"文档",但还没有文档子类判定记录(含已判但都不属于的 '' 占位)
const NEEDS_DOC_KIND = `(assets.category = '${DOC_CATEGORY}' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = assets.id))`
// 有空缺的照片交给 AI:缺大类、缺标签,或者大类是"文档"但缺文档子类。
// AI 只填空:大类只在为空时写;标签和文档子类都只在一条记录都没有时写。AI 没给出标签 / 都不属于任何文档子类、或手动清空标签时,
// 记一条空字符串 '' 占位,表示已处理过;手动把大类清掉时,大类记为"其他"占位。所以占位之后不会再被处理;读表时都要忽略 ''。
const NEEDS_TAG = `(${NEEDS_BASIC_TAG} OR ${NEEDS_DOC_KIND})`
/** 打完标签删任务:照片还有空缺(比如 AI 只给了大类)就留着,下次 cron 再试(和原来每天扫全库补回来一样) */
const TAG_DONE = `DELETE FROM tasks WHERE type = 'tag' AND target = ?1 AND NOT EXISTS (SELECT 1 FROM assets WHERE id = ?1 AND ${NEEDS_TAG})`

async function queuePendingTags(env: Bindings, limit: number, fromCron = false): Promise<number> {
  const db = env.photogallery_d1
  // 任务由触发器维护(0040,12.1 第 3 条):照片入库、改大类、加删标签和文档子类时加上或删掉,这里不再扫全库补
  // 排队优先级:先排缺大类 / 缺标签的,再排只缺文档子类的;同组内从新到旧
  const { results } = await db
    .prepare(
      `SELECT a.id FROM tasks t JOIN assets a ON a.id = t.target
       WHERE t.type = 'tag' AND (?2 = 0 OR t.target NOT IN (SELECT target FROM failed_jobs WHERE type = 'tag' AND cron_attempts >= ?3))
       ORDER BY CASE WHEN a.category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = a.id) THEN 0 ELSE 1 END, a.taken_at DESC
       LIMIT ?1`,
    )
    .bind(Math.max(limit, 1), fromCron ? 1 : 0, CONFIG.CRON_MAX_ATTEMPTS)
    .all<{ id: string }>()
  await sendJobs(env, results.map((r) => ({ type: 'tag' as const, target: r.id })), fromCron)
  return results.length
}

// ---------------------------------------------------------------------------
// 地点
// ---------------------------------------------------------------------------

// 全部地点和各自的照片数,用于按地点浏览。默认不统计已归档的照片(和筛选结果一致),archived=1 才统计。每项是国家、省、地点的一种组合,没有的字段为 null
app.get('/api/places', async (c) => {
  try {
    const { results } = await c.env.photogallery_d1
      .prepare(
        `SELECT json_extract(location, '$.country') AS country, json_extract(location, '$.province') AS province, json_extract(location, '$.place') AS place, COUNT(*) AS count
         FROM assets WHERE location IS NOT NULL AND location != '{}' ${c.req.query('archived') === '1' ? '' : 'AND archived = 0'}
         GROUP BY country, province, place ORDER BY count DESC, country, province, place`,
      )
      .all<{ country: string | null; province: string | null; place: string | null; count: number }>()
    c.header('Cache-Control', 'private, max-age=300') // 地点只在解析或手动设置时才变;每次要扫全表
    return c.json({ success: true, places: results })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 地图:所有有坐标的照片(手动选的地点优先,否则拍摄时的 GPS;见 0019),从新到旧。默认不含已归档的,archived=1 才含。
// 指定走 idx_assets_geo,只读有坐标的这几百行(不指定的话查询规划器会挑 (archived, …) 索引,扫全部照片)。
// q:和 /api/photos 一样的搜索(地图上一组照片里的搜索用),标签 / 地点前缀各走自己的索引,再和有坐标的这几百行取交集
app.get('/api/map', async (c) => {
  try {
    const args: (string | number)[] = []
    const where = ['geo_lat IS NOT NULL']
    if (c.req.query('archived') !== '1') where.push('archived = 0')
    addSearchFilter(c, where, (v) => `?${args.push(v)}`)
    const { results } = await c.env.photogallery_d1
      .prepare(`SELECT ${ASSET_COLUMNS}, geo_lat, geo_lon FROM assets INDEXED BY idx_assets_geo ${whereSql(where)} ORDER BY taken_at DESC`)
      .bind(...args)
      .all<AssetRow & { geo_lat: number; geo_lon: number }>()
    return c.json({ success: true, items: results.filter((r) => r.geo_lon !== null).map((r) => ({ ...toItem(r), lat: r.geo_lat, lon: r.geo_lon })) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 拍摄时间离 at(毫秒)最近的一张有坐标的照片的位置,给搜索地名时当参考点(同名的地方先列离这里近的)。没有 at 就用最近拍的一张。
// 前后各取一行,走 idx_assets_geo
app.get('/api/geo/near', async (c) => {
  try {
    const at = Number(c.req.query('at')) || Date.now()
    const db = c.env.photogallery_d1
    const pick = (op: string, dir: string) => db.prepare(`SELECT taken_at, geo_lat AS lat, geo_lon AS lon FROM assets WHERE geo_lat IS NOT NULL AND taken_at ${op} ?1 ORDER BY taken_at ${dir} LIMIT 1`).bind(at)
    const [before, after] = await db.batch<{ taken_at: number; lat: number; lon: number }>([pick('<=', 'DESC'), pick('>', 'ASC')])
    const rows = [before.results[0], after.results[0]].filter((r) => r && r.lon !== null)
    rows.sort((a, b) => Math.abs(a.taken_at - at) - Math.abs(b.taken_at - at))
    const best = rows[0]
    return c.json({ success: true, near: best ? { lat: best.lat, lon: best.lon, takenAt: best.taken_at } : null })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 地名搜索(改地点时边输入边提示),转发给 Photon:网页直连 photon.komoot.io 在国内手机网络上可能连不上,经 Worker 转一道。
// q=地名;lat / lon=参考点(同名的先列离这里近的)。原样返回 Photon 的 GeoJSON,同样的请求在边缘缓存一天
app.get('/api/places/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim().slice(0, 60)
  if (!q) return c.json({ type: 'FeatureCollection', features: [] })
  const p = new URLSearchParams({ q, limit: '15', lang: 'default' })
  const lat = Number(c.req.query('lat'))
  const lon = Number(c.req.query('lon'))
  if (Number.isFinite(lat) && Number.isFinite(lon) && c.req.query('lat') && c.req.query('lon')) {
    p.set('lat', lat.toFixed(3))
    p.set('lon', lon.toFixed(3))
    p.set('zoom', '10')
    p.set('location_bias_scale', '0.1') // 默认 0.2,越小越看重距离
  }
  return photonProxy(`${CONFIG.PLACE_SEARCH_ENDPOINT}/api/?${p}`)
})

// 参考点附近有名字的地方(还没输入时的提示):Photon 反向解析,半径 1 公里
app.get('/api/places/nearby', async (c) => {
  const lat = Number(c.req.query('lat'))
  const lon = Number(c.req.query('lon'))
  if (!c.req.query('lat') || !c.req.query('lon') || !Number.isFinite(lat) || !Number.isFinite(lon)) return c.json({ type: 'FeatureCollection', features: [] })
  return photonProxy(`${CONFIG.PLACE_SEARCH_ENDPOINT}/reverse?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&limit=20&radius=1&lang=default`)
})

async function photonProxy(url: string): Promise<Response> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': CONFIG.GEO_USER_AGENT }, cf: { cacheTtl: 86400, cacheEverything: true } })
    if (!res.ok) return Response.json({ success: false, error: `地名服务返回 ${res.status}` }, { status: 502 })
    return new Response(res.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } })
  } catch (error) {
    return Response.json({ success: false, error: String(error) }, { status: 502 })
  }
}

// 手动设置地点,可以一次设置多张(没有 GPS 的照片靠它)。body: { id 或 ids, location: { name, place, province, country, lat, lon … } }。
// 必须带 lat / lon(在搜索建议里选的地方),不接受自己起的名字;省 / 市 / 区按坐标重新解析,和自动解析的照片一致,解析失败就用传来的。
// location 传 null 表示清空,清空后不会再被自动解析,也不上地图。手动设置过的照片,自动解析不会覆盖
app.put('/api/assets/location', async (c) => {
  const body = await readJson(c)
  const ids = readIds(body)
  if (!ids) return c.json({ success: false, error: '需要 id 或 ids(1 到 100 个)' }, 400)
  let location = body.location === null ? null : normalizeLocation(body.location)
  if (body.location !== null && !location) {
    return c.json({ success: false, error: `location 需要 country、province、place、district、name 中至少一项,每项不超过 ${CONFIG.LOCATION_MAX_LENGTH} 个字,坐标要成对;要清空请传 null` }, 400)
  }
  // 只能选搜索结果里的地方(带坐标),不接受自己起的名字
  if (location && (location.lat === undefined || location.lon === undefined)) {
    return c.json({ success: false, error: '地点要从搜索结果里选(需要 lat、lon)' }, 400)
  }
  if (location?.lat !== undefined && location.lon !== undefined) {
    try {
      const admin = await reverseGeocode(location.lat, location.lon, false)
      if (admin) location = { ...location, country: admin.country, province: admin.province, place: admin.place, district: admin.district }
      if (!location.district) delete location.district
      const area = await voteWithNeighbors(c.env.photogallery_d1, location.lat!, location.lon!, (await findArea(location.lat!, location.lon!)) ?? '', ids)
      if (area) location.area = area
      else delete location.area
      // 选的就是一个市 / 区本身(比如搜「杭州」),名字和行政区重复,不再单独存名字
      if (location.name && [location.place, location.district, location.province, location.country].includes(location.name)) delete location.name
    } catch (e) {
      console.warn('[手动地点的行政区解析失败,用传来的]', e)
    }
  }
  const db = c.env.photogallery_d1
  const json = JSON.stringify(ids)
  try {
    const [res] = await db.batch([
      db.prepare('UPDATE assets SET location = ?2 WHERE id IN (SELECT value FROM json_each(?1))').bind(json, location ? JSON.stringify(location) : '{}'),
      db.prepare("DELETE FROM tasks WHERE type = 'geo' AND target IN (SELECT value FROM json_each(?1))").bind(json),
    ])
    return c.json({ success: true, updated: res.meta.changes })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 给还没读过封面时间的 Live 图补上 still_ms(读原 MOV 的 moov,不读整个视频)。参数 limit=这次处理几张(默认 40),
// 返回 remaining=还剩几张,反复调用直到 0
app.post('/api/admin/still', async (c) => {
  try {
    const db = c.env.photogallery_d1
    const bucket = c.env.R2_BUCKET
    const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || 40, 1), 100)
    const { results } = await db
      .prepare("SELECT id, key_video FROM assets WHERE kind = 'live' AND still_ms IS NULL AND key_video IS NOT NULL ORDER BY taken_at DESC LIMIT ?1")
      .bind(limit)
      .all<{ id: string; key_video: string }>()
    let found = 0
    const updates = await Promise.all(
      results.map(async (r) => {
        let ms = -1
        try {
          const head = await bucket.head(r.key_video)
          if (!head) return null // 原文件不在(比如本地开发的空 R2):不写,免得把线上数据库记成"没有"
          const probe = await probeVideo(bucket, r.key_video, head.size)
          if (probe?.stillMs != null) {
            ms = probe.stillMs
            found++
          }
        } catch (e) {
          console.warn(`[读封面时间失败] ${r.id}`, e)
          return null // 这次没读成,下次再试
        }
        return db.prepare('UPDATE assets SET still_ms = ?2 WHERE id = ?1').bind(r.id, ms)
      }),
    )
    const stmts = updates.filter((u): u is D1PreparedStatement => !!u)
    if (stmts.length) await db.batch(stmts)
    const left = await db.prepare("SELECT COUNT(*) AS n FROM assets WHERE kind = 'live' AND still_ms IS NULL AND key_video IS NOT NULL").first<{ n: number }>()
    return c.json({ success: true, processed: stmts.length, found, remaining: left?.n ?? 0 })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 手动给还没有地点、但有 GPS 的照片投递地点解析任务。参数 limit=最多投递几张
app.post('/api/admin/regeo', async (c) => {
  try {
    const limit = parseInt(c.req.query('limit') ?? '') || CONFIG.GEO_DAILY_LIMIT
    return c.json({ success: true, totalSent: await queuePendingGeo(c.env, limit) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 给已经有地点、还没查过"所在区域"的照片补上 area(按地图坐标查)。after=上次返回的 last(按 id 往后),limit=这次处理几张(默认 20)。
// 查过但没有区域的写 area = ''(normalizeLocation 读的时候会丢掉空字符串),下次不再查。返回 last 为 null 表示处理完了
app.post('/api/admin/area', async (c) => {
  try {
    const db = c.env.photogallery_d1
    const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || 20, 1), 60)
    const after = c.req.query('after') ?? ''
    const all = c.req.query('all') === '1' // 规则改了:全部重查(之后再调 /api/admin/area/vote)
    const empty = c.req.query('empty') === '1' // 只重查没有区域的(上次查询失败的会落在这里)
    const { results } = await db
      .prepare(`SELECT id, geo_lat, geo_lon FROM assets WHERE geo_lat IS NOT NULL AND geo_lon IS NOT NULL AND id > ?1
          AND json_valid(location) AND location != '{}' AND (?3 = 1 OR json_type(location, '$.area') IS NULL OR (?4 = 1 AND json_extract(location, '$.area') = '')) ORDER BY id LIMIT ?2`)
      .bind(after, limit, all ? 1 : 0, empty ? 1 : 0)
      .all<{ id: string; geo_lat: number; geo_lon: number }>()
    let found = 0
    let failed = 0
    const stmts: D1PreparedStatement[] = []
    for (const r of results) {
      const area = await findArea(r.geo_lat, r.geo_lon)
      if (area === undefined) {
        failed++ // 服务出错:不写,下次再查
        continue
      }
      if (area) found++
      stmts.push(db.prepare("UPDATE assets SET location = json_set(location, '$.area', ?2) WHERE id = ?1").bind(r.id, area ?? ''))
    }
    if (stmts.length) await db.batch(stmts)
    return c.json({ success: true, processed: results.length, found, failed, last: results.length === limit ? results[results.length - 1].id : null })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 全部照片按 k 近邻重新投一次所在区域(用 /api/admin/area 查到的各自结果),只写有变化的。
// 刚用 all=1 重查完之后调一次;平时新照片入库、改地点时已经各自投过票
app.post('/api/admin/area/vote', async (c) => {
  try {
    const db = c.env.photogallery_d1
    const { results } = await db
      .prepare(`SELECT id, geo_lat AS lat, geo_lon AS lon, json_extract(location, '$.area') AS area FROM assets INDEXED BY idx_assets_geo
          WHERE geo_lat IS NOT NULL AND json_type(location, '$.area') = 'text'`)
      .all<{ id: string; lat: number; lon: number; area: string }>()
    const changes: { id: string; area: string }[] = []
    for (const r of results) {
      const near = results
        .filter((q) => q.id !== r.id)
        .map((q) => ({ area: q.area, m: meters(r, q) }))
        .filter((q) => q.m <= CONFIG.AREA_NEAR_M)
        .sort((a, b) => a.m - b.m)
        .slice(0, CONFIG.AREA_NEIGHBORS)
      const area = voteArea(r.area, near.map((q) => q.area))
      if (area !== r.area) changes.push({ id: r.id, area })
    }
    const stmts = changes.map((ch) => db.prepare("UPDATE assets SET location = json_set(location, '$.area', ?2) WHERE id = ?1").bind(ch.id, ch.area))
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100))
    return c.json({ success: true, total: results.length, changed: changes.length })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 有 GPS、地点为 NULL 的照片。地点为 '{}' 表示解析过但没有结果(或手动清空),不再处理;没有 GPS 的照片不会有任务
const NEEDS_GEO = `location IS NULL
  AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.lat') END IS NOT NULL
  AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.lon') END IS NOT NULL`

async function queuePendingGeo(env: Bindings, limit: number, fromCron = false): Promise<number> {
  const db = env.photogallery_d1
  // 任务由触发器维护(0040,12.1 第 3 条):照片入库、改 meta / 地点时加上或删掉,这里不再扫全库补
  const { results } = await db
    .prepare(`SELECT a.id FROM tasks t JOIN assets a ON a.id = t.target WHERE t.type = 'geo' AND (?2 = 0 OR t.target NOT IN (SELECT target FROM failed_jobs WHERE type = 'geo' AND cron_attempts >= ?3)) ORDER BY a.taken_at DESC LIMIT ?1`)
    .bind(Math.max(limit, 1), fromCron ? 1 : 0, CONFIG.CRON_MAX_ATTEMPTS)
    .all<{ id: string }>()
  await sendJobs(env, results.map((r) => ({ type: 'geo' as const, target: r.id })), fromCron)
  return results.length
}

async function enqueueGeo(env: Bindings, id: string) {
  if (!CONFIG.AUTO_GEO_ON_INGEST) return
  try {
    await env.photogallery_d1.prepare(`INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'geo', id, ?2 FROM assets WHERE id = ?1 AND ${NEEDS_GEO}`).bind(id, Date.now()).run()
    await sendJobs(env, [{ type: 'geo', target: id }])
  } catch (e) {
    console.warn(`[地点解析任务投递失败] ${id}`, e)
  }
}

// 同一个 Worker 实例里,约 10 米内的照片共用一次解析结果(要取到具体地名,不能再按 1 公里合并);请求之间保持间隔,遵守公共服务的频率限制
const geoCache = new Map<string, Location | null>()
let lastGeoCall = 0
async function geoThrottle() {
  const wait = lastGeoCall + CONFIG.GEO_INTERVAL_MS - Date.now()
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  lastGeoCall = Date.now()
}

// 约 10 米内共用一次「所在区域」的查询结果;区域的真实轮廓按 OSM 编号缓存
const areaCache = new Map<string, string | null>()
const shapeCache = new Map<string, unknown>()

/** 包住这个点的校园 / 公园 / 商场 / 小区 / 景区的名字;没有返回 '';服务出错返回 undefined(调用方不写入,下次再查)。
 *  三步:Photon 按类型找周围 3 公里的区域、用范围框粗筛(areaCandidates);Nominatim 取这些区域的真实轮廓确认(inShape);
 *  确认包住的里面取最大的(最外面那一层)。取不到轮廓的按范围框算 */
async function findArea(lat: number, lon: number): Promise<string | undefined> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`
  if (areaCache.has(key)) return areaCache.get(key) ?? ''
  try {
    await geoThrottle()
    const tags = AREA_TAGS.map((t) => `&osm_tag=${t}`).join('')
    const res = await fetch(`${CONFIG.PLACE_SEARCH_ENDPOINT}/reverse?lat=${lat}&lon=${lon}&limit=50&radius=3${tags}`, { headers: { 'User-Agent': CONFIG.GEO_USER_AGENT } })
    if (!res.ok) return undefined
    const cands = areaCandidates(((await res.json()) as any)?.features, lat, lon)
    const missing = cands.map((c) => c.osm).filter((id) => /^[RW]\d+$/.test(id) && !shapeCache.has(id))
    if (missing.length) {
      if (shapeCache.size >= 300) shapeCache.clear()
      try {
        await geoThrottle()
        const r = await fetch(`${CONFIG.GEO_ENDPOINT.replace(/\/reverse$/, '/lookup')}?format=json&polygon_geojson=1&polygon_threshold=0.00005&osm_ids=${missing.join(',')}`, { headers: { 'User-Agent': CONFIG.GEO_USER_AGENT } })
        if (r.ok) {
          for (const x of (await r.json()) as any[]) shapeCache.set(`${String(x.osm_type)[0].toUpperCase()}${x.osm_id}`, x.geojson ?? null)
          for (const id of missing) if (!shapeCache.has(id)) shapeCache.set(id, null) // 查过但没有轮廓
        }
      } catch (e) {
        console.warn('[区域轮廓获取失败,按范围框算]', e)
      }
    }
    const area = cands.find((c) => inShape(lat, lon, shapeCache.get(c.osm)) !== false)?.name ?? ''
    if (areaCache.size >= 500) areaCache.clear()
    areaCache.set(key, area)
    return area
  } catch (e) {
    console.warn('[所在区域解析失败]', e)
    return undefined
  }
}

/** 经纬度转地点(省 / 市 / 区 + 具体地名)。没有结果(比如在海上)返回 null;服务出错时抛异常,由队列稍后重试。
 *  withName=false 时只要行政区(手动选的地点自己带着名字),省一次请求 */
async function reverseGeocode(lat: number, lon: number, withName = true): Promise<Location | null> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)},${withName ? 1 : 0}`
  if (geoCache.has(key)) return geoCache.get(key) ?? null
  const throttle = geoThrottle
  await throttle()
  // geocodejson 带 admin 各级行政区(见 locationFromGeocoding);zoom=18 才会落到具体的学校、景点这一级
  const url = `${CONFIG.GEO_ENDPOINT}?format=geocodejson&zoom=18&accept-language=${CONFIG.GEO_LANG}&lat=${lat}&lon=${lon}`
  const res = await fetch(url, { headers: { 'User-Agent': CONFIG.GEO_USER_AGENT } })
  if (res.status === 403) throw new PermanentError('[地点解析被拒绝] 请检查 CONFIG.GEO_USER_AGENT 是否填了自己的联系方式')
  if (!res.ok) throw new Error(`[地点解析失败] 服务返回 ${res.status}`)
  const data: any = await res.json()
  let location = locationFromGeocoding(data?.features?.[0]?.properties?.geocoding)
  if (location && withName) {
    // Nominatim 只给离得最近的一个东西(常常是一条路、一个 ATM);Photon 会把包含这个点的学校、公园等区域也列出来,有就用它的名字
    try {
      await throttle()
      const p = await fetch(`${CONFIG.PLACE_SEARCH_ENDPOINT}/reverse?lat=${lat}&lon=${lon}&limit=10&radius=0.2`, { headers: { 'User-Agent': CONFIG.GEO_USER_AGENT } })
      const name = p.ok ? pickPlaceName(((await p.json()) as any)?.features) : undefined
      if (name && ![location.place, location.district, location.province].includes(name)) location = { ...location, name }
    } catch (e) {
      console.warn('[地名解析失败,用 Nominatim 的]', e)
    }
  }
  if (!withName && location) delete location.name
  if (withName && location) {
    const area = await findArea(lat, lon)
    if (area) location = { ...location, area }
  }
  if (geoCache.size >= 500) geoCache.clear()
  geoCache.set(key, location)
  return location
}

/** 所在区域的 k 近邻投票:取附近(AREA_NEAR_M 米内)已经有区域结果的最近 AREA_NEIGHBORS 张照片(不含 skip 里的),和自己查到的一起投票(见 voteArea)。
 *  只读有坐标的照片(走 idx_assets_geo),先按经纬度框一下 */
async function voteWithNeighbors(db: D1Database, lat: number, lon: number, own: string, skip: string[] = []): Promise<string> {
  const d = CONFIG.AREA_NEAR_M / 100000 // 粗框:纬度 1 度约 111 公里,框大一点再按真实距离筛
  const { results } = await db
    .prepare(`SELECT id, geo_lat AS lat, geo_lon AS lon, json_extract(location, '$.area') AS area FROM assets INDEXED BY idx_assets_geo
        WHERE geo_lat IS NOT NULL AND geo_lat BETWEEN ?1 AND ?2 AND geo_lon BETWEEN ?3 AND ?4 AND json_type(location, '$.area') = 'text'`)
    .bind(lat - d, lat + d, lon - d * 1.5, lon + d * 1.5)
    .all<{ id: string; lat: number; lon: number; area: string }>()
  const near = results
    .filter((r) => !skip.includes(r.id))
    .map((r) => ({ area: r.area, m: meters({ lat, lon }, r) }))
    .filter((r) => r.m <= CONFIG.AREA_NEAR_M)
    .sort((a, b) => a.m - b.m)
    .slice(0, CONFIG.AREA_NEIGHBORS)
  return voteArea(own, near.map((r) => r.area))
}

async function geoAsset(env: Bindings, id: string): Promise<void> {
  const db = env.photogallery_d1
  if (!(await db.prepare("SELECT 1 FROM tasks WHERE type = 'geo' AND target = ?1").bind(id).first())) return
  const asset = await db.prepare('SELECT meta FROM assets WHERE id = ?1').bind(id).first<{ meta: string | null }>()
  const done = db.prepare("DELETE FROM tasks WHERE type = 'geo' AND target = ?1").bind(id)
  const gps = gpsOf(asset?.meta)
  if (!gps) {
    await done.run() // 资产已不在,或没有 GPS:没什么可解析的
    return
  }
  const found = await reverseGeocode(gps.lat, gps.lon)
  // 所在区域再和附近的照片投一次票(拷一份,别改到解析缓存里的对象)
  const location = found && { ...found, area: await voteWithNeighbors(db, gps.lat, gps.lon, found.area ?? '', [id]) }
  // 手动设置地点时会删掉这条任务。解析期间任务可能已被删除,所以写入时再确认一次任务还在,不覆盖手动结果
  await db.batch([
    db.prepare("UPDATE assets SET location = ?2 WHERE id = ?1 AND location IS NULL AND EXISTS (SELECT 1 FROM tasks WHERE type = 'geo' AND target = ?1)").bind(id, location ? JSON.stringify(location) : '{}'),
    done,
  ])
}

// ---------------------------------------------------------------------------
// 相册集
// ---------------------------------------------------------------------------

const REFRESH_COVER = `
  UPDATE albums SET cover_asset_id = (
    SELECT asset_id FROM album_assets WHERE album_id = ?1 ORDER BY rowid LIMIT 1)
  WHERE id = ?1 AND (cover_asset_id IS NULL OR cover_asset_id NOT IN (SELECT asset_id FROM album_assets WHERE album_id = ?1))`

// 记下相册集的最后修改时间(Sort by Date Modified 用)。新建、改名、加照片、移出照片、换封面、清理掉照片时都要调
const TOUCH_ALBUM = 'UPDATE albums SET updated_at = ?2 WHERE id = ?1'

/** 封面信息:照片 ID + 缩略图地址 */
const coverOf = (id: string | null) => (id ? { id, thumb: coverThumb(id) } : null)

async function albumExists(db: D1Database, albumId: string): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 FROM albums WHERE id = ?1').bind(albumId).first())
}

// 相册集列表(含封面、照片数;照片数和瀑布流一样不含已归档的),另附「收藏」「归档」两个固定入口的照片数。
// sort=modified(默认)按最后修改时间从新到旧;sort=name 按名字(不区分大小写)从 A 到 Z
const ALBUM_SORTS = ['modified', 'name']
app.get('/api/albums', async (c) => {
  const sort = c.req.query('sort') ?? 'modified'
  if (!ALBUM_SORTS.includes(sort)) return c.json({ success: false, error: 'sort 不合法' }, 400)
  const orderBy = sort === 'name' ? 'al.name COLLATE NOCASE ASC, al.created_at DESC, al.id' : 'al.updated_at DESC, al.created_at DESC, al.id'
  try {
    const db = c.env.photogallery_d1
    const [albumRes, countRes] = await db.batch([
      db.prepare(`SELECT al.id, al.name, al.created_at, al.updated_at,
          (SELECT COALESCE(SUM(n), 0) FROM album_month_counts WHERE album_id = al.id AND archived = 0) AS count,
          COALESCE((SELECT id FROM assets WHERE id = al.cover_asset_id),
            (SELECT asset_id FROM album_assets WHERE album_id = al.id ORDER BY rowid LIMIT 1)) AS cover_id
        FROM albums al ORDER BY ${orderBy}`),
      db.prepare(`SELECT COALESCE(SUM(CASE WHEN archived = 0 AND favorite = 1 THEN n ELSE 0 END), 0) AS favorite, COALESCE(SUM(CASE WHEN archived = 1 THEN n ELSE 0 END), 0) AS archived FROM month_counts`),
    ])
    const albums = albumRes.results as { id: string; name: string; created_at: number; updated_at: number; count: number; cover_id: string | null }[]
    const counts = (countRes.results as { favorite: number; archived: number }[])[0] ?? { favorite: 0, archived: 0 }
    return c.json({
      success: true,
      counts,
      albums: albums.map((r) => ({
        id: r.id,
        name: r.name,
        count: r.count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        cover: coverOf(r.cover_id),
      })),
    })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 新建相册集,可同时放入照片。body: { name, ids? }
app.post('/api/albums', async (c) => {
  const body = await readJson(c)
  const name = normalizeAlbumName(body?.name)
  if (!name) return c.json({ success: false, error: `名称需要 1 到 ${CONFIG.ALBUM_NAME_MAX_LENGTH} 个字` }, 400)
  const ids = body?.ids === undefined ? [] : readIds(body)
  if (!ids) return c.json({ success: false, error: 'ids 需要 1 到 100 个资产 ID' }, 400)
  const db = c.env.photogallery_d1
  const id = crypto.randomUUID()
  try {
    await db.batch([
      db.prepare('INSERT INTO albums (id, name, cover_asset_id, created_at, updated_at) VALUES (?1, ?2, NULL, ?3, ?3)').bind(id, name, Date.now()),
      ...ids.map((a) => db.prepare('INSERT OR IGNORE INTO album_assets (album_id, asset_id) SELECT ?1, id FROM assets WHERE id = ?2').bind(id, a)),
      db.prepare(REFRESH_COVER).bind(id),
    ])
    return c.json({ success: true, album: { id, name } }, 201)
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 重命名相册集。body: { albumId, name }
app.put('/api/albums/name', async (c) => {
  const body = await readJson(c)
  const albumId = body?.albumId
  const name = normalizeAlbumName(body?.name)
  if (typeof albumId !== 'string' || !albumId || !name) return c.json({ success: false, error: `需要 albumId 和 name(1 到 ${CONFIG.ALBUM_NAME_MAX_LENGTH} 个字)` }, 400)
  try {
    const res = await c.env.photogallery_d1.prepare('UPDATE albums SET name = ?2, updated_at = ?3 WHERE id = ?1').bind(albumId, name, Date.now()).run()
    if (res.meta.changes === 0) return c.json({ success: false, error: '相册集不存在' }, 404)
    return c.json({ success: true, album: { id: albumId, name } })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 把照片加进相册集。body: { albumId, ids 或 id }
app.post('/api/albums/add', async (c) => {
  const body = await readJson(c)
  const ids = readIds(body)
  if (typeof body?.albumId !== 'string' || !body.albumId || !ids) return c.json({ success: false, error: '需要 albumId,以及 id 或 ids(1 到 100 个)' }, 400)
  const db = c.env.photogallery_d1
  try {
    if (!(await albumExists(db, body.albumId))) return c.json({ success: false, error: '相册集不存在' }, 404)
    const res = await db.batch([
      ...ids.map((a) => db.prepare('INSERT OR IGNORE INTO album_assets (album_id, asset_id) SELECT ?1, id FROM assets WHERE id = ?2').bind(body.albumId, a)),
      db.prepare(REFRESH_COVER).bind(body.albumId),
    ])
    const added = res.slice(0, ids.length).reduce((n, r) => n + r.meta.changes, 0)
    if (added > 0) await db.prepare(TOUCH_ALBUM).bind(body.albumId, Date.now()).run() // 真的加进了照片才算修改
    return c.json({ success: true, added })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 从相册集里移除照片,照片本身不删。body: { albumId, ids 或 id }
app.post('/api/albums/remove', async (c) => {
  const body = await readJson(c)
  const ids = readIds(body)
  if (typeof body?.albumId !== 'string' || !body.albumId || !ids) return c.json({ success: false, error: '需要 albumId,以及 id 或 ids(1 到 100 个)' }, 400)
  const db = c.env.photogallery_d1
  try {
    if (!(await albumExists(db, body.albumId))) return c.json({ success: false, error: '相册集不存在' }, 404)
    const res = await db.batch([
      ...ids.map((a) => db.prepare('DELETE FROM album_assets WHERE album_id = ?1 AND asset_id = ?2').bind(body.albumId, a)),
      db.prepare(REFRESH_COVER).bind(body.albumId),
    ])
    const removed = res.slice(0, ids.length).reduce((n, r) => n + r.meta.changes, 0)
    if (removed > 0) await db.prepare(TOUCH_ALBUM).bind(body.albumId, Date.now()).run()
    return c.json({ success: true, removed })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 设置相册集封面。body: { albumId, assetId };assetId 传 null 恢复默认(最早加入的照片)
app.put('/api/albums/cover', async (c) => {
  const body = await readJson(c)
  const albumId = body?.albumId
  const assetId = body?.assetId
  if (typeof albumId !== 'string' || !albumId || (assetId !== null && (typeof assetId !== 'string' || !assetId))) {
    return c.json({ success: false, error: '需要 albumId,以及 assetId(传 null 表示恢复默认封面)' }, 400)
  }
  const db = c.env.photogallery_d1
  try {
    if (!(await albumExists(db, albumId))) return c.json({ success: false, error: '相册集不存在' }, 404)
    if (assetId === null) {
      await db.batch([db.prepare('UPDATE albums SET cover_asset_id = NULL WHERE id = ?1').bind(albumId), db.prepare(REFRESH_COVER).bind(albumId), db.prepare(TOUCH_ALBUM).bind(albumId, Date.now())])
      const row = await db.prepare('SELECT cover_asset_id AS id FROM albums WHERE id = ?1').bind(albumId).first<{ id: string | null }>()
      return c.json({ success: true, cover: coverOf(row?.id ?? null) })
    }
    const inAlbum = await db.prepare('SELECT 1 FROM album_assets WHERE album_id = ?1 AND asset_id = ?2').bind(albumId, assetId).first()
    if (!inAlbum) return c.json({ success: false, error: '这张照片不在相册集里' }, 400)
    await db.batch([db.prepare('UPDATE albums SET cover_asset_id = ?2 WHERE id = ?1').bind(albumId, assetId), db.prepare(TOUCH_ALBUM).bind(albumId, Date.now())])
    return c.json({ success: true, cover: coverOf(assetId) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 删除相册集,只删相册集,不删照片。参数 albumId
app.delete('/api/albums', async (c) => {
  const albumId = c.req.query('albumId')
  if (!albumId) return c.json({ success: false, error: '缺少 albumId' }, 400)
  const db = c.env.photogallery_d1
  try {
    if (!(await albumExists(db, albumId))) return c.json({ success: false, error: '相册集不存在' }, 404)
    await db.batch([
      db.prepare('DELETE FROM album_assets WHERE album_id = ?1').bind(albumId),
      db.prepare('DELETE FROM albums WHERE id = ?1').bind(albumId),
      db.prepare('DELETE FROM pins WHERE id = ?1').bind(PIN_ALBUM + albumId), // 固定过的话也从 Pinned 里拿掉
    ])
    return c.json({ success: true })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// ---------------------------------------------------------------------------
// Pinned:固定在 Collections 页的集合(见 0015)
// ---------------------------------------------------------------------------

const PIN_ALBUM = 'album:'
/** 回忆的封面(m = memories):封面被归档 / 删掉了换成还在的第一张 */
const MEMORY_SHOWN_COVER = `COALESCE((SELECT id FROM assets WHERE id = m.cover_id AND archived = 0),
  (SELECT a.id FROM json_each(m.asset_ids) j CROSS JOIN assets a ON a.id = j.value WHERE a.archived = 0 AND j.value NOT IN (SELECT value FROM json_each(m.excluded)) LIMIT 1))`
/** 智能集合点进去看的是哪些照片(和前端 pins.ts 的条件一致) */
const PIN_WHERE: Record<string, { sql: string; args: (string | number)[] }> = {
  favorites: { sql: 'archived = 0 AND favorite = 1', args: [] },
  videos: { sql: `archived = 0 AND kind = 'video'`, args: [] },
  screenshots: { sql: 'archived = 0 AND category = ?2', args: [SCREENSHOT_CATEGORY] },
  live: { sql: `archived = 0 AND kind = 'live'`, args: [] },
  archive: { sql: 'archived = 1', args: [] },
  selfies: { sql: 'archived = 0 AND selfie = 1', args: [] },
  screenRecordings: { sql: 'archived = 0 AND category = ?2', args: [SCREEN_RECORDING_CATEGORY] },
  documents: { sql: 'archived = 0 AND category = ?2', args: [DOC_CATEGORY] },
  // 文档子类:archived 前加 + 让 SQLite 不走 archived 索引(那样要扫全库几千行),改从 asset_doc_kinds 的 kind 索引出发,只读这一类的几十上百行
  receipts: { sql: `+archived = 0 AND id IN (SELECT asset_id FROM asset_doc_kinds WHERE kind = 'receipt')`, args: [] },
  handwriting: { sql: `+archived = 0 AND id IN (SELECT asset_id FROM asset_doc_kinds WHERE kind = 'handwriting')`, args: [] },
  illustrations: { sql: `+archived = 0 AND id IN (SELECT asset_id FROM asset_doc_kinds WHERE kind = 'illustration')`, args: [] },
  qrCodes: { sql: `+archived = 0 AND id IN (SELECT asset_id FROM asset_doc_kinds WHERE kind = 'qrcode')`, args: [] },
}
/** 固定入口 → 封面取哪一张:自己选过封面(pins.cover_id,?1)且这张还符合条件就用它,否则用符合条件的照片里拍摄时间最新的(点进去看到的第一张)。
 *  albums = 所有相册集页,封面是最近修改的相册集的封面;map = 地图页 */
const PIN_COVER: Record<string, { sql: string; args: (string | number)[] }> = {
  ...Object.fromEntries(
    Object.entries(PIN_WHERE).map(([id, w]) => [
      id,
      { sql: `SELECT COALESCE((SELECT id FROM assets WHERE id = ?1 AND ${w.sql}), (SELECT id FROM assets WHERE ${w.sql} ORDER BY taken_at DESC, id LIMIT 1)) AS id`, args: w.args },
    ]),
  ),
  albums: {
    sql: `SELECT COALESCE((SELECT id FROM assets WHERE id = al.cover_asset_id), (SELECT asset_id FROM album_assets WHERE album_id = al.id ORDER BY rowid LIMIT 1)) AS id
      FROM albums al ORDER BY al.updated_at DESC, al.created_at DESC, al.id LIMIT 1`,
    args: [],
  },
  // mediaTypes / utilities = Collections 的 Media Types / Utilities 列表页:封面是最新的一段视频 / 一张文档
  mediaTypes: {
    sql: `SELECT id FROM assets WHERE archived = 0 AND kind = 'video' ORDER BY taken_at DESC LIMIT 1`,
    args: [],
  },
  utilities: {
    sql: `SELECT id FROM assets WHERE archived = 0 AND category = '${DOC_CATEGORY}' ORDER BY taken_at DESC LIMIT 1`,
    args: [],
  },
  // recentlyViewed = 最近查看,封面是最近看的那张
  recentlyViewed: {
    sql: 'SELECT a.id FROM asset_usage u CROSS JOIN assets a ON a.id = u.asset_id WHERE u.viewed_at IS NOT NULL AND a.archived = 0 ORDER BY u.viewed_at DESC LIMIT 1', // CROSS JOIN:沿 idx_asset_usage_viewed 从最近看的出发,不扫 assets
    args: [],
  },
  // map = 地图页,封面是最新一张有位置的照片(走 idx_assets_geo,只读一行)
  map: {
    sql: 'SELECT id FROM assets INDEXED BY idx_assets_geo WHERE geo_lat IS NOT NULL AND archived = 0 ORDER BY taken_at DESC LIMIT 1',
    args: [],
  },
  // Collections 的几个列表页:People(排第一的人,封面按人脸框裁,见 readPins)、Trips(最近一次旅行)、Memories(最新上架的回忆)、
  // Featured Photos(最新加进精选的一张)、Recent Days(最近一张参与精选的照片)
  people: {
    sql: `SELECT ${FACE_CROP_COLS} FROM people p CROSS JOIN faces f ON f.id = p.cover_face_id CROSS JOIN assets a ON a.id = f.asset_id
      WHERE p.kind = 'person' AND p.visibility != 'hidden' AND p.photo_count > 0 AND (p.is_me = 1 OR p.name IS NOT NULL OR p.visibility = 'favorite')
      ORDER BY p.is_me DESC, p.visibility = 'favorite' DESC, p.rank DESC LIMIT 1`,
    args: [],
  },
  trips: { sql: `SELECT cover_id AS id FROM trips WHERE status = 'trip' AND cover_id IS NOT NULL ORDER BY start_day DESC LIMIT 1`, args: [] },
  memories: { sql: `SELECT ${MEMORY_SHOWN_COVER} AS id FROM memories m WHERE m.status = 'shown' ORDER BY m.shown_at DESC LIMIT 1`, args: [] },
  featured: { sql: 'SELECT f.asset_id AS id FROM featured f CROSS JOIN assets a ON a.id = f.asset_id WHERE f.removed = 0 AND +a.archived = 0 ORDER BY f.added_at DESC LIMIT 1', args: [] },
  recentDays: {
    sql: 'SELECT a.id FROM assets a CROSS JOIN asset_derived d ON d.asset_id = a.id WHERE a.archived = 0 AND d.eligible = 1 AND d.is_rep = 1 ORDER BY a.taken_at DESC LIMIT 1',
    args: [],
  },
}
/** 一个人 / 一次旅行 / 一条回忆 / Recent Days 的某一天也能固定:'person:' + 人物 id、'trip:' + 旅行 id、'memory:' + 回忆 id、'day:' + 逻辑日编号 */
const PIN_ITEMS = ['person:', 'trip:', 'memory:', 'day:']
const pinIdOk = (x: unknown) =>
  typeof x === 'string' && (!!PIN_COVER[x] || [PIN_ALBUM, ...PIN_ITEMS].some((k) => x.startsWith(k) && x.length > k.length))
/** 同一个地方去过几次(标题重名,uses = 同名的旅行数):标题后面带上年月,"成都 · 2024年7月" */
const tripTitle = (title: string | null, uses: number, startDay: number) => {
  if (!title || uses < 2) return title
  const d = new Date(startDay * DAY_MS + DAY_START_MS) // taken_at 是墙上时间
  return `${title} · ${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月`
}

// Recent Days 每天一张的摘要(首页那一排、固定在 Pinned 里的某一天共用)。照片:taken_at 在 [?1, ?3) 里、没归档的;?2 = CLIP 模型
const DAY_ROWS_SQL = `SELECT a.id, a.taken_at, a.kind, a.category, a.location, d.eligible, d.is_rep, d.photo_score, d.place_inferred, (x.asset_id IS NOT NULL) AS analyzed
  FROM assets a LEFT JOIN asset_derived d ON d.asset_id = a.id LEFT JOIN asset_analysis x ON x.asset_id = a.id AND x.clip_model = ?2
  WHERE a.taken_at >= ?1 AND a.taken_at < ?3 AND a.archived = 0`
const DAY_TAGS_SQL = `SELECT t.asset_id, t.tag FROM asset_tags t WHERE t.tag != '' AND t.asset_id IN (SELECT id FROM assets WHERE taken_at >= ?1 AND taken_at < ?2 AND archived = 0)`
type DayRow = { id: string; taken_at: number; kind: string; category: string | null; location: string | null; eligible: number | null; is_rep: number | null; photo_score: number | null; place_inferred: string | null; analyzed: number }
/** 每天 { day, count(这天没归档的照片数), cover(照片分最高的一张), place(最主要的地点), tag(没有地点时当天最多的标签) },新的在前;没有可看照片的天不给 */
function dayCards(rows: DayRow[], tags: { asset_id: string; tag: string }[], today = Infinity) {
  const tagsOf = new Map<string, string[]>()
  for (const t of tags) tagsOf.set(t.asset_id, [...(tagsOf.get(t.asset_id) ?? []), t.tag])
  const byDay = new Map<number, DayRow[]>()
  for (const r of rows) {
    const day = logicalDay(r.taken_at)
    if (day > today) continue
    byDay.set(day, [...(byDay.get(day) ?? []), r])
  }
  const excluded = (r: DayRow) => !r.category || ['截图', '文档', '录屏'].includes(r.category)
  // 派生过且分析过的按派生结果;否则(刚传的)先按大类
  const shown = (r: DayRow) => (r.kind === 'video' ? r.category !== '录屏' : r.analyzed && r.eligible !== null ? r.eligible === 1 && r.is_rep === 1 : !excluded(r))
  const top = (counts: Map<string, number>) => [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  return [...byDay]
    .sort((a, b) => b[0] - a[0])
    .flatMap(([day, all]) => {
      const picks = all.filter(shown)
      if (!picks.length) return []
      // 封面:照片分最高的;都没分(刚传的、视频)取最新的
      const cover = [...picks].sort((a, b) => (b.photo_score ?? -1) - (a.photo_score ?? -1) || b.taken_at - a.taken_at)[0]
      const places = new Map<string, number>()
      const tagCount = new Map<string, number>()
      for (const r of picks) {
        const loc = parseLocation(r.location) ?? parseLocation(r.place_inferred)
        const name = loc?.district ?? loc?.place ?? loc?.province ?? loc?.country
        if (name) places.set(name, (places.get(name) ?? 0) + 1)
        for (const t of tagsOf.get(r.id) ?? []) tagCount.set(t, (tagCount.get(t) ?? 0) + 1)
      }
      const place = top(places)
      return [{ day, count: all.length, cover: coverOf(cover.id), place, tag: place ? null : top(tagCount) }]
    })
}

// Collections 首页的 Featured Photos 和 Recent Days(第 7、8 节)。today=前端算的今天的逻辑日编号(按手机的时区;不传按 +8)。
// featured:精选队列最新的 12 张(首页那一排;点进去是 featured=1 的整个网格)。
// days:最近 30 个逻辑日里有可看照片的,每天 { day, count(这天没归档的照片数), cover(照片分最高的一张), place(最主要的地点), tag(没有地点时当天最多的标签) },新的在前。
// 可看的照片:参与精选的每组代表、视频;还没分析或还没派生的,只要大类不是截图 / 文档 / 录屏(还没分类的先不算)就先算上(第 8 节"不等分析")
app.get('/api/collections/highlights', async (c) => {
  const db = c.env.photogallery_d1
  const todayRaw = Number(c.req.query('today'))
  const today = Number.isInteger(todayRaw) && Math.abs(todayRaw - todayDay()) <= 2 ? todayRaw : todayDay()
  const lo = (today - 29) * DAY_MS + DAY_START_MS
  try {
    const [feat, rows, tags, tripRows, memRows] = await db.batch([
      db.prepare(`SELECT ${ASSET_COLUMNS} FROM (SELECT asset_id, added_at FROM featured WHERE removed = 0 ORDER BY added_at DESC LIMIT 30) f CROSS JOIN assets ON assets.id = f.asset_id WHERE +archived = 0 ORDER BY f.added_at DESC LIMIT 12`),
      db.prepare(DAY_ROWS_SQL).bind(lo, CONFIG.ANALYSIS_CLIP_MODEL, Number.MAX_SAFE_INTEGER),
      db.prepare(DAY_TAGS_SQL).bind(lo, Number.MAX_SAFE_INTEGER),
      // 旅行中就出现(9.4),之后随新照片更新
      db.prepare(`SELECT id, start_day, end_day, status, title, photo_count, cover_id, ongoing FROM trips WHERE status != 'hidden' ORDER BY start_day DESC`),
      // 在架的回忆(上架不满 30 天,收藏的一直在,取消固定的从取消时起再留 30 天),新上的在前。封面被归档 / 删掉了换成还在的第一张
      db
        .prepare(`SELECT m.id, m.type, m.title, m.subtitle, m.start_day, m.end_day, m.favorite, ${MEMORY_SHOWN_COVER} AS cover
          FROM memories m WHERE m.status = 'shown' AND (m.shown_at > ?1 OR m.favorite = 1 OR m.unpinned_at > ?1) ORDER BY m.shown_at DESC`)
        .bind(Date.now() - M.SHELF_DAYS * DAY_MS),
    ])
    type TripRow = { id: string; start_day: number; end_day: number; status: string; title: string | null; photo_count: number; cover_id: string | null; ongoing: number }
    // 同一个地方去过几次(标题重名):标题后面带上年月,"成都 · 2024年7月"
    const titleUses = new Map<string, number>()
    for (const t of tripRows.results as TripRow[]) if (t.title && t.status === 'trip') titleUses.set(t.title, (titleUses.get(t.title) ?? 0) + 1)
    const withMonth = (t: TripRow) => tripTitle(t.title, t.title ? (titleUses.get(t.title) ?? 0) : 0, t.start_day)
    const trips = (tripRows.results as TripRow[]).map((t) => ({ id: t.id, start: t.start_day, end: t.end_day, status: t.status, title: withMonth(t), count: t.photo_count, cover: t.cover_id ? coverOf(t.cover_id) : null, ongoing: t.ongoing === 1 }))
    const days = dayCards(rows.results as DayRow[], tags.results as { asset_id: string; tag: string }[], today)
    c.header('Cache-Control', 'private, max-age=60')
    type MemRow = { id: string; type: string; title: string; subtitle: string | null; start_day: number; end_day: number; favorite: number; cover: string | null }
    const memories = (memRows.results as MemRow[]).filter((m) => m.cover).map((m) => ({ id: m.id, type: m.type, title: m.title, subtitle: m.subtitle, start: m.start_day, end: m.end_day, favorite: m.favorite === 1, cover: coverOf(m.cover) }))
    return c.json({ success: true, today, featured: (feat.results as AssetRow[]).map(toItem), days, trips, memories })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// Utilities / Media Types 列表页每一项的张数:{ counts: { favorites: 12, selfies: 60, recentlyViewed: 3, map: 900, … } }
app.get('/api/collections/counts', async (c) => {
  try {
    const db = c.env.photogallery_d1
    // 各项张数由触发器维护(asset_counts,0040,12.1 第 4 条),只读十几行;文档子类的 key 是 'kind:' + 子类
    const [stored, recent] = await db.batch([
      db.prepare('SELECT key, n FROM asset_counts'),
      db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE +archived = 0 AND id IN ${RECENT_VIEWED}`), // 从最近看的 1000 张出发逐张查(+archived:不走 archived 索引扫全库)
    ])
    const byKey = new Map((stored.results as { key: string; n: number }[]).map((r) => [r.key, r.n]))
    const KIND_KEY: Record<string, string> = { receipts: 'kind:receipt', handwriting: 'kind:handwriting', illustrations: 'kind:illustration', qrCodes: 'kind:qrcode' }
    const counts: Record<string, number> = Object.fromEntries(Object.keys(PIN_WHERE).map((id) => [id, Math.max(0, byKey.get(KIND_KEY[id] ?? id) ?? 0)]))
    counts.recentlyViewed = (recent.results as { n: number }[])[0]?.n ?? 0
    counts.map = Math.max(0, byKey.get('map') ?? 0)
    return c.json({ success: true, counts })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/** 当前固定的集合,按顺序。固定入口:{ id, cover };相册集:{ id: 'album:…', album: 和 /api/albums 里一样的一项 }(相册集已经不在的跳过);
 *  一个人 / 一次旅行 / 一条回忆:{ id, person | trip | memory: 和 People、Trips、Memories 里一样的一项 }。
 *  人隐藏了、旅行删掉了就不显示;回忆不管还在不在架上、删没删都照样显示(固定了就一直留着,见 runMemories) */
async function readPins(db: D1Database) {
  const { results: rows } = await db.prepare('SELECT id, cover_id FROM pins ORDER BY position, id').all<{ id: string; cover_id: string | null }>()
  const idsOf = (prefix: string) => JSON.stringify(rows.filter((r) => r.id.startsWith(prefix)).map((r) => r.id.slice(prefix.length)))
  const smart = rows.filter((r) => PIN_COVER[r.id])
  const pinDays = rows.filter((r) => r.id.startsWith('day:')).map((r) => Number(r.id.slice(4))).filter(Number.isInteger)
  const [albumRes, personRes, tripRes, memoryRes, ...rest] = await db.batch([
    db.prepare(`SELECT al.id, al.name, al.created_at, al.updated_at,
        (SELECT COALESCE(SUM(n), 0) FROM album_month_counts WHERE album_id = al.id AND archived = 0) AS count,
        COALESCE((SELECT id FROM assets WHERE id = al.cover_asset_id),
          (SELECT asset_id FROM album_assets WHERE album_id = al.id ORDER BY rowid LIMIT 1)) AS cover_id
      FROM albums al WHERE al.id IN (SELECT value FROM json_each(?1))`).bind(idsOf(PIN_ALBUM)),
    db.prepare(`SELECT p.id, p.name, p.is_me, p.visibility, p.photo_count AS count, ${FACE_CROP_COLS}
      FROM people p LEFT JOIN faces f ON f.id = p.cover_face_id LEFT JOIN assets a ON a.id = f.asset_id
      WHERE p.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?1)) AND p.visibility != 'hidden'`).bind(idsOf('person:')),
    db.prepare(`SELECT t.id, t.start_day, t.end_day, t.status, t.title, t.photo_count, t.cover_id, t.ongoing,
        (SELECT COUNT(*) FROM trips u WHERE u.status = 'trip' AND u.title = t.title) AS uses
      FROM trips t WHERE t.id IN (SELECT value FROM json_each(?1)) AND t.status != 'hidden'`).bind(idsOf('trip:')),
    db.prepare(`SELECT m.id, m.type, m.title, m.subtitle, m.start_day, m.end_day, m.favorite, ${MEMORY_SHOWN_COVER} AS cover
      FROM memories m WHERE m.id IN (SELECT value FROM json_each(?1))`).bind(idsOf('memory:')),
    ...smart.map((r) => db.prepare(PIN_COVER[r.id].sql).bind(...(PIN_WHERE[r.id] ? [r.cover_id] : []), ...PIN_COVER[r.id].args)),
    // 固定的某一天:和 Recent Days 一样的摘要(过了 30 天也照样在)
    ...pinDays.flatMap((d) => {
      const lo = d * DAY_MS + DAY_START_MS
      return [db.prepare(DAY_ROWS_SQL).bind(lo, CONFIG.ANALYSIS_CLIP_MODEL, lo + DAY_MS), db.prepare(DAY_TAGS_SQL).bind(lo, lo + DAY_MS)]
    }),
  ])
  const coverRes = rest.slice(0, smart.length)
  const days = new Map(
    pinDays.map((d, i) => {
      const r = rest[smart.length + 2 * i].results as DayRow[]
      const t = rest[smart.length + 2 * i + 1].results as { asset_id: string; tag: string }[]
      return [String(d), dayCards(r, t)[0] ?? { day: d, count: r.length, cover: coverOf(r[0]?.id ?? null), place: null, tag: null }]
    }),
  )
  type PersonRow = { id: number; name: string | null; is_me: number; visibility: string; count: number; asset_id: string | null; x: number; y: number; w: number; h: number; width: number | null; height: number | null }
  type TripRow = { id: string; start_day: number; end_day: number; status: string; title: string | null; photo_count: number; cover_id: string | null; ongoing: number; uses: number }
  type MemRow = { id: string; type: string; title: string; subtitle: string | null; start_day: number; end_day: number; favorite: number; cover: string | null }
  const albums = new Map((albumRes.results as { id: string; name: string; created_at: number; updated_at: number; count: number; cover_id: string | null }[]).map((r) => [r.id, r]))
  const people = new Map((personRes.results as PersonRow[]).map((r) => [String(r.id), r]))
  const trips = new Map((tripRes.results as TripRow[]).map((r) => [r.id, r]))
  const memories = new Map((memoryRes.results as MemRow[]).map((r) => [r.id, r]))
  // 封面:People 是排第一的人的脸(带人脸框,前端按框裁),其余是一张照片
  const covers = new Map(
    smart.map((r, i) => {
      const row = (coverRes[i].results as ({ id?: string | null } & Partial<PersonRow>)[])[0]
      if (r.id === 'people') return [r.id, row?.asset_id ? { ...coverOf(row.asset_id)!, crop: faceCrop(row as Parameters<typeof faceCrop>[0]) } : null]
      return [r.id, coverOf(row?.id ?? null)]
    }),
  )
  const pins: ({ id: string } & Record<string, unknown>)[] = []
  for (const { id } of rows) {
    const key = id.slice(id.indexOf(':') + 1)
    if (PIN_COVER[id]) pins.push({ id, cover: covers.get(id) ?? null })
    else if (id.startsWith(PIN_ALBUM)) {
      const r = albums.get(key)
      if (r) pins.push({ id, album: { id: r.id, name: r.name, count: r.count, createdAt: r.created_at, updatedAt: r.updated_at, cover: coverOf(r.cover_id) } })
    } else if (id.startsWith('person:')) {
      const r = people.get(key)
      if (r) pins.push({ id, person: { id: r.id, name: r.name, isMe: !!r.is_me, visibility: r.visibility, count: r.count, cover: r.asset_id ? faceCrop(r as Parameters<typeof faceCrop>[0]) : null } })
    } else if (id.startsWith('trip:')) {
      const t = trips.get(key)
      if (t) pins.push({ id, trip: { id: t.id, start: t.start_day, end: t.end_day, status: t.status, title: tripTitle(t.title, t.uses, t.start_day), count: t.photo_count, cover: coverOf(t.cover_id), ongoing: t.ongoing === 1 } })
    } else if (id.startsWith('memory:')) {
      const m = memories.get(key)
      if (m) pins.push({ id, memory: { id: m.id, type: m.type, title: m.title, subtitle: m.subtitle, start: m.start_day, end: m.end_day, favorite: m.favorite === 1, cover: coverOf(m.cover) } })
    } else if (id.startsWith('day:')) {
      const d = days.get(key)
      if (d) pins.push({ id, day: d })
    }
  }
  return pins
}

app.get('/api/pins', async (c) => {
  try {
    return c.json({ success: true, pins: await readPins(c.env.photogallery_d1) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 整体替换固定的集合(增、删、排序都走这一个)。body: { ids: [...] } 按顺序;不认识的固定入口、不存在的相册集报错
app.put('/api/pins', async (c) => {
  const body = await readJson(c)
  const ids = body?.ids
  if (!Array.isArray(ids) || ids.length > 200 || !ids.every(pinIdOk) || new Set(ids).size !== ids.length)
    return c.json({ success: false, error: 'ids 不合法' }, 400)
  const db = c.env.photogallery_d1
  try {
    const albumIds = (ids as string[]).filter((x) => x.startsWith(PIN_ALBUM)).map((x) => x.slice(PIN_ALBUM.length))
    if (albumIds.length) {
      const row = await db.prepare('SELECT COUNT(*) AS n FROM albums WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(albumIds)).first<{ n: number }>()
      if ((row?.n ?? 0) !== albumIds.length) return c.json({ success: false, error: '相册集不存在' }, 404)
    }
    // 留下的只改位置(自己选的封面不丢)
    await db.batch([
      // 取消固定的回忆:从现在起再在 Memories 里留 30 天(删掉的回忆照样不显示)
      db.prepare(`UPDATE memories SET unpinned_at = ?2 WHERE 'memory:' || id IN (SELECT id FROM pins WHERE id LIKE 'memory:%') AND 'memory:' || id NOT IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(ids), Date.now()),
      db.prepare('DELETE FROM pins WHERE id NOT IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids)),
      ...(ids as string[]).map((id, i) => db.prepare('INSERT INTO pins (id, position) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET position = excluded.position').bind(id, i)),
      // 固定的旅行当成你确认过的(src = user):以后重算旅行时按日期重叠接着用这一条,ID 不变,固定不会丢(自动的旅行起止日一变就换 ID)
      db.prepare(`UPDATE trips SET src = 'user' WHERE src = 'auto' AND 'trip:' || id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(ids)),
    ])
    return c.json({ success: true, pins: await readPins(db) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 智能集合的封面(相册集的封面走 /api/albums/cover)。body: { id, assetId };assetId 传 null 恢复默认(最新的一张)。这张必须符合这个集合的条件
app.put('/api/pins/cover', async (c) => {
  const body = await readJson(c)
  const id = body?.id
  const assetId = body?.assetId
  if (typeof id !== 'string' || !PIN_WHERE[id] || (assetId !== null && (typeof assetId !== 'string' || !assetId)))
    return c.json({ success: false, error: '需要 id(智能集合),以及 assetId(传 null 表示恢复默认封面)' }, 400)
  const db = c.env.photogallery_d1
  try {
    if (assetId !== null) {
      const w = PIN_WHERE[id]
      const ok = await db.prepare(`SELECT 1 FROM assets WHERE id = ?1 AND ${w.sql}`).bind(assetId, ...w.args).first()
      if (!ok) return c.json({ success: false, error: '这张照片不在这个集合里' }, 400)
    }
    const r = await db.prepare('UPDATE pins SET cover_id = ?2 WHERE id = ?1').bind(id, assetId).run()
    if (!r.meta.changes) return c.json({ success: false, error: '没有固定这个集合' }, 404)
    return c.json({ success: true, pins: await readPins(db) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 相册集里的照片列表,翻页方式同 /api/photos。参数:albumId;cursor、limit;
// view=home(默认,不含已归档的,和瀑布流一样)/ favorite(只看收藏的,不含已归档的)/ archived(只看已归档的);
// q(搜索框原文:日期、标签 / 大类 / 地点的前缀)、types、hideScreenshots 同 /api/photos;order=asc 按拍摄时间从旧到新(默认从新到旧)。
// 第一页(不带 cursor)额外返回 total:当前筛选条件下相册里一共多少张
const ALBUM_VIEWS = ['home', 'favorite', 'archived']
app.get('/api/albums/photos', async (c) => {
  const albumId = c.req.query('albumId')
  if (!albumId) return c.json({ success: false, error: '缺少 albumId' }, 400)
  const view = c.req.query('view') ?? 'home'
  if (!ALBUM_VIEWS.includes(view)) return c.json({ success: false, error: 'view 不合法' }, 400)
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || CONFIG.PAGE_SIZE_DEFAULT, 1), CONFIG.PAGE_SIZE_MAX)
  const cursorRaw = c.req.query('cursor')
  const cursor = parseCursor(cursorRaw)
  if (cursorRaw && !cursor) return c.json({ success: false, error: 'cursor 不合法' }, 400)
  const asc = c.req.query('order') === 'asc'
  const db = c.env.photogallery_d1
  let album: { id: string; name: string } | null
  try {
    album = await db.prepare('SELECT id, name FROM albums WHERE id = ?1').bind(albumId).first<{ id: string; name: string }>()
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
  if (!album) return c.json({ success: false, error: '相册集不存在' }, 404)
  const args: (string | number)[] = [albumId]
  const arg = (v: string | number) => `?${args.push(v)}`
  const where = ['id IN (SELECT asset_id FROM album_assets WHERE album_id = ?1)']
  // 和 /api/photos 的 view 一致:home(默认)不含已归档的;favorite = 收藏的(不含已归档的);archived = 只看已归档的
  // + :别让它按 archived 索引把全部照片扫一遍再挑相册里的,先从 album_assets 取这几张
  where.push(view === 'archived' ? '+archived = 1' : '+archived = 0')
  if (view === 'favorite') where.push('favorite = 1')
  addTypeFilters(c, where, arg)
  addSearchFilter(c, where, arg)
  // 总数:只用筛选条件(不含游标和 limit)。绑定的参数个数必须和占位符一致,所以趁游标还没加进去先留一份
  const totalSql = `SELECT COUNT(*) AS n FROM assets WHERE ${where.join(' AND ')}`
  const totalArgs = [...args]
  if (cursor) {
    const t = arg(cursor.takenAt)
    const i = arg(cursor.id)
    where.push(asc ? `taken_at >= ${t} AND (taken_at > ${t} OR id > ${i})` : `taken_at <= ${t} AND (taken_at < ${t} OR id > ${i})`)
  }
  try {
    const listSql = `SELECT ${ASSET_COLUMNS} FROM assets WHERE ${where.join(' AND ')} ORDER BY taken_at ${asc ? 'ASC' : 'DESC'}, id ASC LIMIT ${arg(limit + 1)}`
    const { results } = await db.prepare(listSql).bind(...args).all<AssetRow>()
    const page = results.slice(0, limit)
    const last = page[page.length - 1]
    const body = { success: true as const, album, items: page.map(toItem), nextCursor: results.length > limit && last ? makeCursor(last.taken_at, last.id) : null }
    if (cursor) return c.json(body)
    const row = await db.prepare(totalSql).bind(...totalArgs).first<{ n: number }>()
    return c.json({ ...body, total: row?.n ?? 0 })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// ---------------------------------------------------------------------------
// 时间线(按位置加载):瀑布流可以从任意位置开始显示,往上往下都按需加载。
// 先取每个月有多少张(buckets),前端就知道整条时间线有多长、每一张排第几、每个月从第几张开始;
// 再按"某个月 + 月内第几张"取一段(slice),以及查某张照片在当前条件下排第几(locate)。
// /api/photos/* 和 /api/albums/photos/* 各一套,筛选参数分别和 /api/photos、/api/albums/photos 相同
// ---------------------------------------------------------------------------

const MONTH_SQL = `strftime('%Y-%m', taken_at / 1000, 'unixepoch')`

/** 'YYYY-MM' -> 这个月的 [开始, 结束) 毫秒(UTC,和 taken_at 的约定一致);格式不对返回 null */
function monthRange(m: string | undefined): [number, number] | null {
  const hit = /^(\d{4})-(\d{2})$/.exec(m ?? '')
  if (!hit) return null
  const y = Number(hit[1])
  const mo = Number(hit[2])
  if (mo < 1 || mo > 12) return null
  return [Date.UTC(y, mo - 1, 1), Date.UTC(y, mo, 1)]
}

/** 相册里照片的筛选条件(和 /api/albums/photos 一致)。参数不对返回 'bad',相册不存在返回 null */
async function albumFilter(c: QueryCtx & { env: Bindings }): Promise<PhotoFilter | null | 'bad'> {
  const albumId = c.req.query('albumId')
  const view = c.req.query('view') ?? 'home'
  if (!albumId || !ALBUM_VIEWS.includes(view)) return 'bad'
  const album = await c.env.photogallery_d1.prepare('SELECT id FROM albums WHERE id = ?1').bind(albumId).first()
  if (!album) return null
  const args: (string | number)[] = [albumId]
  const arg = (v: string | number) => `?${args.push(v)}`
  const where = ['id IN (SELECT asset_id FROM album_assets WHERE album_id = ?1)']
  // + :别让它按 archived 索引把全部照片扫一遍再挑相册里的,先从 album_assets 取这几张
  where.push(view === 'archived' ? '+archived = 1' : '+archived = 0')
  if (view === 'favorite') where.push('favorite = 1')
  addTypeFilters(c, where, arg)
  addSearchFilter(c, where, arg)
  return { where, args, arg, asc: c.req.query('order') === 'asc', added: c.req.query('order') === 'added' ? ADDED_ALBUM : null }
}

// 每月张数能不能直接读计数表(month_counts / album_month_counts,见 migrations/0013):只带 view、types、hideScreenshots(以及主页的 archived=1)时可以;
// 带搜索、地点、标签、大类、人物、notInAlbum 时不行,返回 null,照常现数。条件和 photoFilter / albumFilter 一一对应
function countedFilter(c: QueryCtx, albumId: string | null): { table: string; where: string[]; args: (string | number)[] } | null {
  if (['q', 'tag', 'category', 'docKind', 'country', 'province', 'place', 'person', 'trip', 'memory'].some((k) => c.req.query(k)) || ['noLocation', 'notInAlbum', 'selfie', 'recent', 'featured'].some((k) => c.req.query(k) === '1') || c.req.query('day')) return null
  const view = c.req.query('view') ?? 'home'
  const where: string[] = []
  const args: (string | number)[] = []
  if (albumId) where.push(`album_id = ?${args.push(albumId)}`)
  if (view === 'archived') where.push('archived = 1')
  else if (albumId || view === 'favorite' || c.req.query('archived') !== '1') where.push('archived = 0')
  if (view === 'favorite' || c.req.query('favorite') === '1') where.push('favorite = 1')
  const types = (c.req.query('types') ?? '').split(',').filter((t) => ['photo', 'live', 'video', 'screenshot'].includes(t))
  if (types.length) {
    const parts = types.map((t) => (t === 'screenshot' ? 'screenshot = 1' : `kind = '${t}'`))
    where.push(`(${parts.join(' OR ')})`)
  }
  if (c.req.query('hideScreenshots') === '1') where.push('screenshot = 0')
  return { table: albumId ? 'album_month_counts' : 'month_counts', where, args }
}

function timelineRoutes(
  prefix: string,
  filterOf: (c: QueryCtx & { env: Bindings }) => Promise<PhotoFilter | null | 'bad'>,
  countedOf: (c: QueryCtx) => ReturnType<typeof countedFilter>,
) {
  const run = async (c: Context<{ Bindings: Bindings }>, body: (f: PhotoFilter, db: D1Database) => Promise<Record<string, unknown>>) => {
    try {
      const f = await filterOf(c)
      if (f === 'bad') return c.json({ success: false, error: '参数不合法' }, 400)
      if (!f) return c.json({ success: false, error: '相册集不存在' }, 404)
      return c.json({ success: true, ...(await body(f, c.env.photogallery_d1)) })
    } catch (error) {
      return c.json({ success: false, error: String(error) }, 500)
    }
  }

  // 每个月多少张,按当前排序方向排好:[{ month: 'YYYY-MM', count }]。
  // 不让浏览器缓存:前端用它核对加载到的照片,读到旧数据会对不上
  app.get(`${prefix}/buckets`, (c) =>
    run(c, async ({ where, args, asc, added }, db) => {
      // 能读计数表就读计数表(每月几行),不用把符合条件的照片全数一遍
      const counted = countedOf(c)
      if (added) {
        // 按加入先后排:不分月,整条时间线一个桶
        const row = counted
          ? await db.prepare(`SELECT SUM(n) AS n FROM ${counted.table} ${whereSql(counted.where)}`).bind(...counted.args).first<{ n: number | null }>()
          : await db.prepare(`SELECT COUNT(*) AS n FROM assets ${whereSql(where)}`).bind(...args).first<{ n: number | null }>()
        const n = row?.n ?? 0
        return { buckets: n > 0 ? [{ month: ADDED_BUCKET, count: n }] : [] }
      }
      if (counted) {
        const { results } = await db
          .prepare(`SELECT month, SUM(n) AS count FROM ${counted.table} ${whereSql(counted.where)} GROUP BY month HAVING SUM(n) > 0 ORDER BY month ${asc ? 'ASC' : 'DESC'}`)
          .bind(...counted.args)
          .all<{ month: string; count: number }>()
        return { buckets: results }
      }
      const { results } = await db
        .prepare(`SELECT ${MONTH_SQL} AS month, COUNT(*) AS count FROM assets ${whereSql(where)} GROUP BY month ORDER BY month ${asc ? 'ASC' : 'DESC'}`)
        .bind(...args)
        .all<{ month: string; count: number }>()
      return { buckets: results }
    }),
  )

  // 从某个月(month=YYYY-MM)的第 skip 张开始(按当前排序),取 limit 张;这个月不够会接着取后面月份的
  app.get(`${prefix}/slice`, (c) =>
    run(c, async ({ where, args, arg, asc, added }, db) => {
      const skip = Math.max(0, parseInt(c.req.query('skip') ?? '') || 0)
      const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || CONFIG.PAGE_SIZE_DEFAULT, 1), CONFIG.PAGE_SIZE_MAX)
      if (!added) {
        const range = monthRange(c.req.query('month'))
        if (!range) throw new Error('month 格式应为 YYYY-MM')
        where.push(asc ? `taken_at >= ${arg(range[0])}` : `taken_at < ${arg(range[1])}`)
      }
      const order = added ? `${added.sort} DESC, taken_at DESC, id ASC` : `taken_at ${asc ? 'ASC' : 'DESC'}, id ASC`
      const { results } = await db
        .prepare(`SELECT ${ASSET_COLUMNS} FROM assets ${whereSql(where)} ORDER BY ${order} LIMIT ${arg(limit)} OFFSET ${arg(skip)}`)
        .bind(...args)
        .all<AssetRow>()
      return { items: results.map(toItem) }
    }),
  )

  // 查位置。ids=a,b,c(按优先级,最多 50 个):返回第一张在当前条件里的照片 { hit: { id, month, before } },都不在返回 hit: null。
  // time=毫秒:返回 { month, before }。before = 这个月里排在它前面的张数(前端加上前面各月的张数就是它的位置)
  app.get(`${prefix}/locate`, (c) =>
    run(c, async ({ where, args, asc, added }, db) => {
      const ids = (c.req.query('ids') ?? '').split(',').filter(Boolean).slice(0, 50)
      const n0 = args.length
      const p = (k: number) => `?${n0 + k}`
      if (added) {
        // 按加入先后排:只有一个桶,before = 排在它前面的张数(加入得更晚的,同时加入的按拍摄时间从新到旧)
        if (!ids.length) return { month: ADDED_BUCKET, before: 0 }
        const marks = ids.map((_, i) => p(i + 1)).join(',')
        const { results } = await db
          .prepare(`WITH pick AS MATERIALIZED (SELECT * FROM assets WHERE id IN (${marks})) SELECT id, taken_at, ${added.key} AS k FROM pick AS assets ${whereSql(where)}`)
          .bind(...args, ...ids)
          .all<{ id: string; taken_at: number; k: number }>()
        const found = new Map(results.map((r) => [r.id, r]))
        const id = ids.find((x) => found.has(x))
        if (!id) return { hit: null }
        const r = found.get(id)!
        const row = await db
          .prepare(`SELECT COUNT(*) AS n FROM assets ${whereSql([...where, `(${added.key} > ${p(1)} OR (${added.key} = ${p(1)} AND (taken_at > ${p(2)} OR (taken_at = ${p(2)} AND id < ${p(3)}))))`])}`)
          .bind(...args, r.k, r.taken_at, id)
          .first<{ n: number }>()
        return { hit: { id, month: ADDED_BUCKET, before: row?.n ?? 0 } }
      }
      const beforeIn = async (t: number, id: string | null) => {
        const month = new Date(t).toISOString().slice(0, 7)
        const [lo, hi] = monthRange(month)!
        const cmp = asc ? '<' : '>'
        const cond = id === null ? `taken_at ${cmp} ${p(3)}` : `(taken_at ${cmp} ${p(3)} OR (taken_at = ${p(3)} AND id < ${p(4)}))`
        const row = await db
          .prepare(`SELECT COUNT(*) AS n FROM assets ${whereSql([...where, `taken_at >= ${p(1)}`, `taken_at < ${p(2)}`, cond])}`)
          .bind(...args, lo, hi, t, ...(id === null ? [] : [id]))
          .first<{ n: number }>()
        return { month, before: row?.n ?? 0 }
      }
      if (ids.length) {
        const marks = ids.map((_, i) => p(i + 1)).join(',')
        const { results } = await db
          // 先按主键取出这几张(MATERIALIZED 防止被展开),再套筛选条件;直接写在一起时查询规划器会挑 (archived, …) 索引,扫几千行
          .prepare(`WITH pick AS MATERIALIZED (SELECT * FROM assets WHERE id IN (${marks})) SELECT id, taken_at FROM pick AS assets ${whereSql(where)}`)
          .bind(...args, ...ids)
          .all<{ id: string; taken_at: number }>()
        const found = new Map(results.map((r) => [r.id, r.taken_at]))
        const id = ids.find((x) => found.has(x))
        if (!id) return { hit: null }
        return { hit: { id, ...(await beforeIn(found.get(id)!, id)) } }
      }
      const t = Number(c.req.query('time'))
      if (!c.req.query('time') || !Number.isFinite(t)) throw new Error('需要 ids 或 time')
      return await beforeIn(t, null)
    }),
  )
}

timelineRoutes('/api/photos', async (c) => (VIEWS.includes(c.req.query('view') ?? 'home') ? photoFilter(c) : 'bad'), (c) => countedFilter(c, null))
timelineRoutes('/api/albums/photos', albumFilter, (c) => countedFilter(c, c.req.query('albumId') ?? null))

// ---------------------------------------------------------------------------
// 网页上传
// ---------------------------------------------------------------------------

// 网页上传单个图片或视频。请求体就是文件内容,文件名用查询参数 filename 传;date(YYYY-MM-DD)可选,指定归到哪一天。filename 以 .zip 结尾时按压缩包处理
app.post('/api/upload', async (c) => {
  if (/\.zip$/i.test(c.req.query('filename') ?? '')) return uploadArchive(c)
  const type = uploadType(c.req.query('filename') ?? '')
  if (!type) return c.json({ success: false, error: '不支持的文件类型' }, 415)
  const dateParam = c.req.query('date')
  const date = dateParam ? parseDateParam(dateParam) : parseDateParam(todayLocal(CONFIG.VIDEO_UTC_OFFSET_MINUTES))
  if (!date) return c.json({ success: false, error: 'date 格式应为 YYYY-MM-DD' }, 400)
  const length = Number(c.req.header('Content-Length'))
  if (!Number.isFinite(length) || length <= 0 || !c.req.raw.body) return c.json({ success: false, error: '文件内容为空' }, 400)
  if (length > CONFIG.UPLOAD_MAX_BYTES) return c.json({ success: false, error: `文件超过 ${CONFIG.UPLOAD_MAX_BYTES / 1024 / 1024}MB 上限` }, 413)
  try {
    const key = `${uploadPrefix(date)}${await claimSeq(c.env, date)}.${type.ext}`
    const { readable, writable } = new FixedLengthStream(length)
    const piping = c.req.raw.body.pipeTo(writable)
    const [created] = await Promise.all([safePut(c.env, key, readable, type.contentType), piping])
    if (!created) return c.json({ success: false, error: '文件名被占用,请重试' }, 409)
    await sendJobs(c.env, [{ type: 'ingest', target: key }])
    return c.json({ success: true, id: parseKey(key)?.id, key, status: 'processing' }, 201)
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 上传 zip 压缩包,里面的图片和视频(含文件夹里的 Live Photo)一起入库。请求体就是 zip 文件内容
app.post('/api/upload/zip', (c) => uploadArchive(c))

async function uploadArchive(c: any) {
  const length = Number(c.req.header('Content-Length'))
  if (!Number.isFinite(length) || length <= 0 || !c.req.raw.body) return c.json({ success: false, error: '文件内容为空' }, 400)
  if (length > CONFIG.ZIP_MAX_BYTES) return c.json({ success: false, error: `压缩包超过 ${CONFIG.ZIP_MAX_BYTES / 1024 / 1024}MB 上限,请拆成多个压缩包上传` }, 413)
  const batch = crypto.randomUUID()
  const stagedKeys: string[] = []
  try {
    // 边解压边放进暂存区
    await stageZip(c.req.raw.body, async (segs, data, contentType) => {
      const key = inboxKey(batch, segs)
      if (await safePut(c.env, key, data, contentType)) stagedKeys.push(key)
    })
  } catch (error) {
    await deleteKeys(c.env.R2_BUCKET, stagedKeys).catch(() => {}) // 中途失败,已放进暂存区的文件一并清掉
    if (error instanceof ZipLimitError) return c.json({ success: false, error: error.message }, 413)
    if (error instanceof ZipFormatError) return c.json({ success: false, error: error.message }, 415)
    if (error instanceof ZipCorruptError) return c.json({ success: false, error: error.message }, 400)
    return c.json({ success: false, error: String(error) }, 500)
  }
  if (!stagedKeys.length) return c.json({ success: false, error: '压缩包里没有支持的图片或视频' }, 400)
  try {
    return c.json({ success: true, batch, staged: stagedKeys.length, queued: await commitBatch(c.env, batch), status: 'processing' }, 201)
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
}

async function commitBatch(env: Bindings, batch: string): Promise<number> {
  const keys = (await listAll(env.R2_BUCKET, `${CONFIG.INBOX_PREFIX}${batch}/`)).map((o) => o.key).filter(isMediaKey)
  await sendJobs(env, keys.map((target) => ({ type: 'ingest' as const, target })))
  return keys.length
}

// ---------------------------------------------------------------------------
// 网页上传(浏览器转换):begin 领序号 → part 传文件 → commit 入库
// 和 /api/upload 的区别:原文件原样存进 Photos/年/月/,缩略图、预览图、转换后的 MP4 由浏览器做好一起传,
// 服务端不再转换;commit 里直接走和扫描入库同一套入库流程,返回时列表里就能看到。
// Live 图:照片和视频两个文件共用一个 id,请求都带 live=1,原文件名带 -live;封面只由照片提供,两半都 commit 后配成一条资产
// ---------------------------------------------------------------------------

/** 网页上传的原文件 key:Photos/年/月/年-月-日-序号(-live).扩展名 */
const webOriginalKey = (id: string, ext: string, live: boolean) => `${CONFIG.R2_PREFIX}${id}${live ? '-live' : ''}.${ext}`

/**
 * 校验上传中的 id:格式正确、序号已发出、还没有入库。通过返回 null,否则返回状态码和中文提示。
 * Live 图允许"已经入库了一半"(先提交的那半),但两半都在了就不能再传
 */
async function checkOpenUpload(env: Bindings, id: string | undefined, live: boolean): Promise<{ status: 400 | 409; error: string } | null> {
  const parsed = parseUploadId(id)
  if (!parsed) return { status: 400, error: 'Invalid upload id' }
  const db = env.photogallery_d1
  if (!(await db.prepare('SELECT 1 FROM id_claims WHERE day = ?1 AND seq = ?2').bind(parsed.day, parsed.seq).first())) return { status: 400, error: 'This upload was not started' }
  const row = await db.prepare('SELECT key_original, key_video FROM assets WHERE id = ?1').bind(id).first<{ key_original: string; key_video: string | null }>()
  if (!row) return null
  const complete = !!row.key_video && row.key_original !== row.key_video
  if (!live || complete) return { status: 409, error: 'This upload has already been added. Please start again.' }
  return null
}

// 网页上传第 1 步:领一个文件序号。ext 是原文件的扩展名(heic、jpg、mov、mp4 等,见第 2 节支持的格式);date(YYYY-MM-DD)可选,指定归到哪一天,默认今天;
// live=1 表示这是 Live 图(照片加视频两个文件共用这个 id)。返回 id 和原文件路径 key,后面的 part、commit 都要带上 id、ext(和 live)
app.post('/api/upload/begin', async (c) => {
  const ext = (c.req.query('ext') ?? '').toLowerCase()
  if (!uploadType(`x.${ext}`)) return c.json({ success: false, error: 'Unsupported file type' }, 415)
  const dateParam = c.req.query('date')
  const date = dateParam ? parseDateParam(dateParam) : parseDateParam(todayLocal(CONFIG.VIDEO_UTC_OFFSET_MINUTES))
  if (!date) return c.json({ success: false, error: 'date must be YYYY-MM-DD' }, 400)
  try {
    const id = `${uploadPrefix(date).slice(CONFIG.R2_PREFIX.length)}${await claimSeq(c.env, date)}`
    return c.json({ success: true, id, key: webOriginalKey(id, ext, c.req.query('live') === '1') }, 201)
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 网页上传第 2 步:传一个文件,请求体就是文件本身。id;part=thumb(缩略图)/preview(预览图)/converted(视频转换后的 MP4,有视频才需要)/original(原文件,原样);
// ext(原文件扩展名,thumb、preview、original 都要带);live=1(Live 图)。缩略图和预览图是 WebP(Safari 兜底时也可能是 JPEG,按内容判断)。
// 请先传 thumb、preview、converted,最后传 original,全部传完再 commit。原文件已存在返回 409
app.put('/api/upload/part', async (c) => {
  const id = c.req.query('id')
  const part = c.req.query('part')
  const live = c.req.query('live') === '1'
  const ext = (c.req.query('ext') ?? '').toLowerCase()
  const bad = await checkOpenUpload(c.env, id, live)
  if (bad) return c.json({ success: false, error: bad.error }, bad.status)
  const length = Number(c.req.header('Content-Length'))
  if (!Number.isFinite(length) || length <= 0 || !c.req.raw.body) return c.json({ success: false, error: 'The file is empty' }, 400)
  const d = derivedKeys(id!)
  try {
    if (part === 'thumb' || part === 'preview') {
      if (length > CONFIG.WEB_COVER_MAX_BYTES) return c.json({ success: false, error: `Image is over ${CONFIG.WEB_COVER_MAX_BYTES / 1024 / 1024} MB` }, 413)
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      const cover = sniffCover(bytes)
      if (!cover) return c.json({ success: false, error: 'Not a valid WebP, JPEG or PNG image' }, 415)
      // 照片(含 Live 的照片)的封面标记为来自照片,和服务端自己转的一样;origin=web 表示是浏览器生成的。普通视频截帧的封面标记为 video
      await putDerived(c.env, d[part], bytes, cover.contentType, { coverSource: isVideoKey(`x.${ext}`) ? 'video' : 'photo', origin: 'web' })
      return c.json({ success: true, width: cover.width, height: cover.height })
    }
    if (length > CONFIG.UPLOAD_MAX_BYTES) return c.json({ success: false, error: `File is over ${CONFIG.UPLOAD_MAX_BYTES / 1024 / 1024} MB. Use a ZIP or r2-drive instead.` }, 413)
    if (part === 'converted') {
      const { readable, writable } = new FixedLengthStream(length)
      const piping = c.req.raw.body.pipeTo(writable)
      await Promise.all([putDerived(c.env, d.video, readable, 'video/mp4'), piping])
      return c.json({ success: true })
    }
    if (part === 'original') {
      const type = uploadType(`x.${ext}`)
      if (!type) return c.json({ success: false, error: 'Unsupported file type' }, 415)
      const key = webOriginalKey(id!, ext, live)
      // 已存在就直接拒绝:不读请求体的话,下面的管道会一直等着,请求就挂住了
      if (await c.env.R2_BUCKET.head(key)) return c.json({ success: false, error: 'File already exists' }, 409)
      const { readable, writable } = new FixedLengthStream(length)
      const piping = c.req.raw.body.pipeTo(writable)
      const created = await safePut(c.env, key, readable, type.contentType)
      if (!created) {
        piping.catch(() => {})
        return c.json({ success: false, error: 'File already exists' }, 409)
      }
      await piping
      return c.json({ success: true, key }, 201)
    }
    return c.json({ success: false, error: 'part must be thumb, preview, converted or original' }, 400)
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 网页上传第 3 步:提交入库。id、ext(原文件扩展名)、live=1(Live 图,照片和视频各提交一次,先后不限);size(可选)是这个原文件的字节数,和桶里的对不上说明没传完整。
// 视频还要求 converted 已经传好。入库走和扫描入库同一套流程(读 EXIF / moov、写 D1、登记打标签和地点任务),因为转换文件已经在了,不会再转换。
// 重复提交同一个文件直接返回已入库的条目。返回 item(和列表里的格式一样)
app.post('/api/upload/commit', async (c) => {
  const id = c.req.query('id')
  const ext = (c.req.query('ext') ?? '').toLowerCase()
  const live = c.req.query('live') === '1'
  if (!uploadType(`x.${ext}`)) return c.json({ success: false, error: 'Unsupported file type' }, 415)
  if (!parseUploadId(id)) return c.json({ success: false, error: 'Invalid upload id' }, 400)
  const env = c.env
  const db = env.photogallery_d1
  const key = webOriginalKey(id!, ext, live)
  const itemOf = async () => {
    const row = await db.prepare(`SELECT ${ASSET_COLUMNS} FROM assets WHERE id = ?1`).bind(id).first<AssetRow>()
    return row ? toItem(row) : null
  }
  try {
    const done = await db.prepare('SELECT key_original, key_video FROM assets WHERE id = ?1').bind(id).first<{ key_original: string; key_video: string | null }>()
    if (done && (done.key_original === key || done.key_video === key)) return c.json({ success: true, id, item: await itemOf() })
    const bad = await checkOpenUpload(env, id, live)
    if (bad) return c.json({ success: false, error: bad.error }, bad.status)

    const bucket = env.R2_BUCKET
    const d = derivedKeys(id!)
    const [head, thumb, preview, video] = await Promise.all([bucket.head(key), bucket.head(d.thumb), bucket.head(d.preview), isVideoKey(key) ? bucket.head(d.video) : Promise.resolve(true)])
    if (!head || !thumb || !preview || !video) return c.json({ success: false, error: 'The upload is incomplete. Please try again.' }, 400)
    const size = Number(c.req.query('size'))
    if (size > 0 && head.size !== size) return c.json({ success: false, error: 'File size mismatch. Please try again.' }, 400)

    await ingestKey(env, key, false)
    const item = await itemOf()
    if (!item) return c.json({ success: false, error: 'Could not add the file. Please try again.' }, 500)
    return c.json({ success: true, id, item }, 201)
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// ---------------------------------------------------------------------------
// 桶、队列的公共小工具
// ---------------------------------------------------------------------------

/** daily:每日流程的一步(target = 步骤名,见 DAILY_STEPS) */
type Job = { type: 'ingest' | 'tag' | 'geo' | 'daily'; target: string }

/** 把任务投进队列。cron=true 表示是每日定时任务投的,失败时会计入"定时任务已重试次数" */
async function sendJobs(env: Bindings, jobs: Job[], cron = false, delaySeconds = 0): Promise<void> {
  for (let i = 0; i < jobs.length; i += 100) {
    await env.photogallery_queue.sendBatch(
      jobs.slice(i, i + 100).map((j) => ({
        ...(delaySeconds ? { delaySeconds } : {}),
        body: { ...(j.type === 'ingest' ? { key: j.target } : j.type === 'daily' ? { type: 'daily', step: j.target } : { type: j.type, id: j.target }), ...(cron ? { cron: true } : {}) },
      })),
    )
  }
}

/** 分页列出某个前缀下的文件(R2 一次最多返回 1000 个),每次给一页 */
async function* listPages(bucket: R2Bucket, prefix: string): AsyncGenerator<R2Object[]> {
  let cursor: string | undefined
  do {
    const listed: R2Objects = await bucket.list({ prefix, limit: 1000, cursor })
    yield listed.objects
    cursor = listed.truncated ? listed.cursor : undefined
  } while (cursor)
}

async function listAll(bucket: R2Bucket, prefix: string): Promise<R2Object[]> {
  const out: R2Object[] = []
  for await (const page of listPages(bucket, prefix)) out.push(...page)
  return out
}

async function deleteKeys(bucket: R2Bucket, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000))
}

type AssetRef = ExistingRow & { id: string }
const originalsOf = (row: ExistingRow): string[] => [...new Set([row.key_original, row.key_video].filter((k): k is string => !!k))]

// ---------- R2 事件通知(唯一的发现途径,不再列整个桶)----------
// r2-drive 桶对 Photos/ 开了事件通知(新建、删除都投进这条队列),每个变化都记下来,后面的活只看这些记录:
// - 新建原文件 → 记进待入库(tasks 'ingest'),今天的转换额度(SCAN_DAILY_LIMIT,守 Images 免费额度)还有就投入库,没有的留给明天的扫描步骤
// - 删掉原文件 → 库里还有资产用它就记成待清理(tasks 'gone'),/api/admin/clean 才真删
// - 新建非媒体文件 / 文件夹标记 → 记成杂物(tasks 'junk'),/api/admin/clean 删
// - _app 里的转换文件被删 → 资产还在就重新转换;程序自己写的转换文件、_inbox(zip 上传自己归位)不管

type R2Event = { action: string; bucket: string; object: { key: string } }
const r2EventOf = (b: any): R2Event | null => (typeof b?.action === 'string' && typeof b?.bucket === 'string' && typeof b?.object?.key === 'string' ? (b as R2Event) : null)
/** 事件来的新文件晚一分钟再入库:网页上传是先传原文件、再写库,等它写完,入库一看已经转换好就直接跳过;实况的照片和视频分开传,等两个都到了再一起入库(才配得上对) */
const EVENT_INGEST_DELAY_S = 60
const keyInUse = (db: D1Database, key: string) => db.prepare('SELECT id, key_original, key_video, width FROM assets WHERE key_original = ?1 OR key_video = ?1').bind(key).first<AssetRef>()

async function handleR2Event(env: Bindings, ev: R2Event) {
  const db = env.photogallery_d1
  const key = ev.object.key
  const deleted = ev.action === 'DeleteObject' || ev.action === 'LifecycleDeletion'
  if (key.startsWith(CONFIG.APP_PREFIX)) {
    if (!deleted) return // 转换文件是程序自己写的
    const info = parseAppKey(key)
    const row = info ? await db.prepare('SELECT id, key_original, key_video, width FROM assets WHERE id = ?1').bind(info.id).first<AssetRef>() : null
    if (!info || !row) return // 资产已经删了(removeAssets 先删记录再删转换文件)
    const { photo, video } = halves(row)
    const src = info.dir === 'video' ? video : (photo ?? video)
    if (src) await enqueueIngest(env, [src], EVENT_INGEST_DELAY_S)
    return
  }
  if (key.startsWith(CONFIG.INBOX_PREFIX) || key === CONFIG.R2_PREFIX) return
  if (!isMediaKey(key)) {
    // 杂物(.DS_Store、.AAE、空文件夹标记……):记下来,clean 时删
    await db.prepare(deleted ? "DELETE FROM tasks WHERE type = 'junk' AND target = ?1" : "INSERT OR IGNORE INTO tasks (type, target, created_at) VALUES ('junk', ?1, ?2)").bind(key, ...(deleted ? [] : [Date.now()])).run()
    return
  }
  if (deleted) {
    await db.batch([
      db.prepare("DELETE FROM tasks WHERE type = 'ingest' AND target = ?1").bind(key),
      db.prepare("INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'gone', ?1, ?2 WHERE EXISTS (SELECT 1 FROM assets WHERE key_original = ?1 OR key_video = ?1)").bind(key, Date.now()),
    ])
    return
  }
  await db.prepare("DELETE FROM tasks WHERE type = 'gone' AND target = ?1").bind(key).run() // 又传回来了
  if (await keyInUse(db, key)) return // 已经在库里(网页上传的、程序重新转换的)
  await enqueueIngest(env, [key], EVENT_INGEST_DELAY_S)
}

/** 今天还能投几张入库(转换额度按逻辑日算),拿走 want 张里能给的 */
async function takeIngestQuota(db: D1Database, want: number): Promise<number> {
  const today = todayDay()
  const q = await readState<{ day: number; n: number }>(db, 'ingest_quota')
  const used = q?.day === today ? q.n : 0
  const give = Math.max(0, Math.min(want, CONFIG.SCAN_DAILY_LIMIT - used))
  if (give) await writeState(db, 'ingest_quota', { day: today, n: used + give }).run()
  return give
}

/** 记进待入库,额度内的马上投(payload 记投出去的时间);返回投了几张、留了几张 */
async function enqueueIngest(env: Bindings, keys: string[], delaySeconds = 0) {
  const db = env.photogallery_d1
  if (!keys.length) return { sent: 0, deferred: 0 }
  const now = Date.now()
  await db.prepare("INSERT INTO tasks (type, target, created_at) SELECT 'ingest', value, ?2 FROM json_each(?1) WHERE true ON CONFLICT(type, target) DO NOTHING").bind(JSON.stringify(keys), now).run()
  const go = keys.slice(0, await takeIngestQuota(db, keys.length))
  if (go.length) {
    await sendJobs(env, go.map((target) => ({ type: 'ingest' as const, target })), true, delaySeconds)
    await db.prepare("UPDATE tasks SET payload = ?2 WHERE type = 'ingest' AND target IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(go), String(now)).run()
  }
  return { sent: go.length, deferred: keys.length - go.length }
}

const dropIngestTask = (env: Bindings, key: string) => env.photogallery_d1.prepare("DELETE FROM tasks WHERE type = 'ingest' AND target = ?1").bind(key).run()

/** 每天的扫描步骤:投昨天额度不够留下的(和投出去一天还没做完的) */
async function drainIngest(env: Bindings) {
  const db = env.photogallery_d1
  const left = (
    await db
      .prepare(`SELECT target FROM tasks WHERE type = 'ingest' AND (payload IS NULL OR CAST(payload AS INTEGER) < ?1)
        AND target NOT IN (SELECT target FROM failed_jobs WHERE type = 'ingest' AND cron_attempts >= ?3) ORDER BY created_at LIMIT ?2`)
      .bind(Date.now() - DAY_MS, CONFIG.SCAN_DAILY_LIMIT, CONFIG.CRON_MAX_ATTEMPTS)
      .all<{ target: string }>()
  ).results.map((r) => r.target)
  const r = await enqueueIngest(env, left)
  const [waiting, gone, junk] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE type = 'ingest'"),
    db.prepare(GONE_ASSETS_SQL.replace('SELECT a.id, a.key_original, a.key_video, a.width', 'SELECT COUNT(DISTINCT a.id) AS n')),
    db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE type = 'junk'"),
  ])
  const n = (x: D1Result) => (x.results[0] as { n: number }).n
  return { sent: r.sent, deferred: r.deferred, waiting: n(waiting), pendingCleanup: n(gone), junk: n(junk) }
}

/** 记成待清理(原文件被删了)的资产 */
const GONE_ASSETS_SQL = `SELECT a.id, a.key_original, a.key_video, a.width FROM tasks t JOIN assets a ON a.key_original = t.target OR a.key_video = t.target WHERE t.type = 'gone'`


/** 删除资产在库里的全部记录(相册关联、标签、文档子类、待办任务、资产本身)和 _app 里的转换文件。原文件不动 */
async function removeAssets(env: Bindings, rows: AssetRef[]): Promise<void> {
  const db = env.photogallery_d1
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50)
    const ids = JSON.stringify(chunk.map((r) => r.id))
    const { results: albums } = await db.prepare('SELECT DISTINCT album_id FROM album_assets WHERE asset_id IN (SELECT value FROM json_each(?1))').bind(ids).all<{ album_id: string }>()
    await db.batch([
      db.prepare('DELETE FROM album_assets WHERE asset_id IN (SELECT value FROM json_each(?1))').bind(ids),
      db.prepare('DELETE FROM asset_tags WHERE asset_id IN (SELECT value FROM json_each(?1))').bind(ids),
      db.prepare('DELETE FROM asset_doc_kinds WHERE asset_id IN (SELECT value FROM json_each(?1))').bind(ids),
      db.prepare("DELETE FROM tasks WHERE type IN ('tag', 'geo') AND target IN (SELECT value FROM json_each(?1))").bind(ids),
      db.prepare("DELETE FROM tasks WHERE type IN ('gone', 'ingest') AND target IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(chunk.flatMap(originalsOf))),
      db.prepare('DELETE FROM assets WHERE id IN (SELECT value FROM json_each(?1))').bind(ids),
      ...albums.map((a) => db.prepare(REFRESH_COVER).bind(a.album_id)),
      ...albums.map((a) => db.prepare(TOUCH_ALBUM).bind(a.album_id, Date.now())),
    ])
    // 记录都删干净了再删 R2 里的转换文件;这一步万一失败,留下的文件会在下次清理时当孤儿文件处理
    await deleteKeys(env.R2_BUCKET, chunk.flatMap((r) => Object.values(derivedKeys(r.id))).filter((k) => k.startsWith(CONFIG.APP_PREFIX)))
  }
}

// 清理 D1 里的孤儿记录:指向已经不存在的照片或相册集的行。正常情况下 removeAssets 已经删干净了,
// 这里兜底(以前的版本、中断的清理、手动改库留下的),每条语句对应一种孤儿。标签计数表由触发器随 asset_tags 的删除自动扣减
const ORPHANS: { name: string; count: string; clean: string }[] = [
  { name: 'albumAssetsWithoutAsset', count: 'SELECT COUNT(*) AS n FROM album_assets WHERE asset_id NOT IN (SELECT id FROM assets)', clean: 'DELETE FROM album_assets WHERE asset_id NOT IN (SELECT id FROM assets)' },
  { name: 'albumAssetsWithoutAlbum', count: 'SELECT COUNT(*) AS n FROM album_assets WHERE album_id NOT IN (SELECT id FROM albums)', clean: 'DELETE FROM album_assets WHERE album_id NOT IN (SELECT id FROM albums)' },
  { name: 'assetTagsWithoutAsset', count: 'SELECT COUNT(*) AS n FROM asset_tags WHERE asset_id NOT IN (SELECT id FROM assets)', clean: 'DELETE FROM asset_tags WHERE asset_id NOT IN (SELECT id FROM assets)' },
  { name: 'assetDocKindsWithoutAsset', count: 'SELECT COUNT(*) AS n FROM asset_doc_kinds WHERE asset_id NOT IN (SELECT id FROM assets)', clean: 'DELETE FROM asset_doc_kinds WHERE asset_id NOT IN (SELECT id FROM assets)' },
  { name: 'tasksWithoutAsset', count: "SELECT COUNT(*) AS n FROM tasks WHERE type IN ('tag', 'geo') AND target NOT IN (SELECT id FROM assets)", clean: "DELETE FROM tasks WHERE type IN ('tag', 'geo') AND target NOT IN (SELECT id FROM assets)" },
  { name: 'failedJobsWithoutAsset', count: "SELECT COUNT(*) AS n FROM failed_jobs WHERE type IN ('tag', 'geo') AND target NOT IN (SELECT id FROM assets)", clean: "DELETE FROM failed_jobs WHERE type IN ('tag', 'geo') AND target NOT IN (SELECT id FROM assets)" },
  {
    name: 'albumCoversMissing',
    count: 'SELECT COUNT(*) AS n FROM albums WHERE cover_asset_id IS NOT NULL AND cover_asset_id NOT IN (SELECT asset_id FROM album_assets WHERE album_id = albums.id)',
    clean: 'UPDATE albums SET cover_asset_id = NULL WHERE cover_asset_id IS NOT NULL AND cover_asset_id NOT IN (SELECT asset_id FROM album_assets WHERE album_id = albums.id)',
  },
]

/** 数一数每种孤儿记录有多少条(只查不删,dry-run 用) */
async function countOrphans(db: D1Database): Promise<Record<string, number>> {
  const res = await db.batch(ORPHANS.map((o) => db.prepare(o.count)))
  return Object.fromEntries(ORPHANS.map((o, i) => [o.name, (res[i].results[0] as { n: number }).n]))
}

/** 删掉所有孤儿记录,返回每种删了多少条;封面丢了的相册集随后重新选一张(没有照片就留空) */
async function sweepOrphans(db: D1Database): Promise<Record<string, number>> {
  const counts = await countOrphans(db)
  if (Object.values(counts).every((n) => n === 0)) return counts
  const { results: broken } = await db.prepare('SELECT id FROM albums WHERE cover_asset_id IS NOT NULL AND cover_asset_id NOT IN (SELECT asset_id FROM album_assets WHERE album_id = albums.id)').all<{ id: string }>()
  await db.batch(ORPHANS.map((o) => db.prepare(o.clean)))
  if (broken.length) {
    const now = Date.now()
    await db.batch([...broken.map((a) => db.prepare(REFRESH_COVER).bind(a.id)), ...broken.map((a) => db.prepare(TOUCH_ALBUM).bind(a.id, now))])
  }
  return counts
}

// ---------------------------------------------------------------------------
// 队列消费者: 转换媒体文件并写入 D1
// ---------------------------------------------------------------------------

async function safePut(
  env: Bindings,
  key: string,
  body: ArrayBuffer | ArrayBufferView | ReadableStream,
  contentType: string,
  customMetadata?: Record<string, string>,
  cacheControl?: string,
): Promise<boolean> {
  const httpMetadata = { contentType, ...(cacheControl ? { cacheControl } : {}) }
  if (key.startsWith(CONFIG.APP_PREFIX)) {
    await env.R2_BUCKET.put(key, body, { httpMetadata, ...(customMetadata ? { customMetadata } : {}) })
    return true
  }
  if (!isUploadKey(key) && !isInboxKey(key)) throw new PermanentError(`拒绝写入此路径: ${key}`)
  if (await env.R2_BUCKET.head(key)) return false
  const written = await env.R2_BUCKET.put(key, body, {
    httpMetadata,
    ...(customMetadata ? { customMetadata } : {}),
    onlyIf: { etagDoesNotMatch: '*' },
  })
  return written !== null
}

async function putDerived(
  env: Bindings,
  key: string,
  body: ArrayBuffer | ArrayBufferView | ReadableStream,
  contentType: string,
  customMetadata?: Record<string, string>,
  cacheControl?: string,
) {
  if (!key.startsWith(CONFIG.APP_PREFIX)) throw new PermanentError(`拒绝写入非 _app 路径: ${key}`)
  await safePut(env, key, body, contentType, customMetadata, cacheControl)
}

async function putVideoResponse(env: Bindings, key: string, res: Response) {
  if (!key.startsWith(CONFIG.APP_PREFIX)) throw new PermanentError(`拒绝写入非 _app 路径: ${key}`)
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > 0 && res.body) {
    const { readable, writable } = new FixedLengthStream(len)
    const piping = res.body.pipeTo(writable)
    await Promise.all([putDerived(env, key, readable, 'video/mp4'), piping])
    return
  }
  if (!res.body) throw new PermanentError(`[video] 转换结果为空: ${key}`)
  const PART = 10 * 1024 * 1024
  const upload = await env.R2_BUCKET.createMultipartUpload(key, { httpMetadata: { contentType: 'video/mp4' } })
  try {
    const parts: R2UploadedPart[] = []
    const buf = new Uint8Array(PART)
    let filled = 0
    let total = 0
    const flush = async () => {
      parts.push(await upload.uploadPart(parts.length + 1, buf.subarray(0, filled)))
      total += filled
      filled = 0
    }
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      for (let off = 0; off < value.length;) {
        const n = Math.min(PART - filled, value.length - off)
        buf.set(value.subarray(off, off + n), filled)
        filled += n
        off += n
        if (filled === PART) await flush()
      }
    }
    if (filled > 0) await flush()
    if (total === 0) throw new PermanentError(`[video] 转换结果为空: ${key}`)
    await upload.complete(parts)
  } catch (e) {
    await upload.abort().catch(() => {})
    throw e
  }
}

async function readExif(env: Bindings, key: string) {
  const out = { takenAt: null as number | null, tzMin: null as number | null, width: 0, height: 0, meta: {} as PhotoMeta, screenshot: false }
  const obj = await env.R2_BUCKET.get(key, { range: { offset: 0, length: CONFIG.EXIF_READ_BYTES } })
  if (!obj) return out
  out.meta = buildPhotoMeta(null, obj.size)
  const buf = await obj.arrayBuffer()
  out.screenshot = isScreenshotBytes(new Uint8Array(buf))
  try {
    const p: any = await exifr.parse(buf, { gps: true, icc: true, translateValues: false })
    out.meta = buildPhotoMeta(p, obj.size)
    const d = p?.DateTimeOriginal ?? p?.CreateDate
    if (d instanceof Date && !Number.isNaN(d.getTime())) {
      out.takenAt = wallClockUtc(d)
      out.tzMin = parseTzOffset(p?.DateTimeOriginal ? p?.OffsetTimeOriginal ?? p?.OffsetTime : p?.OffsetTimeDigitized ?? p?.OffsetTime)
    }
    out.width = Number(p?.ExifImageWidth ?? p?.ImageWidth ?? 0) || 0
    out.height = Number(p?.ExifImageHeight ?? p?.ImageHeight ?? 0) || 0
  } catch (e) {
    console.warn(`[EXIF 解析失败] ${key}`, e)
  }
  return out
}

// 入库一半(照片或视频)。拍摄时间以先入库的一半为准,宽高缺失时允许另一半补齐;静态照片到达后优先作为封面。
const OTHER_IN = `(CASE WHEN ?3 = 1 THEN ?4 = 1 AND assets.key_original != COALESCE(assets.key_video, '') ELSE assets.key_video IS NOT NULL END)`
const KEEP_DIM = (col: string) => `CASE WHEN ?4 = 1 AND ?3 = 0 AND excluded.${col} > 0 THEN excluded.${col} WHEN ${OTHER_IN} AND assets.${col} > 0 THEN assets.${col} WHEN excluded.${col} > 0 THEN excluded.${col} ELSE assets.${col} END`
const UPSERT_ASSET = `
  INSERT INTO assets (id, kind, key_original, key_video, taken_at, width, height, duration_ms, created_at)
  VALUES (?1, 'photo', ?2, CASE WHEN ?3 = 1 THEN ?2 END, ?5, ?6, ?7, CASE WHEN ?3 = 1 THEN ?8 END, ?9)
  ON CONFLICT(id) DO UPDATE SET
    key_original = CASE WHEN ?3 = 1 AND ?4 = 1 AND assets.key_original != COALESCE(assets.key_video, '')
                        THEN assets.key_original ELSE excluded.key_original END,
    key_video = CASE WHEN ?3 = 1 THEN excluded.key_video ELSE assets.key_video END,
    taken_at = CASE WHEN ${OTHER_IN} THEN assets.taken_at ELSE excluded.taken_at END,
    width = ${KEEP_DIM('width')},
    height = ${KEEP_DIM('height')},
    duration_ms = CASE WHEN ?3 = 1 THEN excluded.duration_ms ELSE assets.duration_ms END
`
const FIX_KIND = `UPDATE assets SET kind = CASE WHEN key_video IS NULL THEN 'photo' WHEN key_original = key_video THEN 'video' ELSE 'live' END WHERE id = ?1`

async function saveAsset(
  env: Bindings,
  info: KeyInfo,
  key: string,
  meta: { takenAt: number; width: number; height: number; durationMs: number | null },
) {
  const db = env.photogallery_d1
  await db.batch([
    // 只有全新的资产才登记打标签任务;Live 图的第二半、重复入库都不会重复登记
    db.prepare("INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'tag', ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM assets WHERE id = ?1)").bind(info.id, Date.now()),
    db.prepare(UPSERT_ASSET).bind(info.id, key, info.isVideo ? 1 : 0, info.isLive ? 1 : 0, meta.takenAt, meta.width, meta.height, meta.durationMs, Date.now()),
    db.prepare(FIX_KIND).bind(info.id),
  ])
}

/**
 * 记下拍摄时间的来源和拍摄地时区(见 0026)。只在这次算出的时间就是库里最终采用的时间时才写:
 * Live 图以先入库的一半为准,后到的一半时间不同就不覆盖
 */
async function saveTimeSource(env: Bindings, id: string, t: { at: number; src: TimeSrc }, tzMin: number | null) {
  await env.photogallery_d1
    .prepare('UPDATE assets SET time_src = ?2, tz_min = ?3 WHERE id = ?1 AND taken_at = ?4')
    .bind(id, t.src, t.src === 'exif' ? tzMin : null, t.at)
    .run()
}

/** 转换出错:Images / Media 绑定报的错(code + message)整理成一句;9412 = 输入不是图片,重试也没用 */
function transformError(label: string, key: string, e: unknown): Error {
  const code = (e as { code?: number })?.code
  const msg = `[${label}] 转换失败${code ? ` code=${code}` : ''}: ${key} ${String((e as Error)?.message ?? e).slice(0, 200)}`
  return code === 9412 ? new PermanentError(msg) : new Error(msg)
}

/** Images 绑定一次最多吃这么大的原图 */
const IMAGES_INPUT_MAX = 20 * 1024 * 1024

/** 照片封面(缩略图 / 预览图):用 Images 绑定直接从 R2 读原图转换,不经过公开域名 */
async function makeCover(env: Bindings, key: string, width: number, label: string): Promise<ArrayBuffer> {
  const obj = await env.R2_BUCKET.get(key)
  if (!obj) throw new PermanentError(`[${label}] 原文件不存在: ${key}`)
  if (obj.size > IMAGES_INPUT_MAX) {
    await obj.body.cancel()
    throw new PermanentError(`[${label}] 原图超过 ${IMAGES_INPUT_MAX / 1024 / 1024}MB,Images 绑定处理不了: ${key}`)
  }
  try {
    const out = await env.IMAGES.input(obj.body).transform({ width, fit: 'scale-down' }).output({ format: 'image/webp', quality: 85 }) // 不写 quality 会出无损 WebP,大好几倍
    return await new Response(out.image()).arrayBuffer()
  } catch (e) {
    throw transformError(label, key, e)
  }
}

/** 视频转换(转 MP4、截帧):用 Media 绑定直接从 R2 读,不经过公开域名 */
async function transformVideo(env: Bindings, key: string, label: string, transform: MediaTransformationInputOptions, output: MediaTransformationOutputOptions): Promise<Response> {
  const obj = await env.R2_BUCKET.get(key)
  if (!obj) throw new PermanentError(`[${label}] 文件不存在: ${key}`)
  let res: Response
  try {
    res = await env.MEDIA.input(obj.body).transform(transform).output(output).response()
  } catch (e) {
    throw transformError(label, key, e)
  }
  if (res.ok && res.body) return res
  throw new Error(`[${label}] 转换失败 status=${res.status}: ${key} ${(await res.text().catch(() => '')).slice(0, 200)}`)
}

/**
 * 存转换出的封面。WebP / JPEG / PNG 都收,按内容判断类型,R2 里的 contentType 用真实的类型(路径仍以 .webp 结尾,和网页上传的 JPEG 兜底一致)。
 * 三种都不是(比如额度用尽后原样返回了 HEIC 原图)才算失败。
 */
async function putTransformedCover(env: Bindings, target: string, buf: ArrayBuffer, sourceKey: string): Promise<{ width: number; height: number }> {
  const cover = sniffCover(new Uint8Array(buf))
  if (!cover) throw new PermanentError(`[转换结果异常] ${sourceKey} 返回的不是 WebP / JPEG / PNG 图片(${buf.byteLength} 字节),可能是转换额度已用尽`)
  await putDerived(env, target, buf, cover.contentType, { coverSource: 'photo' })
  return { width: cover.width, height: cover.height }
}

/** 读封面图的宽高。照片封面是 WebP,视频封面是视频截帧(JPEG 内容),两种都能读 */
async function imageSizeOf(env: Bindings, key: string): Promise<{ width: number; height: number } | null> {
  const obj = await env.R2_BUCKET.get(key, { range: { offset: 0, length: 65536 } })
  return obj ? imageSize(new Uint8Array(await obj.arrayBuffer())) : null
}

/** 直接从静态照片覆盖 Live Photo 的封面。视频先到时可以暂时充当普通视频封面;照片一旦存在,照片封面拥有最高优先级。 */
async function overwritePhotoCover(env: Bindings, id: string, photoKey: string): Promise<void> {
  const d = derivedKeys(id)
  const cover = async (width: number, target: string, label: string) => {
    await putTransformedCover(env, target, await makeCover(env, photoKey, width, label), photoKey)
  }
  await Promise.all([cover(400, d.thumb, 'thumb'), cover(1600, d.preview, 'preview')])
}

async function ingestImage(env: Bindings, key: string, info: KeyInfo, head: R2Object, existing: ExistingRow | null) {
  const exif = await readExif(env, key)
  const d = derivedKeys(info.id)
  const [thumbOk, previewOk] = await Promise.all([env.R2_BUCKET.head(d.thumb), env.R2_BUCKET.head(d.preview)])
  const cover = async (width: number, target: string, label: string) => {
    const { width: w, height: h } = await putTransformedCover(env, target, await makeCover(env, key, width, label), key)
    return { width: w, height: h }
  }

  // Live Photo 的静态照片总是覆盖旧封面。这样即使视频先到并先生成了截帧,
  // 照片之后入库也会成为封面;即使两边并发,视频任务结束时还会再核对一次照片优先级。
  // 唯一的例外:网页上传时浏览器已经按照片生成好封面(见 hasWebPhotoCover),不再重做;其他情况照旧,总是用这张照片重做封面
  const forcePhotoCover = info.isLive && !(await hasWebPhotoCover(env, info.id))
  const [, pv] = await Promise.all([
    thumbOk && !forcePhotoCover ? null : cover(400, d.thumb, 'thumb'),
    previewOk && !forcePhotoCover ? imageSizeOf(env, d.preview) : cover(1600, d.preview, 'preview'),
  ])
  let [width, height] = [exif.width, exif.height]
  if (width > 0 && height > 0) {
    if (pv) [width, height] = orientDims(width, height, pv.width, pv.height)
  } else [width, height] = [pv?.width ?? 0, pv?.height ?? 0]
  const taken = pickTakenAtSrc(exif.takenAt, info.id, head.uploaded)
  await saveAsset(env, info, key, { takenAt: taken.at, width, height, durationMs: null })
  await saveTimeSource(env, info.id, taken, exif.tzMin)
  // Live 图视频那一半先到时,时间取的是视频的;剪辑 / 导出过的视频时间不准。照片的 EXIF 时间优先(手动改过的不动)
  if (info.isLive && taken.src === 'exif') {
    await env.photogallery_d1
      .prepare("UPDATE assets SET taken_at = ?2, time_src = 'exif', tz_min = ?3 WHERE id = ?1 AND taken_at != ?2 AND COALESCE(time_src, '') != 'manual'")
      .bind(info.id, taken.at, exif.tzMin)
      .run()
  }
  await env.photogallery_d1.prepare('UPDATE assets SET meta = ?2 WHERE id = ?1').bind(info.id, JSON.stringify(exif.meta)).run()
  // iPhone 屏幕截图(EXIF UserComment 为 Screenshot):大类记为"截图"。标签照常由 AI 补(和其他照片共用同一套流程)
  if (exif.screenshot && !info.isLive) {
    await env.photogallery_d1.prepare('UPDATE assets SET category = ?2 WHERE id = ?1').bind(info.id, SCREENSHOT_CATEGORY).run()
  }
  if (!otherHalfIn(existing, info)) await enqueueTag(env, info.id)
  await enqueueGeo(env, info.id)
}

async function ingestVideo(env: Bindings, key: string, info: KeyInfo, head: R2Object, existing: ExistingRow | null) {
  const bucket = env.R2_BUCKET
  const d = derivedKeys(info.id)
  // 1. 转换成 MP4(已经有的直接复用)
  let converted = await bucket.head(d.video)
  if (!converted) {
    const side = CONFIG.VIDEO_MAX_SIDE
    await putVideoResponse(env, d.video, await transformVideo(env, key, 'video', { width: side, height: side, fit: 'scale-down' }, { mode: 'video' }))
    converted = await bucket.head(d.video)
  }
  // 2. 时长和宽高:先读原文件,读不全再读转换后的 MP4
  let probe = await probeVideo(bucket, key, head.size)
  const originalProbe = probe // 设备、位置等信息只有原文件里才有,转换后的 MP4 里没有
  if (converted && (!probe?.width || !probe.durationMs)) {
    const fromConverted = await probeVideo(bucket, d.video, converted.size)
    if (fromConverted) probe = { ...fromConverted, createdAtUtc: probe?.createdAtUtc ?? fromConverted.createdAtUtc, tzMin: probe?.tzMin ?? fromConverted.tzMin, wallMs: probe?.wallMs ?? fromConverted.wallMs }
  }
  // 3. 暂时没有静态照片时,视频截帧可作为封面。照片已经存在时,封面归照片管。
  if (!otherHalfIn(existing, info)) {
    const [thumbOk, previewOk] = await Promise.all([bucket.head(d.thumb), bucket.head(d.preview)])
    if (!thumbOk || !previewOk) {
      const time = coverTime(probe?.durationMs)
      const makeFrame = async (width: number, target: string, label: string) => {
        const res = await transformVideo(env, d.video, label, { width }, { mode: 'frame', time, format: 'jpg' })
        // 视频截帧只是暂用的封面,Live 图的照片到了会覆盖它,所以只缓存 5 分钟
        await putDerived(env, target, await res.arrayBuffer(), 'image/jpeg', { coverSource: 'video' }, 'public, max-age=300')
      }
      await Promise.all([thumbOk ? null : makeFrame(400, d.thumb, 'frame-thumb'), previewOk ? null : makeFrame(1600, d.preview, 'frame-preview')])
    }
  }
  const taken = pickTakenAtSrc(videoWallTime(probe), info.id, head.uploaded)
  await saveAsset(env, info, key, {
    takenAt: taken.at,
    width: probe?.width ?? 0,
    height: probe?.height ?? 0,
    durationMs: probe?.durationMs ?? null,
  })
  await saveTimeSource(env, info.id, taken, probe?.tzMin ?? null)
  // Live 图:记下封面在视频里的哪一刻(原文件里没有就记 -1,补数据时不再重读)
  if (info.isLive) await env.photogallery_d1.prepare('UPDATE assets SET still_ms = ?2 WHERE id = ?1').bind(info.id, originalProbe?.stillMs ?? -1).run()
  // 拍摄信息:只在这条资产没有静态照片时写入(普通视频,或照片还没到的 Live)。有照片就以照片的 EXIF 为准,
  // 条件写在 SQL 里,即使照片同时入库也不会被视频覆盖。
  await env.photogallery_d1
    .prepare('UPDATE assets SET meta = ?2 WHERE id = ?1 AND key_original = key_video')
    .bind(info.id, JSON.stringify(buildVideoMeta(originalProbe, head.size)))
    .run()
  // iPhone 屏幕录制(udta 的 auth 是 ReplayKitRecording):大类记为"录屏",类型照旧是 video。标签照常由 AI 补
  if (originalProbe?.info?.screenRecording && !info.isLive) {
    await env.photogallery_d1.prepare('UPDATE assets SET category = ?2 WHERE id = ?1').bind(info.id, SCREEN_RECORDING_CATEGORY).run()
  }

  // 并发边界:视频开始处理时可能还没有照片,但处理过程中照片可能已入库。
  // 保存视频记录后重新读取最终 key 关系;若静态照片已存在且封面尚未标记为照片来源,再补生成照片封面。
  const finalAsset = await env.photogallery_d1
    .prepare('SELECT key_original, key_video, width FROM assets WHERE id = ?1')
    .bind(info.id)
    .first<ExistingRow>()
  if (finalAsset?.key_video && finalAsset.key_original && finalAsset.key_original !== finalAsset.key_video && !isVideoKey(finalAsset.key_original)) {
    if (!(await hasPhotoCover(env, info.id))) await overwritePhotoCover(env, info.id, finalAsset.key_original)
  }

  if (!otherHalfIn(existing, info)) await enqueueTag(env, info.id)
  await enqueueGeo(env, info.id)
}

// ---------------------------------------------------------------------------
// AI 打标签
// ---------------------------------------------------------------------------

async function enqueueTag(env: Bindings, id: string) {
  if (!CONFIG.AUTO_TAG_ON_INGEST) return
  try {
    await sendJobs(env, [{ type: 'tag', target: id }])
  } catch (e) {
    console.warn(`[打标签任务投递失败] ${id}`, e)
  }
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

// 提示词里刻意不放具体的示例标签:小模型会照抄示例(之前"风景、天空"满天飞就是这个原因),格式示例只用占位符
function buildTagPrompt(): string {
  const categories = CATEGORY_DEFS.map(([name, desc]) => `${name}:${desc}`).join('\n')
  return (
    `你在给个人相册里的照片做分类和标注(视频则看它的封面画面)。请按两步完成。\n\n` +
    `第一步,从下面的大类里按画面的主体选一个最贴切的,不要多选;拿不准选"其他":\n${categories}\n\n` +
    `第二步,在选定的大类下,写 1 到 ${CONFIG.AI_MAX_TAGS} 个具体的中文标签,用于以后检索这张照片。` +
    `标签要具体到物体、场景或资料的种类,不要用笼统的类别词。\n` +
    `要求:每个标签尽量短(不超过 8 个字),用名词短语;不要写"照片""图片"这类词;不要重复大类名;没把握的内容不要写。\n\n` +
    `只输出 JSON,不要任何别的文字,格式:{"category":"<大类>","tags":["<标签>"]}`
  )
}

/** 两轮请求带同一个 x-session-affinity,落到同一个模型实例上才能命中前缀缓存(第二轮的前缀 = 第一轮的提示词 + 图片 + 回复)。
 *  文档里这个参数有 headers / extraHeaders 两种写法,都带上 */
const aiAffinity = (id: string) => {
  const h = { 'x-session-affinity': `tag-${id}` }
  return { headers: h, extraHeaders: h } as any
}

function buildDocKindPrompt(): string {
  const kinds = DOC_KIND_DEFS.map(([name, desc]) => `${name}:${desc}`).join('\n')
  return (
    `这张照片的大类是"${DOC_CATEGORY}"。请继续判断它是否属于下面这些文档子类(可多选;可以一个都不选,都不属于时返回空数组;拿不准的不要选):\n` +
    `${kinds}\n\n` +
    `只输出 JSON,不要任何别的文字,kind 必须严格使用上面的英文标识,格式:{"kinds":["<kind>"]},都不属于时输出:{"kinds":[]}`
  )
}

async function tagAsset(env: Bindings, id: string): Promise<void> {
  const db = env.photogallery_d1
  const state = await db
    .prepare(
      `SELECT a.id, a.category,
         EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = a.id) AS has_tags,
         EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = a.id) AS has_doc_kinds
       FROM tasks t
       LEFT JOIN assets a ON a.id = t.target
       WHERE t.type = 'tag' AND t.target = ?1`,
    )
    .bind(id)
    .first<{ id: string | null; category: string | null; has_tags: number; has_doc_kinds: number }>()
  if (!state) return
  const needBasic = state.id !== null && (state.category === null || !state.has_tags)
  const needDocNow = state.id !== null && state.category === DOC_CATEGORY && !state.has_doc_kinds
  if (!needBasic && !needDocNow) {
    // 资产已删或已经没有空缺了(比如手动补齐),不需要 AI
    await db.prepare(TAG_DONE).bind(id).run()
    return
  }
  const preview = await env.R2_BUCKET.get(derivedKeys(id).preview)
  if (!preview) throw new Error(`预览图还没生成: ${id}`)
  const mime = preview.httpMetadata?.contentType ?? 'image/webp'
  const image = `data:${mime};base64,${toBase64(await preview.arrayBuffer())}`
  const firstUserMsg = {
    role: 'user',
    content: [{ type: 'text', text: buildTagPrompt() }, { type: 'image_url', image_url: { url: image } }],
  }

  let finalCategory = state.category
  let hasDocKinds = !!state.has_doc_kinds
  let firstAssistantText: string

  if (needBasic) {
    const result: any = await (env.AI as any).run(CONFIG.AI_MODEL, {
      messages: [firstUserMsg],
      max_tokens: 200,
      temperature: 0.1,
      chat_template_kwargs: { enable_thinking: false }, // Gemma 4 默认会先思考,打标签不需要
    }, aiAffinity(id))
    const replyText = extractAiText(result)
    const parsed = parseAiResult(replyText)
    if (!parsed || !replyText) throw new Error(`[AI 回复无法解析] ${id}: ${JSON.stringify(result).slice(0, 200)}`)
    firstAssistantText = replyText
    // AI 只填空:大类只在还是空的时候写(截图的大类已是"截图",AI 返回的大类就被忽略);
    // 标签只在一个都没有时写(已有的,比如手动打的,保持不动);最后还是一个都没有,就记一条 '' 占位,免得天天重复处理
    await db.batch([
      db.prepare('UPDATE assets SET category = ?2 WHERE id = ?1 AND category IS NULL').bind(id, parsed.category),
      db.prepare('INSERT OR IGNORE INTO asset_tags (asset_id, tag) SELECT ?1, value FROM json_each(?2) WHERE NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = ?1)').bind(id, JSON.stringify(parsed.tags)),
      db.prepare("INSERT OR IGNORE INTO asset_tags (asset_id, tag) SELECT ?1, '' WHERE NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = ?1)").bind(id),
    ])
    // 最终大类以库里的为准(截图/录屏或并发手动改大类时,AI 返回的大类可能未写入)
    const latest = await db
      .prepare('SELECT category, EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = assets.id) AS has_doc_kinds FROM assets WHERE id = ?1')
      .bind(id)
      .first<{ category: string | null; has_doc_kinds: number }>()
    finalCategory = latest?.category ?? null
    hasDocKinds = !!latest?.has_doc_kinds
  } else {
    // 存量文档照片跳过第一轮,用库里已有的大类和标签拼成第一轮同格式 JSON,保持多轮前缀一致
    const { results: tagRows } = await db
      .prepare("SELECT tag FROM asset_tags WHERE asset_id = ?1 AND tag != '' ORDER BY tag")
      .bind(id)
      .all<{ tag: string }>()
    firstAssistantText = JSON.stringify({ category: DOC_CATEGORY, tags: tagRows.map((r) => r.tag) })
  }

  // 最终大类是"文档"且还没有文档子类记录时,沿用第一轮前缀继续问第二轮(命中提示词缓存)
  if (finalCategory === DOC_CATEGORY && !hasDocKinds) {
    const docResult: any = await (env.AI as any).run(CONFIG.AI_MODEL, {
      messages: [
        firstUserMsg,
        { role: 'assistant', content: firstAssistantText },
        { role: 'user', content: buildDocKindPrompt() },
      ],
      max_tokens: 100,
      temperature: 0.1,
      chat_template_kwargs: { enable_thinking: false },
    }, aiAffinity(id))
    const kinds = parseAiDocKinds(extractAiText(docResult))
    if (!kinds) throw new Error(`[AI 文档子类回复无法解析] ${id}: ${JSON.stringify(docResult).slice(0, 200)}`)
    // 只填空:已有记录不覆盖;一个都不是时写一行 kind='' 占位,表示已判过不再重复
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO asset_doc_kinds (asset_id, kind) SELECT ?1, value FROM json_each(?2) WHERE NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = ?1)').bind(id, JSON.stringify(kinds)),
      db.prepare("INSERT OR IGNORE INTO asset_doc_kinds (asset_id, kind) SELECT ?1, '' WHERE NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = ?1)").bind(id),
      db.prepare(TAG_DONE).bind(id),
    ])
    return
  }

  await db.prepare(TAG_DONE).bind(id).run()
}

/** 检查 Live Photo 的静态封面是否已经由照片生成。 */
async function hasPhotoCover(env: Bindings, id: string): Promise<boolean> {
  const d = derivedKeys(id)
  const covers = await Promise.all([env.R2_BUCKET.head(d.thumb), env.R2_BUCKET.head(d.preview)])
  return covers.every((cover) => cover?.customMetadata?.coverSource === 'photo')
}

/** 封面是不是网页上传时浏览器按照片生成的(这类封面的元数据里带 origin=web,服务端自己转的封面没有) */
async function hasWebPhotoCover(env: Bindings, id: string): Promise<boolean> {
  const d = derivedKeys(id)
  const covers = await Promise.all([env.R2_BUCKET.head(d.thumb), env.R2_BUCKET.head(d.preview)])
  return covers.every((cover) => cover?.customMetadata?.coverSource === 'photo' && cover.customMetadata.origin === 'web')
}

/** 判断这个原文件所需的转换对象是否齐全。转换完成与元数据是否完整是两件事,不能用 width 作为完成标志。 */
async function isAlreadyConverted(env: Bindings, key: string, info: KeyInfo, ex: ExistingRow): Promise<boolean> {
  const { photo, video } = halves(ex)
  if ((info.isVideo ? video : photo) !== key) return false
  // Live Photo 已经有静态照片时,无论当前重放的是哪一半,都要求封面确实来自照片。
  // 旧版视频截帧没有 coverSource 标记,会在下一次相关任务中修复;修复后不再重复转换。
  const pairedPhotoExists = info.isLive && !!ex.key_video && ex.key_original !== ex.key_video && !isVideoKey(ex.key_original)
  if (pairedPhotoExists && !(await hasPhotoCover(env, info.id))) return false
  const d = derivedKeys(info.id)
  // 视频永远需要 MP4;照片需要 thumb/preview;若仅有视频,视频也需要封面。
  // 当静态照片已存在时,照片负责封面,视频任务只需确认 MP4 转换文件。
  const needed = [...(info.isVideo ? [d.video] : []), ...(info.isVideo && otherHalfIn(ex, info) ? [] : [d.thumb, d.preview])]
  return (await Promise.all(needed.map((k) => env.R2_BUCKET.head(k)))).every(Boolean)
}

// ---------------------------------------------------------------------------
// 新文件归位: 按拍摄信息命名,移到 Photos/年/月/
// ---------------------------------------------------------------------------

type Move = { src: string; dest: string; head: R2Object }

async function dayForNewFile(env: Bindings, key: string, head: R2Object) {
  let own: number | null = null
  try {
    own = isVideoKey(key) ? videoWallTime(await probeVideo(env.R2_BUCKET, key, head.size)) : (await readExif(env, key)).takenAt
  } catch (e) {
    console.warn(`[读取拍摄时间失败] ${key}`, e)
  }
  return dayFromMs(pickTakenAt(own, key, head.uploaded))
}

/**
 * 清理 id_claims(每天定时任务):序号只在两件事上要用到——
 * 1. 网页上传的 part / commit 要核对这个 id 是 begin 发出去的(一次上传几分钟到几小时,上传进度不跨页面保存);
 * 2. 同一天再领序号时从发出过的最大序号往后排,不重复使用:照片删掉以后,R2 里没有它了,只看 R2 会把它的序号再发一次,
 *    新照片就会顶着旧 id(浏览器和 CDN 缓存里还是旧照片的缩略图)。
 * 所以只删 30 天前领的、而且不是当天最大序号的那些:每一天至少留下最大的一行,永远不会往回发号;
 * 30 天远大于任何一次上传的时长,还没传完的上传不会被误判成"没有 begin"
 */
const ID_CLAIM_KEEP_MS = 30 * 86_400_000
async function pruneIdClaims(env: Bindings): Promise<number> {
  const res = await env.photogallery_d1
    .prepare('DELETE FROM id_claims WHERE claimed_at < ?1 AND seq < (SELECT MAX(c.seq) FROM id_claims c WHERE c.day = id_claims.day)')
    .bind(Date.now() - ID_CLAIM_KEEP_MS)
    .run()
  return res.meta.changes
}

async function claimSeq(env: Bindings, date: { y: number; m: number; d: number }): Promise<number> {
  const prefix = uploadPrefix(date)
  const existing = (await listAll(env.R2_BUCKET, prefix)).map((o) => o.key)
  const day = `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`
  const { results } = await env.photogallery_d1
    .prepare(`INSERT INTO id_claims (day, seq, claimed_at) SELECT ?1, max(?2, COALESCE(MAX(seq), 0) + 1), ?3 FROM id_claims WHERE day = ?1 RETURNING seq`)
    .bind(day, nextSeq(prefix, existing), Date.now())
    .all<{ seq: number }>()
  return results[0].seq
}

async function relocate(env: Bindings, key: string, cron: boolean): Promise<void> {
  const db = env.photogallery_d1
  const own = await db.prepare("SELECT payload AS dest FROM tasks WHERE type = 'relocate' AND target = ?1").bind(key).first<{ dest: string }>()
  if (own) {
    // 源文件可能已在上一次尝试中删除;根据归位记录恢复整组目标文件和入库任务。
    await resumeRelocationGroup(env, own.dest, cron)
    return
  }

  const head = await env.R2_BUCKET.head(key)
  if (!head) {
    await cleanupDirs(env, [dirOf(key)])
    return
  }

  // 同一文件夹里文件名相同的一张图片加一个视频,配成 Live 图一起搬;先放进桶的那个决定归到哪一天
  const stem = key.slice(0, key.lastIndexOf('.'))
  const same = (await listAll(env.R2_BUCKET, `${stem}.`)).filter((o) => isMediaKey(o.key) && o.key.slice(0, o.key.lastIndexOf('.')) === stem)
  const oldestFirst = (a: R2Object, b: R2Object) => a.uploaded.getTime() - b.uploaded.getTime() || (a.key < b.key ? -1 : 1)
  const photo = same.filter((o) => !isVideoKey(o.key)).sort(oldestFirst)[0]
  const video = same.filter((o) => isVideoKey(o.key)).sort(oldestFirst)[0]
  const group = photo && video ? [photo, video].sort(oldestFirst) : [head]
  if (group[0].key !== key) {
    await sendJobs(env, [{ type: 'ingest', target: group[0].key }], cron)
    return
  }
  const day = await dayForNewFile(env, group[0].key, group[0])
  const base = `${uploadPrefix(day)}${await claimSeq(env, day)}`
  const dests = group.map((o) => `${base}${group.length > 1 ? '-live' : ''}.${fileExt(o.key)}`)
  await db.batch(group.map((o, i) => db.prepare("INSERT OR IGNORE INTO tasks (type, target, payload, created_at) VALUES ('relocate', ?1, ?2, ?3)").bind(o.key, dests[i], Date.now())))
  const { results } = await db.prepare("SELECT target AS src, payload AS dest FROM tasks WHERE type = 'relocate' AND target IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(group.map((o) => o.key))).all<{ src: string; dest: string }>()
  const destOf = new Map(results.map((r) => [r.src, r.dest]))
  const moves: Move[] = group.map((o) => ({ src: o.key, dest: destOf.get(o.key) ?? '', head: o }))

  await commitMoves(env, moves)
  // 归位记录必须等目标入库任务成功投递后才删除;投递失败时抛出异常,由当前 Queue 消息重试恢复。
  await sendJobs(env, moves.map((m) => ({ type: 'ingest' as const, target: m.dest })), cron)
  await db.batch(moves.map((m) => db.prepare("DELETE FROM tasks WHERE type = 'relocate' AND target = ?1").bind(m.src)))
  await cleanupDirs(env, moves.map((m) => dirOf(m.src)))
}

const dirOf = (key: string) => key.slice(0, key.lastIndexOf('/') + 1)

/** 恢复同一组归位记录。源文件还在时继续搬迁;源文件已删除但目标存在时重新投递目标入库任务。 */
async function resumeRelocationGroup(env: Bindings, seedDest: string, cron: boolean): Promise<void> {
  const db = env.photogallery_d1
  const { results: all } = await db.prepare("SELECT target AS src, payload AS dest FROM tasks WHERE type = 'relocate'").all<{ src: string; dest: string }>()
  const stem = (key: string) => {
    const slash = key.lastIndexOf('/')
    const dot = key.lastIndexOf('.')
    return dot > slash ? key.slice(0, dot) : key
  }
  const group = all.filter((r) => stem(r.dest) === stem(seedDest))
  if (!group.length) return

  const moves: Move[] = []
  const ready: string[] = []
  for (const record of group) {
    if (!isMediaKey(record.src) || !isUploadKey(record.dest)) {
      throw new PermanentError(`拒绝恢复归位记录: ${record.src} → ${record.dest}`)
    }
    const [source, target] = await Promise.all([
      env.R2_BUCKET.head(record.src),
      env.R2_BUCKET.head(record.dest),
    ])
    if (source) moves.push({ src: record.src, dest: record.dest, head: source })
    else if (target) ready.push(record.dest)
    else throw new PermanentError(`[归位恢复失败] 源和目标文件都不存在,保留归位记录供排查: ${record.src} → ${record.dest}`)
  }

  if (moves.length) await commitMoves(env, moves)
  ready.push(...moves.map((m) => m.dest))
  const targets = [...new Set(ready)]
  if (targets.length) {
    await sendJobs(env, targets.map((target) => ({ type: 'ingest' as const, target })), cron)
  }

  // 任务投递成功后才删除记录;删除失败也会触发 Queue 重试,重复投递由入库幂等检查处理。
  await db.batch(group.map((r) => db.prepare("DELETE FROM tasks WHERE type = 'relocate' AND target = ?1").bind(r.src)))
  await cleanupDirs(env, group.map((r) => dirOf(r.src)))
}

/** 搬空了照片和视频的文件夹整个删掉(含里面剩下的杂文件),一直往上删到有照片的那一层 */
async function cleanupDirs(env: Bindings, dirs: string[]): Promise<void> {
  for (let dir of new Set(dirs)) {
    while (dir.startsWith(CONFIG.R2_PREFIX) && dir !== CONFIG.R2_PREFIX && !dir.startsWith(CONFIG.APP_PREFIX)) {
      const keys = (await listAll(env.R2_BUCKET, dir)).map((o) => o.key)
      if (keys.some(isMediaKey)) break
      await deleteKeys(env.R2_BUCKET, keys)
      if (keys.length) console.log(`[已删除搬空的文件夹] ${dir}(连同里面 ${keys.length} 个文件)`)
      dir = dirOf(dir.slice(0, -1))
    }
  }
}

// 手动清理,是唯一会删东西的接口。不带 force=1 只预览,带 force=1 才真正删除。
app.post('/api/admin/clean', async (c) => {
  try {
    return c.json({ success: true, ...(await cleanupR2(c.env, c.req.query('force') === '1')) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/**
 * 清理只看事件记下来的(不列整个桶):原文件被删了的资产(tasks 'gone',先 HEAD 确认确实不在)、杂物(tasks 'junk':非媒体文件、文件夹标记;
 * 文件夹标记下面还有媒体文件就留着)、已经没意义的失败记录、D1 里的孤儿记录。不带 force 只预览
 */
async function cleanupR2(env: Bindings, force: boolean) {
  const db = env.photogallery_d1
  const [goneRows, junkRows] = await db.batch([db.prepare(GONE_ASSETS_SQL), db.prepare("SELECT target FROM tasks WHERE type = 'junk' ORDER BY target")])
  const candidates = [...new Map((goneRows.results as AssetRef[]).map((r) => [r.id, r])).values()]
  const heads = async (keys: string[]) => {
    const there = new Set<string>()
    for (let i = 0; i < keys.length; i += 50) {
      const part = keys.slice(i, i + 50)
      const h = await Promise.all(part.map((k) => env.R2_BUCKET.head(k)))
      part.forEach((k, n) => h[n] && there.add(k))
    }
    return there
  }
  const there = await heads([...new Set(candidates.flatMap(originalsOf))])
  const gone = candidates.filter((r) => originalsOf(r).some((k) => !there.has(k)))
  const back = candidates.flatMap(originalsOf).filter((k) => there.has(k)) // 又传回来了(事件漏了):不算待清理
  const junkKeys = (junkRows.results as { target: string }[]).map((r) => r.target)
  const junkThere = await heads(junkKeys)
  const files: string[] = []
  const emptyFolders: string[] = []
  for (const k of junkKeys) {
    if (!junkThere.has(k)) continue
    if (!k.endsWith('/')) files.push(k)
    else if (!(await env.R2_BUCKET.list({ prefix: k, limit: 100 })).objects.some((o) => isMediaKey(o.key))) emptyFolders.push(k)
  }
  const { results: failed } = await db.prepare('SELECT id, type, target FROM failed_jobs').all<FailedJob>()
  const deadFailures = await findDeadJobs(env, failed, new Set(gone.map((r) => r.id)))
  let orphanRows: Record<string, number> = force ? {} : await countOrphans(db)
  if (force) {
    await removeAssets(env, gone)
    await deleteFailures(db, deadFailures)
    orphanRows = await sweepOrphans(db)
    await deleteKeys(env.R2_BUCKET, [...files, ...emptyFolders].filter((k) => k.startsWith(CONFIG.R2_PREFIX) && !k.startsWith(CONFIG.APP_PREFIX)))
    const done = [...back, ...junkKeys] // 杂物删了、不在了、或者是还有媒体文件的文件夹,记录都不用留
    await db.prepare("DELETE FROM tasks WHERE type IN ('gone', 'junk') AND target IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(done)).run()
  }
  const brief = (list: string[]) => ({ count: list.length, sample: list.slice(0, 100) })
  return {
    applied: force,
    removedAssets: gone.length,
    removedFailures: deadFailures.length,
    orphanRows, // D1 里指向已不存在的照片/相册集的孤儿记录:force 时是实际删掉的条数,dry-run 时是待删的条数
    nonMediaFiles: brief(files),
    emptyFolders: brief(emptyFolders),
    sample: {
      removedAssets: gone.slice(0, 50).map((r) => r.id),
      removedFailures: deadFailures.slice(0, 50).map(({ type, target }) => ({ type, target })),
    },
  }
}

function checksumHex(value: ArrayBuffer | undefined): string | null {
  if (!value) return null
  return [...new Uint8Array(value)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 当目标对象已存在时,不能只凭 size 相同就认为它是刚才复制出的文件。 */
function sameObjectContent(source: R2Object, target: R2Object): boolean {
  if (source.size !== target.size) return false
  // 能取得相同算法的真实校验和时优先比校验和;只要可比的校验和不一致,就绝不能因元数据标记而放行。
  let comparedChecksum = false
  for (const name of ['sha256', 'sha1', 'md5'] as const) {
    const a = checksumHex(source.checksums?.[name])
    const b = checksumHex(target.checksums?.[name])
    if (a && b) {
      comparedChecksum = true
      if (a !== b) return false
    }
  }
  if (comparedChecksum) return true
  // 对没有可比较校验和的对象,相同 ETag 可作为后备判断;搬迁时写入的源 ETag 标记用于恢复中断的复制。
  return source.etag === target.etag || target.customMetadata?.relocationSourceEtag === source.etag
}

async function commitMoves(env: Bindings, moves: Move[]): Promise<void> {
  const expected = new Map<string, { etag: string; version: string; size: number }>()
  const createdThisAttempt: Array<{ key: string; sourceEtag: string }> = []
  const discardCreatedCopies = async () => {
    for (const created of createdThisAttempt) {
      const current = await env.R2_BUCKET.head(created.key)
      if (current?.customMetadata?.relocationSourceEtag === created.sourceEtag) await env.R2_BUCKET.delete(created.key)
    }
  }

  for (const m of moves) {
    if (!isMediaKey(m.src) || !isUploadKey(m.dest)) throw new PermanentError(`拒绝归位: ${m.src} → ${m.dest}`)
    const existing = await env.R2_BUCKET.head(m.dest)
    if (existing) {
      // 仅当内容校验能确认它确实是本次源文件的副本时,才继续并最终删除源文件。
      if (!sameObjectContent(m.head, existing)) {
        await discardCreatedCopies()
        throw new Error(`新位置已被其他内容占用,已保留原文件: ${m.dest}`)
      }
      expected.set(m.src, { etag: existing.etag, version: existing.version, size: existing.size })
      continue
    }

    const obj = await env.R2_BUCKET.get(m.src)
    if (!obj) throw new Error(`原文件读取失败: ${m.src}`)
    const contentType = m.head.httpMetadata?.contentType ?? uploadType(m.dest)?.contentType ?? 'application/octet-stream'
    const created = await safePut(env, m.dest, obj.body, contentType, { relocationSourceEtag: m.head.etag })
    if (!created) throw new Error(`新位置正在被写入,稍后重试: ${m.dest}`)
    const copied = await env.R2_BUCKET.head(m.dest)
    if (!copied || copied.size !== m.head.size || copied.customMetadata?.relocationSourceEtag !== m.head.etag) {
      throw new Error(`复制后核对不一致,原文件已保留: ${m.src}`)
    }
    createdThisAttempt.push({ key: m.dest, sourceEtag: m.head.etag })
    expected.set(m.src, { etag: copied.etag, version: copied.version, size: copied.size })
  }

  // 删除源文件前再次核对目标对象仍是刚才验证过的那一个版本。
  for (const m of moves) {
    const copied = await env.R2_BUCKET.head(m.dest)
    const exp = expected.get(m.src)
    if (!copied || !exp || copied.size !== exp.size || copied.etag !== exp.etag || copied.version !== exp.version) {
      throw new Error(`目标文件在校验后发生变化,已保留原文件: ${m.src}`)
    }
  }
  // 防止源对象在复制过程中被意外替换。检查失败时保留源文件,不做删除。
  for (const m of moves) {
    const currentSource = await env.R2_BUCKET.head(m.src)
    if (!currentSource || currentSource.size !== m.head.size || currentSource.etag !== m.head.etag) {
      throw new Error(`源文件在搬迁过程中发生变化,已保留源和目标文件: ${m.src}`)
    }
  }
  for (const m of moves) await env.R2_BUCKET.delete(m.src)
  // 成功归位后保留 relocate 任务记录,由 relocate 在目标入库任务成功投递后统一删除。
  console.log(`[已归位] ${moves.map((m) => `${m.src} → ${m.dest}`).join(', ')}`)
}

/** 队列消息 → 任务:{type:'tag', id} 是打标签,{key} 是入库;不是媒体文件的返回 null */
function jobOf(body: any): Job | null {
  const daily = dailyOf(body)
  if (daily) return { type: 'daily', target: daily.step }
  if (body?.type === 'tag' || body?.type === 'geo') return typeof body.id === 'string' ? { type: body.type, target: body.id } : null
  const key = body?.key
  return typeof key === 'string' && isMediaKey(key) ? { type: 'ingest', target: key } : null
}

async function processMessage(env: Bindings, body: unknown): Promise<void> {
  const daily = dailyOf(body)
  if (daily) return runDailyStep(env, daily)
  const event = r2EventOf(body)
  if (event) return handleR2Event(env, event)
  const job = jobOf(body)
  if (!job) return
  if (job.type === 'tag') return tagAsset(env, job.target)
  if (job.type === 'geo') return geoAsset(env, job.target)
  try {
    await ingestKey(env, job.target, (body as { cron?: boolean }).cron === true)
  } catch (e) {
    if (e instanceof PermanentError) await dropIngestTask(env, job.target) // 重试也没用:记在失败列表里,不再留在待入库
    throw e
  }
  await dropIngestTask(env, job.target)
}

async function ingestKey(env: Bindings, key: string, cron: boolean): Promise<void> {
  if (!isCanonicalKey(key)) {
    const known = await env.photogallery_d1.prepare('SELECT 1 FROM assets WHERE key_original = ?1 OR key_video = ?1').bind(key).first()
    if (!known) return relocate(env, key, cron)
  }
  const info = parseKey(key)
  if (!info) return
  const existing = await env.photogallery_d1.prepare('SELECT key_original, key_video, width FROM assets WHERE id = ?').bind(info.id).first<ExistingRow>()
  if (hasConflict(existing, key, info)) throw new PermanentError(`ID 冲突: ${key} 与已入库的 ${existing?.key_original} 资产 ID 相同,已跳过`)
  if (existing && (await isAlreadyConverted(env, key, info, existing))) return
  const head = await env.R2_BUCKET.head(key)
  if (!head) throw new PermanentError(`原文件不存在: ${key}`)
  if (info.isVideo) await ingestVideo(env, key, info, head, existing ?? null)
  else await ingestImage(env, key, info, head, existing ?? null)
}

// ---------------------------------------------------------------------------
// 失败记录和运行状态
// ---------------------------------------------------------------------------

type FailedJob = Job & { id: number | null }

async function recordFailure(env: Bindings, job: Job, err: unknown, attempts: number, permanent: boolean, cronFailed: boolean) {
  const now = Date.now()
  await env.photogallery_d1.prepare(
    `INSERT INTO failed_jobs (type, target, error, permanent, attempts, cron_attempts, first_failed_at, failed_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
     ON CONFLICT(type, target) DO UPDATE SET error = excluded.error, permanent = excluded.permanent,
       attempts = excluded.attempts, failed_at = excluded.failed_at,
       cron_attempts = failed_jobs.cron_attempts + excluded.cron_attempts`,
  ).bind(job.type, job.target, String(err).slice(0, 500), permanent ? 1 : 0, attempts, cronFailed ? 1 : 0, now).run()
}

async function clearFailure(env: Bindings, job: Job) {
  await env.photogallery_d1.prepare('DELETE FROM failed_jobs WHERE type = ?1 AND target = ?2').bind(job.type, job.target).run()
}

async function deleteFailures(db: D1Database, jobs: FailedJob[]): Promise<number> {
  const ids = jobs.map((j) => j.id).filter((x): x is number => x !== null)
  if (!ids.length) return 0
  return (await db.prepare('DELETE FROM failed_jobs WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids)).run()).meta.changes
}

/**
 * 找出已经没有意义的失败任务:入库失败的,桶里没有这个文件、库里也没有资产在用它;打标签、地点解析失败的,资产已经不在库里。
 * ignoreAssets 里的资产当作已经不在库里(clean 预览时用,这些资产马上要被清掉)
 */
async function findDeadJobs<T extends Job>(env: Bindings, jobs: T[], ignoreAssets: Set<string> = new Set()): Promise<T[]> {
  const db = env.photogallery_d1
  const dead: T[] = []
  const tagJobs = jobs.filter((j) => j.type === 'tag' || j.type === 'geo')
  const ingestJobs = jobs.filter((j) => j.type === 'ingest')
  for (let i = 0; i < tagJobs.length; i += 100) {
    const part = tagJobs.slice(i, i + 100)
    const { results } = await db.prepare('SELECT id FROM assets WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(part.map((j) => j.target))).all<{ id: string }>()
    const alive = new Set(results.map((r) => r.id).filter((id) => !ignoreAssets.has(id)))
    dead.push(...part.filter((j) => !alive.has(j.target)))
  }
  for (let i = 0; i < ingestJobs.length; i += 20) {
    const part = ingestJobs.slice(i, i + 20)
    const { results } = await db.prepare(
      `SELECT id, key_original AS k FROM assets WHERE key_original IN (SELECT value FROM json_each(?1))
       UNION SELECT id, key_video FROM assets WHERE key_video IN (SELECT value FROM json_each(?1))`,
    ).bind(JSON.stringify(part.map((j) => j.target))).all<{ id: string; k: string }>()
    const used = new Set(results.filter((r) => !ignoreAssets.has(r.id)).map((r) => r.k))
    const present = await Promise.all(part.map((j) => used.has(j.target) || env.R2_BUCKET.head(j.target)))
    part.forEach((j, n) => { if (!present[n]) dead.push(j) })
  }
  return dead
}

app.get('/api/admin/status', async (c) => {
  try {
    const db = c.env.photogallery_d1
    const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '') || 50, 1), 200)
    const type = c.req.query('type')
    if (type && type !== 'ingest' && type !== 'tag' && type !== 'geo' && type !== 'daily') return c.json({ success: false, error: 'type 只能是 ingest、tag、geo 或 daily' }, 400)
    const [kinds, tagTodo, geoTodo, located, failTypes, gaveUp, items, lastRun, dailyRows] = await db.batch([
      db.prepare('SELECT kind AS k, COUNT(*) AS n FROM assets GROUP BY kind'),
      db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE type = 'tag'"), // tag 任务由触发器维护,和 NEEDS_TAG 同一口径
      db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE type = 'geo'"),
      db.prepare("SELECT COUNT(*) AS n FROM assets WHERE location IS NOT NULL AND location != '{}'"),
      db.prepare('SELECT type AS k, COUNT(*) AS n FROM failed_jobs GROUP BY type'),
      db.prepare('SELECT COUNT(*) AS n FROM failed_jobs WHERE cron_attempts >= ?1').bind(CONFIG.CRON_MAX_ATTEMPTS),
      db.prepare(`SELECT id, type, target, error, permanent, attempts, cron_attempts, first_failed_at, failed_at, retried_at FROM failed_jobs WHERE (?1 IS NULL OR type = ?1) ORDER BY failed_at DESC LIMIT ?2`).bind(type ?? null, limit),
      db.prepare("SELECT value FROM app_state WHERE key = 'last_daily_run'"),
      db.prepare("SELECT key, value FROM app_state WHERE key IN (SELECT 'daily_' || value FROM json_each(?1))").bind(JSON.stringify(DAILY_STEPS)),
    ])
    const counts = (r: D1Result) => Object.fromEntries((r.results as { k: string; n: number }[]).map((x) => [x.k, x.n]))
    const kind = counts(kinds)
    const total = (kind.photo ?? 0) + (kind.live ?? 0) + (kind.video ?? 0)
    const tagPending = (tagTodo.results[0] as { n: number }).n
    const geoPending = (geoTodo.results[0] as { n: number }).n
    const geoDone = (located.results[0] as { n: number }).n
    const fail = counts(failTypes)
    const last = (lastRun.results[0] as { value: string } | undefined)?.value
    c.header('Cache-Control', 'private, max-age=60') // 5 个统计都是全表扫描;刚触发完任务想马上看结果,强制刷新页面即可
    return c.json({
      success: true,
      assets: { total, photo: kind.photo ?? 0, live: kind.live ?? 0, video: kind.video ?? 0 },
      // pending 有空缺、在等 AI 处理的照片(没有大类,或一个标签都没有)
      tagging: { pending: tagPending, done: total - tagPending, dailyLimit: CONFIG.AI_DAILY_LIMIT },
      // pending 等待解析;located 已有地点;none 没有地点(没有 GPS 的、解析不出来的,可以手动设置)
      locating: { pending: geoPending, located: geoDone, none: total - geoDone - geoPending, dailyLimit: CONFIG.GEO_DAILY_LIMIT },
      failures: {
        total: (fail.ingest ?? 0) + (fail.tag ?? 0) + (fail.geo ?? 0) + (fail.daily ?? 0),
        ingest: fail.ingest ?? 0,
        tag: fail.tag ?? 0,
        geo: fail.geo ?? 0,
        daily: fail.daily ?? 0,
        gaveUp: (gaveUp.results[0] as { n: number }).n,
        items: (items.results as any[]).map((r) => ({
          id: r.id,
          type: r.type,
          target: r.target,
          error: r.error,
          permanent: r.permanent === 1,
          attempts: r.attempts,
          cronAttempts: r.cron_attempts,
          gaveUp: r.cron_attempts >= CONFIG.CRON_MAX_ATTEMPTS,
          firstFailedAt: r.first_failed_at,
          failedAt: r.failed_at,
          retryingSince: r.retried_at && r.retried_at > r.failed_at ? r.retried_at : null,
        })),
      },
      lastDailyRun: last ? JSON.parse(last) : null,
      // 每日流程各步最近一次:at 开始时间、ms 用时、running = 还在跑(开始很久了还是 running 就是被平台中断了)、error = 出错;其余是这一步的结果
      daily: Object.fromEntries(
        DAILY_STEPS.map((step) => {
          const v = (dailyRows.results as { key: string; value: string }[]).find((r) => r.key === `daily_${step}`)?.value
          const d = v ? (JSON.parse(v) as { at: number; running?: boolean }) : null
          return [step, d && d.running && Date.now() - d.at > DAILY_STUCK_MS ? { ...d, running: false, killed: true } : d]
        }),
      ),
      dailyLimits: { scan: CONFIG.SCAN_DAILY_LIMIT, tag: CONFIG.AI_DAILY_LIMIT, geo: CONFIG.GEO_DAILY_LIMIT, cronMaxAttempts: CONFIG.CRON_MAX_ATTEMPTS },
    })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

// 手动重试失败的任务。三种用法选一种:ids(失败记录的 id)、type + target(指定某一个)、all:true 或不带请求体(全部)。
app.post('/api/admin/retry', async (c) => {
  const text = (await c.req.text()).trim()
  let body: any = {}
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      return c.json({ success: false, error: '请求体不是合法的 JSON' }, 400)
    }
  }
  const db = c.env.photogallery_d1
  const hasIds = body?.ids !== undefined
  const hasTarget = body?.type !== undefined || body?.target !== undefined
  if (hasIds && hasTarget) return c.json({ success: false, error: 'ids 和 type/target 只能用一种' }, 400)
  try {
    let jobs: FailedJob[]
    const alreadyResolved: number[] = []
    if (hasIds) {
      const ids = body.ids
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every((x: unknown) => Number.isInteger(x))) return c.json({ success: false, error: 'ids 需要 1 到 100 个整数' }, 400)
      const { results } = await db.prepare('SELECT id, type, target FROM failed_jobs WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids)).all<{ id: number; type: Job['type']; target: string }>()
      const found = new Set(results.map((r) => r.id))
      alreadyResolved.push(...ids.filter((x: number) => !found.has(x)) as number[])
      jobs = results
    } else if (hasTarget) {
      if ((body.type !== 'ingest' && body.type !== 'tag' && body.type !== 'geo' && body.type !== 'daily') || typeof body.target !== 'string' || !body.target) return c.json({ success: false, error: 'type 需要是 ingest、tag、geo 或 daily,并且要有 target' }, 400)
      if (body.type === 'daily' && !isDailyStep(body.target)) return c.json({ success: false, error: `daily 的 target 是 ${DAILY_STEPS.join(' / ')}` }, 400)
      const rec = await db.prepare('SELECT id FROM failed_jobs WHERE type = ?1 AND target = ?2').bind(body.type, body.target).first<{ id: number }>()
      jobs = [{ id: rec?.id ?? null, type: body.type, target: body.target }]
    } else {
      if (text && body?.all !== true) return c.json({ success: false, error: '需要 ids、type + target,或 all: true' }, 400)
      const { results } = await db.prepare('SELECT id, type, target FROM failed_jobs ORDER BY failed_at').all<{ id: number; type: Job['type']; target: string }>()
      jobs = results
    }
    const dead = new Set(await findDeadJobs(c.env, jobs))
    const alive = jobs.filter((j) => !dead.has(j))
    await deleteFailures(db, [...dead])
    await sendJobs(c.env, alive)
    const aliveIds = alive.map((j) => j.id).filter((x): x is number => x !== null)
    await db.prepare('UPDATE failed_jobs SET retried_at = ?1 WHERE id IN (SELECT value FROM json_each(?2))').bind(Date.now(), JSON.stringify(aliveIds)).run()
    return c.json({ success: true, retried: alive.length, removed: dead.size, items: alive, alreadyResolved })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})

/** 每日流程第一步:补投昨天额度不够留下的入库、投打标签 / 地点解析、清理序号记录(每步失败只记下,不挡后面) */
async function runScanJobs(env: Bindings) {
  const run: Record<string, unknown> & { tagged: number; located: number; prunedClaims: number; errors: string[] } = { at: Date.now(), tagged: 0, located: 0, prunedClaims: 0, errors: [] }
  try {
    const r = await drainIngest(env)
    Object.assign(run, { ingested: r.sent, deferred: r.deferred, waiting: r.waiting, pendingCleanup: r.pendingCleanup, junk: r.junk })
  } catch (e) {
    run.errors.push(`补投入库: ${e}`)
  }
  try {
    run.tagged = await queuePendingTags(env, CONFIG.AI_DAILY_LIMIT, true)
  } catch (e) {
    run.errors.push(`打标签: ${e}`)
  }
  try {
    run.located = await queuePendingGeo(env, CONFIG.GEO_DAILY_LIMIT, true)
  } catch (e) {
    run.errors.push(`地点解析: ${e}`)
  }
  try {
    run.prunedClaims = await pruneIdClaims(env)
  } catch (e) {
    run.errors.push(`清理序号记录: ${e}`)
  }
  console.log('[每日任务]', run)
  try {
    await env.photogallery_d1.prepare("INSERT INTO app_state (key, value) VALUES ('last_daily_run', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(run)).run()
  } catch (e) {
    console.warn('[每日任务结果记录失败]', e)
  }
  return run
}

// 手动重跑每日任务:这次请求里先扫描,后面的步骤照常走队列。?delay=秒(扫描完几秒后派生,默认 0)、?force=1(人物整个重算、回忆重算;精选不多加一批)
app.post('/api/admin/daily', async (c) => {
  try {
    const wait = Math.max(0, parseInt(c.req.query('delay') ?? '') || 0)
    await runDailyStep(c.env, { type: 'daily', step: 'scan', wait, force: c.req.query('force') === '1' })
    return c.json({ success: true, ...(await readState<object>(c.env.photogallery_d1, 'daily_scan')) })
  } catch (error) {
    return c.json({ success: false, error: String(error) }, 500)
  }
})


export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Bindings): Promise<void> {
    await sendDaily(env, 'scan') // 只投第一步:cron 被掐掉没有重试,重活都放进队列(有重试、有记录)
  },
  async queue(batch: MessageBatch<unknown>, env: Bindings): Promise<void> {
    for (const message of batch.messages) {
      const job = jobOf(message.body)
      const fromCron = (message.body as { cron?: boolean })?.cron === true
      try {
        await processMessage(env, message.body)
      } catch (err) {
        console.error(`[入库失败] attempt=${message.attempts} body=${JSON.stringify(message.body)}`, err)
        const permanent = err instanceof PermanentError
        try {
          if (job) await recordFailure(env, job, err, message.attempts, permanent, fromCron && message.attempts === 1)
        } catch (e) {
          console.warn('[失败记录写入失败,稍后重试]', e)
          message.retry({ delaySeconds: 30 })
          continue
        }
        if (permanent) message.ack()
        else message.retry({ delaySeconds: Math.min(30 * message.attempts, 600) })
        continue
      }
      try {
        if (job) await clearFailure(env, job)
        message.ack()
      } catch (e) {
        console.warn('[失败记录清理失败,稍后重试]', e)
        message.retry({ delaySeconds: 30 })
      }
    }
  },
}