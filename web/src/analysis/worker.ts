/// <reference lib="webworker" />
// 分析 Worker:一张照片 → 图片向量(MobileCLIP2-S0)、清晰度和曝光、人脸(YuNet 检测 + w600k_mbf 特征)。
// 图片向量和清晰度曝光用 400px 缩略图(和蒸馏美学头时的输入一致),人脸用 1600 预览图。
// 向量都量化成"4 字节 float32 scale + int8"再转 base64,和后端 decodeVec 对应

// 推理两套运行时,按设备选一套(各自的 wasm 只在用到时才下载):
// - 电脑:有 WebGPU 就用 GPU(快得多),建会话失败就用同一套运行时的 WASM 后端退回 CPU。
//   onnxruntime-web/webgpu(1.31 起是原生 WebGPU 后端)要配 asyncify 版运行时,wasm 29MB
// - 手机(主线程判断后用 Worker 名字 'ep=wasm' 告诉这里):只用 CPU,换纯 WASM 版运行时(wasm 15MB)。
//   手机上 WebGPU 很慢,而且 GPU 缓冲和大运行时一起占内存,算几张页面就被系统杀掉重载
// 都是单线程(没开跨源隔离,用不了多线程)
import type * as Ort from 'onnxruntime-web/webgpu'
import gpuMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import cpuMjs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import cpuWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import wasmParts from 'virtual:ort-wasm-parts'
import models from 'virtual:analysis-models'
import { ANALYSIS as A } from './config'

const CPU_ONLY = self.name === 'ep=wasm'
let ort: typeof Ort // load() 里按设备动态加载

export type FaceOut = { x: number; y: number; w: number; h: number; px: number; det: number; yaw: number; sharp: number; emb: string }
export type AnalysisOut = { clip: string; sharp: number; bright: number; dark_frac: number; over_frac: number; faces: FaceOut[] }
export type WorkerIn = { id: number; thumb: Blob; preview: Blob }
/** ep:这次用的是 GPU 还是 CPU */
export type WorkerOut = { id: number; ok: true; result: AnalysisOut; ep: Ep; gpuError?: string } | { id: number; ok: false; error: string }
export type Ep = 'webgpu' | 'wasm'

// ---------- 模型 ----------
/** 一个文件(或切开的一段):先查 Cache API,没有再下载并存进去 */
async function modelBytes(url: string): Promise<ArrayBuffer> {
  let cache: Cache | null = null
  try {
    cache = await caches.open(A.CACHE)
    const hit = await cache.match(url)
    if (hit) return hit.arrayBuffer()
  } catch {} // 隐私模式等拿不到 Cache API:每次都下载
  const res = await fetch(url, { mode: 'cors' })
  if (!res.ok) throw new Error(`Model download failed (${res.status})`)
  const buf = await res.arrayBuffer()
  try {
    await cache?.put(url, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }))
  } catch {}
  return buf
}
/** 能不能用 WebGPU:浏览器有 navigator.gpu 且拿得到适配器 */
async function gpuUsable(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu
    return !!(gpu && (await gpu.requestAdapter()))
  } catch {
    return false
  }
}
type Sessions = { clip: Ort.InferenceSession; det: Ort.InferenceSession; face: Ort.InferenceSession; ep: Ep }
async function create(ep: Ep): Promise<Sessions> {
  const opts: Ort.InferenceSession.SessionOptions = { executionProviders: [ep], graphOptimizationLevel: 'all' }
  // 一个一个加载,不同时占两份内存
  const clip = await ort.InferenceSession.create(await joinParts(models.clip), opts)
  const det = await ort.InferenceSession.create(await joinParts(models.det), opts)
  const face = await ort.InferenceSession.create(await joinParts(models.face), opts)
  return { clip, det, face, ep }
}
/** 切段的文件:各段并行取回再按顺序拼起来 */
async function joinParts(urls: string[]): Promise<Uint8Array> {
  const parts = await Promise.all(urls.map(async (u) => new Uint8Array(await modelBytes(u))))
  if (parts.length === 1) return parts[0]
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    buf.set(p, at)
    at += p.length
  }
  return buf
}
/** 加载运行时。GPU 版的 wasm 线上切了段:取回(和模型一样放 Cache API)拼好交给 ORT,开发时直接读 node_modules。顺便删掉旧版本的模型缓存 */
async function runtime() {
  try {
    for (const name of A.OLD_CACHES) await caches.delete(name)
  } catch {}
  if (CPU_ONLY) {
    ort = await import('onnxruntime-web/wasm')
    ort.env.wasm.wasmPaths = { mjs: cpuMjs, wasm: cpuWasm }
  } else {
    ort = await import('onnxruntime-web/webgpu')
    ort.env.wasm.wasmPaths = { mjs: gpuMjs, wasm: A.URL_ORT_WASM_DEV }
    if (wasmParts) ort.env.wasm.wasmBinary = await joinParts(wasmParts)
  }
  ort.env.wasm.numThreads = 1
}
let sessions: Promise<Sessions> | null = null
let gpuError: string | undefined // WebGPU 建会话失败的原因(退回 CPU 时带回去,排查用)
const load = () =>
  (sessions ??= (async () => {
    await runtime()
    try {
      if (!CPU_ONLY && (await gpuUsable())) {
        try {
          return await create('webgpu')
        } catch (e) {
          gpuError = e instanceof Error ? e.message : String(e)
          console.warn('[分析] WebGPU 建会话失败,改用 CPU', e)
        }
      }
      return await create('wasm')
    } finally {
      // 运行时已经实例化,拼好的 29MB wasm 不用再留着
      ort.env.wasm.wasmBinary = undefined
    }
  })().catch((e) => {
    sessions = null
    throw e
  }))

