// People(README「算法」)。纯计算,不碰 D1。增量:
// - assignAndCluster:一批脸(新脸;每天第一次再加上聚类池:最近 500 张没归属的 + 更早轮到的 500 张)分给已有的人(用存着的范例),剩下的聚类建新的人,未命名的人两两合并(至少一个这次变了);
// - personPicks:标脏的人按自己的脸(轻量列)重挑范例、封面(统计在 SQL 里数,见 index.ts refreshPeople);
// - rankPeople:所有人的排名和前 10 名关键人物(只用 people 表里存的统计)。
import { dot, percentiler } from './derive'

export const P = {
  // 6.1 入簇资格(只能并入、不能新建的脸不受这些限制)
  NEW_DET: 0.8,
  NEW_PX: 40,
  NEW_YAW: 45,
  NEW_SHARP_PCT: 0.2,
  // 6.2
  EXEMPLARS: 20,
  TOP_K: 3,
  // 6.3 分配
  ASSIGN: 0.4,
  ASSIGN_MARGIN: 0.06,
  /** 分配时先和每个人的范例平均向量比一次(= 和他全部范例的平均相似度),只有到这个数的、或者最像的前 ASSIGN_TOP 个人,
   *  才逐张比范例(TOP_K 平均)。线上数据里逐张比 ≥ 0.30(够得上建议)的,平均相似度最低 0.11;不相干的中位数 0.04;
   *  拿 200 个由相近的脸拼成的人试,0.06 时分配和建议和全比完全一样(0.08 会漏 4 个建议)。人不超过 ASSIGN_TOP 个时和以前一样全比 */
  ASSIGN_PREFILTER: 0.06,
  ASSIGN_TOP: 8,
  SUGGEST: 0.3,
  // 6.4 聚类
  CLUSTER: 0.42,
  MERGE: 0.36,
  MIN_GROUPS: 5,
  MIN_DAYS: 3,
  SHOW_GROUPS: 8,
  SHOW_OWN_DAYS: 2,
  /** 6.4 第 5 步:没命名的人,范例两两平均相似度到这个数才显示(和合并同一个数) */
  COHERE: 0.36,
  /** 聚类池(每天一次):最近这么多张没归属的脸 + 更早的一段(POOL_SLICE 张,每天往前挪一段,两年内转一圈)。
   *  计算量跟池子大小的平方走,免费版一次调用的 CPU 只够一千张左右;更早的脸几天轮一遍 */
  POOL_RECENT: 500,
  POOL_SLICE: 500,
  /** 统计超过这么多天、近 90 天里出现过的人,也重算一次("近 90 天"项跟着时间走) */
  STATS_MAX_AGE: 7,
  // 6.6
  ME_MIN_SELFIES: 3,
  // 6.7
  RECENT_DAYS: 90,
  KEY_PEOPLE: 10,
}

export type PFace = {
  id: number
  asset: string
  vec: Float32Array
  person: number | null
  src: string
  det: number
  px: number
  yaw: number | null
  sharp: number | null
  suggest: number | null
  day: number
  group: string
  selfie: boolean
  own: boolean
}

export type PPerson = {
  id: number
  name: string | null
  isMe: boolean
  visibility: string
  cover: number | null
  coverUser: boolean
  isKey: boolean
}

/** 范例脸两两的平均相似度(6.4 第 5 步):真人 0.37~0.57,动漫、侧脸、后脑勺串起来的杂项簇约 0.30 */
export function coherence(ex: Float32Array[]): number {
  let sum = 0, n = 0
  for (let i = 0; i < ex.length; i++) for (let j = i + 1; j < ex.length; j++) { sum += dot(ex[i], ex[j]); n++ }
  return n ? sum / n : 1
}

/** 在 People 里显示(6.4 第 4、5 步):"我"、命名过的、收藏的、用户动过的人(kept:手动换过封面或手动归过脸)总显示;
 *  其余没命名的要过显示门槛,而且自己像自己。用户改过的人不会因为门槛没过就消失 */
