import { forwardRef, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import Supercluster from 'supercluster'
import type { MapItem } from '../../api/types'
import type { TileRect } from '../PhotoGrid'
import type { OpenFrom } from '../collections/albums/AlbumTile'
import { mapStyle, prefersDark } from './mapStyle'

type Tile = { key: string; m: maplibregl.Marker; el: HTMLDivElement; fade: HTMLDivElement; box: HTMLDivElement; label: HTMLElement; ids: Set<string>; leaves: MapItem[]; count: number; ready: Promise<unknown>; timer: number }

/** 每个聚合点记着里面最新的一张(当封面)和它的拍摄时间 */
type Props_ = { i: number; t: number; f?: number } // f=1:钉住的那张(见 Props.pinned)

export type PhotoMapHandle = {
  /** 打开的那一组在屏幕上的位置(查看器从这里飞出、飞回);没有返回 null */
  getRect: (id: string) => TileRect | null
  /** 把这张照片所在的缩略图留成空位(查看器打开期间);null 恢复 */
  hide: (id: string | null) => void
}

type Props = {
  items: MapItem[]
  /** 一开始看哪里;不传就把所有照片框进来 */
  center?: { lat: number; lon: number } | null
  zoom?: number
  /** false:小地图,不能拖、不能缩放,点一下整个地图触发 onTap */
  interactive?: boolean
  onTap?: () => void
  /** 点了某个缩略图:这一组照片(从新到旧);from:缩略图在屏幕上的位置,tile:它的 data-album-tile(这一组的页面从它放大出来、缩回去) */
  onOpen?: (items: MapItem[], from: OpenFrom, tile: string) => void
  /** 钉住的照片:它所在的那一组始终用它当封面(从某张照片的详情点进来时,缩小合并后还能一眼认出它) */
  pinned?: string
  className?: string
}

const SIZE = 66 // 缩略图边长(像素,含白边)
const RADIUS = 9
const TAIL = 7 // 下面小尖角的高度:尖角指着拍摄的地方
const FADE = 320 // 缩略图消失的渐变(毫秒)
const FADE_IN = 600 // 出现慢一点
/** 地图底色(和底图的陆地颜色一样):瓦片还没到时是这个颜色,不会白一下 / 黑一下 */
const MAP_BG = 'bg-[rgb(242,243,240)] dark:bg-[rgb(12,12,12)]'
const warm = new Map<string, HTMLImageElement>() // 提前解码好的封面(留着引用,浏览器不会把解码结果扔掉)
const KEEP = 400 // 移出范围的缩略图留着备用(照片已经解码好,移回来直接显示,不用重新加载)

/** 一个缩略图:白边圆角方块 + 下面一个小尖角(像气泡),张数写在照片左下角;和苹果相册地图上的一样 */
function makeTile(cover: MapItem, count: number) {
  const root = document.createElement('div')
  // 不能写 position:maplibre 靠 .maplibregl-marker 的绝对定位摆放。
  // will-change:拖动 / 缩放时每帧都改 transform,单独成层,手机 Safari 不会每帧重画里面的照片(会一闪一闪)
  root.style.cssText = `width:${SIZE}px;height:${SIZE + TAIL}px;cursor:pointer;will-change:transform`
  // 渐显 / 渐隐做在里面这一层(外层的 opacity 归 maplibre 管)
  const fade = document.createElement('div')
  fade.style.cssText = `position:relative;width:100%;height:100%;opacity:0;transition:opacity ${FADE}ms ease;filter:drop-shadow(0 2px 6px rgba(0,0,0,.25))`
  root.appendChild(fade)
  const box = document.createElement('div')
  box.style.cssText = `position:relative;width:${SIZE}px;height:${SIZE}px;border-radius:${RADIUS}px;background:#fff;padding:2.5px;box-sizing:border-box`
  const img = document.createElement('img')
  img.src = cover.thumb
  img.alt = ''
  img.draggable = false
  img.style.cssText = `display:block;width:100%;height:100%;object-fit:cover;border-radius:${RADIUS - 2.5}px;background:#eee`
  box.appendChild(img)
  const n = document.createElement('span')
  n.style.cssText = 'position:absolute;left:8px;bottom:5px;color:#fff;font:600 15px/1 -apple-system,system-ui,sans-serif;text-shadow:0 0 4px rgba(0,0,0,.55),0 1px 2px rgba(0,0,0,.4)'
  setCount(n, count)
  box.appendChild(n)
  const tail = document.createElement('div')
  tail.style.cssText = `position:absolute;left:50%;top:${SIZE - TAIL}px;width:${TAIL * 2}px;height:${TAIL * 2}px;margin-left:-${TAIL}px;background:#fff;transform:rotate(45deg);border-radius:2px`
  fade.appendChild(tail)
  fade.appendChild(box)
  // 新建的缩略图等照片解码好再渐显,不会先闪出一个空白框
  const ready = img.decode().catch(() => {})
  return { root, fade, box, label: n, ready }
}

function setCount(el: HTMLElement, count: number) {
  el.textContent = count > 1 ? (count > 9999 ? '9999+' : String(count)) : ''
}

/**
 * 鼠标拖动的后备:maplibre 用 mousedown / mousemove 拖地图,有的 Chrome 扩展(解除复制限制、右键之类)会在页面拿到之前把鼠标事件拦掉
 * (指针事件 pointerdown / pointermove 不拦),结果滚轮能缩放、按住却拖不动。按下后要是 maplibre 没收到 mousedown,就用指针事件自己拖,
 * 松手时带一点惯性
 */
function pointerPan(m: maplibregl.Map) {
  const el = m.getCanvasContainer()
  let gotMouse = false
  let g: { id: number; x: number; y: number; vx: number; vy: number; t: number } | null = null
  el.addEventListener('mousedown', () => (gotMouse = true))
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    gotMouse = false
    g = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: 0, vy: 0, t: e.timeStamp }
  })
  const move = (e: PointerEvent) => {
    if (!g || e.pointerId !== g.id || gotMouse) return
    if (!(e.buttons & 1)) return end()
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    const dt = Math.max(1, e.timeStamp - g.t)
    g.vx = 0.7 * g.vx + 0.3 * (dx / dt)
    g.vy = 0.7 * g.vy + 0.3 * (dy / dt)
    g.x = e.clientX
    g.y = e.clientY
    g.t = e.timeStamp
    el.style.cursor = 'grabbing'
    m.panBy([-dx, -dy], { duration: 0 })
  }
  const end = () => {
    if (!g) return
    const { vx, vy } = g
    const fresh = gotMouse
    g = null
    el.style.cursor = ''
    const v = Math.hypot(vx, vy)
    if (fresh || v < 0.3) return
    const k = Math.min(v, 2.5) / v // 速度封顶(约 2.5 px/ms),甩得再快也只再滑 400px 左右
    m.panBy([-vx * k * 160, -vy * k * 160], { duration: 500, easing: (t) => 1 - (1 - t) ** 3 })
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  m.once('remove', () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
  })
}

