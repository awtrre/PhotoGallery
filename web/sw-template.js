// 断网也能打开 App(构建时由 vite.config.ts 的 serviceWorker 插件填进文件清单,产出 dist/sw.js):
// - 页面(导航):有存着的就直接用,不等网络(网络差时不再白等几秒)。新版本由 install 连同程序文件一起下载好、存进去,
//   新的 Service Worker 不抢着接管:等 App 完全关掉(没有开着的页面)才换上,下次打开就是新版本。
//   这样开着的旧页面要用的程序文件(按需加载的那些)不会被中途删掉
// - /assets/ 下的程序文件:文件名带哈希、内容不会变,存着就直接用;新版本换上时清掉旧版本的
// - 缩略图:看过就存着,直接用(断网也有);存了超过 30 天的在后台再取一次,照片改过(旋转等)也能换上新的(临时视频封面按服务端短 max-age 刷新)
// - 预览图:最近看过的 300 张,同上
// - 其他(/api/、视频、原图、分析模型)不管,照常走网络
/* global self, caches, fetch, Response, URL */
const PRECACHE = __PRECACHE__
const ASSETS = 'assets'
const PAGE = 'page'
const THUMBS = 'thumbs'
const PREVIEWS = 'previews'
const PREVIEW_MAX = 300
const STALE_MS = 30 * 86_400_000

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(ASSETS)
      const have = new Set((await c.keys()).map((r) => new URL(r.url).pathname))
      await c.addAll(PRECACHE.filter((p) => !have.has(p))) // 带哈希的文件不会变:已经有的不再下载
      const page = await fetch('/', { cache: 'no-store' }).catch(() => null)
      if (page?.ok && !page.redirected) await (await caches.open(PAGE)).put('/', page)
    })(),
  )
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      // 只留这个版本用到的程序文件
      const keep = new Set(PRECACHE)
      const c = await caches.open(ASSETS)
      for (const r of await c.keys()) if (!keep.has(new URL(r.url).pathname)) await c.delete(r)
      await self.clients.claim()
    })(),
  )
})

const stamp = async (res) => {
  const headers = new Headers(res.headers)
  headers.set('x-sw-at', String(Date.now()))
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers })
}

async function trim(cache, max) {
  const keys = await cache.keys() // 按存进去的先后
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i])
}

/** 缓存多久后在后台刷新:默认 30 天;若服务端明确给了短于 1 天的 max-age(如临时视频封面 5 分钟)就按服务端 */
const staleMs = (res) => {
  const m = (res.headers.get('cache-control') || '').match(/max-age=(\d+)/)
  const sec = m ? Number(m[1]) : 0
  return sec > 0 && sec < 86400 ? sec * 1000 : STALE_MS
}

/** 照片小图:存着就用(老了在后台更新),没有就取来存上 */
async function image(req, name, max) {
  const cache = await caches.open(name)
  const hit = await cache.match(req)
  const refresh = async () => {
    const res = await fetch(req)
    if (res.status === 200) {
      await cache.put(req, await stamp(res.clone()))
      if (max) await trim(cache, max)
    }
    return res
  }
  if (hit) {
    if (Date.now() - Number(hit.headers.get('x-sw-at') || 0) > staleMs(hit)) refresh().catch(() => {})
    return hit
  }
  return refresh()
}

/** 存着的页面要的程序文件都在缓存里才能用:不然(发布过新版、回退过版本)页面加载不了程序,整页白屏 */
async function complete(page) {
  const html = await page.clone().text()
  const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1])
  const c = await caches.open(ASSETS)
  for (const f of files) if (!(await c.match(f, { ignoreSearch: true }))) return false
  return true
}

/** 单页应用:所有页面都是同一个 index.html。存着(而且要的程序文件都在)就直接用;否则走网络并存上 */
async function page(req) {
  const cache = await caches.open(PAGE)
  const saved = await cache.match('/')
  if (saved && (await complete(saved))) return saved
  const res = await fetch(req)
  if (res.ok && !res.redirected && (res.headers.get('content-type') || '').includes('text/html')) cache.put('/', res.clone()).catch(() => {})
  return res
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  const p = url.pathname
  // 直接打开的接口和文件(/api/admin/status、下载原文件……)不是页面,照常走网络:不然打开的全是首页
  if (req.mode === 'navigate') {
    if (!p.startsWith('/api/') && !p.startsWith('/media/')) e.respondWith(page(req))
    return
  }
  if (p.startsWith('/assets/')) {
    // 分析模型很大,自己有缓存;预先存了的 wasm(本地照片库的 sqlite3.wasm)照样从这里取,断网也要能开数据库
    if (/\.(onnx|wasm)$/.test(p) && !PRECACHE.includes(p)) return
    return e.respondWith(
      caches.open(ASSETS).then(async (c) => {
        const hit = await c.match(req, { ignoreSearch: true })
        if (hit) return hit
        const res = await fetch(req)
        // 服务器上没有这个文件时会回首页(单页应用的兜底):那不是程序文件,不能存,也不能当程序交给页面
        if ((res.headers.get('content-type') || '').includes('text/html')) return new Response('', { status: 404 })
        if (res.status === 200) c.put(req, res.clone()).catch(() => {})
        return res
      }),
    )
  }
  if (req.headers.has('range')) return
  if (p.startsWith('/media/Photos/_app/thumb/')) return e.respondWith(image(req, THUMBS, 0))
  if (p.startsWith('/media/Photos/_app/preview/')) return e.respondWith(image(req, PREVIEWS, PREVIEW_MAX))
})

