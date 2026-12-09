// 共用底层(README「算法」):参与范围、近重复组、逻辑日和瞬间、地点补全、瞬间显著性、照片分。
// 纯计算,不碰 D1 / R2。按天增量:只重算有变化的那些逻辑日(derive_dirty);别的天的瞬间只读前 90 天的(显著性),
// 独特性要比的全库瞬间中心从按块打包的 moment_packs 来。
// 全库的分布和均值向量 = 每天一份摘要加起来(12.1,hist.ts):重算一批天时从总和里减掉这些天的旧贡献、加上新的。
import { score as photoScore } from './weights'
import { Dist, SparseBuilder, type Edges, type Metric, type SparseHist } from './hist'

export const DIM = 512
const DAY_MS = 86_400_000
const DAY_START_MS = 4 * 3_600_000 // 凌晨 4 点前拍的算前一天

export const D = {
  // 5.1 参与范围
  EXCLUDED_CATEGORIES: ['截图', '文档', '录屏'],
  UTILITY_PCT_MAX: 0.9,
  DARK_MAX: 0.6,
  OVER_MAX: 0.5,
  SHORT_MIN: 600,
  SHARP_PCT_MIN: 0.05,
  // 人物项(5.5):每张够大的脸按"是谁 × 占画面多大 × 清不清楚"给分,最大的那张加上其余的 0.3 倍,最多 1
  PERSON_PX: 60, // 脸短边不到 60px 的不算(太小,多半是背景里的路人)
  PERSON_FULL_W: 0.12, // 脸宽占画面宽 12% 以上算满分,小的按比例,最低 0.25
  PERSON_REST: 0.3, // 第二张起每张脸只算 0.3 倍
  PERSON_BLUR: 0.5, // 脸糊(清晰度低于库里 5% 分位)的打对折
  // 5.2 近重复组(原始余弦)。MobileCLIP2-S0 的余弦整体偏低,按 2026-12 抽样看图定:0.87 以上的 1 分钟内连拍基本都是同一场景
  DUP_NEAR_S: 60,
  DUP_NEAR_COS: 0.87,
  DUP_FAR_S: 600,
  DUP_FAR_COS: 0.91,
  DUP_FIRST_COS: 0.84,
  DUP_INEXACT_COS: 0.93,
  // 5.3 瞬间
  GAP_KEEP_S: 300,
  GAP_CUT_S: 3 * 3600,
  TOC_K: 17,
  TOC_WINDOW: 10,
  MOVE_KM: 2,
  SIDE_GAP_S: 600, // 换地方 / 换场景切分要求的最小间隔
  SCENE_COS: 0.5,
  SCENE_N: 5,
  SMALL_GROUPS: 3,
  SMALL_MERGE_S: 3600,
  // 5.4 地点补全
  PLACE_WINDOW_MS: 3 * 3_600_000,
  // 5.6 显著性
  RECENT_DAYS: 90,
  NOVEL_NEAREST: 3,
  // 5.5 照片分
  UNIQ_NEAREST: 10,
  /** 瞬间中心按 32 天一块打包存(moment_packs,12.1 第 2 条):独特性和全库所有瞬间比,读的是块数不是瞬间数 */
  PACK_DAYS: 32,
  EVENT_PCT: 0.8,
}

const CATEGORY_PRIOR: Record<string, number> = { 风景: 1, 人物: 1, 宠物: 1, 活动: 1, 美食: 0.8, 城市: 0.7, 物品: 0.4, 其他: 0.4 }

export type Place = { country?: string; province?: string; place?: string; district?: string; name?: string; area?: string }

/**
 * 偏好(5.7):你自己做过的选择(收藏 1、放进相册集 0.5)加上两种行为(分享或下载过 0.4、看过 0.2),只看有没有、不数次数,加起来最多 1。
 * 从精选里移除过记 0
 */
export function prefOf(a: Pick<DAsset, 'rejected' | 'favorite' | 'inAlbum' | 'viewed' | 'shared'>): number {
  if (a.rejected) return 0
  return Math.min(1, (a.favorite ? 1 : 0) + (a.inAlbum ? 0.5 : 0) + (a.shared ? 0.4 : 0) + (a.viewed ? 0.2 : 0))
}

/** 脸是谁 → 人物项的系数:隐藏的人 0、已命名或收藏的人 1、"我" 0.8、认出来但没起名的人 0.6、没归到任何人的脸 0.3 */
const WHO = [0, 0.3, 0.6, 0.8, 1]
/** 人物项(5.5):每张够大的脸 = 是谁 × 占画面多大 × 清不清楚;最大的那张 + 其余之和 × 0.3,最多 1 */
export function personOf(faces: DAsset['faces'], faceSharpMin: number): number {
  const v = faces
    .filter(([, px]) => px >= D.PERSON_PX)
    .map(([who, , w, sh]) => (WHO[who] ?? 0) * Math.max(0.25, Math.min(1, w / D.PERSON_FULL_W)) * ((sh ?? -Infinity) >= faceSharpMin ? 1 : D.PERSON_BLUR))
    .sort((p, q) => q - p)
  if (!v.length) return 0
  return Math.min(1, v[0] + D.PERSON_REST * v.slice(1).reduce((s, x) => s + x, 0))
}

