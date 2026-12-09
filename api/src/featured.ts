// Featured Photos(README「算法」):全库轮换的精选队列,每天加一批。纯计算,不碰 D1。
// 候选池:参与的照片、每个重复组只要代表(asset_derived.is_rep),按照片分从高到低,每个瞬间最多 2 张、每个月最多占池子的 15%,取前 poolSize 张。
// 张数不写死:每天加几张按库的大小(已分析的照片数)算;精选网格显示最近 30 天加进来的全部(30 天内不重复抽,所以没有重复)。
// 每天从池子里按照片分加权抽一批;和这批里已抽到的、最近展示过的照片太像(去均值余弦 ≥ 0.5)的跳过,代替文档里候选池上的 MMR
// (MMR 要 600 × 候选数次 512 维点积,这样只比较抽中的几十张)

export const F = {
  PER_MOMENT: 2,
  MONTH_SHARE: 0.15,
  PER_BATCH_PHOTOS: 700, // 每 700 张已分析的照片每天加 1 张(7000 张 → 10 张)
  BATCH_MIN: 5,
  BATCH_MAX: 20,
  SEED_BATCHES: 6, // 队列是空的时候(第一次)一次补几批
  SHOW_DAYS: 30, // 精选网格显示最近 30 天加进来的
  REPEAT_DAYS: 30, // 30 天内进过队列的不再抽
  SIMILAR_COS: 0.5, // 去均值余弦,超过算"太像"
  TRIES: 400, // 一批最多抽这么多次(都太像就少几张)
}

/** 每天加几张:按已分析的照片数,5~20 张 */
export const batchSize = (analyzed: number) => Math.max(F.BATCH_MIN, Math.min(F.BATCH_MAX, Math.round(analyzed / F.PER_BATCH_PHOTOS)))
/** 候选池多大:至少 600,够 30 天每天抽一批再富余一倍 */
export const poolSize = (batch: number) => Math.max(600, batch * F.REPEAT_DAYS * 2)

export type FeaturedCand = { id: string; score: number; moment: string; month: string; vec: Float32Array }

/** 候选(已按照片分从高到低)→ 池子:每个瞬间最多 2 张,每个月最多 15% */
export function buildPool(cands: FeaturedCand[], size: number): FeaturedCand[] {
  const perMoment = new Map<string, number>()
  const perMonth = new Map<string, number>()
  const monthMax = Math.ceil(size * F.MONTH_SHARE)
  const pool: FeaturedCand[] = []
  for (const c of cands) {
    if (pool.length >= size) break
    if ((perMoment.get(c.moment) ?? 0) >= F.PER_MOMENT || (perMonth.get(c.month) ?? 0) >= monthMax) continue
    perMoment.set(c.moment, (perMoment.get(c.moment) ?? 0) + 1)
    perMonth.set(c.month, (perMonth.get(c.month) ?? 0) + 1)
    pool.push(c)
  }
  return pool
}

/** 去均值后归一化 */
export function centered(v: Float32Array, mu: Float32Array): Float32Array {
  const out = new Float32Array(v.length)
  let n = 0
  for (let i = 0; i < v.length; i++) {
    out[i] = v[i] - mu[i]
    n += out[i] * out[i]
  }
  n = Math.sqrt(n) || 1
  for (let i = 0; i < v.length; i++) out[i] /= n
  return out
}
const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/** 从池子里按照片分加权抽 n 张(不放回)。recent:最近展示过的照片的去均值向量,抽到和它们或这批里已抽到的太像的就跳过 */
export function drawBatch(pool: FeaturedCand[], n: number, mu: Float32Array, recent: Float32Array[], rand: () => number = Math.random): FeaturedCand[] {
  const left = pool.map((c) => ({ c, w: Math.max(c.score, 0.01) ** 2 })) // 平方:分高的明显更容易抽到
  const seen = [...recent]
  const out: FeaturedCand[] = []
  for (let t = 0; t < F.TRIES && out.length < n && left.length; t++) {
    let total = 0
    for (const x of left) total += x.w
    let r = rand() * total
    let k = 0
    while (k < left.length - 1 && r >= left[k].w) r -= left[k++].w
    const [{ c }] = left.splice(k, 1)
    const v = centered(c.vec, mu)
    if (seen.some((s) => dot(s, v) >= F.SIMILAR_COS)) continue
    seen.push(v)
    out.push(c)
  }
  return out
}