export function personShown(p: { isMe: boolean; name: string | null; visibility?: string | null; kept?: boolean; groups: number; ownDays: number; exemplars: Float32Array[] }): boolean {
  if (p.isMe || p.name || p.visibility === 'favorite' || p.kept) return true
  return p.groups >= P.SHOW_GROUPS && p.ownDays >= P.SHOW_OWN_DAYS && coherence(p.exemplars) >= P.COHERE
}

/** 一张脸和一个人的相似度:和范例余弦前 K 个的平均(6.2) */
export const simToPerson = (v: Float32Array, ex: Float32Array[]) => simTo(v, ex)
function simTo(v: Float32Array, ex: Float32Array[]): number {
  if (!ex.length) return -1
  const top = [-2, -2, -2]
  for (const e of ex) {
    const s = dot(v, e)
    if (s > top[2]) {
      if (s > top[0]) { top[2] = top[1]; top[1] = top[0]; top[0] = s }
      else if (s > top[1]) { top[2] = top[1]; top[1] = s }
      else top[2] = s
    }
  }
  const k = Math.min(P.TOP_K, ex.length)
  let sum = 0
  for (let i = 0; i < k; i++) sum += top[i]
  return sum / k
}

/** 两组范例互算:所有两两余弦里前 K 个的平均 */
function simSets(a: Float32Array[], b: Float32Array[]): number {
  if (!a.length || !b.length) return -1
  const all: number[] = []
  for (const x of a) for (const y of b) all.push(dot(x, y))
  all.sort((p, q) => q - p)
  const k = Math.min(P.TOP_K, all.length)
  let sum = 0
  for (let i = 0; i < k; i++) sum += all[i]
  return sum / k
}

/** 不能并在一起的两张脸的相似度(同一张照片里的两张脸):极小的有限值,平均之后还是远低于门槛,所以含这两张脸的簇永远并不到一起 */
const APART = -1e9

/** 平均链接层次聚类(NN-chain,O(n²)),在 cut 处切开,返回每一簇的下标。apart(i, j):这两张脸不能在同一簇(同一张照片里的两张脸) */
function averageLinkage(vecs: Float32Array[], cut: number, apart?: (i: number, j: number) => boolean): number[][] {
  const n = vecs.length
  if (n === 0) return []
  const S = new Float32Array(n * n)
  for (let i = 0; i < n; i++) {
    S[i * n + i] = -Infinity
    for (let j = i + 1; j < n; j++) {
      const s = apart?.(i, j) ? APART : dot(vecs[i], vecs[j])
      S[i * n + j] = s
      S[j * n + i] = s
    }
  }
  const size = new Int32Array(n).fill(1)
  const alive = new Uint8Array(n).fill(1)
  const parent = Array.from({ length: n }, (_, i) => i) // 并查集:只记 ≥ cut 的合并
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])))
  let left = n
  const chain: number[] = []
  while (left > 1) {
    if (!chain.length) {
      for (let i = 0; i < n; i++) if (alive[i]) { chain.push(i); break }
    }
    const a = chain[chain.length - 1]
    let best = -1, bestS = -Infinity
    for (let j = 0; j < n; j++) {
      if (!alive[j] || j === a) continue
      const s = S[a * n + j]
      if (s > bestS) { bestS = s; best = j }
    }
    const prev = chain.length > 1 ? chain[chain.length - 2] : -1
    if (prev >= 0 && S[a * n + prev] >= bestS) {
      // a 和 prev 互为最近:合并(b 并进 a)
      chain.pop()
      chain.pop()
      const b = prev
      const sab = S[a * n + b]
      if (sab >= cut) parent[find(b)] = find(a)
      for (let j = 0; j < n; j++) {
        if (!alive[j] || j === a || j === b) continue
        const s = (size[a] * S[a * n + j] + size[b] * S[b * n + j]) / (size[a] + size[b])
        S[a * n + j] = s
        S[j * n + a] = s
      }
      size[a] += size[b]
      alive[b] = 0
      left--
    } else chain.push(best)
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const r = find(i)
    const g = groups.get(r)
    if (g) g.push(i)
    else groups.set(r, [i])
  }
  return [...groups.values()]
}