export type DAsset = {
  id: string
  takenAt: number
  timeSrc: string | null
  category: string | null
  archived: boolean
  favorite: boolean
  short: number // 短边像素
  ownCamera: boolean // EXIF 有相机厂商
  lat: number | null
  lon: number | null
  location: string | null // assets.location 原样(JSON)
  caption: boolean
  inAlbum: boolean // 在相册集里
  viewed: boolean // 在查看器里看过(只看有没有)
  shared: boolean // 分享或下载过(只看有没有)
  rejected: boolean // 被你从精选里移除过(5.7 负向:隐式偏好记 0,所在瞬间显著性 ×0.7)
  // 分析结果(没分析的为 null)
  vec: Float32Array | null
  aes: number | null
  utility: number | null
  sharp: number | null
  dark: number | null
  over: number | null
  faceSharp: number | null // 最大那张脸的清晰度
  /** 画面里的脸:[是谁(WHO 的下标), 短边像素, 脸宽占画面宽的比例, 清晰度],人物项用(5.5) */
  faces: [number, number, number, number | null][]
}

/** group_id:近重复组(连拍)= 组里第一张的 id;is_rep:每组的代表,精选和回忆每组最多用一张 */
export type DerivedRow = { asset_id: string; moment_id: string; day: number; group_id: string; is_rep: 0 | 1; place_inferred: string | null; photo_score: number | null; eligible: 0 | 1; parts: string | null; uniq: number | null }
export type MomentRow = {
  id: string
  day: number
  start_at: number
  end_at: number
  photo_count: number
  group_count: number
  dated: 0 | 1 // 只有日期、没有可靠时刻的照片拼成的瞬间
  place: string | null
  centroid: Uint8Array | null
  novelty: number | null // 到近 90 天其他瞬间的平均距离(显著性的一项,存下来给以后算百分位)
  score: number
}

// ---------- 向量 ----------

/** 4 字节 float32 scale + 512 个 int8 → 归一化的 Float32Array */
export function decodeVec(bytes: Uint8Array): Float32Array | null {
  if (bytes.length !== 4 + DIM) return null
  const scale = new DataView(bytes.buffer, bytes.byteOffset, 4).getFloat32(0, true)
  if (!Number.isFinite(scale) || scale <= 0) return null
  const v = new Float32Array(DIM)
  for (let i = 0; i < DIM; i++) v[i] = ((bytes[4 + i] << 24) >> 24) * scale
  return normalize(v)
}

export function encodeVec(v: Float32Array): Uint8Array {
  let m = 0
  for (let i = 0; i < DIM; i++) m = Math.max(m, Math.abs(v[i]))
  const out = new Uint8Array(4 + DIM)
  const scale = m > 0 ? m / 127 : 1
  new DataView(out.buffer).setFloat32(0, scale, true)
  for (let i = 0; i < DIM; i++) out[4 + i] = Math.round(v[i] / scale) & 0xff
  return out
}

/** 十六进制字符 → 0~15(查表;比 parseInt(substr) 快一个数量级,免费版每次调用的 CPU 很紧) */
const HEX = (() => {
  const t = new Uint8Array(128)
  for (let i = 0; i < 10; i++) t[48 + i] = i
  for (let i = 0; i < 6; i++) t[65 + i] = t[97 + i] = 10 + i
  return t
})()
export function hexToBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length >> 1)
  for (let i = 0, j = 0; i < out.length; i++, j += 2) out[i] = (HEX[h.charCodeAt(j)] << 4) | HEX[h.charCodeAt(j + 1)]
  return out
}

function normalize(v: Float32Array): Float32Array | null {
  let n = 0
  for (let i = 0; i < v.length; i++) n += v[i] * v[i]
  n = Math.sqrt(n)
  if (!(n > 0)) return null
  for (let i = 0; i < v.length; i++) v[i] /= n
  return v
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < DIM; i++) s += a[i] * b[i]
  return s
}

function mean(vs: Float32Array[]): Float32Array | null {
  if (!vs.length) return null
  const m = new Float32Array(DIM)
  for (const v of vs) for (let i = 0; i < DIM; i++) m[i] += v[i]
  for (let i = 0; i < DIM; i++) m[i] /= vs.length
  return m
}

/** 去均值后归一化(去掉"所有照片都有"的成分,剩下的余弦才分得开) */
function centered(v: Float32Array, mu: Float32Array): Float32Array | null {
  const c = new Float32Array(DIM)
  for (let i = 0; i < DIM; i++) c[i] = v[i] - mu[i]
  return normalize(c)
}

// ---------- 百分位 ----------

/** 一组数的百分位函数:x 在里面排第几(0~1,比它小的占多少,并列取中间) */
export function percentiler(values: number[]): (x: number) => number {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b)
  return (x) => {
    if (!s.length || !Number.isFinite(x)) return 0.5
    let lo = 0, hi = s.length
    while (lo < hi) { const m = (lo + hi) >> 1; if (s[m] < x) lo = m + 1; else hi = m }
    let hi2 = lo
    while (hi2 < s.length && s[hi2] === x) hi2++
    return (lo + hi2) / 2 / s.length
  }
}

export function quantile(values: number[], q: number): number {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : -Infinity
}

// ---------- 地点 ----------

function parsePlace(s: string | null): Place | null {
  if (!s || s === '{}') return null
  try {
    const p = JSON.parse(s) as Place
    return p && (p.place || p.province || p.country) ? p : null
  } catch {
    return null
  }
}
const cityOf = (p: Place | null) => (p ? p.place || p.province || p.country || null : null)