// ---------- 小工具 ----------
function canvas(w: number, h: number) {
  const c = new OffscreenCanvas(w, h)
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas is not available')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return { c, ctx }
}
function normalize(v: Float32Array): Float32Array {
  let n = 0
  for (const x of v) n += x * x
  n = Math.sqrt(n) || 1
  return v.map((x) => x / n)
}
/** 4 字节小端 float32 scale + int8,转 base64 */
function quantize(v: Float32Array): string {
  let scale = 0
  for (const x of v) scale = Math.max(scale, Math.abs(x))
  scale ||= 1
  const out = new Uint8Array(4 + v.length)
  new DataView(out.buffer).setFloat32(0, scale, true)
  for (let i = 0; i < v.length; i++) out[4 + i] = Math.round((v[i] / scale) * 127) & 0xff
  let s = ''
  for (const b of out) s += String.fromCharCode(b)
  return btoa(s)
}
const gray = (d: Uint8ClampedArray, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
/** 灰度图 (w×h) 在 [x0,x1)×[y0,y1) 里的拉普拉斯方差 */
function lapVar(g: Float32Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  let s = 0, s2 = 0, n = 0
  for (let y = Math.max(1, y0); y < y1 - 1; y++)
    for (let x = Math.max(1, x0); x < x1 - 1; x++) {
      const i = y * w + x
      const l = g[i - w] + g[i + w] + g[i - 1] + g[i + 1] - 4 * g[i]
      s += l
      s2 += l * l
      n++
    }
  return n ? s2 / n - (s / n) ** 2 : 0
}

// ---------- 图片向量 ----------
async function clipVector(sess: Ort.InferenceSession, bmp: ImageBitmap): Promise<Float32Array> {
  const S = A.CLIP_SIZE
  const m = Math.min(bmp.width, bmp.height)
  const { ctx } = canvas(S, S)
  ctx.drawImage(bmp, (bmp.width - m) / 2, (bmp.height - m) / 2, m, m, 0, 0, S, S)
  const d = ctx.getImageData(0, 0, S, S).data
  const px = new Float32Array(3 * S * S)
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) px[c * S * S + i] = d[i * 4 + c] / 255
  const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', px, [1, 3, S, S]) })
  return normalize(out[sess.outputNames[0]].data as Float32Array)
}

// ---------- 清晰度和曝光(缩略图) ----------
function quality(bmp: ImageBitmap) {
  const w = bmp.width, h = bmp.height
  const { ctx } = canvas(w, h)
  ctx.drawImage(bmp, 0, 0)
  const d = ctx.getImageData(0, 0, w, h).data
  const g = new Float32Array(w * h)
  let sum = 0, dark = 0, over = 0
  for (let i = 0; i < w * h; i++) {
    const v = gray(d, i * 4)
    g[i] = v
    sum += v
    if (v < 16) dark++
    else if (v > 240) over++
  }
  // 清晰度:3×3 格各自的拉普拉斯方差取最大值(大片纯色背景不拉低分)
  let sharp = 0
  for (let gy = 0; gy < 3; gy++)
    for (let gx = 0; gx < 3; gx++) sharp = Math.max(sharp, lapVar(g, w, Math.floor((gx * w) / 3), Math.floor((gy * h) / 3), Math.floor(((gx + 1) * w) / 3), Math.floor(((gy + 1) * h) / 3)))
  const n = w * h
  return { sharp, bright: sum / n / 255, dark_frac: dark / n, over_frac: over / n }
}

