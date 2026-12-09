import { useEffect, useState, useSyncExternalStore } from 'react'
import { api } from '../../api/client'
import type { MapItem } from '../../api/types'
import { corsUrl } from '../../lib/corsUrl'

/** Pinned 里 Map 的封面:一张地图截图(和地图页同一个底图),中间是最新一张有位置的照片的缩略图(和地图上的一样带白边和小尖角)。
 *  截图在后台用一个看不见的地图画一次,照片也直接画进这张图里(合成一张,长按浮起来时不用再单独加载照片,不会先灰一下),
 *  存起来(内存 + 浏览器本地),之后直接用;没画好之前是灰色占位(不先露出一张照片再换成地图) */

const PX = 220 // 截图的边长(CSS 像素,按 3 倍分辨率画;画得小一点,缩到封面大小时地名还看得清)
const ZOOM = 3.6 // 大致几个省的范围
const shots = new Map<string, Promise<string>>()

const keyOf = (it: MapItem, dark: boolean) => `mapcover3:${it.id}:${it.lat.toFixed(2)},${it.lon.toFixed(2)}:${dark ? 'd' : 'l'}`

/** 跨域读缩略图(R2 配了 CORS,允许本站读;不这样读的话画进 canvas 之后就导不出图了),地址见 corsUrl */
function loadThumb(url: string): Promise<HTMLImageElement> {
  return new Promise((ok, fail) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => ok(img)
    img.onerror = () => fail(new Error('thumb'))
    img.src = corsUrl(url)
  })
}

/** 在地图截图正中画照片气泡:白边圆角方块 + 下面的小尖角,尖角指着中心(拍摄的地方),和地图页上的缩略图一样 */
function drawBubble(ctx: CanvasRenderingContext2D, W: number, H: number, photo: HTMLImageElement) {
  const S = W * 0.34 // 气泡边长
  const R = S * 0.14 // 圆角
  const P = S * 0.04 // 白边
  const T = S * 0.1 // 尖角高度
  const x = W / 2 - S / 2
  const y = H / 2 - T - S
  const path = new Path2D()
  path.roundRect(x, y, S, S, R)
  path.moveTo(W / 2 - T, y + S - 1)
  path.lineTo(W / 2, H / 2)
  path.lineTo(W / 2 + T, y + S - 1)
  path.closePath()
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.25)'
  ctx.shadowBlur = W * 0.03
  ctx.shadowOffsetY = W * 0.008
  ctx.fillStyle = '#fff'
  ctx.fill(path)
  ctx.restore()
  // 照片:铺满白边里面的方块(多出来的裁掉),圆角小一点
  const inner = S - 2 * P
  const scale = Math.max(inner / photo.naturalWidth, inner / photo.naturalHeight)
  const w = photo.naturalWidth * scale
  const h = photo.naturalHeight * scale
  ctx.save()
  const clip = new Path2D()
  clip.roundRect(x + P, y + P, inner, inner, R - P)
  ctx.clip(clip)
  ctx.drawImage(photo, x + P + (inner - w) / 2, y + P + (inner - h) / 2, w, h)
  ctx.restore()
}

function snapshot(it: MapItem, dark: boolean): Promise<string> {
  const key = keyOf(it, dark)
  const had = shots.get(key)
  if (had) return had
  let saved: string | null = null
  try {
    saved = localStorage.getItem(key)
  } catch {
    /* 隐私模式等:不存 */
  }
  const p = saved
    ? Promise.resolve(saved)
    : Promise.all([import('maplibre-gl'), import('./mapStyle')]).then(async ([{ default: maplibregl }, { mapStyle }]) => {
        const style = await mapStyle(dark)
        const host = document.createElement('div')
        host.style.cssText = `position:fixed;left:-${PX * 3}px;top:0;width:${PX}px;height:${PX}px;pointer-events:none`
        document.body.appendChild(host)
        const m = new maplibregl.Map({ container: host, style, center: [it.lon, it.lat], zoom: ZOOM, interactive: false, attributionControl: false, pixelRatio: 3, canvasContextAttributes: { preserveDrawingBuffer: true } })
        try {
          await new Promise<void>((ok, fail) => {
            const t = window.setTimeout(() => fail(new Error('timeout')), 20000)
            m.once('idle', () => {
              window.clearTimeout(t)
              ok()
            })
          })
          const photo = await loadThumb(it.thumb)
          const src = m.getCanvas()
          const out = document.createElement('canvas')
          out.width = src.width
          out.height = src.height
          const ctx = out.getContext('2d')!
          ctx.drawImage(src, 0, 0)
          drawBubble(ctx, out.width, out.height, photo)
          const url = out.toDataURL('image/jpeg', 0.85)
          try {
            // 换了地方的旧截图删掉,只留现在这张
            for (let i = localStorage.length - 1; i >= 0; i--) {
              const k = localStorage.key(i)
              if (k?.startsWith('mapcover') && (k.endsWith(dark ? ':d' : ':l') || !k.startsWith('mapcover3')) && k !== key) localStorage.removeItem(k)
            }
            localStorage.setItem(key, url)
          } catch {
            /* 存不下就算了,下次再画 */
          }
          return url
        } finally {
          m.remove()
          host.remove()
        }
      })
  p.catch(() => shots.delete(key))
  shots.set(key, p)
  return p
}