function km(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180
  const x = (bLon - aLon) * r * Math.cos(((aLat + bLat) / 2) * r)
  const y = (bLat - aLat) * r
  return Math.sqrt(x * x + y * y) * 6371
}

// ---------- 读库 ----------

export const dayExpr = (col: string) => `((${col} - ${DAY_START_MS}) / ${DAY_MS})` // 和 logicalDay 一致(taken_at 都是正数,整数除法 = floor)

/**
 * 读资产和分析结果。withClip:要重算的那些天,带上图片向量(hex,比 number[] 小得多)和相册 / 查看记录;
 * 不带时只给全库统计用,少读几张表(D1 免费额度按读的行数算)。onlyDays:只读这些逻辑日(?2 = JSON 数组;按每天的拍摄时间范围走 idx_feed,不扫全库)。?1 = 当前图片向量模型
 */
export const loadSql = (withClip: boolean, onlyDays: boolean) => `
  SELECT a.id, a.taken_at, a.time_src, a.category, a.archived, a.favorite,
    MIN(COALESCE(a.width, 0), COALESCE(a.height, 0)) AS short, json_extract(a.meta, '$.make') AS make,
    a.geo_lat AS lat, a.geo_lon AS lon, ${withClip ? 'a.location' : 'NULL AS location'}, COALESCE(a.caption, '') != '' AS caption,
    ${withClip ? "EXISTS (SELECT 1 FROM album_assets aa WHERE aa.asset_id = a.id)" : '0'} AS in_album,
    ${withClip ? 'u.viewed_at IS NOT NULL' : '0'} AS viewed, ${withClip ? 'COALESCE(u.shares, 0) > 0' : '0'} AS shared,
    ${withClip ? 'EXISTS (SELECT 1 FROM featured fe WHERE fe.asset_id = a.id AND fe.removed = 1)' : '0'} AS rejected,
    ${withClip ? 'hex(x.clip)' : 'NULL'} AS clip, x.aes, x.utility, x.sharp, x.dark_frac, x.over_frac,
    (SELECT f.sharp FROM faces f WHERE f.asset_id = a.id ORDER BY f.px DESC LIMIT 1) AS face_sharp,
    ${withClip ? `(SELECT json_group_array(json_array(${FACE_WHO}, f.px, f.w, f.sharp)) FROM faces f LEFT JOIN people p ON p.id = f.person_id AND p.kind = 'person' WHERE f.asset_id = a.id AND f.px >= ${D.PERSON_PX})` : 'NULL'} AS faces,
    x.asset_id IS NOT NULL AS analyzed
  FROM ${onlyDays ? `json_each(?2) j CROSS JOIN assets a ON a.archived IN (0, 1) AND a.taken_at >= j.value * ${DAY_MS} + ${DAY_START_MS} AND a.taken_at < (j.value + 1) * ${DAY_MS} + ${DAY_START_MS}` : 'assets a'}
  LEFT JOIN asset_analysis x ON x.asset_id = a.id AND x.clip_model = ?1
  ${withClip ? 'LEFT JOIN asset_usage u ON u.asset_id = a.id' : ''}`

export type LoadRow = {
  id: string; taken_at: number; time_src: string | null; category: string | null; archived: number; favorite: number
  short: number; make: string | null; lat: number | null; lon: number | null; location: string | null; caption: number
  in_album: number; viewed: number; shared: number; rejected: number; clip: string | null; aes: number | null; utility: number | null; sharp: number | null
  dark_frac: number | null; over_frac: number | null; face_sharp: number | null; faces: string | null; analyzed: number
}

/** 脸是谁(WHO 的下标):隐藏的人 0、命名或收藏 4、"我" 3、认出来没起名 2、没归人 1。people 的 score_sig 用同一个式子(人变了就把他的天标脏) */
export const FACE_WHO = "CASE WHEN p.id IS NULL THEN 1 WHEN p.visibility = 'hidden' THEN 0 WHEN p.name IS NOT NULL OR p.visibility = 'favorite' THEN 4 WHEN p.is_me = 1 THEN 3 ELSE 2 END"

export const toDAsset = (r: LoadRow): DAsset & { analyzed: boolean } => ({
  id: r.id,
  takenAt: r.taken_at,
  timeSrc: r.time_src,
  category: r.category,
  archived: !!r.archived,
  favorite: !!r.favorite,
  short: r.short ?? 0,
  ownCamera: !!r.make,
  lat: r.lat,
  lon: r.lon,
  location: r.location,
  caption: !!r.caption,
  inAlbum: !!r.in_album,
  viewed: !!r.viewed,
  shared: !!r.shared,
  rejected: !!r.rejected,
  vec: r.clip ? decodeVec(hexToBytes(r.clip)) : null,
  aes: r.aes,
  utility: r.utility,
  sharp: r.sharp,
  dark: r.dark_frac,
  over: r.over_frac,
  faceSharp: r.face_sharp,
  faces: r.faces ? JSON.parse(r.faces) : [],
  analyzed: !!r.analyzed,
})

/** 已有的瞬间(不在这次重算的天里、日期在 ?1~?2 之间),当显著性的参照 */
export const MOMENTS_SQL = `SELECT id, day, start_at, end_at, group_count, dated, place, hex(centroid) AS centroid, novelty, score FROM moments
  WHERE day BETWEEN ?1 AND ?2 AND day NOT IN (SELECT value FROM json_each(?3))`