/** 人脸清晰度的分布(全部脸,回填时定好,见 stats.ts faceSharpDist):质量分和入簇门槛用 */
export type FaceSharp = { pct: (x: number) => number; min: number }

type QFace = Pick<PFace, 'det' | 'sharp' | 'px'>
const quality = (q: FaceSharp) => (f: QFace) => f.det * q.pct(f.sharp ?? NaN) * Math.min(1, f.px / 80)
export const canFound = (q: FaceSharp) => (f: PFace) => f.det >= P.NEW_DET && f.px >= P.NEW_PX && Math.abs(f.yaw ?? 0) <= P.NEW_YAW && (f.sharp ?? -Infinity) >= q.min

/** 范例:你确认过的优先,其余按质量;尽量分散在不同的天(6.2) */
export function pickExemplars<T extends QFace & Pick<PFace, 'src' | 'day'>>(fs: T[], q: FaceSharp): T[] {
  const qual = quality(q)
  const sorted = [...fs].sort((a, b) => (a.src === 'user' ? 0 : 1) - (b.src === 'user' ? 0 : 1) || qual(b) - qual(a))
  const out: T[] = []
  const usedDays = new Set<number>()
  for (const f of sorted) {
    if (out.length >= P.EXEMPLARS) break
    if (f.src === 'user' || !usedDays.has(f.day)) {
      out.push(f)
      usedDays.add(f.day)
    }
  }
  for (const f of sorted) {
    if (out.length >= P.EXEMPLARS) break
    if (!out.includes(f)) out.push(f)
  }
  return out
}

/** 分配一张脸大约要算几次点积(有 n 个人有范例;超过 ASSIGN_TOP 个人时按约 4 成过筛估):一次调用读多少张脸按它定 */
export const assignCost = (n: number) => (n <= P.ASSIGN_TOP ? 20 * n : n + 20 * (P.ASSIGN_TOP + 0.4 * (n - P.ASSIGN_TOP)))

/** 一个人(已经存着范例) */
export type PersonEx = { id: number; name: string | null; exemplars: Float32Array[] }

export type AssignResult = {
  /** 这批里归属或建议变了的脸 */
  faces: { id: number; person: number | null; suggest: number | null }[]
  /** 新建的人(id 从现有最大往后排)和他们的范例 */
  created: { id: number; exemplars: Float32Array[] }[]
  /** 自动合并:from 并进 into(from 之后删掉) */
  merged: { from: number; into: number }[]
}

/**
 * faces:这次要处理的脸(新脸,和每天第一次的聚类池);people:所有人和存着的范例。
 * cluster = true 时没归属、能新建的脸聚类建新的人(每天最多一次)。touched:这次以外范例变过的人(合并检查也看他们)
 */
/**
 * 一张照片里一个人最多一张脸(12.4):
 * - taken:这批脸所在照片里,库里已经归属的脸(照片 → 人)。分配时这些人在那张照片里已经"满了"
 * - together:库里在同一张照片里一起出现过的两个未命名的人("小:大")。这样的两个人不会自动合并
 */
export type AssignCtx = { taken?: { asset: string; person: number }[]; together?: Set<string> }