// ---------- 人脸 ----------
type Det = { score: number; box: [number, number, number, number]; kps: [number, number][] }
async function detectRegion(sess: Ort.InferenceSession, bmp: ImageBitmap, x0: number, y0: number, cw: number, ch: number): Promise<Det[]> {
  const S = A.DET_SIZE
  const scale = S / Math.max(cw, ch)
  const { ctx } = canvas(S, S)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, S, S)
  ctx.drawImage(bmp, x0, y0, cw, ch, 0, 0, cw * scale, ch * scale) // 左上对齐,右下补黑
  const d = ctx.getImageData(0, 0, S, S).data
  const px = new Float32Array(3 * S * S)
  for (let i = 0; i < S * S; i++) {
    px[i] = d[i * 4 + 2] // B
    px[S * S + i] = d[i * 4 + 1] // G
    px[2 * S * S + i] = d[i * 4] // R
  }
  const out = await sess.run({ input: new ort.Tensor('float32', px, [1, 3, S, S]) })
  const faces: Det[] = []
  for (const st of [8, 16, 32]) {
    const cols = S / st
    const cls = out['cls_' + st].data as Float32Array, obj = out['obj_' + st].data as Float32Array
    const bb = out['bbox_' + st].data as Float32Array, kp = out['kps_' + st].data as Float32Array
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])))
      if (score < A.DET_SCORE) continue
      const r = Math.floor(i / cols), c = i % cols
      const cx = (c + bb[i * 4]) * st, cy = (r + bb[i * 4 + 1]) * st
      const w = Math.exp(bb[i * 4 + 2]) * st, h = Math.exp(bb[i * 4 + 3]) * st
      const kps: [number, number][] = []
      for (let j = 0; j < 5; j++) kps.push([((c + kp[i * 10 + j * 2]) * st) / scale + x0, ((r + kp[i * 10 + j * 2 + 1]) * st) / scale + y0])
      faces.push({ score, box: [(cx - w / 2) / scale + x0, (cy - h / 2) / scale + y0, w / scale, h / scale], kps })
    }
  }
  return faces
}
const area = (b: Det['box']) => b[2] * b[3]
function overlap(a: Det['box'], b: Det['box']) {
  const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]))
  const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]))
  const inter = ix * iy
  return { iou: inter / (area(a) + area(b) - inter || 1), inSmall: inter / (Math.min(area(a), area(b)) || 1) }
}
/** NMS:IoU > 0.3,或小框一半以上落在大框里、面积不小于大框 1/4 的去掉(整图和切块各检出一次的同一张脸、切块边缘切出的半张脸)。和后端 sameFace 同一条规则 */
function nms(faces: Det[]): Det[] {
  faces.sort((a, b) => b.score - a.score)
  const keep: Det[] = []
  for (const f of faces) {
    const dup = keep.some((k) => {
      const o = overlap(k.box, f.box)
      return o.iou > 0.3 || (o.inSmall > 0.5 && Math.min(area(k.box), area(f.box)) / Math.max(area(k.box), area(f.box)) >= 0.25)
    })
    if (!dup) keep.push(f)
  }
  return keep
}