export type MomentLoadRow = { id: string; day: number; start_at: number; end_at: number; group_count: number; dated: number; place: string | null; centroid: string | null; novelty: number | null; score: number }

// ---------- 全库统计(每天摘要加起来的分布,见 hist.ts)----------

export type Stats = {
  eligible: (a: DAsset & { analyzed?: boolean }) => boolean
  aesPct: (x: number) => number
  sharpPct: (x: number) => number
  faceSharpPct: (x: number) => number
  /** 人脸清晰度的门槛(全库最大那张脸清晰度的第 5 百分位,和参与条件一致) */
  faceSharpMin: number
}

export const excluded = (a: { category: string | null }) => !a.category || D.EXCLUDED_CATEGORIES.includes(a.category)
/** 实用分进分布的条件:非截图 / 文档 / 录屏、未归档(不在参与照片里算,否则和参与条件互相依赖) */
export const utilCounted = (a: DAsset) => !a.archived && !excluded(a)

/**
 * 全库统计。dists 是(总和 − 这批天的旧贡献);batch 是这批天的全部照片(analyzed 标记有没有当前模型的分析结果),
 * 先把它们的实用分、清晰度、人脸清晰度加进去定参与条件,再把参与照片的美学加进去。会改 dists
 */
export function buildStats(dists: Record<'util' | 'sharp' | 'fsharp' | 'aes', Dist>, batch: (DAsset & { analyzed: boolean })[]): Stats {
  const analyzed = batch.filter((a) => a.analyzed)
  for (const a of analyzed) {
    if (utilCounted(a)) dists.util.add(a.utility)
    dists.sharp.add(a.sharp)
    dists.fsharp.add(a.faceSharp)
  }
  const sharpMin = dists.sharp.quantile(D.SHARP_PCT_MIN)
  const faceSharpMin = dists.fsharp.quantile(D.SHARP_PCT_MIN)
  const eligible = (a: DAsset & { analyzed?: boolean }) => {
    if (!(a.analyzed ?? a.vec) || a.archived || excluded(a)) return false
    if (dists.util.pct(a.utility ?? Infinity) >= D.UTILITY_PCT_MAX) return false
    if ((a.dark ?? 0) >= D.DARK_MAX || (a.over ?? 0) >= D.OVER_MAX || a.short < D.SHORT_MIN) return false
    return a.faceSharp !== null ? a.faceSharp >= faceSharpMin : (a.sharp ?? 0) >= sharpMin
  }
  for (const a of analyzed) if (eligible(a)) dists.aes.add(a.aes)
  return {
    eligible,
    aesPct: (x) => dists.aes.pct(x),
    sharpPct: (x) => dists.sharp.pct(x),
    faceSharpPct: (x) => dists.fsharp.pct(x),
    faceSharpMin,
  }
}

/** 全库均值向量(去均值余弦用) */
export function meanVector(vs: Float32Array[]): Float32Array {
  return mean(vs) ?? new Float32Array(DIM)
}

// ---------- 按天重算 ----------

export const logicalDay = (takenAt: number) => Math.floor((takenAt - DAY_START_MS) / DAY_MS)
const exactTime = (a: DAsset) => a.timeSrc !== 'name' && a.timeSrc !== 'upload'

type Group = { id: string; members: DAsset[]; rep: DAsset; exact: boolean; first: DAsset }
type Mo = MomentRow & { members: DAsset[]; city: string | null; cen: Float32Array | null; fresh: boolean }

export type DeriveContext = {
  stats: Stats
  mu: Float32Array
  moments: MomentLoadRow[] // 其他天已有的瞬间(这批之前 90 天内)
  /** 其他天全部瞬间的中心(归一化的原始向量,来自 moment_packs),算独特性。不给:能沿用旧值的照片沿用,
   *  有照片要重算时只返回 needRefs(调用方读了全部瞬间中心再算一遍) */
  refs?: { id: string; day: number; vec: Float32Array }[]
  /** 这批天上次的结果,用来沿用独特性(见 UNIQ_REUSE) */
  prev?: PrevDerive
  /** 其他天的独特性、瞬间大小 / 时长 / 新颖度 / 显著性分布(总和 − 这批天的旧贡献);这批新算的值会加进去 */
  dists: Record<'uniq' | 'groups' | 'dur' | 'nov' | 'sal', Dist>
}

/**
 * UNIQ_REUSE:独特性 = 到其他瞬间的距离,别的天变了它几乎不动(线上数据全库重算和库里存的值秩相关 1.0,中位差 0.0001)。
 * 所以一天的瞬间(id、中心向量)一个不差、照片还在原来的瞬间里、自己的图片向量也没变(parts.vh 指纹)时,沿用上次的值;
 * 只有瞬间变了的天(新照片、改时间 / 地点切开了……)才要和全库的瞬间比,改人名、收藏这些标脏的天不用读全部瞬间中心
 */
export type PrevDerive = {
  /** 照片 → 上次的瞬间、独特性、向量指纹 */
  assets: Map<string, { moment: string; uniq: number | null; vh: string | null }>
  /** 天 → (瞬间 id → 中心向量 hex) */
  moments: Map<number, Map<string, string | null>>
}

