// 断网也能打开 App(构建时由 vite.config.ts 的 serviceWorker 插件填进文件清单,产出 dist/sw.js):
// - 页面(导航):先问网络,拿到就顺手存一份;断网 / 4 秒没回应时用存着的那份
// - /assets/ 下的程序文件:文件名带哈希、内容不会变,存着就直接用;新版本装好时清掉旧版本的
// - 缩略图:看过就存着,直接用(断网也有);存了超过一天的在后台再取一次,照片改过(旋转等)也能换上新的
// - 预览图:最近看过的 300 张,同上
// - 其他(/api/、视频、原图、分析模型)不管,照常走网络
/* global self, caches, fetch, Response, URL */
const PRECACHE = __PRECACHE__
const ASSETS = 'assets'
const PAGE = 'page'
const THUMBS = 'thumbs'
const PREVIEWS = 'previews'
const PREVIEW_MAX = 300
const STALE_MS = 86_400_000
const NAV_TIMEOUT_MS = 4000

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(ASSETS)
      const have = new Set((await c.keys()).map((r) => new URL(r.url).pathname))
      await c.addAll(PRECACHE.filter((p) => !have.has(p))) // 带哈希的文件不会变:已经有的不再下载
      const page = await fetch('/', { cache: 'no-store' }).catch(() => null)
      if (page?.ok && !page.redirected) await (await caches.open(PAGE)).put('/', page)
      await self.skipWaiting()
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
    if (Date.now() - Number(hit.headers.get('x-sw-at') || 0) > STALE_MS) refresh().catch(() => {})
    return hit
  }
  return refresh()
}

async function page(req) {
  const cache = await caches.open(PAGE)
  const net = fetch(req).then((res) => {
    // 单页应用:所有页面都是同一个 index.html
    if (res.ok && !res.redirected && (res.headers.get('content-type') || '').includes('text/html')) cache.put('/', res.clone()).catch(() => {})
    return res
  })
  const saved = await cache.match('/')
  if (!saved) return net
  const slow = new Promise((r) => setTimeout(() => r(saved), NAV_TIMEOUT_MS))
  return Promise.race([net.catch(() => saved), slow])
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (req.mode === 'navigate') return e.respondWith(page(req))
  const p = url.pathname
  if (p.startsWith('/assets/')) {
    if (/\.(onnx|wasm)$/.test(p)) return // 分析模型很大,自己有缓存
    return e.respondWith(
      caches.open(ASSETS).then(async (c) => {
        const hit = await c.match(req, { ignoreSearch: true })
        if (hit) return hit
        const res = await fetch(req)
        if (res.status === 200) c.put(req, res.clone()).catch(() => {})
        return res
      }),
    )
  }
  if (req.headers.has('range')) return
  if (p.startsWith('/media/Photos/_app/thumb/')) return e.respondWith(image(req, THUMBS, 0))
  if (p.startsWith('/media/Photos/_app/preview/')) return e.respondWith(image(req, PREVIEWS, PREVIEW_MAX))
})

