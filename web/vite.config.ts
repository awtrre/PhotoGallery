import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const ORT_WASM = fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url))

const PART_MAX = 24 * 1024 * 1024 // Cloudflare 站点单文件上限 25MiB,留 1MiB 余量(MobileCLIP2-S0 的 46MB 正好切两段)

/** 切成不超过 PART_MAX 的几段(段数最少、各段一样长) */
const split = (buf: Buffer) => {
  const n = Math.ceil(buf.length / PART_MAX)
  const size = Math.ceil(buf.length / n)
  return Array.from({ length: n }, (_, i) => buf.subarray(i * size, (i + 1) * size))
}

/**
 * 照片分析的三个模型(《月度精选与回忆_算法流程.md》4.1)。构建时放进站点产物,不靠 R2 发给浏览器。
 * 源文件第一次构建时从 HuggingFace(模型发布的地方,固定到某个提交)下载到 web/models-cache/(git 忽略),按 sha256 校验,之后都读本地。
 * HuggingFace 下载慢或断时,手动下好放进 models-cache 也行(文件名 = 原文件名去掉 .onnx + '-' + sha256 前 12 位 + .onnx,比如
 * `curl -L --socks5-hostname 代理 -o models-cache/w600k_mbf-9cc6e4a75f0e.onnx <src>`)。换模型:改这里(和 analysis/config.ts 的模型版本名)
 */
const HF = 'https://huggingface.co/'
const MODELS = {
  clip: { src: HF + 'felixhrdyn/mobileclip2-s0-onnx/resolve/99ca0cde6c76c0c56fcfeace07eb3a340ba17fc0/vision_model.onnx', sha256: '13d20ebfa8a8f63890eb2727fe4dc63009ff970f43e0f7d9d2ed999659f70c8a' },
  det: { src: HF + 'opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx', sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4' },
  face: { src: HF + 'deepghs/insightface/resolve/4e1f33d3fe0e50a0945f3a53ab94ae8977ae7ddb/buffalo_s/w600k_mbf.onnx', sha256: '9cc6e4a75f0e2bf0b1aed94578f144d15175f357bdc05e815e5c4a02b319eb4f' },
}
const MODELS_DIR = fileURLToPath(new URL('./models-cache/', import.meta.url))
const modelFile = (m: { src: string; sha256: string }) => `${m.src.split('/').pop()!.replace(/\.onnx$/, '')}-${m.sha256.slice(0, 12)}.onnx`

/** 本地缓存里没有的模型从 HuggingFace 下载;sha256 不对就报错,不让构建出带坏模型的产物 */
async function ensureModels() {
  mkdirSync(MODELS_DIR, { recursive: true })
  for (const m of Object.values(MODELS)) {
    const file = MODELS_DIR + modelFile(m)
    if (existsSync(file)) continue
    console.log(`[models] 下载 ${m.src}`)
    const res = await fetch(m.src)
    if (!res.ok) throw new Error(`[models] 下载失败 ${m.src}: ${res.status}`)
    const buf = Buffer.from(await res.arrayBuffer())
    const got = createHash('sha256').update(buf).digest('hex')
    if (got !== m.sha256) throw new Error(`[models] ${m.src} 校验不对:${got}`)
    writeFileSync(file + '.tmp', buf)
    renameSync(file + '.tmp', file)
  }
}

/**
 * virtual:analysis-models → { clip, det, face } 各自的地址数组(按顺序拼接就是模型文件)。
 * 构建时切段放进产物(MobileCLIP2-S0 有 46MB,超过 25MB 的单文件上限);开发时直接给 models-cache 里的文件
 */
function analysisModels(): Plugin {
  const id = 'virtual:analysis-models'
  let serve = false
  return {
    name: 'analysis-models',
    configResolved: (c) => void (serve = c.command === 'serve'),
    buildStart: ensureModels,
    resolveId: (s) => (s === id ? '\0' + id : null),
    load(s) {
      if (s !== '\0' + id) return
      const urls = Object.entries(MODELS).map(([key, m]) => {
        const name = modelFile(m)
        if (serve) return `${key}: ['/models-cache/${name}']`
        const refs = split(readFileSync(MODELS_DIR + name)).map((part, i, all) =>
          this.emitFile({ type: 'asset', name: all.length > 1 ? name.replace(/\.onnx$/, `.part${i + 1}.onnx`) : name, source: part }),
        )
        return `${key}: [${refs.map((r) => `import.meta.ROLLUP_FILE_URL_${r}`).join(', ')}]`
      })
      return `export default { ${urls.join(', ')} }`
    },
  }
}

/**
 * virtual:ort-wasm-parts → 构建时把 ORT 运行时的 wasm(29MB,超过 Cloudflare 站点单文件 25MB 的上限)原样切成两段放进产物,导出各段地址;
 * 分析 Worker 下载后拼回去交给 ORT。各段扩展名还是 .wasm(application/wasm),Cloudflare 发送时会自动 brotli 压缩(29MB 实际传约 4MB)。
 * 开发时导出 null,Worker 直接读 node_modules 里的
 */
function ortWasmParts(): Plugin {
  const id = 'virtual:ort-wasm-parts'
  let serve = false
  return {
    name: 'ort-wasm-parts',
    configResolved: (c) => void (serve = c.command === 'serve'),
    resolveId: (s) => (s === id ? '\0' + id : null),
    load(s) {
      if (s !== '\0' + id) return
      if (serve) return 'export default null'
      const refs = split(readFileSync(ORT_WASM)).map((part, i) => this.emitFile({ type: 'asset', name: `ort-wasm-simd-threaded.asyncify.part${i + 1}.wasm`, source: part }))
      return `export default [${refs.map((r) => `import.meta.ROLLUP_FILE_URL_${r}`).join(', ')}]`
    },
  }
}

/**
 * 断网也能打开(sw-template.js):构建时把这次产物里的程序文件清单填进去,产出 dist/sw.js。
 * 分析模型(.onnx / .wasm)和只在上传时才用的 heic-to 不预先存(太大),用到时再存;本地照片库的 sqlite3.wasm 要预先存(断网也要能打开)
 */
function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/') && (/\.(m?js|css|svg|png|woff2?)$/.test(f) || /\/sqlite3-[^/]*\.wasm$/.test(f)) && !/heic-to/.test(f))
        .map((f) => '/' + f)
        .sort()
      const list = ['/manifest.webmanifest', '/favicon.svg', '/icons.svg', '/apple-touch-icon.png', '/apple-touch-icon-dark.png', ...files]
      const tpl = readFileSync(fileURLToPath(new URL('./sw-template.js', import.meta.url)), 'utf8')
      // 带上构建时间:每次发布 sw.js 都不一样,浏览器才会装新的(连同新的页面),哪怕只改了 index.html
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: tpl.replace('__PRECACHE__', JSON.stringify(list)) + `\n// build ${Date.now()}\n` })
    },
  }
}