/** 图片向量的指纹(FNV-1a,8 位十六进制):向量变了(重新分析)就不沿用独特性 */
export function vecHash(v: Float32Array): string {
  const u = new Uint32Array(v.buffer, v.byteOffset, v.length)
  let h = 0x811c9dc5
  for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

export type DeriveResult = {
  /** 有照片要重算独特性,但没给 refs:读全部瞬间中心后再调一次(这次的结果不能用) */
  needRefs?: boolean
  derived: DerivedRow[]
  moments: MomentRow[]
  stats: { assets: number; analyzed: number; eligible: number; groups: number; multiGroups: number; moments: number; inferredPlaces: number; uniqReused: number }
}

/** assets:要重算的那些逻辑日里的全部照片(每天必须是完整的一天) */
export function deriveDays(assets: DAsset[], ctx: DeriveContext): DeriveResult {
  const { stats, mu } = ctx
  const analyzed = assets.filter((a) => a.vec)
  const cvec = new Map<string, Float32Array>()
  for (const a of analyzed) {
    const c = centered(a.vec!, mu)
    if (c) cvec.set(a.id, c)
  }
  const eligible = new Set(analyzed.filter((a) => stats.eligible(a)).map((a) => a.id))
  const tech = (a: DAsset) => (a.faceSharp !== null ? (stats.sharpPct(a.sharp ?? NaN) + stats.faceSharpPct(a.faceSharp)) / 2 : stats.sharpPct(a.sharp ?? NaN))
  const repScore = (a: DAsset) => (a.vec ? 0.6 * tech(a) + 0.4 * stats.aesPct(a.aes ?? NaN) : -1) + (eligible.has(a.id) ? 10 : 0)

  const byDay = new Map<number, DAsset[]>()
  for (const a of assets) {
    const d = logicalDay(a.takenAt)
    let l = byDay.get(d)
    if (!l) byDay.set(d, (l = []))
    l.push(a)
  }

  const groupInfo = new Map<string, { group_id: string; is_rep: 0 | 1 }>()
  const derived = new Map<string, DerivedRow>()
  const fresh: Mo[] = []
  let multiGroups = 0, groupCount = 0, inferredPlaces = 0
  const cen = (gs: Group[]) => { const m = mean(gs.map((g) => cvec.get(g.rep.id)).filter((v): v is Float32Array => !!v)); return m && normalize(m) }

  for (const day of [...byDay.keys()].sort((a, b) => a - b)) {
    const list = byDay.get(day)!.sort((a, b) => a.takenAt - b.takenAt || (a.id < b.id ? -1 : 1))

    // ---- 5.2 近重复组 ----
    const groups: Group[] = []
    const groupOf = new Map<string, Group>()
    // 和前面 10 分钟内的每一张比(不只是紧挨着的上一张):连拍中间晃了一张,前后两张仍然归一组。并进最像的那张所在的组
    const exact = list.filter(exactTime)
    for (let i = 0; i < exact.length; i++) {
      const a = exact[i]
      let g: Group | null = null, best = -1
      if (a.vec) {
        for (let j = i - 1; j >= 0; j--) {
          const p = exact[j]
          const gap = (a.takenAt - p.takenAt) / 1000
          if (gap > D.DUP_FAR_S) break
          if (!p.vec) continue
          const c = dot(a.vec, p.vec)
          if (c <= best || !((gap <= D.DUP_NEAR_S && c >= D.DUP_NEAR_COS) || c >= D.DUP_FAR_COS)) continue
          const pg = groupOf.get(p.id)!
          if (pg.first.vec && dot(a.vec, pg.first.vec) >= D.DUP_FIRST_COS) (g = pg), (best = c)
        }
      }
      if (g) g.members.push(a)
      else groups.push((g = { id: a.id, members: [a], rep: a, exact: true, first: a }))
      groupOf.set(a.id, g)
    }
    // 只有日期的:和当天某组第一张余弦够高才并进去
    for (const a of list.filter((x) => !exactTime(x))) {
      let best: Group | null = null, bestC = D.DUP_INEXACT_COS
      if (a.vec) for (const g of groups) if (g.first.vec) { const c = dot(a.vec, g.first.vec); if (c >= bestC) { best = g; bestC = c } }
      if (best) best.members.push(a)
      else groups.push({ id: a.id, members: [a], rep: a, exact: false, first: a })
    }
    for (const g of groups) {
      g.rep = g.members.reduce((b, x) => (repScore(x) > repScore(b) ? x : b))
      groupCount++
      if (g.members.length > 1) multiGroups++
      for (const m of g.members) groupInfo.set(m.id, { group_id: g.id, is_rep: m === g.rep ? 1 : 0 })
    }

    // ---- 5.4 地点补全(同一逻辑日内,前后 3 小时内时间最近的有地点照片)----
    const located = list.filter((a) => parsePlace(a.location) && exactTime(a))
    const placeOf = new Map<string, Place | null>()
    const inferred = new Map<string, string>()
    for (const a of list) {
      const own = parsePlace(a.location)
      if (own) { placeOf.set(a.id, own); continue }
      let best: DAsset | null = null
      if (exactTime(a)) for (const b of located) if (Math.abs(b.takenAt - a.takenAt) <= D.PLACE_WINDOW_MS && (!best || Math.abs(b.takenAt - a.takenAt) < Math.abs(best.takenAt - a.takenAt))) best = b
      if (best) { inferred.set(a.id, best.location!); placeOf.set(a.id, parsePlace(best.location)); inferredPlaces++ }
      else placeOf.set(a.id, null)
    }

    // ---- 5.3 瞬间切分(用有可靠时刻的组排时间)----
    const timed = groups.filter((g) => g.exact).sort((a, b) => a.first.takenAt - b.first.takenAt)
    const segs: Group[][] = []
    if (timed.length) {
      const times = timed.map((g) => g.first.takenAt)
      const gaps = times.slice(1).map((t, i) => Math.max(1, (t - times[i]) / 1000))
      const logs = gaps.map(Math.log)
      let cur: Group[] = [timed[0]]
      for (let i = 0; i < gaps.length; i++) {
        const g = gaps[i]
        let cut = false
        if (g >= D.GAP_CUT_S) cut = true
        else if (g >= D.GAP_KEEP_S) {
          // PhotoTOC:间隔 ≥ K × 前后各 10 个间隔(只在当天)的几何均值
          const lo = Math.max(0, i - D.TOC_WINDOW), hi = Math.min(gaps.length, i + D.TOC_WINDOW + 1)
          let s = 0
          for (let j = lo; j < hi; j++) s += logs[j]
          if (logs[i] >= Math.log(D.TOC_K) + s / (hi - lo)) cut = true
          if (!cut && g >= D.SIDE_GAP_S) {
            const a = timed[i].rep, b = timed[i + 1].rep
            if (a.lat !== null && a.lon !== null && b.lat !== null && b.lon !== null && km(a.lat, a.lon, b.lat, b.lon) > D.MOVE_KM) cut = true
            if (!cut) {
              const ca = cen(timed.slice(Math.max(0, i + 1 - D.SCENE_N), i + 1)), cb = cen(timed.slice(i + 1, i + 1 + D.SCENE_N))
              if (ca && cb && dot(ca, cb) < D.SCENE_COS) cut = true
            }
          }
        }
        if (cut) { segs.push(cur); cur = [] }
        cur.push(timed[i + 1])
      }
      segs.push(cur)
      // 少于 3 个组的小段:并进 1 小时内、中心更像的邻居
      for (let k = 0; k < segs.length; k++) {
        const s = segs[k]
        if (s.length >= D.SMALL_GROUPS || segs.length === 1) continue
        const cs = cen(s)
        const cands: { j: number; c: number }[] = []
        const L = segs[k - 1], R = segs[k + 1]
        if (L && (s[0].first.takenAt - L[L.length - 1].first.takenAt) / 1000 <= D.SMALL_MERGE_S) { const c = cen(L); cands.push({ j: k - 1, c: cs && c ? dot(cs, c) : 0 }) }
        if (R && (R[0].first.takenAt - s[s.length - 1].first.takenAt) / 1000 <= D.SMALL_MERGE_S) { const c = cen(R); cands.push({ j: k + 1, c: cs && c ? dot(cs, c) : 0 }) }
        if (!cands.length) continue
        const t = cands.reduce((a, b) => (b.c > a.c ? b : a))
        if (t.j < k) segs[t.j].push(...s)
        else segs[t.j].unshift(...s)
        segs.splice(k, 1)
        k--
      }
    }
    // 只有日期的组:按去均值余弦并进当天最像的瞬间;当天没有瞬间的,自成一个日期级瞬间
    const dated: Group[] = []
    const segCen = segs.map(cen)
    for (const g of groups.filter((x) => !x.exact)) {
      const v = cvec.get(g.rep.id)
      let best = -1, bestC = -Infinity
      if (v) segCen.forEach((c, j) => { if (c) { const x = dot(v, c); if (x > bestC) { bestC = x; best = j } } })
      if (best < 0 && segs.length) best = 0
      if (best >= 0) segs[best].push(g)
      else dated.push(g)
    }

    for (const { s, isDated } of [...segs.map((s) => ({ s, isDated: false })), ...(dated.length ? [{ s: dated, isDated: true }] : [])]) {
      const members = s.flatMap((g) => g.members).sort((a, b) => a.takenAt - b.takenAt || (a.id < b.id ? -1 : 1))
      const timedMembers = isDated ? members : members.filter(exactTime)
      const id = `m-${members[0].id}`
      // 主要地点:出现最多的城市(自己有地点的算 2 票,补全的 1 票)
      const count = new Map<string, { n: number; loc: string }>()
      for (const m of members) {
        const own = parsePlace(m.location)
        const loc = own ? m.location! : inferred.get(m.id)
        const city = cityOf(placeOf.get(m.id) ?? null)
        if (!city || !loc) continue
        const e = count.get(city) ?? { n: 0, loc }
        e.n += own ? 2 : 1
        count.set(city, e)
      }
      const top = [...count.entries()].sort((a, b) => b[1].n - a[1].n)[0]
      const rawMean = mean(s.map((g) => g.rep.vec).filter((v): v is Float32Array => !!v))
      const raw = rawMean && normalize(rawMean)
      fresh.push({
        id,
        day,
        start_at: timedMembers[0]?.takenAt ?? members[0].takenAt,
        end_at: timedMembers[timedMembers.length - 1]?.takenAt ?? members[members.length - 1].takenAt,
        photo_count: members.length,
        group_count: s.length,
        dated: isDated ? 1 : 0,
        place: top ? top[1].loc : null,
        centroid: raw ? encodeVec(raw) : null,
        novelty: null,
        score: 0,
        members,
        city: top ? top[0] : null,
        cen: raw && centered(raw, mu),
        fresh: true,
      })
      for (const m of members) derived.set(m.id, { asset_id: m.id, moment_id: id, day, ...groupInfo.get(m.id)!, place_inferred: inferred.get(m.id) ?? null, photo_score: null, eligible: eligible.has(m.id) ? 1 : 0, parts: null, uniq: null })
    }
  }

  // ---- 5.6 瞬间显著性:和其他天已有的瞬间放在一起比 ----
  const old: Mo[] = ctx.moments.map((m) => {
    const raw = m.centroid ? decodeVec(hexToBytes(m.centroid)) : null
    return { ...m, photo_count: 0, dated: m.dated ? 1 : 0, centroid: null, members: [], city: cityOf(parsePlace(m.place)), cen: raw && centered(raw, mu), fresh: false }
  })
  const all = [...old, ...fresh].sort((a, b) => a.day - b.day || a.start_at - b.start_at)
  for (let i = 0, lo = 0; i < all.length; i++) {
    const m = all[i]
    while (all[lo].day < m.day - D.RECENT_DAYS) lo++
    if (!m.fresh) continue
    const recent = all.slice(lo, i) // 近 90 天里排在它前面的瞬间
    if (m.cen) {
      const ds = recent.filter((x) => x.cen).map((x) => 1 - dot(m.cen!, x.cen!)).sort((a, b) => a - b).slice(0, D.NOVEL_NEAREST)
      m.novelty = ds.length ? ds.reduce((a, b) => a + b) / ds.length : 1
    }
    ;(m as Mo & { isNew?: number }).isNew = m.city && !recent.some((x) => x.day < m.day && x.city === m.city) ? 1 : 0
  }
  // 百分位在全库的瞬间里算(其他天的分布 + 这批新的;重复组数取不取对数排名一样)
  const { groups: gD, dur: durD, nov: novD, sal: salD } = ctx.dists
  for (const m of fresh) {
    gD.add(m.group_count)
    if (!m.dated) durD.add(m.end_at - m.start_at)
    novD.add(m.novelty)
  }
  for (const m of fresh) {
    m.score = 0.4 * gD.pct(m.group_count) + 0.2 * (m.dated ? 0 : durD.pct(m.end_at - m.start_at)) + 0.2 * ((m as Mo & { isNew?: number }).isNew ?? 0) + 0.2 * (m.novelty !== null ? novD.pct(m.novelty) : 0.5)
    if (m.members.some((x) => x.rejected)) m.score *= 0.7 // 瞬间里有被你从精选里移除的照片
  }
  for (const m of fresh) salD.add(Math.round(m.score * 1000) / 1000)
  const salPct = (x: number) => salD.pct(x)
  const momentOf = new Map(fresh.map((m) => [m.id, m]))

  // ---- 5.5 照片分 ----
  // 独特性:到最近 10 个其他瞬间中心(去均值)的平均距离;其他天的来自 moment_packs,这批的是刚算的。瞬间没变的天沿用上次的(UNIQ_REUSE)
  const sameDays = new Set<number>()
  if (ctx.prev) {
    const freshByDay = new Map<number, Mo[]>()
    for (const m of fresh) freshByDay.set(m.day, [...(freshByDay.get(m.day) ?? []), m])
    const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase()
    for (const day of byDay.keys()) {
      const was = ctx.prev.moments.get(day)
      const now = freshByDay.get(day) ?? []
      if (was && was.size === now.length && now.every((m) => was.has(m.id) && was.get(m.id) === (m.centroid ? hexOf(m.centroid) : null))) sameDays.add(day)
    }
  }
  let cens: { id: string; cen: Float32Array | null }[] | null = null
  let needRefs = false, reused = 0
  const near = new Float64Array(D.UNIQ_NEAREST)
  for (const a of analyzed) {
    if (!eligible.has(a.id)) continue
    const v = cvec.get(a.id)
    const row = derived.get(a.id)!
    if (!v) continue
    const p = ctx.prev?.assets.get(a.id)
    if (p && p.uniq !== null && p.moment === row.moment_id && p.vh === vecHash(a.vec!) && sameDays.has(row.day)) {
      row.uniq = p.uniq
      reused++
      continue
    }
    if (!ctx.refs) {
      needRefs = true
      continue
    }
    cens ??= [...ctx.refs.map((x) => ({ id: x.id, cen: centered(x.vec, mu) })), ...fresh]
    near.fill(Infinity)
    for (const m of cens) {
      if (!m.cen || m.id === row.moment_id) continue
      const d = 1 - dot(v, m.cen!)
      if (d < near[D.UNIQ_NEAREST - 1]) {
        let j = D.UNIQ_NEAREST - 1
        while (j > 0 && near[j - 1] > d) { near[j] = near[j - 1]; j-- }
        near[j] = d
      }
    }
    let s = 0, n = 0
    for (const d of near) if (Number.isFinite(d)) { s += d; n++ }
    if (n) row.uniq = s / n
  }
  for (const r of derived.values()) if (r.uniq !== null) ctx.dists.uniq.add(r.uniq)
  const uniqPct = (x: number) => ctx.dists.uniq.pct(x)
  const r3 = (x: number) => Math.round(x * 1000) / 1000
  for (const a of analyzed) {
    if (!eligible.has(a.id)) continue
    const row = derived.get(a.id)!
    const sp = salPct(momentOf.get(row.moment_id)?.score ?? 0)
    const parts = {
      aes: stats.aesPct(a.aes ?? NaN),
      // 关键人物的脸够大(≥ 80px)、不糊:已命名的每张记 1,没命名的记 0.1,最多 1(5.5)
      person: personOf(a.faces, stats.faceSharpMin),
      event: sp >= D.EVENT_PCT ? 1 : sp, // 旅行做好后,旅行里的瞬间也记 1
      uniq: row.uniq !== null ? uniqPct(row.uniq) : 0.5,
      pref: prefOf(a),
      cat: CATEGORY_PRIOR[a.category ?? ''] ?? 0.4,
      own: a.ownCamera ? 1 : 0,
      tech: a.sharp !== null ? tech(a) : 0.5, // 技术质量:不加权,乘在最后(拍糊了整体打折)
    }
    row.photo_score = r3(photoScore(parts)) // 权重和质量折扣见 5.5(weights.ts)
    row.parts = JSON.stringify({ ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r3(v)])), vh: vecHash(a.vec!) })
    if (row.uniq !== null) row.uniq = Math.round(row.uniq * 1e5) / 1e5
  }

  return {
    ...(needRefs ? { needRefs } : {}),
    derived: [...derived.values()],
    moments: fresh.map(({ members: _m, city: _c, cen: _e, fresh: _f, ...m }) => {
      const { isNew: _n, ...rest } = m as typeof m & { isNew?: number }
      return { ...rest, novelty: rest.novelty === null ? null : Math.round(rest.novelty * 1e5) / 1e5, score: r3(rest.score) }
    }),
    stats: { assets: assets.length, analyzed: analyzed.length, eligible: eligible.size, groups: groupCount, multiGroups, moments: fresh.length, inferredPlaces, uniqReused: reused },
  }
}