/**
 * 触控板两指滑(上下左右都算):挪地图;鼠标滚轮和捏合照旧缩放(maplibre 自己处理)。
 * 默认当触控板,只有像滚轮的才缩放。一次滑动(中间停顿不超过 150ms)看第一个事件:
 * 按行滚(deltaMode 不是 0)、Safari 上的 deltaY 正好是 4.000244140625 的整数倍、
 * 或者一上来就有 40 以上、wheelDelta 是 120 的整数倍(Mac Chrome 的鼠标一格是 deltaY 40 / wheelDelta 120,Windows 一格是 100 / 120),而且不带横向分量,才算滚轮。
 * 实测 Mac Chrome 触控板一次滑动的第一个事件 deltaY 都很小(0、1 这样),之后才越来越大,不会被当成滚轮
 * 当成滚轮的这次里只要出现横向分量就改回平移(滚轮不会有,触控板上下滑几乎总带一点)
 */
const pinching = new WeakSet<maplibregl.Map>()

function trackpadPan(m: maplibregl.Map) {
  let pinchEnd = 0
  let mode: 'pan' | 'zoom' | 'pinch' = 'zoom'
  let last = 0
  m.getContainer().addEventListener(
    'wheel',
    (e) => {
      const fresh = e.timeStamp - last > 150
      last = e.timeStamp
      if (e.ctrlKey) {
        mode = 'pinch'
        // 触控板捏合(Chrome / Edge / Firefox 发带 ctrl 的 wheel,deltaY = -100·ln(缩放倍数)):自己按手指一比一缩放,
        // 围着指针的位置,不带缓动(maplibre 自己处理时会缓一下,地图追着手指跑,不跟手)。按着 ctrl 滚鼠标滚轮(按行或一下很大)还交给 maplibre
        if (e.deltaMode !== 0 || Math.abs(e.deltaY) > 40) return
        e.preventDefault()
        e.stopPropagation()
        const r = m.getContainer().getBoundingClientRect()
        const z = Math.min(m.getMaxZoom(), Math.max(m.getMinZoom(), m.getZoom() - e.deltaY / (100 * Math.LN2)))
        pinching.add(m)
        m.easeTo({ zoom: z, around: m.unproject([e.clientX - r.left, e.clientY - r.top]), duration: 0 })
        window.clearTimeout(pinchEnd)
        // 捏合中每一下都会触发 moveend:停下来之后再算一次真正的结束(重新合并缩略图),捏的过程中不来回合并、散开
        pinchEnd = window.setTimeout(() => {
          pinching.delete(m)
          m.fire('moveend')
        }, 160)
        return
      }
      if (mode === 'pinch' && !fresh) {
        // 捏合中间夹着的不带 ctrl 的事件(手指刚放上去时的一点滚动、上一次平移的惯性):吞掉。
        // 不能拿去平移 —— panBy 会顺带停掉 maplibre 正在进行的滚轮缩放,捏合就像没反应;也不能交给 maplibre,它会当滚轮缩放
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (fresh) {
        const wd = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY
        const mouse =
          e.deltaX === 0 &&
          e.deltaY !== 0 &&
          (e.deltaMode !== 0 ||
            e.deltaY % 4.000244140625 === 0 ||
            (Math.abs(e.deltaY) >= 40 && wd !== undefined && wd % 120 === 0))
        mode = mouse ? 'zoom' : 'pan'
      } else if (mode === 'zoom' && e.deltaX !== 0 && !e.shiftKey) mode = 'pan'
      if (mode !== 'pan') return
      e.preventDefault()
      e.stopPropagation()
      m.panBy([e.deltaX, e.deltaY], { duration: 0 })
    },
    { capture: true, passive: false },
  )
}

/** 地图上的照片:离得近的合成一个缩略图(封面是里面最新的一张,左下角是张数),放大后散开;和苹果相册的地图一样 */
export default forwardRef<PhotoMapHandle, Props>(function PhotoMap({ items, center, zoom = 13, interactive = true, onTap, onOpen, pinned, className }, ref) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<maplibregl.Map | null>(null)
  const markers = useRef(new Map<string, Tile>())
  /** 移出范围 / 被合并掉的缩略图:渐隐后从地图上摘下来,但元素留着(照片已解码),再用到时直接放回去 */
  const spare = useRef(new Map<string, Tile>())
  const index = useRef<Supercluster<Props_, Props_> | null>(null)
  const latest = useRef({ items, onOpen, onTap })
  latest.current = { items, onOpen, onTap }
  const hidden = useRef<string | null>(null)
  const lastZ = useRef(-1)
  const [error, setError] = useState('')
  const [shot, setShot] = useState<string | null>(null)
  const [shotOn, setShotOn] = useState(false)

  useImperativeHandle(ref, () => ({
    getRect: (id) => {
      for (const { box, ids } of markers.current.values()) {
        if (!ids.has(id)) continue
        const r = box.getBoundingClientRect()
        return { x: r.left, y: r.top, w: r.width, h: r.height, r: RADIUS }
      }
      return null
    },
    hide: (id) => {
      hidden.current = id
      for (const { el, ids } of markers.current.values()) el.style.visibility = id && ids.has(id) ? 'hidden' : ''
    },
  }))

  // 照片变了就重建聚合(重画用当时最新的 render,不用跟着它重建)
  const renderNow = useEffectEvent(() => render())
  useEffect(() => {
    const sc = new Supercluster<Props_, Props_>({
      radius: SIZE + 8,
      maxZoom: 17,
      map: (p) => ({ i: p.i, t: p.t, f: p.f }),
      // 封面:钉住的那张优先,其余取最新的一张
      reduce: (acc, p) => {
        if (acc.f) return
        if (p.f || p.t > acc.t) {
          acc.t = p.t
          acc.i = p.i
          acc.f = p.f
        }
      },
    })
    sc.load(items.map((it, i) => ({ type: 'Feature', properties: { i, t: it.takenAt, f: it.id === pinned ? 1 : 0 }, geometry: { type: 'Point', coordinates: [it.lon, it.lat] } })))
    index.current = sc
    if (map.current) renderNow()
  }, [items, pinned])

  /** 按现在看到的范围和缩放级别,摆出该有的缩略图;已经摆着的不动(不闪)。
   *  范围比屏幕大一圈(四周各多一屏):拖过去之前照片就已经摆好、解码好了,拖动时看不到它们一张张冒出来 */
  function render() {
    const m = map.current
    const sc = index.current
    if (!m || !sc) return
    const c = m.getContainer()
    const W = c.clientWidth
    const H = c.clientHeight
    const nw = m.unproject([-W, -H])
    const se = m.unproject([2 * W, 2 * H])
    const z = Math.round(m.getZoom())
    const span = se.lng - nw.lng >= 360 || m.getZoom() < 2
    const clusters = sc.getClusters(span ? [-180, -85, 180, 85] : [nw.lng, Math.max(se.lat, -85), se.lng, Math.min(nw.lat, 85)], z)
    const { items } = latest.current
    const keep = new Set<string>()
    const fresh: Tile[] = []
    for (const cl of clusters) {
      const p = cl.properties as Props_ & { cluster?: boolean; cluster_id?: number; point_count?: number }
      const cover = items[p.i]
      if (!cover) continue
      const count = p.cluster ? (p.point_count ?? 1) : 1
      const leavesOf = () => {
        const list = p.cluster ? sc.getLeaves(p.cluster_id!, Infinity).map((l) => items[(l.properties as Props_).i]).filter(Boolean) : [cover]
        return list.sort((a, b) => b.takenAt - a.takenAt)
      }
      // 按封面认:缩放时合并 / 散开,只要封面还是同一张,就沿用原来的缩略图、只改张数(重建会让照片闪一下)。
      // 封面放在它自己拍的地方,所以位置也不用动
      const key = cover.id
      keep.add(key)
      let t = markers.current.get(key)
      if (!t) {
        t = spare.current.get(key)
        if (t) {
          // 刚移出去 / 正在渐隐的:放回来,接着渐显
          spare.current.delete(key)
          window.clearTimeout(t.timer)
          if (!t.m.getElement().isConnected) t.m.addTo(m)
        } else t = create(cover, count, leavesOf(), m)
        markers.current.set(key, t)
        fresh.push(t)
      }
      // 同一张照片换了地方(改了地点):挪过去
      const at = t.m.getLngLat()
      if (at.lng !== cover.lon || at.lat !== cover.lat) t.m.setLngLat([cover.lon, cover.lat])
      if (t.count !== count || t.leaves.length !== count) {
        t.count = count
        t.leaves = leavesOf()
        t.ids = new Set(t.leaves.map((x) => x.id))
        setCount(t.label, count)
      }
      t.el.style.visibility = hidden.current && t.ids.has(hidden.current) ? 'hidden' : ''
    }
    for (const [key, t] of markers.current) {
      if (keep.has(key)) continue
      markers.current.delete(key)
      // 渐隐,完了从地图上摘下来,元素留着备用
      t.fade.style.transition = `opacity ${FADE}ms ease`
      t.fade.style.opacity = '0'
      t.timer = window.setTimeout(() => t.m.remove(), FADE)
      spare.current.set(key, t)
    }
    reveal(fresh)
    lastZ.current = z
    prefetch(nw, se, z)
    // 备用的太多就扔掉最早的
    for (const [key, t] of spare.current) {
      if (spare.current.size <= KEEP) break
      window.clearTimeout(t.timer)
      t.m.remove()
      spare.current.delete(key)
    }
  }

  function create(cover: MapItem, count: number, leaves: MapItem[], m: maplibregl.Map): Tile {
    const { root: el, fade, box, label, ready } = makeTile(cover, count)
    el.dataset.albumTile = `mapgroup:${cover.id}` // 打开这一组时整个缩略图(连尖角)留空位,见 useAlbumTransition
    const t: Tile = { key: cover.id, m: null as unknown as maplibregl.Marker, el, fade, box, label, ids: new Set(leaves.map((x) => x.id)), leaves, count, ready, timer: 0 }
    el.addEventListener('click', (e) => {
      e.stopPropagation()
      const { onOpen, onTap } = latest.current
      if (onOpen) onOpen(t.leaves, { rect: box.getBoundingClientRect(), radius: RADIUS }, el.dataset.albumTile!)
      else onTap?.()
    })
    // 尖角指着封面那张照片拍的地方(不用聚合的平均位置,那样几个城市的照片合在一起时会落到海上)
    t.m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([cover.lon, cover.lat]).addTo(m)
    return t
  }

  /** 这一次新摆上的缩略图一起渐显:等它们的照片都解码好(最多等 0.8 秒),不会左边先冒出一张、过一会儿右边再冒一张 */
  function reveal(list: Tile[]) {
    if (!list.length) return
    const wait = new Promise((ok) => window.setTimeout(ok, 800))
    void Promise.race([Promise.all(list.map((t) => t.ready)), wait]).then(() => {
      for (const t of list) {
        if (markers.current.get(t.key) !== t) continue // 等的时候已经被移走了
        void Promise.race([t.ready, wait]).then(() => {
          if (markers.current.get(t.key) !== t) return
          // 照片早就解码好时(提前加载过)这里和插进页面是同一帧,浏览器还没算过"透明"的样式,直接改成 1 会跳过渐显(一闪就出来了)。
          // 先读一次尺寸,逼浏览器把现在(透明)的样式算出来,再改 opacity,渐显就一定会播
          void t.fade.offsetWidth
          t.fade.style.transition = `opacity ${FADE_IN}ms ease`
          t.fade.style.opacity = '1'
        })
      }
    })
  }

  /** 放大 / 缩小一级之后会用到的封面先加载、解码好(缩放时新冒出来的缩略图直接就有照片) */
  function prefetch(nw: { lng: number; lat: number }, se: { lng: number; lat: number }, z: number) {
    const sc = index.current
    if (!sc) return
    const { items } = latest.current
    const bbox: [number, number, number, number] = [Math.max(nw.lng, -180), Math.max(se.lat, -85), Math.min(se.lng, 180), Math.min(nw.lat, 85)]
    for (const zz of [z - 1, z + 1]) {
      if (zz < 0 || zz > 18) continue
      for (const c of sc.getClusters(bbox, zz).slice(0, 80)) {
        const it = items[(c.properties as Props_).i]
        if (!it || warm.has(it.thumb)) continue
        const img = new Image()
        img.src = it.thumb
        img.decode().catch(() => {})
        warm.set(it.thumb, img)
        if (warm.size > 600) warm.delete(warm.keys().next().value!)
      }
    }
  }


  useEffect(() => {
    let dead = false
    const host = box.current
    if (!host) return
    mapStyle(prefersDark())
      .then((style) => {
        if (dead) return
        const its = latest.current.items
        const m = new maplibregl.Map({
          container: host,
          style,
          center: center ? [center.lon, center.lat] : its.length ? [its[0].lon, its[0].lat] : [116.4, 39.9],
          zoom: center ? zoom : 3,
          interactive,
          attributionControl: false, // 默认的署名是一个带蓝圈的 i 按钮,点开一长串字;改成右下角一行小字
          pitchWithRotate: false,
          dragRotate: false,
          touchPitch: false, // 两指上下移会把地图压斜(捏合缩放时像被往上 / 往下拉);照片地图不需要倾斜
          clickTolerance: 14, // 单指要挪过 14px 才开始拖:捏合时第一根手指先落下,不会在第二根跟上之前就把地图拖偏
          maxPitch: 0,
          // 小地图换地点时要截一张图盖着(见下面 center 的 effect)
          canvasContextAttributes: interactive ? undefined : { preserveDrawingBuffer: true },
          maxZoom: 18,
        })
        m.touchZoomRotate?.disableRotation()
        map.current = m
        if (!center && its.length > 1) {
          const b = new maplibregl.LngLatBounds()
          for (const it of its) b.extend([it.lon, it.lat])
          m.fitBounds(b, { padding: 60, maxZoom: 14, duration: 0 })
        }
        // 缩略图的尖角指着拍摄地、整个缩略图在它上面:把地图往下挪半个缩略图,缩略图看起来在正中间
        if (center) m.panBy([0, -(SIZE + TAIL) / 2], { duration: 0 })
        render() // 缩略图不用等瓦片加载完('load' 要等全部瓦片到了才触发,网慢时要等很久)
        // 拖动过程中也跟着摆(每帧最多一次),不等松手;缩放跨了级别的话等停下来再重新合并(捏合过程中不来回合并、散开)
        let raf = 0
        m.on('move', () => {
          if (raf || Math.round(m.getZoom()) !== lastZ.current) return
          raf = requestAnimationFrame(() => ((raf = 0), render()))
        })
        m.on('moveend', () => pinching.has(m) || render())
        if (!interactive) m.on('click', () => latest.current.onTap?.())
        if (interactive) {
          pointerPan(m)
          trackpadPan(m)
        }
      })
      .catch((e) => !dead && setError(e instanceof Error ? e.message : 'Couldn’t load the map'))
    const all = markers.current
    const extra = spare.current
    return () => {
      dead = true
      for (const t of [...all.values(), ...extra.values()]) {
        window.clearTimeout(t.timer)
        t.m.remove()
      }
      all.clear()
      extra.clear()
      map.current?.remove()
      map.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 地图只在挂载时建一次
  }, [])

  // 小地图换了地点(改地点之后):不重建地图,先截一张现在的图盖着,跳到新地方,等新瓦片画好再把截图渐隐
  // 取到 5 位小数(约 1 米)比较:服务端存的坐标会四舍五入,差一点点不算换地方
  const cLat = center ? Math.round(center.lat * 1e5) / 1e5 : undefined
  const cLon = center ? Math.round(center.lon * 1e5) / 1e5 : undefined
  const firstCenter = useRef(true)
  useEffect(() => {
    if (firstCenter.current) {
      firstCenter.current = false
      return
    }
    const m = map.current
    if (!m || cLat == null || cLon == null) return
    let url: string | null = null
    try {
      url = interactive ? null : m.getCanvas().toDataURL('image/jpeg', 0.9)
    } catch {
      /* 截不了就直接跳 */
    }
    m.jumpTo({ center: [cLon, cLat] })
    m.panBy([0, -(SIZE + TAIL) / 2], { duration: 0 })
    if (!url) return
    setShot(url)
    setShotOn(true)
    let done = false
    const off = () => {
      if (done) return
      done = true
      setShotOn(false)
    }
    m.once('idle', off)
    const t = window.setTimeout(off, 4000)
    return () => {
      window.clearTimeout(t)
      m.off('idle', off)
    }
  }, [cLat, cLon, interactive])

  return (
    <div className={`overflow-hidden ${MAP_BG} ${className ?? 'relative'}`}>
      {/* maplibre 的样式会把容器设成 position: relative,这里写在 style 上才能铺满 */}
      <div ref={box} style={{ position: 'absolute', inset: 0 }} />
      {/* 换地点时的旧地图截图:新地方的瓦片画好之前盖着,画好了渐隐 */}
      {shot && <img decoding="async" src={shot} alt="" draggable={false} onTransitionEnd={() => setShot(null)} className="pointer-events-none absolute inset-0 h-full w-full transition-opacity duration-300" style={{ opacity: shotOn ? 1 : 0 }} />}
      {/* 地图数据的署名(OpenStreetMap 要求注明),放在右下角,很小 */}
      {interactive && (
        <span className="pointer-events-none absolute right-3 text-[10px] text-black/40 dark:text-white/40" style={{ bottom: 'calc(env(safe-area-inset-bottom) + 6px)' }}>
          © OpenStreetMap
        </span>
      )}
      {error && <div className="absolute inset-0 grid place-items-center text-[14px] text-neutral-500">{error}</div>}
    </div>
  )
})