export function assignAndCluster(faces: PFace[], people: PersonEx[], rejects: Set<string>, answered: Set<string>, q: FaceSharp, cluster: boolean, touched: Set<number> = new Set(), ctx: AssignCtx = {}): AssignResult {
  const person = new Map<number, number | null>(faces.map((f) => [f.id, f.person]))
  const suggest = new Map<number, number | null>(faces.map((f) => [f.id, f.suggest]))
  const ex = new Map(people.map((p) => [p.id, p.exemplars]))
  const named = new Map(people.map((p) => [p.id, p.name]))
  const gained = new Map<number, Float32Array[]>() // 这次分到脸的人:这些脸也当范例看(合并检查用)
  let nextId = Math.max(0, ...people.map((p) => p.id)) + 1
  const pairKey = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`

  // 每张照片里已经有谁:库里的(taken)+ 这批里已经归属的。分到一个人以后他在这张照片里就满了
  const inAsset = new Map<string, Set<number>>()
  const occupy = (asset: string, p: number) => {
    const s = inAsset.get(asset)
    if (s) s.add(p)
    else inAsset.set(asset, new Set([p]))
  }
  for (const t of ctx.taken ?? []) occupy(t.asset, t.person)
  for (const f of faces) if (f.person != null) occupy(f.asset, f.person)
  const byAsset = new Map<string, PFace[]>()
  for (const f of faces) {
    const g = byAsset.get(f.asset)
    if (g) g.push(f)
    else byAsset.set(f.asset, [f])
  }

  /**
   * 6.3:没归属的脸分给 ids 里的人;0.30~0.40 记建议。onlyBetter:只在比原来的建议更好时改(第二遍只看新建的人)
   * 按照片分:每轮在这张照片还没分的脸里,挑"最像某个人"的那一张先分,这个人在这张照片里就满了;
   * 其余的脸只能分给照片里还没有的人,而且要比所有别的人(包括已经满了的)都像出一截(margin),否则不分
   * (我弟和我长得像:我那张先分给"我",我弟那张最像的还是"我",别人都不够格,就保持没归属,等你起名)
   */
  const cens = new Map<number, { ex: Float32Array[]; c: Float32Array }>()
  const cenOf = (p: number, e: Float32Array[]) => {
    const hit = cens.get(p)
    if (hit?.ex === e) return hit.c
    const c = new Float32Array(e[0].length)
    for (const v of e) for (let i = 0; i < c.length; i++) c[i] += v[i] / e.length
    cens.set(p, { ex: e, c })
    return c
  }
  /** 这张脸要逐张比范例的人(先用平均向量筛,见 P.ASSIGN_PREFILTER) */
  const candidates = (f: PFace, ids: number[]) => {
    const xs = ids.filter((p) => ex.get(p)?.length && !rejects.has(`${f.id}:${p}`))
    if (xs.length <= P.ASSIGN_TOP) return xs
    const avg = xs.map((p) => dot(f.vec, cenOf(p, ex.get(p)!)))
    const top = [...avg].sort((a, b) => b - a)[P.ASSIGN_TOP - 1]
    return xs.filter((_, i) => avg[i] >= top || avg[i] >= P.ASSIGN_PREFILTER) // 保持原来的顺序:相似度一样时挑谁和以前一样
  }
  const assign = (ids: number[], onlyBetter: boolean) => {
    for (const [asset, group] of byAsset) {
      let left = group.filter((f) => person.get(f.id) == null)
      if (!left.length) continue
      const sims = new Map<number, [number, number][]>() // 脸 → [人, 相似度],从高到低
      for (const f of left) {
        const xs: [number, number][] = []
        for (const p of candidates(f, ids)) xs.push([p, simTo(f.vec, ex.get(p)!)])
        sims.set(f.id, xs.sort((x, y) => y[1] - x[1]))
      }
      const best = (f: PFace) => {
        const has = inAsset.get(asset)
        const xs = sims.get(f.id)!
        const i = xs.findIndex(([p]) => !has?.has(p))
        if (i < 0) return { p: -1, s: -Infinity, ok: false }
        const [p, s] = xs[i]
        const other = xs.find(([o]) => o !== p)?.[1] ?? -Infinity
        return { p, s, ok: s >= P.ASSIGN && s - other >= P.ASSIGN_MARGIN }
      }
      for (;;) {
        let pick: PFace | null = null
        let pb = -1, ps = -Infinity
        for (const f of left) {
          const b = best(f)
          if (b.ok && b.s > ps) { pick = f; pb = b.p; ps = b.s }
        }
        if (!pick) break
        person.set(pick.id, pb)
        suggest.set(pick.id, null)
        occupy(asset, pb)
        const g = gained.get(pb) ?? []
        if (g.length < P.EXEMPLARS) g.push(pick.vec)
        gained.set(pb, g)
        left = left.filter((f) => f !== pick)
      }
      for (const f of left) {
        const b = best(f)
        const sug = b.p >= 0 && b.s >= P.SUGGEST ? b.p : null
        if (!onlyBetter || sug != null) suggest.set(f.id, sug)
      }
    }
  }

  // 1. 分配
  assign([...ex.keys()], false)

  // 2. 没归属、能新建的脸聚类:先严(0.42)后合(0.36),过线(≥ 5 个重复组、≥ 3 天)的建成未命名的人
  const created: AssignResult['created'] = []
  if (cluster) {
    const found = canFound(q)
    const pool = faces.filter((f) => person.get(f.id) == null && found(f))
    // 同一张照片里的两张脸不进同一簇,也不让含它们的两簇合并
    const clusters = averageLinkage(pool.map((f) => f.vec), P.CLUSTER, (i, j) => pool[i].asset === pool[j].asset).map((ix) => ix.map((i) => pool[i]))
    const cex = clusters.map((c) => pickExemplars(c, q).map((f) => f.vec))
    const cassets = clusters.map((c) => new Set(c.map((f) => f.asset)))
    const cp = clusters.map((_, i) => i)
    const cfind = (x: number): number => (cp[x] === x ? x : (cp[x] = cfind(cp[x])))
    for (let i = 0; i < clusters.length; i++) {
      if (clusters[i].length < 2) continue
      for (let j = i + 1; j < clusters.length; j++) {
        if (clusters[j].length < 2) continue
        if (simSets(cex[i], cex[j]) < P.MERGE) continue
        const ri = cfind(i), rj = cfind(j)
        if (ri === rj || [...cassets[rj]].some((x) => cassets[ri].has(x))) continue
        cp[rj] = ri
        for (const x of cassets[rj]) cassets[ri].add(x)
      }
    }
    const merged = new Map<number, PFace[]>()
    for (let i = 0; i < clusters.length; i++) {
      const r = cfind(i)
      merged.set(r, [...(merged.get(r) ?? []), ...clusters[i]])
    }
    for (const c of merged.values()) {
      if (new Set(c.map((f) => f.group)).size < P.MIN_GROUPS || new Set(c.map((f) => f.day)).size < P.MIN_DAYS) continue
      const id = nextId++
      const e = pickExemplars(c, q).map((f) => f.vec)
      created.push({ id, exemplars: e })
      ex.set(id, e)
      named.set(id, null)
      for (const f of c) {
        person.set(f.id, id)
        suggest.set(f.id, null)
        occupy(f.asset, id)
      }
    }
    // 再分配一遍:不能新建的脸也能并进刚建的人
    if (created.length) assign(created.map((c) => c.id), true)
  }

  // 3. 两个未命名的人 ≥ 0.36 自动合并(至少一个这次变了;并进早建的那个:id 稳定,"我"、你选的封面、确认过的脸都留在原来那个人身上)
  const mergedOut: { from: number; into: number }[] = []
  {
    const changed = new Set<number>([...gained.keys(), ...created.map((c) => c.id), ...touched])
    const exOf = (p: number) => [...(ex.get(p) ?? []), ...(gained.get(p) ?? [])]
    const unnamed = [...ex.keys()].filter((p) => !named.get(p) && exOf(p).length)
    const up = new Map(unnamed.map((p) => [p, p]))
    const ufind = (x: number): number => (up.get(x) === x ? x : (up.set(x, ufind(up.get(x)!)), up.get(x)!))
    // 在同一张照片里一起出现过的两个人不合并:库里的(together)+ 这批照片里现在的归属
    const together = new Set(ctx.together)
    for (const ps of inAsset.values()) {
      const xs = [...ps]
      for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) together.add(pairKey(xs[i], xs[j]))
    }
    const members = new Map(unnamed.map((p) => [p, [p]]))
    const clash = (ra: number, rb: number) => members.get(ra)!.some((x) => members.get(rb)!.some((y) => together.has(pairKey(x, y))))
    for (const a of unnamed) {
      if (!changed.has(a)) continue
      for (const b of unnamed) {
        if (a === b || (changed.has(b) && b < a)) continue // 两个都变了的只算一次
        if (answered.has(`${Math.min(a, b)}:${Math.max(a, b)}`)) continue // 你说过不是同一个人
        if (simSets(exOf(a), exOf(b)) < P.MERGE) continue
        const ra = ufind(a), rb = ufind(b)
        if (ra === rb || clash(ra, rb)) continue
        const [into, from] = ra < rb ? [ra, rb] : [rb, ra]
        up.set(from, into)
        members.get(into)!.push(...members.get(from)!)
      }
    }
    for (const p of unnamed) {
      const into = ufind(p)
      if (into === p) continue
      mergedOut.push({ from: p, into })
      for (const f of faces) {
        if (person.get(f.id) === p) person.set(f.id, into)
        if (suggest.get(f.id) === p) suggest.set(f.id, into)
      }
    }
  }
  const gone = new Set(mergedOut.map((m) => m.from))
  const changedFaces = faces
    .filter((f) => person.get(f.id) !== f.person || suggest.get(f.id) !== f.suggest)
    .map((f) => ({ id: f.id, person: person.get(f.id) ?? null, suggest: person.get(f.id) == null ? (suggest.get(f.id) ?? null) : null }))
  // 新建的人又并进别人的:不用建,也不用在库里合并(脸已经直接归到 into)
  const createdIds = new Set(created.map((c) => c.id))
  return { faces: changedFaces, created: created.filter((c) => !gone.has(c.id)), merged: mergedOut.filter((m) => !createdIds.has(m.from)) }
}

/** 一个人的脸的轻量信息(不带向量):挑范例、封面只用这些,挑中的再去读向量 */
export type LightFace = Pick<PFace, 'id' | 'src' | 'det' | 'px' | 'sharp' | 'day'>

/** 范例(最多 P.EXEMPLARS 张)和封面:你指定过、还在这个人里的封面不动,否则用范例里最大最清楚的那张 */
export function personPicks(fs: LightFace[], q: FaceSharp, cover: number | null, coverUser: boolean): { exemplars: LightFace[]; cover: number } {
  const ex = pickExemplars(fs, q)
  const best = [...ex].sort((a, b) => b.px * q.pct(b.sharp ?? NaN) - a.px * q.pct(a.sharp ?? NaN))[0]
  return { exemplars: ex, cover: coverUser && cover != null && fs.some((f) => f.id === cover) ? cover : best.id }
}

export type RankIn = { id: number; name: string | null; isMe: boolean; visibility: string; kept?: boolean; days: number; recentDays: number; groups: number; ownDays: number; exemplars: Float32Array[] }

/** 排名(6.7)和关键人物(不含"我"和隐藏的;要过显示门槛):收藏的人全算(收藏 = 多显示),再按排名补到 10 个。排名里收藏和命名一样加 0.2 */
export function rankPeople(ps: RankIn[]): Map<number, { rank: number; isKey: boolean }> {
  const logDays = percentiler(ps.map((p) => Math.log(Math.max(1, p.days))))
  const recentPct = percentiler(ps.map((p) => p.recentDays))
  const fav = (p: RankIn) => p.visibility === 'favorite'
  const out = new Map(ps.map((p) => [p.id, { rank: 0.5 * logDays(Math.log(Math.max(1, p.days))) + 0.3 * recentPct(p.recentDays) + 0.2 * (p.name || fav(p) ? 1 : 0), isKey: false }]))
  const cands = ps.filter((p) => personShown(p) && !p.isMe && p.visibility !== 'hidden').sort((a, b) => Number(fav(b)) - Number(fav(a)) || out.get(b.id)!.rank - out.get(a.id)!.rank)
  cands.slice(0, Math.max(P.KEY_PEOPLE, cands.filter(fav).length)).forEach((p) => (out.get(p.id)!.isKey = true))
  return out
}