// ---------- 每天的贡献(12.1)----------

export type DayContrib = { n: number; vsum: Float32Array; hist: SparseHist }

/** 这批每一天对全库分布和均值向量的贡献。assets 是这批的全部照片(和 deriveDays 的输入同一份),r 是 deriveDays 的结果 */
export function dayContribs(assets: (DAsset & { analyzed: boolean })[], r: DeriveResult, edges: Edges, days: number[]): Map<number, DayContrib> {
  const out = new Map<number, { n: number; vsum: Float32Array; b: SparseBuilder }>()
  const get = (d: number) => {
    let x = out.get(d)
    if (!x) out.set(d, (x = { n: 0, vsum: new Float32Array(DIM), b: new SparseBuilder(edges) }))
    return x
  }
  for (const d of days) get(d)
  const row = new Map(r.derived.map((x) => [x.asset_id, x]))
  const add = (d: number, k: Metric, v: number | null) => get(d).b.add(k, v)
  for (const a of assets) {
    if (!a.analyzed) continue
    const d = logicalDay(a.takenAt)
    if (utilCounted(a)) add(d, 'util', a.utility)
    add(d, 'sharp', a.sharp)
    add(d, 'fsharp', a.faceSharp)
    const x = row.get(a.id)
    if (x?.eligible) {
      add(d, 'aes', a.aes)
      add(d, 'uniq', x.uniq)
    }
    if (a.vec) {
      const c = get(d)
      c.n++
      for (let i = 0; i < DIM; i++) c.vsum[i] += a.vec[i]
    }
  }
  for (const m of r.moments) {
    add(m.day, 'groups', m.group_count)
    if (!m.dated) add(m.day, 'dur', m.end_at - m.start_at)
    add(m.day, 'nov', m.novelty)
    add(m.day, 'sal', m.score)
  }
  return new Map([...out].map(([d, x]) => [d, { n: x.n, vsum: x.vsum, hist: x.b.build() }]))
}