// 开发时把 /api 转发到后端 Worker。
// 本地跑 `wrangler dev` 时默认是 http://localhost:8787;想直接连线上,在 web/.env.local 里写 VITE_API_TARGET=https://你的域名
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    // ortWasmParts / analysisModels 给分析 Worker 用:开发时 Worker 走主插件链,构建时走 worker.plugins,两处都要挂
    plugins: [react(), tailwindcss(), ortWasmParts(), analysisModels(), serviceWorker()],
    worker: { format: 'es', plugins: () => [ortWasmParts(), analysisModels()] },
    // @jsquash/webp、sqlite-wasm 的 wasm 文件靠 import.meta.url 定位,不能被预打包,否则开发时加载不到
    optimizeDeps: { exclude: ['@jsquash/webp', '@sqlite.org/sqlite-wasm'] },
    // onnxruntime-web/webgpu 默认入口会把 29MB 的 wasm 原样打进产物(超过 Cloudflare 站点单文件 25MB 的上限);
    // 换成不带 wasm 的入口,wasm 由上面的 ortWasmParts 切段放进产物
    // 手机用的纯 CPU 入口同理(它的 wasm 15MB,没超上限,Worker 里用 ?url 引用,原样放进产物)
    resolve: {
      alias: [
        { find: /^onnxruntime-web\/webgpu$/, replacement: fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs', import.meta.url)) },
        { find: /^onnxruntime-web\/wasm$/, replacement: fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort.wasm.min.mjs', import.meta.url)) },
      ],
    },
    server: {
      host: true, // 局域网可访问,方便用手机真机调手势
      proxy: Object.fromEntries(['/api', '/media'].map((p) => [p, { target: env.VITE_API_TARGET || 'http://localhost:8787', changeOrigin: true }])),
    },
  }
})