const ARC: [number, number][] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]]
/** 最小二乘相似变换(2D Umeyama):x' = a x − b y + tx,y' = b x + a y + ty */
function similarity(src: [number, number][], dst: [number, number][]) {
  const n = src.length
  let msx = 0, msy = 0, mdx = 0, mdy = 0
  for (let i = 0; i < n; i++) { msx += src[i][0] / n; msy += src[i][1] / n; mdx += dst[i][0] / n; mdy += dst[i][1] / n }
  let sxx = 0, sxy = 0, ss = 0
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - msx, y = src[i][1] - msy, u = dst[i][0] - mdx, v = dst[i][1] - mdy
    sxx += x * u + y * v
    sxy += x * v - y * u
    ss += x * x + y * y
  }
  const a = sxx / ss, b = sxy / ss
  return { a, b, tx: mdx - (a * msx - b * msy), ty: mdy - (b * msx + a * msy) }
}
/** 从预览图像素按变换双线性采样出 112×112,RGB、(x − 127.5)/127.5 */
function align(d: Uint8ClampedArray, W: number, H: number, kps: [number, number][]): Float32Array {
  const { a, b, tx, ty } = similarity(kps, ARC)
  const det = a * a + b * b
  const out = new Float32Array(3 * 112 * 112)
  const px = (x: number, y: number, c: number) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : d[(y * W + x) * 4 + c])
  for (let y = 0; y < 112; y++)
    for (let x = 0; x < 112; x++) {
      const u = x - tx, v = y - ty
      const sx = (a * u + b * v) / det, sy = (-b * u + a * v) / det
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0
      for (let c = 0; c < 3; c++) {
        const val = px(x0, y0, c) * (1 - fx) * (1 - fy) + px(x0 + 1, y0, c) * fx * (1 - fy) + px(x0, y0 + 1, c) * (1 - fx) * fy + px(x0 + 1, y0 + 1, c) * fx * fy
        out[c * 12544 + y * 112 + x] = (val - 127.5) / 127.5
      }
    }
  return out
}

async function faces(det: Ort.InferenceSession, rec: Ort.InferenceSession, bmp: ImageBitmap): Promise<FaceOut[]> {
  const W = bmp.width, H = bmp.height
  let found = await detectRegion(det, bmp, 0, 0, W, H)
  const cw = W * A.TILE, ch = H * A.TILE
  for (const [x0, y0] of [[0, 0], [W - cw, 0], [0, H - ch], [W - cw, H - ch]]) found.push(...(await detectRegion(det, bmp, x0, y0, cw, ch)))
  found = nms(found).filter((f) => f.score >= A.DET_KEEP).slice(0, A.FACES_MAX)
  if (!found.length) return []
  const { ctx } = canvas(W, H)
  ctx.drawImage(bmp, 0, 0)
  const d = ctx.getImageData(0, 0, W, H).data
  const out: FaceOut[] = []
  for (const f of found) {
    const r = await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', align(d, W, H, f.kps), [1, 3, 112, 112]) })
    const emb = normalize(r[rec.outputNames[0]].data as Float32Array)
    const [le, re, nose] = f.kps
    const ed = Math.hypot(re[0] - le[0], re[1] - le[1]) || 1
    const off = (nose[0] - (le[0] + re[0]) / 2) / ed
    // 人脸框内的清晰度:框缩到最多 96px 再算,不同大小的脸可比
    const [bx, by, bw, bh] = f.box
    const k = Math.min(1, 96 / Math.max(bw, bh))
    const fw = Math.max(3, Math.round(bw * k)), fh = Math.max(3, Math.round(bh * k))
    const fc = canvas(fw, fh)
    fc.ctx.drawImage(bmp, bx, by, bw, bh, 0, 0, fw, fh)
    const fd = fc.ctx.getImageData(0, 0, fw, fh).data
    const g = new Float32Array(fw * fh)
    for (let i = 0; i < fw * fh; i++) g[i] = gray(fd, i * 4)
    const x = Math.max(0, bx), y = Math.max(0, by)
    out.push({
      x: x / W,
      y: y / H,
      w: (Math.min(W, bx + bw) - x) / W,
      h: (Math.min(H, by + bh) - y) / H,
      px: Math.round(Math.min(bw, bh)),
      det: f.score,
      yaw: (Math.asin(Math.max(-1, Math.min(1, off * 2))) * 180) / Math.PI, // 鼻尖偏离两眼中点 0.5 个眼距 ≈ 90°
      sharp: lapVar(g, fw, 0, 0, fw, fh),
      emb: quantize(emb),
    })
  }
  return out
}

async function analyze(thumb: Blob, preview: Blob): Promise<{ result: AnalysisOut; ep: Ep }> {
  const s = await load()
  const tb = await createImageBitmap(thumb)
  try {
    const v = await clipVector(s.clip, tb)
    const q = quality(tb)
    const pb = await createImageBitmap(preview)
    try {
      return { result: { clip: quantize(v), ...q, faces: await faces(s.det, s.face, pb) }, ep: s.ep }
    } finally {
      pb.close()
    }
  } finally {
    tb.close()
  }
}

self.onmessage = async (e: MessageEvent<WorkerIn>) => {
  const { id, thumb, preview } = e.data
  try {
    const { result, ep } = await analyze(thumb, preview)
    self.postMessage({ id, ok: true, result, ep, gpuError } satisfies WorkerOut)
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies WorkerOut)
  }
}
