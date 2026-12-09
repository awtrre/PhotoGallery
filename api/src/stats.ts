// 每天摘要的整库重建(12.1):从现有表算出格子、每天的贡献、全库总和,不重算照片分。纯计算 + 用到的 SQL。
// Worker 分几次调用做完(index.ts 的 startStatsRebuild / statsRebuildStep):先读抽样定格子,再按时间一段一段算每天的贡献
import { DIM, excluded, logicalDay } from './derive'
import { Dist, makeEdges, METRICS, SparseBuilder, type DenseHist, type Edges, type Metric, type SparseHist } from './hist'

export type RebuildAsset = { t: number; archived: number; category: string | null; utility: number | null; sharp: number | null; aes: number | null; face_sharp: number | null; eligible: number | null; uniq: number | null; analyzed: number; clip?: string | null }
export type RebuildMoment = { id: string; centroid: string | null; day: number; start_at: number; end_at: number; group_count: number; dated: number; novelty: number | null; score: number }
export type DayRow = { day: number; n: number; vsum: Float32Array; hist: SparseHist }

/** 和 loadSql 的统计部分一致,另外带上派生结果里的参与标记和独特性(?1 = 当前图片向量模型) */
const ASSET_COLS = `a.taken_at AS t, a.archived, a.category, x.utility, x.sharp, x.aes,
    (SELECT f.sharp FROM faces f WHERE f.asset_id = a.id ORDER BY f.px DESC LIMIT 1) AS face_sharp,
    d.eligible, d.uniq, x.asset_id IS NOT NULL AS analyzed`
const ASSET_FROM = `FROM assets a LEFT JOIN asset_analysis x ON x.asset_id = a.id AND x.clip_model = ?1 LEFT JOIN asset_derived d ON d.asset_id = a.id`
/** 定格子用的抽样:每 ?2 张取一张(rowid 取模)。库再大,进 Worker 的也只有约 REBUILD_SAMPLE 行 */
export const REBUILD_SAMPLE_ASSETS_SQL = `SELECT ${ASSET_COLS} ${ASSET_FROM} WHERE a.rowid % ?2 = 0`
export const REBUILD_SAMPLE_MOMENTS_SQL = 'SELECT id, NULL AS centroid, day, start_at, end_at, group_count, dated, novelty, score FROM moments WHERE rowid % ?1 = 0'
export const REBUILD_SAMPLE_FACES_SQL = 'SELECT sharp FROM faces WHERE id % ?1 = 0'
/** 一段时间里的全部照片(带图片向量)。archived IN (0, 1) 让 SQLite 走 (archived, taken_at) 索引,只读这一段;按 id 排,向量相加的顺序固定 */
export const REBUILD_RANGE_ASSETS_SQL = `SELECT ${ASSET_COLS}, hex(x.clip) AS clip ${ASSET_FROM} WHERE a.archived IN (0, 1) AND a.taken_at >= ?2 AND a.taken_at < ?3 ORDER BY a.id`
export const REBUILD_RANGE_MOMENTS_SQL = 'SELECT id, hex(centroid) AS centroid, day, start_at, end_at, group_count, dated, novelty, score FROM moments WHERE day BETWEEN ?1 AND ?2'

/** 一张照片 / 一个瞬间往哪些分布里加什么值(回填和派生计算的口径一致) */
function assetValues(a: RebuildAsset): [Metric, number | null][] {
  if (!a.analyzed) return []
  const out: [Metric, number | null][] = [['sharp', a.sharp], ['fsharp', a.face_sharp]]
  if (!a.archived && !excluded(a)) out.push(['util', a.utility])
  if (a.eligible) out.push(['aes', a.aes], ['uniq', a.uniq])
  return out
}
function momentValues(m: RebuildMoment): [Metric, number | null][] {
  const out: [Metric, number | null][] = [['groups', m.group_count], ['nov', m.novelty], ['sal', m.score]]
  if (!m.dated) out.push(['dur', m.end_at - m.start_at])
  return out
}

/** 按这些照片和瞬间(全库或抽样)定每个分布的等频格子 */
export function rebuildEdges(assets: RebuildAsset[], moments: RebuildMoment[]): Edges {
  const vals = Object.fromEntries(METRICS.map((k) => [k, [] as number[]])) as Record<Metric, number[]>
  for (const a of assets) for (const [k, v] of assetValues(a)) if (v !== null && Number.isFinite(v)) vals[k].push(v)
  for (const m of moments) for (const [k, v] of momentValues(m)) if (v !== null && Number.isFinite(v)) vals[k].push(v)
  return Object.fromEntries(METRICS.map((k) => [k, makeEdges(vals[k])])) as Edges
}

/**
 * assets / moments:一段时间里的全部(或全库);vecs:每张已分析照片的(逻辑日, 归一化的图片向量),可以分批传进 addVec。
 * edges 不给就按这些数据自己定。返回格子、每天一行、这些天的总和
 */
export class Rebuild {
  edges: Edges
  private days = new Map<number, { n: number; vsum: Float32Array; b: SparseBuilder }>()
  constructor(assets: RebuildAsset[], moments: RebuildMoment[], edges?: Edges) {
    this.edges = edges ?? rebuildEdges(assets, moments)
    for (const a of assets) for (const [k, v] of assetValues(a)) this.day(logicalDay(a.t)).b.add(k, v)
    for (const m of moments) for (const [k, v] of momentValues(m)) this.day(m.day).b.add(k, v)
  }
  private day(d: number) {
    let x = this.days.get(d)
    if (!x) this.days.set(d, (x = { n: 0, vsum: new Float32Array(DIM), b: new SparseBuilder(this.edges) }))
    return x
  }
  addVec(t: number, v: Float32Array) {
    const x = this.day(logicalDay(t))
    x.n++
    for (let i = 0; i < DIM; i++) x.vsum[i] += v[i]
  }
  result(): { edges: Edges; days: DayRow[]; total: { n: number; vsum: Float64Array; hist: DenseHist } } {
    const days = [...this.days].sort((a, b) => a[0] - b[0]).map(([day, x]) => ({ day, n: x.n, vsum: x.vsum, hist: x.b.build() }))
    const vsum = new Float64Array(DIM)
    let n = 0
    const hist = {} as DenseHist
    for (const k of METRICS) {
      const d = new Dist(this.edges[k])
      for (const r of days) d.addSparse(r.hist[k])
      hist[k] = d.toDense()
    }
    for (const r of days) {
      n += r.n
      for (let i = 0; i < DIM; i++) vsum[i] += r.vsum[i]
    }
    return { edges: this.edges, days, total: { n, vsum, hist } }
  }
}

/** 人脸清晰度分布(People 的入簇门槛和质量分用,12.1 第 5 条):格子 + 稠密计数 */
export type FaceSharpDist = { edges: number[]; n: number[]; eq: number[] }
export function faceSharpDist(values: (number | null)[]): FaceSharpDist {
  const vs = values.filter((v): v is number => v !== null && Number.isFinite(v))
  const d = new Dist(makeEdges(vs))
  for (const v of vs) d.add(v)
  return { edges: d.edges, ...d.toDense() }
}


