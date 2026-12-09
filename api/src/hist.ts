// 固定格子的直方图(README「算法」):每天一份稀疏贡献,全库 = 各天加起来。
// 格子在回填时按当时的数据定(等频,最多 201 个边),之后不变;每个边都是一格的下沿,最后一格是 [最后一个边, ∞)。
// 每格记两个数:落在这格的个数、正好等于下沿的个数。离散的值(重复组数)和扎堆的值(很多 0)都落在边上,
// 所以百分位和 percentiler 的"比它小的 + 一半并列"一致;其余在格内线性插值。

export const BINS = 200
export const METRICS = ['util', 'sharp', 'fsharp', 'aes', 'uniq', 'groups', 'dur', 'nov', 'sal'] as const
export type Metric = (typeof METRICS)[number]
export type Edges = Record<Metric, number[]>
/** 一天的贡献:每个分布 [格, 个数, 等于下沿的个数][](只列非零的格) */
export type SparseHist = Partial<Record<Metric, [number, number, number][]>>
/** 全库总和:每个分布两个等长数组 */
export type DenseHist = Record<Metric, { n: number[]; eq: number[] }>

/** 进直方图前统一取 5 位小数(比较"等于下沿"要用同一个精度) */
export const r5 = (x: number) => Math.round(x * 1e5) / 1e5

/** 从全库的值定格子:排序后取 201 个等距的分位点,去重 */
export function makeEdges(values: number[]): number[] {
  const s = values.filter(Number.isFinite).map(r5).sort((a, b) => a - b)
  if (!s.length) return [0]
  const out: number[] = []
  for (let i = 0; i <= BINS; i++) {
    const v = s[Math.floor((i * (s.length - 1)) / BINS)]
    if (!out.length || v > out[out.length - 1]) out.push(v)
  }
  return out
}

/** x 落在哪一格(最大的、下沿 ≤ x 的那格;比第一个边还小的算第 0 格) */
function binOf(edges: number[], x: number): number {
  let lo = 0, hi = edges.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (edges[m] <= x) lo = m + 1; else hi = m }
  return Math.max(0, lo - 1)
}

/** 一个分布:底数(稠密)上可以加减值或稀疏贡献,算百分位、分位数前 finalize */
export class Dist {
  readonly n: Float64Array
  readonly eq: Float64Array
  private cum: Float64Array | null = null
  total = 0
  constructor(readonly edges: number[], base?: { n: number[]; eq: number[] }) {
    this.n = new Float64Array(edges.length)
    this.eq = new Float64Array(edges.length)
    if (base) for (let i = 0; i < edges.length; i++) { this.n[i] = base.n[i] ?? 0; this.eq[i] = base.eq[i] ?? 0 }
    for (const v of this.n) this.total += v
  }
  add(x: number | null | undefined, w = 1) {
    if (x === null || x === undefined || !Number.isFinite(x)) return
    const v = r5(x)
    const b = binOf(this.edges, v)
    this.n[b] += w
    if (v === this.edges[b]) this.eq[b] += w
    this.total += w
    this.cum = null
  }
  addSparse(s: [number, number, number][] | undefined, w = 1) {
    if (!s) return
    for (const [b, n, eq] of s) {
      if (b < 0 || b >= this.edges.length) continue
      this.n[b] += w * n
      this.eq[b] += w * eq
      this.total += w * n
    }
    this.cum = null
  }
  private prefix(): Float64Array {
    if (this.cum) return this.cum
    const c = new Float64Array(this.edges.length + 1)
    for (let i = 0; i < this.edges.length; i++) c[i + 1] = c[i] + Math.max(0, this.n[i])
    return (this.cum = c)
  }
  /** 和 percentiler 一样:比 x 小的占多少(并列算一半);空的给 0.5 */
  pct(x: number): number {
    if (!(this.total > 0) || !Number.isFinite(x)) return 0.5
    const c = this.prefix()
    const T = c[this.edges.length]
    const v = r5(x)
    const e = this.edges
    if (v < e[0]) return 0
    const b = binOf(e, v)
    const n = Math.max(0, this.n[b]), eq = Math.min(n, Math.max(0, this.eq[b]))
    if (v === e[b]) return (c[b] + eq / 2) / T
    const f = b + 1 < e.length ? (v - e[b]) / (e[b + 1] - e[b]) : 0.5
    return Math.min(1, (c[b] + eq + (n - eq) * f) / T)
  }
  /** 和 quantile 一样:排序后第 floor(q × 总数) 个;空的给 -Infinity */
  quantile(q: number): number {
    const c = this.prefix()
    const T = c[this.edges.length]
    if (!(T > 0)) return -Infinity
    const k = Math.min(T - 1, Math.floor(q * T))
    const e = this.edges
    for (let b = 0; b < e.length; b++) {
      if (k >= c[b + 1]) continue
      const n = Math.max(0, this.n[b]), eq = Math.min(n, Math.max(0, this.eq[b]))
      const idx = k - c[b]
      if (idx < eq || b + 1 >= e.length || n - eq <= 0) return e[b]
      return e[b] + ((idx - eq + 0.5) / (n - eq)) * (e[b + 1] - e[b])
    }
    return e[e.length - 1]
  }
  toDense(): { n: number[]; eq: number[] } {
    return { n: Array.from(this.n, (x) => Math.round(x)), eq: Array.from(this.eq, (x) => Math.round(x)) }
  }
}

/** 一天的贡献:按格累加,最后转成稀疏 */
export class SparseBuilder {
  private m = new Map<Metric, Map<number, [number, number]>>()
  constructor(private edges: Edges) {}
  add(metric: Metric, x: number | null | undefined) {
    if (x === null || x === undefined || !Number.isFinite(x)) return
    const e = this.edges[metric]
    const v = r5(x)
    const b = binOf(e, v)
    let mm = this.m.get(metric)
    if (!mm) this.m.set(metric, (mm = new Map()))
    const cur = mm.get(b) ?? [0, 0]
    cur[0]++
    if (v === e[b]) cur[1]++
    mm.set(b, cur)
  }
  build(): SparseHist {
    const out: SparseHist = {}
    for (const [k, mm] of this.m) out[k] = [...mm.entries()].sort((a, b) => a[0] - b[0]).map(([b, [n, eq]]) => [b, n, eq])
    return out
  }
}

export const emptyDense = (edges: Edges): DenseHist =>
  Object.fromEntries(METRICS.map((k) => [k, { n: new Array(edges[k].length).fill(0), eq: new Array(edges[k].length).fill(0) }])) as DenseHist

/** 全库总和 + 若干天的贡献(w = -1 是减掉) */
export function distsFrom(edges: Edges, total: DenseHist, adjust: { hist: SparseHist; w: number }[]): Record<Metric, Dist> {
  const out = {} as Record<Metric, Dist>
  for (const k of METRICS) {
    const d = new Dist(edges[k], total[k])
    for (const a of adjust) d.addSparse(a.hist[k], a.w)
    out[k] = d
  }
  return out
}