/** 最新一张有位置的照片。Pinned 里 Map 的封面就是它(服务器挑的同一张),封面换了(新拍 / 新导入了带位置的照片)就重新拿 */
let newest: { id: string | undefined; p: Promise<MapItem | null> } | null = null
function newestItem(coverId?: string) {
  if (!newest || (coverId && newest.id !== undefined && newest.id !== coverId)) {
    const p = api
      .map()
      .then((r) => r.items[0] ?? null)
      .catch(() => null)
    const n = { id: coverId, p }
    newest = n
    void p.then((it) => {
      if (newest !== n) return
      if (it) n.id = it.id
      else newest = null // 失败 / 没有:下次再拿
    })
  }
  return newest.p
}

/** 现在该显示的截图,所有 MapCover(格子里的、长按浮起来的)共用一份:换了深浅色或封面照片,画好新的之后一起换 */
let cur: { url: string; id: string; dark: boolean } | null = null
let decoded: HTMLImageElement | null = null
const subs = new Set<() => void>()
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f))
// 打开网页第一次显示:直接用存着的,不先闪一下照片(还没有别的封面在显示,不用通知)
const getCur = () => (cur ??= storedShot(darkQuery()?.matches ?? false))
let want = ''

/** 浏览器里存着的这个主题的截图(可能是之前那张照片的):新的还没画好时先拿它垫着,比先显示一张照片好 */
function storedShot(dark: boolean) {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith('mapcover3:') && k.endsWith(dark ? ':d' : ':l')) {
        const url = localStorage.getItem(k)
        if (url) return { url, id: '', dark }
      }
    }
  } catch {
    /* 读不了就算了 */
  }
  return null
}

async function ensure(dark: boolean, coverId?: string) {
  if (!cur || cur.dark !== dark) {
    const s = storedShot(dark)
    if (s && s.url !== cur?.url) {
      cur = s
      subs.forEach((f) => f())
    }
  }
  const it = await newestItem(coverId)
  if (!it) return
  const key = keyOf(it, dark)
  want = key
  if (cur && cur.id === it.id && cur.dark === dark) return
  const url = await snapshot(it, dark).catch(() => null)
  if (!url || want !== key) return // 画的过程中又切了主题:以最后一次为准
  // 先解码好并留着引用:之后新出现的封面(长按浮起来那张)直接就有画面
  if (decoded?.src !== url) {
    const im = new Image()
    im.src = url
    await im.decode().catch(() => {})
    decoded = im
  }
  if (want !== key) return
  cur = { url, id: it.id, dark }
  subs.forEach((f) => f())
}

const darkQuery = () => window.matchMedia?.('(prefers-color-scheme: dark)')
function useDark() {
  return useSyncExternalStore(
    (f) => {
      const q = darkQuery()
      q?.addEventListener('change', f)
      return () => q?.removeEventListener('change', f)
    },
    () => darkQuery()?.matches ?? false,
  )
}

/** coverId:封面照片的 id(变了说明有了更新的带位置照片,要重画) */
export default function MapCover({ coverId }: { coverId?: string }) {
  const dark = useDark()
  const shot = useSyncExternalStore(subscribe, getCur)
  useEffect(() => {
    void ensure(dark, coverId)
  }, [dark, coverId])
  // 换图时:新的在旧的上面渐显,显完撤掉底下那层。挂上时已经有的那张直接显示(长按浮起来那张、换页回来不会闪)
  const [first] = useState(() => shot?.url ?? null)
  const [below, setBelow] = useState<string | null>(null)
  const [settled, setSettled] = useState<string | null>(first)
  const [prev, setPrev] = useState(shot?.url ?? null)
  if (shot && prev !== shot.url) {
    setBelow(prev)
    setPrev(shot.url)
  }
  const under = <div className="pointer-events-none absolute inset-0 bg-black/[0.05] dark:bg-white/10" />
  if (!shot) return under
  const fading = settled !== shot.url
  return (
    <>
      {/* 第一次画好时在照片上渐显,换主题 / 换照片时在旧地图上渐显,显完把底下撤掉:圆角边上不会透出一圈浅色 */}
      {fading &&
        (below ? <img src={below} alt="" draggable={false} decoding="sync" className="pointer-events-none absolute inset-0 h-full w-full object-cover" /> : under)}
      <div
        key={shot.url}
        className="pointer-events-none absolute inset-0"
        style={{ animation: fading ? 'mapcover-in .3s ease' : undefined }}
        onAnimationEnd={() => {
          setSettled(shot.url)
          setBelow(null)
        }}
      >
        <style>{'@keyframes mapcover-in{from{opacity:0}to{opacity:1}}'}</style>
        <img src={shot.url} alt="" draggable={false} decoding="sync" className="absolute inset-0 h-full w-full object-cover" />
      </div>
    </>
  )
}
