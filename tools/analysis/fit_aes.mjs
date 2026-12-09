// 蒸馏美学头:MobileCLIP2 向量 → L/14 LAION 分的岭回归。5 折看留出效果,再用全部数据拟合,输出 aes_head.json { w, b }
import fs from 'node:fs'
const D = JSON.parse(fs.readFileSync('distill_data.json', 'utf8'))
const X = D.map((d) => d.v), y = D.map((d) => d.t)
const dim = X[0].length
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }
const rank = (a) => { const o = a.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]); const r = []; o.forEach((p, k) => (r[p[1]] = k)); return r }
const pearson = (a, b) => { const ma = a.reduce((s, x) => s + x) / a.length, mb = b.reduce((s, x) => s + x) / b.length; let sab = 0, sa = 0, sb = 0; for (let i = 0; i < a.length; i++) { sab += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2 } return sab / Math.sqrt(sa * sb) }
function fit(idx, lam) {
  const d = dim + 1
  const A = Array.from({ length: d }, () => new Float64Array(d)), bv = new Float64Array(d)
  for (const k of idx) {
    const x = [...X[k], 1]
    for (let i = 0; i < d; i++) { bv[i] += x[i] * y[k]; const Ai = A[i]; for (let j = i; j < d; j++) Ai[j] += x[i] * x[j] }
  }
  for (let i = 0; i < d; i++) { for (let j = 0; j < i; j++) A[i][j] = A[j][i]; if (i < dim) A[i][i] += lam }
  for (let c = 0; c < d; c++) {
    let p = c; for (let r = c + 1; r < d; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    ;[A[c], A[p]] = [A[p], A[c]]; [bv[c], bv[p]] = [bv[p], bv[c]]
    for (let r = c + 1; r < d; r++) { const f = A[r][c] / A[c][c]; if (!f) continue; for (let j = c; j < d; j++) A[r][j] -= f * A[c][j]; bv[r] -= f * bv[c] }
  }
  const w = new Float64Array(d)
  for (let r = d - 1; r >= 0; r--) { let s = bv[r]; for (let j = r + 1; j < d; j++) s -= A[r][j] * w[j]; w[r] = s / A[r][r] }
  return w
}
const all = X.map((_, i) => i)
let best = null
for (const lam of [0.1, 0.3, 1, 3]) {
  const pred = new Array(X.length)
  for (let f = 0; f < 5; f++) {
    const w = fit(all.filter((i) => i % 5 !== f), lam)
    for (const i of all) if (i % 5 === f) pred[i] = dot([...X[i], 1], w)
  }
  const s = pearson(rank(pred), rank(y)), r = pearson(pred, y)
  console.log(`λ=${lam}  留出 spearman ${s.toFixed(3)}  pearson ${r.toFixed(3)}`)
  if (!best || s > best.s) best = { lam, s, r }
}
const w = fit(all, best.lam)
fs.writeFileSync('aes_head.json', JSON.stringify({ w: Array.from(w.slice(0, dim)), b: w[dim], n: X.length, lam: best.lam, spearman: best.s, pearson: best.r }))
console.log('用', X.length, '张拟合;选 λ =', best.lam)