// ---------- 瞬间中心打包(12.1 第 2 条)----------

export const packOf = (day: number) => Math.floor(day / D.PACK_DAYS)
export type Pack = { ids: string[]; days: number[]; cens: Uint8Array }
const VEC_BYTES = 4 + DIM

/** 一块里的每个瞬间:id、逻辑日、归一化的原始中心 */
export function unpackMoments(p: Pack): { id: string; day: number; vec: Float32Array }[] {
  const out: { id: string; day: number; vec: Float32Array }[] = []
  p.ids.forEach((id, i) => {
    const v = decodeVec(p.cens.subarray(i * VEC_BYTES, (i + 1) * VEC_BYTES))
    if (v) out.push({ id, day: p.days[i], vec: v })
  })
  return out
}

/** 一块的内容:原来的(去掉这批重算的天)+ 这批新算的瞬间。centroid 是 encodeVec 的结果 */
export function repack(old: Pack | undefined, dropDays: Set<number>, fresh: { id: string; day: number; centroid: Uint8Array | null }[]): Pack {
  const ids: string[] = [], days: number[] = [], parts: Uint8Array[] = []
  if (old)
    old.ids.forEach((id, i) => {
      if (dropDays.has(old.days[i])) return
      ids.push(id)
      days.push(old.days[i])
      parts.push(old.cens.subarray(i * VEC_BYTES, (i + 1) * VEC_BYTES))
    })
  for (const m of fresh) {
    if (!m.centroid || m.centroid.length !== VEC_BYTES) continue
    ids.push(m.id)
    days.push(m.day)
    parts.push(m.centroid)
  }
  const cens = new Uint8Array(parts.length * VEC_BYTES)
  parts.forEach((x, i) => cens.set(x, i * VEC_BYTES))
  return { ids, days, cens }
}
