import { forwardRef, memo, startTransition, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { usePinch } from '@use-gesture/react'
import type { Item } from '../api/types'
import type { Place, Section, Snap } from '../hooks/useTimeline'
import ScrollBar from './common/ScrollBar'
import { LoadingPill } from './common/Loading'
import { useLongPress } from './common/useLongPress'
import { FavoriteBadge } from './common/FavoriteBadge'
import { useLatest } from '../hooks/useLatest'

const GAP = 12 // 行列单元格间距
const PAD = 12 // 左右内边距
const CELL_RATIO = 1.15 // 单元格高宽比
// 圆角随栏数变化:栏越多格子越小,圆角也跟着变小,小图不会显得"过圆"。是连续圆角(index.css 的 sq)
const RADIUS_BY_COLS: Record<number, number> = { 2: 8, 4: 6, 6: 4 }
// 方形网格: 左右不留内边距(照片顶到屏幕边), 并缩小格子间距与圆角
const SQ_GAP = 1.5
const SQ_RADIUS = 2
const radiusOf = (square: boolean, cols: number) => (square ? SQ_RADIUS : (RADIUS_BY_COLS[cols] ?? 6))
const LEVELS = [2, 4, 6] as const
const DEFAULT_COLS = 4
const COLS_KEY = 'gallery.cols'
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

type Pos = { x: number; y: number; w: number; h: number }
/** 列表里的一格:没加载的位置是 undefined(时间线按位置加载,格子先占着,照片到了再画) */
type Slot = Item | undefined

/** 一档栏数的排版。每一行一样高(rowH = 格高 + 间距),第 i 张在第 floor((i + off) / cols) 行,所以按 y 找照片不用逐张扫描 */
type LayoutData = { pos: Pos[]; total: number; cellW: number; cellH: number; cols: number; off: number; rowH: number }
const EMPTY_LAYOUT: LayoutData = { pos: [], total: 0, cellW: 1, cellH: 1, cols: 1, off: 0, rowH: 1 }

/** 网格 y 在 [y0, y1] 之间(上下各多算一行)的照片序号范围 [a, b) */
function rangeIn(lay: LayoutData, y0: number, y1: number): [number, number] {
  const n = lay.pos.length
  if (!n) return [0, 0]
  const r0 = Math.max(0, Math.floor(y0 / lay.rowH) - 1)
  const r1 = Math.max(0, Math.floor(y1 / lay.rowH) + 1)
  return [Math.min(n, Math.max(0, r0 * lay.cols - lay.off)), Math.min(n, Math.max(0, (r1 + 1) * lay.cols - lay.off))]
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const rubberBand = (d: number, max: number) => (max * d) / (max + d)

// 全局记录已加载成功的缩略图，跨档切换时首帧直接 100% 不透明
const loadedThumbs = new Set<string>()

const OVERSCAN_CUR = 3 // 当前档位:视口上下各多渲染几屏,快速滑动时才不会滑到没挂载的区域
const OVERSCAN_OTHER = 1 // 另外两档只在捏合时露出来,留 1 屏就够
/** 打开动画中 / 刚放完时当前档多渲染几屏:一步一步加上去(见 ramp),走完这几步才回到平时(另外两档也挂上) */
const RAMP = [0, 0.5, 1, 2, 3]
const RAMP_MS = 40
const RAMP_OTHER = [0.5, OVERSCAN_OTHER] // 当前档走完后,另外两档也分两步挂;走完时什么都不用再挂(不然最后一下新挂的格子是同步解码,又卡一截)
const RAMP_STEPS = RAMP.length + RAMP_OTHER.length
const OVERSCAN_SCRUB = 0.5 // 拖滚动条时一下跳很远,多渲染的几屏马上又用不上:只留半屏,每次跳过去要挂的格子少很多
/** 手机 / 平板:内存上限低(添加到主屏的 Web App 更低,超了整页被系统杀掉),预加载池和提前解码的张数都少一些 */
const MOBILE = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
const POOL_MAX = MOBILE ? 200 : 500 // 预加载池最多持有多少张(每张解码后近 1MB)
const PRELOAD_NEAR = MOBILE ? 100 : 160 // 离视口最近的多少张提前下载解码

/**
 * 缩略图预加载池:提前下载并解码,而且一直持有 Image 对象。
 * 照片滑出窗口被卸载后再滑回来,浏览器手里还有解码好的图,不用重新下载解码,就不会先露出灰块 / 白屏。
 * 数量超过上限时丢掉最久没用到的。
 */
const preloadPool = new Map<string, HTMLImageElement>()
function preload(url: string) {
  const had = preloadPool.get(url)
  if (had) {
    preloadPool.delete(url) // 重新放到队尾,表示刚用过
    preloadPool.set(url, had)
    return
  }
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  img
    .decode()
    .then(() => loadedThumbs.add(url))
    .catch(() => {})
  preloadPool.set(url, img)
  if (preloadPool.size > POOL_MAX) {
    const oldest = preloadPool.keys().next().value
    if (oldest !== undefined) preloadPool.delete(oldest)
  }
}

function readCols(key: string): number {
  try {
    const v = parseInt(localStorage.getItem(key) ?? '')
    return (LEVELS as readonly number[]).includes(v) ? v : DEFAULT_COLS
  } catch {
    return DEFAULT_COLS
  }
}

type Metrics = { cellW: number; cellH: number; gap: number; padX: number; colX?: number[]; colW?: number[] }

/**
 * 单元格尺寸 / 间距 / 左边距。
 * 方形网格的间距只有 1~2 个物理像素,格子宽度又是小数 CSS px,手机上(DPR 2~3)每个格子的边会落在不同的亚像素位置,
 * 渲染出来有的缝宽有的缝窄、甚至露底色。所以方形网格整个在"物理像素整数"上排:格宽、间距都取整数物理像素,
 * 左右不留边距,照片贴到屏幕边;除不尽的零头分给个别列(宽 1 个物理像素),所有缝宽度完全一致。
 */
function metricsOf(width: number, cols: number, square: boolean): Metrics {
  if (!square) {
    const cellW = (Math.max(0, width - PAD * 2) - (cols - 1) * GAP) / cols
    return { cellW, cellH: cellW * CELL_RATIO, gap: GAP, padX: PAD }
  }
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1
  const totalDev = Math.round(width * dpr)
  const gapDev = Math.max(1, Math.round(SQ_GAP * dpr))
  const cellDev = Math.max(1, Math.floor((totalDev - (cols - 1) * gapDev) / cols))
  // 每一列的左 / 右边都落在整数物理像素上,第 0 列贴最左、最后一列贴最右;
  // 除不尽的零头分给个别列(宽 1 个物理像素),缝宽始终恒定
  const colX: number[] = []
  const colW: number[] = []
  for (let c = 0; c < cols; c++) {
    const l = Math.floor((c * (totalDev + gapDev)) / cols)
    const r = Math.floor(((c + 1) * (totalDev + gapDev)) / cols) - gapDev
    colX.push(l / dpr)
    colW.push((r - l) / dpr)
  }
  return { cellW: cellDev / dpr, cellH: cellDev / dpr, gap: gapDev / dpr, padX: 0, colX, colW }
}

/** 苹果相册“原比例网格”排版（支持起始列偏移 offset;square=true 时每格是正方形,照片裁成方的) */
/** prev:上一次同一档的排版。位置没变的格子沿用上一次的对象,一张都没变就直接返回上一次的排版:
 *  拖进度条时每到一块照片数据都会重排一次,沿用之后屏幕上的格子(memo)不用全部重新渲染 */
function layout(items: Slot[], width: number, cols: number, offset = 0, square = false, prev?: LayoutData): LayoutData {
  const safeOffset = ((offset % cols) + cols) % cols
  if (!width || !items.length) return { ...EMPTY_LAYOUT, cols, off: safeOffset }
  const { cellW, cellH, gap, padX, colX, colW } = metricsOf(width, cols, square)
  const dpr = square && typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 0
  const snap = (v: number) => (dpr ? Math.round(v * dpr) / dpr : v) // 方形网格:坐标吸附到物理像素,去掉浮点误差
  const pos: Pos[] = new Array(items.length)
  const old = prev && prev.cols === cols && prev.off === safeOffset && prev.cellW === cellW && prev.cellH === cellH && prev.pos.length === items.length ? prev.pos : null
  let same = !!old
  const put = (i: number, p: Pos) => {
    const o = old?.[i]
    if (o && o.x === p.x && o.y === p.y && o.w === p.w && o.h === p.h) pos[i] = o
    else {
      pos[i] = p
      same = false
    }
  }

  for (let i = 0; i < items.length; i++) {
    const idx = i + safeOffset
    const r = Math.floor(idx / cols)
    const c = idx % cols
    const it = items[i]
    // 还没加载的格子按整格算(不画出来,只用来定位和找最近的照片)
    const ratio = !square && it?.width && it?.height ? clamp(it.height / it.width, 0.35, 2.8) : 1

    let w = cellW
    let h = w * ratio
    if (h > cellH) {
      h = cellH
      w = h / ratio
    }

    const cellY = r * (cellH + gap)
    if (colX && colW) {
      put(i, { x: colX[c], y: snap(cellY), w: colW[c], h: cellH })
      continue
    }
    const cellX = padX + c * (cellW + gap)
    put(i, {
      x: snap(cellX + (cellW - w) / 2),
      y: snap(cellY + (cellH - h) / 2),
      w,
      h,
    })
  }
  if (same && prev) return prev

  const rows = Math.ceil((items.length + safeOffset) / cols)
  const total = rows > 0 ? rows * cellH + (rows - 1) * gap : 0
  return { pos, total, cellW, cellH, cols, off: safeOffset, rowH: cellH + gap }
}

/** 计算目标档位 nextCols 的行偏移量，确保左/中/右侧照片缩放后依然留在原侧 */
function calcAlignedOffset(anchorIdx: number, curCols: number, curOffset: number, nextCols: number): number {
  if (anchorIdx < 0) return 0
  const curCol = (anchorIdx + curOffset) % curCols
  const desiredCol = Math.round((curCol * (nextCols - 1)) / (curCols - 1))
  // 注意:这里不能因为锚点在第一行就把偏移强制归零。
  // 第一行允许在左侧留空位(和 iOS 相册一样),这样第一行的照片放大 / 缩小后才能留在原来的左 / 右侧
  return (desiredCol - (anchorIdx % nextCols) + nextCols) % nextCols
}

/** 锚点照片在当前栏数下的偏移确定后,算出其它栏数的对齐偏移(和捏合开始时的算法一致) */
function alignedOffsets(anchorIdx: number, cols: number, off: number): Record<number, number> {
  const o: Record<number, number> = { 2: 0, 4: 0, 6: 0 }
  o[cols] = off
  if (cols === 4) {
    o[2] = calcAlignedOffset(anchorIdx, 4, off, 2)
    o[6] = calcAlignedOffset(anchorIdx, 4, off, 6)
  } else if (cols === 2) {
    o[4] = calcAlignedOffset(anchorIdx, 2, off, 4)
    o[6] = calcAlignedOffset(anchorIdx, 4, o[4], 6)
  } else if (cols === 6) {
    o[4] = calcAlignedOffset(anchorIdx, 6, off, 4)
    o[2] = calcAlignedOffset(anchorIdx, 4, o[4], 2)
  }
  return o
}

/** 找到距离手指中心 (gx, gy) 最近的照片索引（gy 为网格内部 Y 坐标） */
function findNearestIndex(lay: LayoutData, gx: number, gy: number, viewH: number): number {
  const pos = lay.pos
  let best = -1
  let bestDist = Infinity
  const from = gy - viewH * 1.5
  const to = gy + viewH * 1.5
  const [a, b] = rangeIn(lay, from, to)
  for (let i = a; i < b; i++) {
    const p = pos[i]
    if (p.y + p.h < from || p.y > to) continue
    const cx = p.x + p.w / 2
    const cy = p.y + p.h / 2
    const d = (cx - gx) ** 2 + (cy - gy) ** 2
    if (d < bestDist) {
      bestDist = d
      best = i
    }
  }
  return best
}

const formatDuration = (ms: number) => {
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 样式值没变就不写,省掉每帧重复的样式失效 */
const setStyle = (node: HTMLElement, prop: 'transition' | 'zIndex' | 'willChange', value: string) => {
  if (node.style[prop] !== value) node.style[prop] = value
}

const preloaded = new Set<string>()
function preloadPreview(url: string) {
  if (preloaded.has(url)) return
  preloaded.add(url)
  if (preloaded.size > 300) preloaded.clear()
  new Image().src = url
}

const Tile = memo(function Tile({ item, p, onOpen, onLongPress, hidden, mark, fast }: { item: Item; p: Pos; onOpen: (item: Item) => void; onLongPress?: (item: Item, rect: DOMRect) => void; hidden: boolean; mark: boolean; /** 拖滚动条中:缩略图后台解码(平时同步解码是为了滑回来时不闪,拖滚动条时一下挂上一大片,同步解码会卡住) */ fast: boolean }) {
  // 点一下打开;按住不动弹出长按菜单(onLongPress 没传就没有长按)。长按松手后浏览器补的那个 click 会被吞掉
  const press = useLongPress((el) => onLongPress?.(item, el.getBoundingClientRect()), () => onOpen(item))
  const [loaded, setLoaded] = useState(() => loadedThumbs.has(item.thumb))
  // 解码方式按挂上时定:之后 fast 变了也不改(不然换栏结束时所有格子都要改一次属性)
  const [decoding] = useState<'async' | 'sync'>(fast ? 'async' : 'sync')

  const handleLoad = useCallback(() => {
    loadedThumbs.add(item.thumb)
    setLoaded(true)
  }, [item.thumb])

  return (
    <button
      type="button"
      {...press}
      // 手指刚按下 / 鼠标移上来就开始加载预览图,点开时它多半已经到了(打开动画不用等)
      onPointerDown={(e) => {
        preloadPreview(item.preview)
        if (onLongPress) press.onPointerDown(e)
      }}
      onMouseEnter={() => preloadPreview(item.preview)}
      data-photo-tile={item.id}
      className="sq absolute top-0 left-0 overflow-hidden bg-neutral-200 dark:bg-neutral-900"
      style={{
        // 查看器打开时,这张照片的格子留成空位(照片"飞"出去了),关闭时飞回来
        visibility: hidden ? 'hidden' : undefined,
        width: p.w,
        height: p.h,
        // 平面位移(不要 translate3d):3D 位移让 Safari 给每个格子单独开一个图层,换栏缩放整层时要跟着缩几百个图层,很卡
        transform: `translate(${p.x}px, ${p.y}px)`,
        ['--r' as string]: 'var(--tile-radius, 8px)', // 连续圆角(index.css 的 sq)
      }}
    >
      <img
        ref={(el) => {
          if (el?.complete && el.naturalWidth && !loaded) {
            loadedThumbs.add(item.thumb)
            setLoaded(true)
          }
        }}
        src={item.thumb}
        alt=""
        draggable={false}
        decoding={decoding}
        onLoad={handleLoad}
        className={`h-full w-full object-cover ${loaded ? 'opacity-100' : 'opacity-0 transition-opacity duration-150'}`}
      />
      {item.kind === 'video' && item.durationMs != null && (
        <span className="absolute right-1.5 bottom-1 text-[12px] leading-none font-semibold text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.6)]">{formatDuration(item.durationMs)}</span>
      )}
      {item.favorite && <FavoriteBadge />}
      {/* 选择模式下被选中的照片:右下角蓝色对勾圆圈(白边),和苹果相册一样 */}
      {mark && (
        <span className="absolute right-1.5 bottom-1.5 grid h-[21px] w-[21px] place-items-center rounded-full bg-[#007aff] text-white shadow-[0_0_0_1.5px_#fff,0_1px_4px_rgba(0,0,0,0.3)]">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </span>
      )}
    </button>
  )
},
// fast 只在挂上时用一次(决定 decoding),之后变了不用重渲染:不然放完打开动画 / 换完栏那一下,几百个格子一起重渲染,主线程卡一大截
(a, b) => a.item === b.item && a.p === b.p && a.onOpen === b.onOpen && a.onLongPress === b.onLongPress && a.hidden === b.hidden && a.mark === b.mark)

type ViewState = {
  cols: number
  domScrollTop: number
  anchorIdx: number | null
  anchorRelY: number | null
  offsets: Record<number, number>
}

type Props = {
  /** 照片列表;可以是稀疏的(时间线):没加载的位置是 undefined,格子占着但不画 */
  items: Slot[]
  active: boolean
  /** 网格现在看到 / 快要看到的序号范围 [from, to),时间线据此加载 */
  onRange?: (from: number, to: number) => void
  /** 换成新列表时把哪一张放到哪里(时间线给出;seq 变了才处理) */
  place?: Place | null
  /** 每个月从第几张开始:拖动右边滚动条时显示年月用 */
  sections?: Section[]
  /** 第一次加载还没回来:可视区中间显示 Loading */
  loading?: boolean
  /** 滚动位置变了(每帧最多一次;程序自己落位后也会调一次) */
  onScrollTop?: (top: number) => void
  onOpen: (item: Item) => void
  footer?: React.ReactNode
  /** 栏数存在 localStorage 的哪个键下;不同页面用不同的键,栏数就互相独立(默认首页用的键) */
  storageKey?: string
  /** 滚动时回调当前可见照片的拍摄时间范围 [最早, 最晚](毫秒);回到顶部时回调 null */
  onVisibleRange?: (range: [number, number] | null) => void
  /** 方形网格:每格正方形、照片裁成方的(默认是原比例) */
  square?: boolean
  /** 当前栏数(2 / 4 / 6)变化时回调,菜单用它判断放大缩小还能不能点 */
  onColsChange?: (cols: number) => void
  /** 选择模式:传入已选中的照片 id,这些照片右下角显示蓝色对勾。不传 = 不是选择模式(点击行为仍由 onOpen 决定) */
  selected?: ReadonlySet<string>
  /** 长按一张照片:交出这张照片和它在屏幕上的位置(弹出菜单 / 放大预览用)。不传 = 不响应长按 */
  onLongPress?: (item: Item, rect: DOMRect) => void
  /** 页面正在放大 / 缩回(相册打开、关闭的动画):只挂眼前这一屏,另外两档不挂,图片后台解码;一下挂上几百个格子会卡住动画 */
  lean?: boolean
}

/** 照片格子在屏幕上的位置(CSS px,相对浏览器视口)和圆角 */
export type TileRect = { x: number; y: number; w: number; h: number; r: number }

/** 父组件通过 ref 调用:zoom('in') 少一档栏数(照片变大),zoom('out') 多一档。
 *  查看器用的三个:getRect(id) 照片格子现在在屏幕的哪里(按排版算出来的,格子没挂载 / 在屏幕外也能算;列表里没有这张照片返回 null);
 *  hide(id) 把这张照片的格子留成空位(传 null 恢复);reveal(id) 如果这张照片整个滚出了可视区(一点都没露出来),就把它滚到可视区中间(查看器翻页、关闭前调用;还露着一点就不动) */
export type PhotoGridHandle = {
  zoom: (dir: 'in' | 'out') => void
  getRect: (id: string) => TileRect | null
  hide: (id: string | null) => void
  reveal: (id: string, center?: boolean) => void
  /** 现在屏幕上看到的照片(换筛选 / 排序前交给时间线,换完回到原来的位置) */
  snapshot: () => Snap | null
}

export default forwardRef<PhotoGridHandle, Props>(function PhotoGrid({ items: liveItems, active, onRange, place, sections, loading = false, onScrollTop, onOpen, footer, storageKey = COLS_KEY, onVisibleRange, square = false, onColsChange, selected, onLongPress, lean = false }, ref) {
  const scroller = useRef<HTMLDivElement>(null)
  const onScrollTopRef = useRef(onScrollTop)
  onScrollTopRef.current = onScrollTop
  const gridRef = useRef<HTMLDivElement>(null)
  const layerRefs = useRef<Record<number, HTMLDivElement | null>>({ 2: null, 4: null, 6: null })

  // 程序自己落位(换列表)之后的滚动位置,以及当时用的 Snap。下一次换列表时如果滚动位置还等于 placedTop,
  // 说明屏幕上是推导出来的结果,沿用旧的 Snap:来回开关筛选、甚至中间有一次没有照片,都能回到最初的位置
  const placedTop = useRef<number | null>(null)
  const placedSnap = useRef<Snap | null>(null)
  const gridPad = useRef({ top: 0, bottom: 0 })
  // 最新的排版和回调放进 ref,onScroll / snapshot 不用因为它们变化而重建(每次渲染后在下面的 layout effect 里更新)
  // 交给格子的回调保持不变:外面每次重新渲染都传一个新函数,格子(memo)比较不相等就全部重渲染一遍
  const onOpenRef = useLatest(onOpen)
  const onLongPressRef = useLatest(onLongPress)
  const openTile = useCallback((it: Item) => onOpenRef.current(it), [onOpenRef])
  const longPressTile = useCallback((it: Item, rect: DOMRect) => onLongPressRef.current?.(it, rect), [onLongPressRef])
  const latest = useRef<{ lay: LayoutData; items: Slot[]; onVisibleRange: Props['onVisibleRange']; onRange: Props['onRange'] }>({
    lay: EMPTY_LAYOUT,
    items: [],
    onVisibleRange,
    onRange,
  })
  /** 现在屏幕上看到的照片(离可视区中心近的在前):换列表时交给时间线,在新列表里找回原来的位置 */
  const snapshot = (): Snap | null => {
    const el = scroller.current
    const { lay, items: its } = latest.current
    if (!el || !lay.pos.length) return placedSnap.current
    const top = el.scrollTop
    // 排好以后还没动过:沿用排的时候用的那份(没有那份 = 当时是从头排的,比如刚打开,就照现在屏幕上的算)
    if (placedTop.current !== null && Math.abs(top - placedTop.current) <= 0.5 && placedSnap.current) return placedSnap.current
    const { pos, cols: lc, off: lo } = lay
    const visH = Math.max(1, el.clientHeight - gridPad.current.top - gridPad.current.bottom)
    const entry = (i: number) => ({ id: its[i]!.id, time: its[i]!.takenAt, scrY: pos[i].y + pos[i].h / 2 + gridPad.current.top - top, col: (i + lo) % lc })
    if (top < 8) {
      // 能滚动却停在顶部 = 就想在顶部;列表太短根本滚不动(或 iOS 回弹)时位置不代表意图,沿用原来的
      if (el.scrollHeight <= el.clientHeight + 8 && placedSnap.current) return placedSnap.current
      const entries = []
      for (let i = 0; i < Math.min(its.length, lc * 3); i++) if (its[i]) entries.push(entry(i))
      return entries.length ? { entries, time: entries[0].time, top: true } : null
    }
    // 可视区 = 去掉顶部标题栏 / 底部工具栏的那一段
    const mid = top + visH / 2
    const [a, b] = rangeIn(lay, top, top + visH)
    const cand: { i: number; d: number }[] = []
    for (let i = a; i < b; i++) {
      const q = pos[i]
      if (!its[i] || q.y + q.h < top || q.y > top + visH) continue
      cand.push({ i, d: Math.abs(q.y + q.h / 2 - mid) })
    }
    if (!cand.length) {
      // 可视区里还没加载(刚飞快地拖过来):用附近已加载的照片
      const c = Math.round((a + b) / 2)
      for (let k = 0; k < 400 && !cand.length; k++) {
        for (const i of [c - k, c + k]) if (i >= 0 && i < its.length && its[i]) cand.push({ i, d: k })
      }
      if (!cand.length) return null
    }
    cand.sort((x, y) => x.d - y.d) // 离中心近的在前:换列表后优先让它们留在原位
    return { entries: cand.slice(0, 200).map(({ i }) => entry(i)), time: its[cand[0].i]!.takenAt }
  }
  const items = liveItems

  const [width, setWidth] = useState(0)
  const [viewH, setViewH] = useState(0)

  const [view, setView] = useState<ViewState>(() => ({
    cols: readCols(storageKey),
    domScrollTop: 0,
    anchorIdx: null,
    anchorRelY: null,
    offsets: { 2: 0, 4: 0, 6: 0 },
  }))
  const cols = view.cols

  const settleTimer = useRef<number>(0)

  // 上一次捏合时算出的三档偏移,以及当时的锚点照片。
  // 对同一张照片先放大再缩小(或反过来)时直接沿用,布局就不会变;锚点换成别的照片则重新推算
  const zoomHistory = useRef<{ anchorId: string; firstId: string; offsets: Record<number, number> } | null>(null)


  const persistTimer = useRef<number>(0)
  /** 栏数写 localStorage 是同步 IO,挪到动画结束之后 */
  const persistCols = useCallback(
    (n: number) => {
      clearTimeout(persistTimer.current)
      persistTimer.current = window.setTimeout(() => {
        try {
          localStorage.setItem(storageKey, String(n))
        } catch {}
      }, 300)
    },
    [storageKey],
  )

  useEffect(() => () => clearTimeout(persistTimer.current), [])
  const isGestureActive = useRef(false)

  // 窗口宽度变化时的锚点:变化前记下视口中心那张照片和它的屏幕位置,新布局算好后把它放回原处
  const widthRef = useRef(0)
  const viewHRef = useRef(0)
  const resizeAnchor = useRef<{ idx: number; relY: number } | null>(null)

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let lastOuterW = 0
    let lastOuterH = 0
    const ro = new ResizeObserver(() => {
      const cw = el.clientWidth
      const ch = el.clientHeight
      // 取四舍五入后的外部整数宽高，它只随窗口缩放变化，绝对不受内部滚动条显隐影响
      const outerW = Math.round(el.getBoundingClientRect().width)
      const outerH = Math.round(el.getBoundingClientRect().height)
      if (!cw) return

      // 如果外部容器宽高完全没变，说明这次 ResizeObserver 是内部滚动条显隐引起的，直接拦截
      if (outerW === lastOuterW && outerH === lastOuterH) {
        return
      }
      lastOuterW = outerW
      lastOuterH = outerH

      // 宽度变化前,记下视口中心那张照片和它的屏幕位置(滚动位置在顶部时不处理)
      if (!resizeAnchor.current && widthRef.current && !isGestureActive.current) {
        const lay = latest.current.lay
        const pos = lay.pos
        const top = el.scrollTop
        if (top >= 8 && pos.length) {
          const centerY = top + (viewHRef.current - gridPad.current.top) / 2
          const idx = findNearestIndex(lay, widthRef.current / 2, centerY, viewHRef.current)
          if (idx >= 0) resizeAnchor.current = { idx, relY: pos[idx].y + pos[idx].h / 2 - top }
        }
      }

      setWidth(cw)
      setViewH(ch)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 按档位分别 memo,并且只看 offsets 的数值而不是对象引用:
  // 捏合一开始 setView 会塞进一个新的 offsets 对象,如果依赖对象引用,三档布局会全部重算、所有 Tile 重新渲染,低端机上会卡一下
  const off2 = view.offsets[2]
  const off4 = view.offsets[4]
  const off6 = view.offsets[6]
  const prevLay = useRef<Record<number, LayoutData | undefined>>({})
  const layOf = (c: number, off: number) => (prevLay.current[c] = layout(items, width, c, off, square, prevLay.current[c]))
  const layout2 = useMemo(() => layOf(2, off2), [items, width, off2, square]) // eslint-disable-line react-hooks/exhaustive-deps
  const layout4 = useMemo(() => layOf(4, off4), [items, width, off4, square]) // eslint-disable-line react-hooks/exhaustive-deps
  const layout6 = useMemo(() => layOf(6, off6), [items, width, off6, square]) // eslint-disable-line react-hooks/exhaustive-deps
  const layouts = useMemo(() => ({ 2: layout2, 4: layout4, 6: layout6 }) as Record<number, LayoutData>, [layout2, layout4, layout6])

  const { total } = layouts[cols]
  // 捏合手势期间 2/4/6 三档图层同时存在,网格要撑到最高的那档,否则高档位(格子更大)的下半截会被 overflow-hidden 裁成白屏。
  const gridHeight = isGestureActive.current ? Math.max(layouts[2].total, layouts[4].total, layouts[6].total) : total

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const style = getComputedStyle(el)
    gridPad.current = {
      top: parseFloat(style.paddingTop) || 0,
      bottom: parseFloat(style.paddingBottom) || 0,
    }
  }, [width, cols, items.length])

  const clampDOMScroll = useCallback(
    (rawDOMScroll: number, targetCols: number, customTotal?: number) => {
      const totalH = customTotal ?? layouts[targetCols].total
      const maxDOMScroll = Math.max(0, totalH + gridPad.current.top + gridPad.current.bottom - viewH)
      return clamp(rawDOMScroll, 0, maxDOMScroll)
    },
    [layouts, viewH],
  )

  // 窗口宽度 / 高度变化后,让锚点照片回到变化前的屏幕位置,避免内容"跟着滚"
  useLayoutEffect(() => {
    widthRef.current = width
    viewHRef.current = viewH
    const a = resizeAnchor.current
    resizeAnchor.current = null
    const el = scroller.current
    if (!a || !el) return
    const p = layouts[cols].pos[a.idx]
    if (!p) return
    const target = clampDOMScroll(p.y + p.h / 2 - a.relY, cols, layouts[cols].total)
    el.scrollTop = target
    setView((prev) => ({ ...prev, domScrollTop: target }))
  }, [width, viewH]) // eslint-disable-line react-hooks/exhaustive-deps

  // 当切换 正方形(square=true) <-> 原比例(square=false) 时，锚定当前视口中心的照片位置不变
  const prevSquareRef = useRef(square)
  const prevLayRef = useRef<LayoutData>(EMPTY_LAYOUT)
  useLayoutEffect(() => {
    if (prevSquareRef.current !== square) {
      prevSquareRef.current = square
      const el = scroller.current
      const oldPos = prevLayRef.current.pos
      const newPos = layouts[cols].pos
      if (el && oldPos.length && newPos.length === oldPos.length) {
        const top = el.scrollTop
        if (top >= 8) {
          const centerY = top - gridPad.current.top + viewH / 2
          const idx = findNearestIndex(prevLayRef.current, width / 2, centerY, viewH)
          if (idx >= 0) {
            const relY = oldPos[idx].y + oldPos[idx].h / 2 - top
            const rawTarget = newPos[idx].y + newPos[idx].h / 2 - relY
            const target = clampDOMScroll(rawTarget, cols, layouts[cols].total)
            el.scrollTop = target
            setView((prev) => ({ ...prev, domScrollTop: target }))
          }
        }
      }
    }
    prevLayRef.current = layouts[cols]
  }, [square, layouts, cols, viewH, width, clampDOMScroll])

  useLayoutEffect(() => {
    latest.current = { lay: layouts[cols], items, onVisibleRange, onRange }
  })

  // 按"天"去重:同一天范围内滚动不重复通知父组件,避免每帧重渲染
  const lastRangeKey = useRef('')
  const emitRange = useCallback((el: HTMLDivElement) => {
    const { lay, items: its, onVisibleRange: cb } = latest.current
    const pos = lay.pos
    if (!cb) return
    let range: [number, number] | null = null
    // 在最顶部(含下拉橡皮筋)显示总数;否则取标题栏下方到屏幕底部之间的照片(还没加载的格子不算;一张都没加载就不更新)
    if (el.scrollTop >= 8 && pos.length) {
      const from = el.scrollTop
      const to = el.scrollTop + Math.max(0, el.clientHeight - gridPad.current.top)
      let lo = Infinity
      let hi = -Infinity
      const [a, b] = rangeIn(lay, from, to)
      for (let i = a; i < b; i++) {
        const p = pos[i]
        const it = its[i]
        if (!it || p.y + p.h < from || p.y > to) continue
        const t = it.takenAt
        if (t < lo) lo = t
        if (t > hi) hi = t
      }
      if (lo <= hi) range = [lo, hi]
      else return
    }
    const day = (t: number) => Math.floor(t / 86400000)
    const key = range ? `${day(range[0])}-${day(range[1])}` : ''
    if (key === lastRangeKey.current) return
    lastRangeKey.current = key
    cb(range)
  }, [])

  // ---- 换成新列表:按 place 把那张照片放回原来的屏幕位置 ----
  // 换列表的同一次渲染里先把栏偏移设好:偏移决定第一行空几格,也就决定每张照片落在哪一列,锚点照片才不会从左半边跑到右半边
  const [placeSeq, setPlaceSeq] = useState<number | null>(null)
  if (place && place.seq !== placeSeq) {
    setPlaceSeq(place.seq)
    let offsets: Record<number, number> = { 2: 0, 4: 0, 6: 0 }
    if (!place.center && place.index < items.length) {
      // 停在顶部时:锚点就在开头几行才让它留在原来那一列(上传后新照片补进第一行的空位,或在上面多一行);否则从头正常排
      const off = place.top && place.index >= cols * 6 ? 0 : ((((place.col % cols) - place.index) % cols) + cols) % cols
      offsets = alignedOffsets(place.index, cols, off)
    }
    setView((prev) => ({ ...prev, offsets }))
  }
  const appliedSeq = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (!place || appliedSeq.current === place.seq || !width) return
    appliedSeq.current = place.seq
    const el = scroller.current
    if (!el) return
    // 打开筛选时顶部栏 / 底部栏高度可能变化(--grid-top / --grid-bottom),留白要现读,不能用旧值,否则整页会平移几个像素
    const style = getComputedStyle(el)
    const padTop = parseFloat(style.paddingTop) || 0
    const padBottom = parseFloat(style.paddingBottom) || 0
    gridPad.current = { top: padTop, bottom: padBottom }
    const lay = layouts[cols]
    const p = lay.pos[place.index]
    let target = 0
    if (p && !place.top) {
      const visH = el.clientHeight - padTop - padBottom
      target = place.center ? p.y + p.h / 2 - visH / 2 : p.y + p.h / 2 + padTop - place.scrY
    }
    target = clamp(target, 0, Math.max(0, lay.total + padTop + padBottom - el.clientHeight))
    const dpr = window.devicePixelRatio || 1
    el.scrollTop = Math.round(target * dpr) / dpr // 对齐到物理像素,避免浏览器自己取整造成 <1px 的偏移
    placedTop.current = place.center ? null : el.scrollTop // 读回实际生效的值(可能被浏览器取整 / 夹住)
    placedSnap.current = place.center ? null : place.snap
    lastRangeKey.current = ''
    setView((prev) => ({ ...prev, domScrollTop: el.scrollTop }))
    reportView()
    emitRange(el)
    onScrollTopRef.current?.(el.scrollTop)
  }, [place, width, layouts, cols]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- 列表里删掉 / 插入了照片(不是换列表):屏幕中间那张照片留在原位,不让后面的照片整体错一列 ----
  const prevShown = useRef<{ items: Slot[]; lay: LayoutData; seq: number | null }>({ items, lay: EMPTY_LAYOUT, seq: null })
  const relocate = useRef<{ j: number; relY: number } | null>(null)
  useLayoutEffect(() => {
    const prev = prevShown.current
    prevShown.current = { items, lay: layouts[cols], seq: place?.seq ?? null }
    if (prev.items === items || prev.seq !== (place?.seq ?? null) || !prev.items.length || !items.length || isGestureActive.current) return
    const el = scroller.current
    const old = prev.lay
    if (!el || el.scrollTop < 8 || old.cols !== cols || !old.pos.length) return
    const top = el.scrollTop
    const visH = Math.max(1, el.clientHeight - gridPad.current.top - gridPad.current.bottom)
    const mid = top + visH / 2
    const [a, b] = rangeIn(old, top, top + visH)
    let best = -1
    let bd = Infinity
    for (let i = a; i < b; i++) {
      const q = old.pos[i]
      if (!prev.items[i] || !q) continue
      const d = Math.abs(q.y + q.h / 2 - mid)
      if (d < bd) {
        bd = d
        best = i
      }
    }
    if (best < 0) return
    const id = prev.items[best]!.id
    if (items[best]?.id === id) return // 没挪位置(只是加载出了更多照片)
    let j = -1
    for (let k = Math.max(0, best - 300); k < Math.min(items.length, best + 300) && j < 0; k++) if (items[k]?.id === id) j = k
    if (j < 0) j = items.findIndex((x) => x?.id === id)
    if (j < 0) return
    const col = (best + old.off) % cols
    relocate.current = { j, relY: old.pos[best].y + old.pos[best].h / 2 - top }
    setView((v) => ({ ...v, offsets: alignedOffsets(j, cols, (((col - j) % cols) + cols) % cols) }))
  }, [items]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const r = relocate.current
    relocate.current = null
    const el = scroller.current
    const p = r ? layouts[cols].pos[r.j] : null
    if (!r || !el || !p) return
    el.scrollTop = clampDOMScroll(p.y + p.h / 2 - r.relY, cols)
    placedTop.current = null
    setView((prev) => ({ ...prev, domScrollTop: el.scrollTop }))
  }, [view.offsets]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- 看到了哪一段:告诉时间线去加载;可视区里有还没加载的位置就显示 Loading ----
  const [holes, setHoles] = useState(false)
  const reportView = useCallback(() => {
    const el = scroller.current
    const { lay, items: its, onRange: cb } = latest.current
    if (!el || !lay.pos.length) {
      setHoles(false)
      return
    }
    const y0 = el.scrollTop - gridPad.current.top
    const H = el.clientHeight
    const [a, b] = rangeIn(lay, y0, y0 + H)
    let hole = false
    for (let i = a; i < b && !hole; i++) {
      const q = lay.pos[i]
      if (!its[i] && q.y + q.h >= y0 && q.y <= y0 + H) hole = true
    }
    setHoles(hole)
    // 上面多取 1.5 屏、下面多取 2.5 屏:正常滑动时照片在进入屏幕之前就已经到了
    const [c, d] = rangeIn(lay, y0 - H * 1.5, y0 + H * 2.5)
    cb?.(c, d)
  }, [])
  useLayoutEffect(() => {
    if (!active) return
    reportView()
    // 跳过来时照片还没到,标题栏的日期没法更新;照片到了补上
    if (scroller.current) emitRange(scroller.current)
  }, [active, items, layouts, cols, reportView, emitRange])
  // 有空格子超过一小会儿才显示 Loading:照片很快就到时不闪一下
  const [showLoading, setShowLoading] = useState(false)
  const waiting = holes || loading
  useEffect(() => {
    if (!waiting) {
      setShowLoading(false)
      return
    }
    const t = window.setTimeout(() => setShowLoading(true), 220)
    return () => window.clearTimeout(t)
  }, [waiting])
  // 拖动滚动条时显示的年月:可视区中间那一行的照片属于哪个月
  const curLay = layouts[cols]
  const labelAt = useCallback(
    (scrollTop: number) => {
      if (!sections?.length) return null
      const el = scroller.current
      const visH = el ? el.clientHeight - gridPad.current.top - gridPad.current.bottom : 0
      const y = scrollTop + visH / 2
      const yOf = (i: number) => Math.floor((i + curLay.off) / curLay.cols) * curLay.rowH
      let lo = 0
      let hi = sections.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (yOf(sections[mid].start) <= y) lo = mid
        else hi = mid - 1
      }
      const m = sections[lo].month
      if (!/^\d{4}-\d{2}$/.test(m)) return null // 按加入先后排:没有月份
      return `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`
    },
    [sections, curLay],
  )

  useEffect(() => {
    onColsChange?.(cols)
  }, [cols, onColsChange])

  // 菜单里的 Zoom In / Zoom Out:换一档栏数,并让屏幕中间那张照片留在原位
  const pendingScroll = useRef<number | null>(null)
  const zoomBy = useCallback(
    (dir: 'in' | 'out') => {
      const el = scroller.current
      if (!el || isGestureActive.current) return
      const i = LEVELS.indexOf(cols as 2 | 4 | 6)
      const next = LEVELS[dir === 'in' ? i - 1 : i + 1]
      if (!next) return
      const top = el.scrollTop
      let target = 0
      if (items.length && top >= 8) {
        const curPos = layouts[cols].pos
        const centerY = top + (viewH - gridPad.current.top) / 2
        const idx = findNearestIndex(layouts[cols], width / 2, centerY, viewH)
        if (idx >= 0) {
          const nextPos = layout(items, width, next, 0, square).pos
          const relY = curPos[idx].y + curPos[idx].h / 2 - top
          target = Math.max(0, nextPos[idx].y + nextPos[idx].h / 2 - relY)
        }
      }
      pendingScroll.current = target
      zoomHistory.current = null
      setView((prev) => ({ ...prev, cols: next, domScrollTop: target, anchorIdx: null, anchorRelY: null, offsets: { 2: 0, 4: 0, 6: 0 } }))
      try {
        localStorage.setItem(storageKey, String(next))
      } catch {}
    },
    [cols, items, layouts, viewH, width, square, storageKey],
  )
  // ---- 查看器接口 ----
  const [hiddenId, setHiddenId] = useState<string | null>(null)
  const getRect = useCallback(
    (id: string): TileRect | null => {
      const el = scroller.current
      if (!el) return null
      const idx = items.findIndex((i) => i?.id === id)
      const p = idx >= 0 ? layouts[cols].pos[idx] : null
      if (!p) return null
      const box = el.getBoundingClientRect()
      return { x: box.left + p.x, y: box.top + gridPad.current.top + p.y - el.scrollTop, w: p.w, h: p.h, r: radiusOf(square, cols) }
    },
    [items, layouts, cols, square],
  )
  const reveal = useCallback(
    (id: string, center = false) => {
      const el = scroller.current
      if (!el) return
      const idx = items.findIndex((i) => i?.id === id)
      const p = idx >= 0 ? layouts[cols].pos[idx] : null
      if (!p) return
      const { top, bottom } = gridPad.current
      const sy = top + p.y - el.scrollTop // 照片顶边在滚动容器视口里的 y
      // 在屏幕里还露着一点(哪怕只露在顶栏 / 标签栏后面)就不动,照片飞回它现在的位置;整张出了屏幕才滚到正中间
      // (center = true 时不管在不在,都滚到正中间)
      if (!center && sy + p.h > 0 && sy < el.clientHeight) return
      const max = Math.max(0, layouts[cols].total + top + bottom - el.clientHeight)
      el.scrollTop = clamp(p.y + p.h / 2 - (el.clientHeight - top - bottom) / 2, 0, max)
      placedTop.current = null
      setView((prev) => ({ ...prev, domScrollTop: el.scrollTop }))
    },
    [items, layouts, cols],
  )
  // 先直接改 DOM,React 状态晚一点(查看器飞完)再跟上(之后新挂载的格子靠它):立刻 setState 会让整个网格在照片起飞的那一帧重新渲染,
  // 手机上这一下要几十毫秒,格子已经空了、照片还没飞出来,看起来是白了一下
  const hiddenNow = useRef<string | null>(null)
  const hideTimer = useRef(0)
  const hide = useCallback((id: string | null) => {
    const root = gridRef.current
    const set = (x: string | null, v: string) => {
      if (x && root) for (const e of Array.from(root.querySelectorAll<HTMLElement>(`[data-photo-tile="${CSS.escape(x)}"]`))) e.style.visibility = v
    }
    if (hiddenNow.current !== id) set(hiddenNow.current, '')
    set(id, 'hidden')
    hiddenNow.current = id
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => startTransition(() => setHiddenId(hiddenNow.current)), 450)
  }, [])
  useEffect(() => () => window.clearTimeout(hideTimer.current), [])
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const getSnapshot = useCallback(() => snapshotRef.current(), [])

  useImperativeHandle(ref, () => ({ zoom: zoomBy, getRect, hide, reveal, snapshot: getSnapshot }), [zoomBy, getRect, hide, reveal, getSnapshot])
  useLayoutEffect(() => {
    if (pendingScroll.current === null) return
    const el = scroller.current
    if (el) el.scrollTop = pendingScroll.current
    pendingScroll.current = null
  }, [cols, view.offsets])

  // 栏数 / 方形网格 / 窗口宽度变了,照片的屏幕位置跟着变:旧的 placedTop 不再代表"屏幕上是推导结果",下次切换要重新记锚点
  useLayoutEffect(() => {
    placedTop.current = null
  }, [cols, square, width])

  const raf = useRef(0)
  const onScroll = useCallback(() => {
    if (raf.current || isGestureActive.current) return
    raf.current = requestAnimationFrame(() => {
      raf.current = 0
      const el = scroller.current
      if (!el || isGestureActive.current) return
      const curDOMTop = el.scrollTop
      emitRange(el)
      reportView()
      onScrollTopRef.current?.(curDOMTop)
      const step = Math.max(120, el.clientHeight * 0.25)
      setView((prev) => (Math.abs(curDOMTop - prev.domScrollTop) >= step ? { ...prev, domScrollTop: curDOMTop } : prev))
    })
  }, [emitRange, reportView])

  // 只渲染已经加载的照片;没加载的格子空着(不画假的占位),等照片到了再画
  const getVisibleIndices = useCallback(
    (lay: LayoutData, domScrollTop: number, overscan: number) => {
      const gridVisibleTop = domScrollTop - gridPad.current.top
      const over = viewH * overscan
      const from = gridVisibleTop - over
      const to = gridVisibleTop + viewH + over
      const out: number[] = []
      const [a, b] = rangeIn(lay, from, to)
      for (let i = a; i < b; i++) {
        if (items[i] && lay.pos[i].y + lay.pos[i].h >= from && lay.pos[i].y <= to) out.push(i)
      }
      return out
    },
    [viewH, items],
  )

  // 正在拖滚动条
  const [scrubbing, setScrubbing] = useState(false)
  // 捏合换栏:lean = 手势进行中,当前档也只多渲染 1 屏(换栏那一刻不用一下挂上三四百个格子);
  // 松手停稳后 expand:放开到平时的 3 屏,这一批格子在后台解码(都在屏幕外),不和松手的动画抢帧
  const [pinchMode, setPinchMode] = useState<'normal' | 'lean' | 'expand'>('normal')
  const [pinchFrom, setPinchFrom] = useState(0) // 手势开始时的栏数:这一档照旧多渲染 3 屏(本来就挂着,不用先卸再挂)
  const expandTimer = useRef(0)
  useEffect(() => {
    if (pinchMode !== 'expand') return
    const t = window.setTimeout(() => setPinchMode('normal'), 0)
    return () => window.clearTimeout(t)
  }, [pinchMode])
  const pinchStart = useCallback((from: number) => {
    window.clearTimeout(expandTimer.current)
    setPinchMode('lean')
    setPinchFrom(from)
  }, [])
  const pinchEnd = useCallback(() => {
    window.clearTimeout(expandTimer.current)
    expandTimer.current = window.setTimeout(() => startTransition(() => setPinchMode('expand')), 350)
  }, [])
  useEffect(() => () => window.clearTimeout(expandTimer.current), [])
  // 相册打开动画放完(lean 变 false)后不一下补齐:一步多挂一点(当前档上下 0.5 → 1 → 2 → 3 屏,最后才挂另外两档),每步之间让出主线程。
  // 一次挂几百个格子在手机上要卡几百 ms,这期间 Safari 等不到边缘 touchstart 的 preventDefault,左边缘右滑就成了浏览器的返回
  // 不在前台的网格(切到 Collections 时的 Library、被别的页盖住的)也按第一步来:只挂眼前这一屏,另外两档全卸掉,
  // 不然好几个网格各挂着几百个格子一起占内存;回到前台时和打开相册一样一步步补齐
  const thin = lean || !active
  const [ramp, setRamp] = useState(thin ? 0 : RAMP_STEPS)
  // 照片列表刚取回来(之前一张都没有)时也从头分步挂:打开相册约 1 秒后列表才到,这时一下挂满几屏照片同样会卡住主线程,
  // 而用户往往正好在这时右滑返回。在渲染里直接改(不等 effect),这一帧就只挂第一步
  const hasItems = items.some((x) => x != null)
  const [hadItems, setHadItems] = useState(hasItems)
  if (hasItems !== hadItems) {
    setHadItems(hasItems)
    if (hasItems) setRamp(0)
  }
  useEffect(() => {
    if (thin) {
      setRamp(0)
      return
    }
    if (ramp >= RAMP_STEPS) return
    const t = window.setTimeout(() => setRamp((r) => r + 1), RAMP_MS)
    return () => window.clearTimeout(t)
  }, [thin, ramp])
  const step = thin ? 0 : ramp
  const ramping = step < RAMP_STEPS
  const fastTiles = scrubbing || pinchMode !== 'normal' || ramping

  // 计算 2、4、6 三个图层的可见图片索引
  const visibleMap = useMemo(() => {
    const domTop = view.domScrollTop
    const curPos = layouts[view.cols].pos
    const centerGridY = domTop - gridPad.current.top + viewH / 2
    const anchorIdx =
      view.anchorIdx !== null && view.anchorIdx >= 0
        ? view.anchorIdx
        : findNearestIndex(layouts[view.cols], width / 2, centerGridY, viewH)

    const curP = anchorIdx >= 0 ? curPos[anchorIdx] : null
    const anchorCy = curP ? curP.y + curP.h / 2 : centerGridY
    const relY = view.anchorRelY !== null ? view.anchorRelY : anchorCy - domTop

    const map: Record<number, number[]> = { 2: [], 4: [], 6: [] }
    for (const c of LEVELS) {
      if (ramping && step < RAMP.length) {
        map[c] = c === view.cols ? getVisibleIndices(layouts[c], domTop, RAMP[step]) : []
      } else if (c === view.cols) {
        map[c] = getVisibleIndices(layouts[c], domTop, scrubbing ? OVERSCAN_SCRUB : pinchMode === 'lean' && c !== pinchFrom ? OVERSCAN_OTHER : OVERSCAN_CUR)
      } else if (scrubbing) {
        map[c] = [] // 另外两档只在捏合时用,拖滚动条时不用跟着挂
      } else {
        const tp = anchorIdx >= 0 ? layouts[c].pos[anchorIdx] : null
        const toCy = tp ? tp.y + tp.h / 2 : anchorCy
        const targetDOMTop = clampDOMScroll(toCy - relY, c)
        map[c] = getVisibleIndices(layouts[c], targetDOMTop, ramping ? RAMP_OTHER[step - RAMP.length] : pinchMode === 'lean' && c === pinchFrom ? OVERSCAN_CUR : OVERSCAN_OTHER)
      }
    }
    return map
  }, [layouts, view.cols, view.domScrollTop, view.anchorIdx, view.anchorRelY, viewH, width, getVisibleIndices, clampDOMScroll, scrubbing, pinchMode, pinchFrom, ramping, step])

  // 预加载:当前档位里,离视口最近的 PRELOAD_NEAR 张(上下各约 8 屏)提前下载并解码,滑过去时直接有图
  useEffect(() => {
    if (!viewH || scrubbing || !active) return // 不在前台的网格不预加载;拖滚动条时一路经过的地方不预加载(用不上,还和眼前的抢带宽),松手后再按停下的位置加载
    const pos = layouts[cols].pos
    const top = view.domScrollTop - gridPad.current.top
    const center = top + viewH / 2
    const from = top - viewH * 8
    const to = top + viewH * 9
    const near: { i: number; d: number }[] = []
    const [a, b] = rangeIn(layouts[cols], from, to)
    for (let i = a; i < b; i++) {
      const p = pos[i]
      if (!items[i] || p.y + p.h < from || p.y > to) continue
      near.push({ i, d: Math.abs(p.y + p.h / 2 - center) })
    }
    near.sort((x, y) => x.d - y.d)
    const want = near.slice(0, PRELOAD_NEAR).map(({ i }) => items[i]!.thumb)
    // 跳到别处(拖进度条、Show in All Photos)后,原来那一带还没下载完的预加载取消掉,不和眼前要看的抢带宽
    const keep = new Set(want)
    for (const [url, img] of preloadPool) {
      if (keep.has(url) || loadedThumbs.has(url)) continue
      img.src = ''
      preloadPool.delete(url)
    }
    for (const url of want) preload(url)
  }, [layouts, cols, view.domScrollTop, viewH, items, scrubbing, active])


  /** 将图层恢复为静止状态 */
  const resetLayerStyles = useCallback((activeCols: number) => {
    for (const c of LEVELS) {
      const node = layerRefs.current[c]
      if (!node) continue
      node.style.transition = 'none'
      node.style.transform = '' // 静止时整层不单独开图层;捏合时才在 applyPinchDOM 里提升
      node.style.willChange = ''
      node.style.setProperty('--tile-radius', `${radiusOf(square, c)}px`)
      if (c === activeCols) {
        node.style.opacity = '1'
        node.style.pointerEvents = 'auto'
        node.style.zIndex = '2'
      } else {
        node.style.opacity = '0'
        node.style.pointerEvents = 'none'
        node.style.zIndex = '1'
      }
    }
  }, [square])

  useLayoutEffect(() => {
    if (!isGestureActive.current) {
      resetLayerStyles(cols)
    }
  }, [cols, resetLayerStyles])

  /**
   * 纯粹的苹果式缩放 + 渐显/渐隐：
   * - 原图层 (fromCols)：位移永远是 (0, 0)，只做原地 scale(fromScale) + opacity(1 - progress)
   * - 目标图层 (toCols)：用固定的 staticOffsetY 将目标锚点对齐到原图层锚点位置，只做原地 scale(toScale) + opacity(progress)
   * 手势全程没有任何随 progress 变化的动态滚动位移！
   */
  const applyPinchDOM = useCallback(
    (
      fromCols: number,
      toCols: number | null,
      fromScale: number,
      toScale: number,
      progress: number,
      pivotX: number,
      fromOriginY: number,
      toOriginY: number,
      staticOffsetY: number,
      animate: boolean,
    ) => {
      const transition = animate ? 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'

      for (const c of LEVELS) {
        const node = layerRefs.current[c]
        if (!node) continue

        // 手势期间把图层提升为独立合成层:缩放只由 GPU 完成,不会每帧重新栅格化整层照片
        setStyle(node, 'willChange', 'transform, opacity')

        if (c === fromCols) {
          setStyle(node, 'transition', transition)
          setStyle(node, 'zIndex', '2')
          node.style.transformOrigin = `${pivotX}px ${fromOriginY}px`
          node.style.transform = `translate3d(0px, 0px, 0) scale(${fromScale})`
          // 图层被 scale 放大/缩小时圆角会跟着变,这里除掉缩放比,让屏幕上看到的圆角大小保持不变
          node.style.setProperty('--tile-radius', `${radiusOf(square, c) / fromScale}px`)
          node.style.opacity = String(1 - progress)
        } else if (c === toCols) {
          setStyle(node, 'transition', transition)
          setStyle(node, 'zIndex', '3')
          node.style.transformOrigin = `${pivotX}px ${toOriginY}px`
          node.style.transform = `translate3d(0px, ${staticOffsetY}px, 0) scale(${toScale})`
          node.style.setProperty('--tile-radius', `${radiusOf(square, c) / toScale}px`)
          // 最低 0.001:肉眼看不见,但浏览器不会把图层当成全透明跳过,提前栅格化好,渐显的第一帧不会卡
          node.style.opacity = String(Math.max(progress, 0.001))
        } else {
          setStyle(node, 'transition', 'none')
          // 没参与的图层也预热:连续跨级(6→4→2)时,下一档不会是第一次被栅格化
          node.style.opacity = '0.001'
          setStyle(node, 'zIndex', '1')
        }
      }
    },
    [square],
  )

  const gestureCtx = useRef({
    curCols: cols,
    baseScale: 1,
    anchorIdx: -1,
    curDOMScroll: 0,
    anchorRelY: 0,
    fromOriginX: 0,
    fromOriginY: 0,
    offsets: { 2: 0, 4: 0, 6: 0 } as Record<number, number>,
  })

  usePinch(
    ({ first, last, movement: [ms], origin: [ox, oy], velocity: [vx], event }) => {
      if (event.cancelable) event.preventDefault()

      const el = scroller.current
      if (!el || !layouts[cols].pos.length) return

      if (first) {
        clearTimeout(settleTimer.current)
        isGestureActive.current = true
        pinchStart(cols)
        if ('touches' in event && event.touches.length >= 2) {
          el.style.overflowY = 'hidden'
        }

        const rect = el.getBoundingClientRect()
        const relX = ox - rect.left
        const relY = oy - rect.top
        const domScroll = el.scrollTop
        const fingerGridY = domScroll - gridPad.current.top + relY

        const curPos = layouts[cols].pos
        const idx = findNearestIndex(layouts[cols], relX, fingerGridY, viewH)
        const p = idx >= 0 ? curPos[idx] : null
        const cx = p ? p.x + p.w / 2 : relX
        const cy = p ? p.y + p.h / 2 : fingerGridY
        const anchorRelY = cy - domScroll

        const curOffset = view.offsets[cols]
        const anchorId = idx >= 0 ? items[idx]?.id : undefined
        const hist = zoomHistory.current
        let nextOffsets: Record<number, number>
        if (anchorId && hist && hist.anchorId === anchorId && hist.firstId === items[0]?.id && hist.offsets[cols] === curOffset) {
          // 还是同一张照片、当前档的偏移也没被别处改过:沿用上次的三档偏移,放大再缩小回来布局不变
          nextOffsets = { ...hist.offsets }
        } else {
          // 换了锚点(或列表变了):以当前档为基准,重新推算另外两档
          nextOffsets = { ...view.offsets, [cols]: curOffset }
          if (cols === 4) {
            nextOffsets[2] = calcAlignedOffset(idx, 4, curOffset, 2)
            nextOffsets[6] = calcAlignedOffset(idx, 4, curOffset, 6)
          } else if (cols === 2) {
            nextOffsets[4] = calcAlignedOffset(idx, 2, curOffset, 4)
            nextOffsets[6] = calcAlignedOffset(idx, 4, nextOffsets[4], 6)
          } else if (cols === 6) {
            nextOffsets[4] = calcAlignedOffset(idx, 6, curOffset, 4)
            nextOffsets[2] = calcAlignedOffset(idx, 4, nextOffsets[4], 2)
          }
          zoomHistory.current = anchorId && items[0] ? { anchorId, firstId: items[0].id, offsets: nextOffsets } : null
        }

        gestureCtx.current = {
          curCols: cols,
          baseScale: 1,
          anchorIdx: idx,
          curDOMScroll: domScroll,
          anchorRelY,
          fromOriginX: cx,
          fromOriginY: cy,
          offsets: nextOffsets,
        }
        setView({ cols, domScrollTop: domScroll, anchorIdx: idx, anchorRelY, offsets: nextOffsets })
      }

      const ctx = gestureCtx.current
      let curCols = ctx.curCols
      let s = ms / ctx.baseScale
      let curLevelIdx = LEVELS.indexOf(curCols as 2 | 4 | 6)

      const getAnchorPos = (targetCols: number) => {
        if (ctx.anchorIdx < 0) return null
        const off = ctx.offsets[targetCols]
        const { cellW, cellH, gap, padX } = metricsOf(width, targetCols, square)
        const idx = ctx.anchorIdx + off
        const r = Math.floor(idx / targetCols)
        const c = idx % targetCols
        const it = items[ctx.anchorIdx]
        const ratio = !square && it?.width && it?.height ? clamp(it.height / it.width, 0.35, 2.8) : 1
        let w = cellW
        let h = w * ratio
        if (h > cellH) {
          h = cellH
          w = h / ratio
        }
        const rows = Math.ceil((items.length + off) / targetCols)
        return {
          x: padX + c * (cellW + gap) + (cellW - w) / 2,
          y: r * (cellH + gap) + (cellH - h) / 2,
          w,
          h,
          cellW,
          total: rows > 0 ? rows * cellH + (rows - 1) * gap : 0,
        }
      }

      const maxTotal = () => Math.max(...LEVELS.map((c) => getAnchorPos(c)?.total ?? layouts[c].total))
      if (first && gridRef.current) gridRef.current.style.height = `${maxTotal()}px`

      const computeStaticPinch = (fromC: number, nextC: number) => {
        const fromInfo = getAnchorPos(fromC)
        const nextInfo = getAnchorPos(nextC)
        const fullRatio = (nextInfo?.cellW ?? layouts[nextC].cellW) / (fromInfo?.cellW ?? layouts[fromC].cellW)

        const fromCx = fromInfo ? fromInfo.x + fromInfo.w / 2 : ctx.fromOriginX
        const fromCy = fromInfo ? fromInfo.y + fromInfo.h / 2 : ctx.fromOriginY
        const toCx = nextInfo ? nextInfo.x + nextInfo.w / 2 : fromCx
        const toCy = nextInfo ? nextInfo.y + nextInfo.h / 2 : fromCy

        const pivotX = Math.abs(fullRatio - 1) > 1e-4 ? clamp((toCx * fullRatio - fromCx) / (fullRatio - 1), 0, width) : fromCx

        const nextTotal = nextInfo?.total ?? layouts[nextC].total
        const rawTargetScroll = toCy - ctx.anchorRelY
        const targetDOMScroll = clampDOMScroll(rawTargetScroll, nextC, nextTotal)

        const staticOffsetY = ctx.curDOMScroll - targetDOMScroll

        const pinnedViewportY =
          Math.abs(rawTargetScroll - targetDOMScroll) < 1
            ? fromCy - ctx.curDOMScroll
            : ctx.curDOMScroll === 0 && targetDOMScroll === 0
              ? 0
              : Math.abs(fullRatio - 1) > 1e-4
                ? clamp(((toCy - targetDOMScroll) * fullRatio - (fromCy - ctx.curDOMScroll)) / (fullRatio - 1), 0, viewH)
                : fromCy - ctx.curDOMScroll

        const fromOriginY = ctx.curDOMScroll + pinnedViewportY
        const toOriginY = targetDOMScroll + pinnedViewportY

        return { fullRatio, pivotX, fromOriginY, toOriginY, staticOffsetY, targetDOMScroll, nextTotal, toCx, toCy }
      }

      const finishPinch = (commitCols: number, finalDOMScroll?: number, finalTotal?: number) => {
        const scrollerEl = scroller.current
        const gridEl = gridRef.current
        isGestureActive.current = false
        pinchEnd()

        if (scrollerEl) scrollerEl.style.overflowY = 'scroll'

        if (commitCols !== curCols && finalDOMScroll !== undefined && scrollerEl && gridEl) {
          if (finalTotal !== undefined) {
            gridEl.style.height = `${Math.round(finalTotal)}px`
          }
          scrollerEl.scrollTop = finalDOMScroll
          resetLayerStyles(commitCols)

          setView((prev) => ({
            ...prev,
            cols: commitCols,
            domScrollTop: finalDOMScroll,
            anchorIdx: null,
            anchorRelY: null,
          }))
          persistCols(commitCols)
        } else {
          if (gridEl) gridEl.style.height = `${Math.round(layouts[curCols].total)}px`
          resetLayerStyles(curCols)
          setView((prev) => ({ ...prev, anchorIdx: null, anchorRelY: null }))
        }
      }

      // 连续跨级检测（如 6 -> 4 -> 2）
      if (s >= 1 && curLevelIdx > 0) {
        const nextCols = LEVELS[curLevelIdx - 1]
        const geo = computeStaticPinch(curCols, nextCols)
        const p = (s - 1) / (geo.fullRatio - 1)
        if (p >= 1 && !last) {
          if (gridRef.current) gridRef.current.style.height = `${maxTotal()}px`
          el.scrollTop = geo.targetDOMScroll
          ctx.curCols = nextCols
          ctx.baseScale = ctx.baseScale * geo.fullRatio
          ctx.curDOMScroll = geo.targetDOMScroll
          ctx.fromOriginX = geo.toCx
          ctx.fromOriginY = geo.toCy
          ctx.anchorRelY = geo.toCy - geo.targetDOMScroll
          setView((prev) => ({ ...prev, cols: nextCols, domScrollTop: geo.targetDOMScroll, anchorRelY: ctx.anchorRelY }))
          persistCols(nextCols)
          curCols = nextCols
          curLevelIdx = LEVELS.indexOf(curCols as 2 | 4 | 6)
          s = ms / ctx.baseScale
        }
      } else if (s < 1 && curLevelIdx < LEVELS.length - 1) {
        const nextCols = LEVELS[curLevelIdx + 1]
        const geo = computeStaticPinch(curCols, nextCols)
        const p = (1 - s) / (1 - geo.fullRatio)
        if (p >= 1 && !last) {
          if (gridRef.current) gridRef.current.style.height = `${maxTotal()}px`
          el.scrollTop = geo.targetDOMScroll
          ctx.curCols = nextCols
          ctx.baseScale = ctx.baseScale * geo.fullRatio
          ctx.curDOMScroll = geo.targetDOMScroll
          ctx.fromOriginX = geo.toCx
          ctx.fromOriginY = geo.toCy
          ctx.anchorRelY = geo.toCy - geo.targetDOMScroll
          setView((prev) => ({ ...prev, cols: nextCols, domScrollTop: geo.targetDOMScroll, anchorRelY: ctx.anchorRelY }))
          persistCols(nextCols)
          curCols = nextCols
          curLevelIdx = LEVELS.indexOf(curCols as 2 | 4 | 6)
          s = ms / ctx.baseScale
        }
      }

      if (s >= 1) {
        // 已经在 2 列继续外扩 -> 强阻尼橡皮筋
        if (curLevelIdx === 0) {
          const damped = 1 + rubberBand(s - 1, 0.2)
          const edgeOriginY = ctx.curDOMScroll < 10 ? 0 : ctx.fromOriginY
          if (last) {
            applyPinchDOM(curCols, null, 1, 1, 0, ctx.fromOriginX, edgeOriginY, 0, 0, true)
            settleTimer.current = window.setTimeout(() => finishPinch(curCols), 240)
          } else {
            applyPinchDOM(curCols, null, damped, 1, 0, ctx.fromOriginX, edgeOriginY, 0, 0, false)
          }
          return
        }

        const nextCols = LEVELS[curLevelIdx - 1]
        const geo = computeStaticPinch(curCols, nextCols)
        const progress = clamp((s - 1) / (geo.fullRatio - 1), 0, 1)
        const fromScale = 1 + progress * (geo.fullRatio - 1)
        const toScale = fromScale / geo.fullRatio

        if (last) {
          const shouldCommit = progress > 0.42 || (progress > 0.15 && vx > 0.35)
          const endP = shouldCommit ? 1 : 0
          applyPinchDOM(
            curCols,
            nextCols,
            shouldCommit ? geo.fullRatio : 1,
            shouldCommit ? 1 : 1 / geo.fullRatio,
            endP,
            geo.pivotX,
            geo.fromOriginY,
            geo.toOriginY,
            geo.staticOffsetY,
            true,
          )
          settleTimer.current = window.setTimeout(() => {
            finishPinch(shouldCommit ? nextCols : curCols, geo.targetDOMScroll, geo.nextTotal)
          }, 240)
        } else {
          applyPinchDOM(curCols, nextCols, fromScale, toScale, progress, geo.pivotX, geo.fromOriginY, geo.toOriginY, geo.staticOffsetY, false)
        }
      } else {
        // 双指捏合缩小 (s < 1)
        if (curLevelIdx === LEVELS.length - 1) {
          const damped = 1 - rubberBand(1 - s, 0.16)
          const edgeOriginY = ctx.curDOMScroll < 10 ? 0 : ctx.fromOriginY
          if (last) {
            applyPinchDOM(curCols, null, 1, 1, 0, ctx.fromOriginX, edgeOriginY, 0, 0, true)
            settleTimer.current = window.setTimeout(() => finishPinch(curCols), 240)
          } else {
            applyPinchDOM(curCols, null, damped, 1, 0, ctx.fromOriginX, edgeOriginY, 0, 0, false)
          }
          return
        }

        const nextCols = LEVELS[curLevelIdx + 1]
        const geo = computeStaticPinch(curCols, nextCols)
        const progress = clamp((1 - s) / (1 - geo.fullRatio), 0, 1)
        const fromScale = 1 - progress * (1 - geo.fullRatio)
        const toScale = fromScale / geo.fullRatio

        if (last) {
          const shouldCommit = progress > 0.42 || (progress > 0.15 && vx < -0.35)
          const endP = shouldCommit ? 1 : 0
          applyPinchDOM(
            curCols,
            nextCols,
            shouldCommit ? geo.fullRatio : 1,
            shouldCommit ? 1 : 1 / geo.fullRatio,
            endP,
            geo.pivotX,
            geo.fromOriginY,
            geo.toOriginY,
            geo.staticOffsetY,
            true,
          )
          settleTimer.current = window.setTimeout(() => {
            finishPinch(shouldCommit ? nextCols : curCols, geo.targetDOMScroll, geo.nextTotal)
          }, 240)
        } else {
          applyPinchDOM(curCols, nextCols, fromScale, toScale, progress, geo.pivotX, geo.fromOriginY, geo.toOriginY, geo.staticOffsetY, false)
        }
      }
    },
    {
      target: scroller,
      eventOptions: { passive: false },
      pointer: { touch: true },
      enabled: active,
    },
  )

  return (
    <div className={`absolute inset-0 ${active ? '' : 'pointer-events-none invisible'}`}>
    <div
      ref={scroller}
      onScroll={onScroll}
      className="absolute inset-0 overflow-x-hidden overflow-y-scroll overscroll-contain bg-white dark:bg-black"
      style={{ touchAction: 'pan-y', overflowAnchor: 'none', WebkitOverflowScrolling: 'touch', paddingTop: 'var(--grid-top)', paddingBottom: 'var(--grid-bottom)' }}
    >
      {/* 手势期间不裁剪:单张照片时,橡皮筋拉伸(越过 2 栏继续放大)会超出网格高度,裁剪会把下半截切掉。静止时仍裁剪 */}
      <div ref={gridRef} data-grid className={`relative ${isGestureActive.current ? 'overflow-visible' : 'overflow-hidden'}`} style={{ height: Math.round(gridHeight) }}>
        {LEVELS.map((c) => {
          const isCurrent = c === cols
          return (
            <div
              key={c}
              ref={(el) => {
                layerRefs.current[c] = el
              }}
              className="absolute top-0 left-0 w-full overflow-hidden"
              style={{
                height: Math.round(layouts[c].total),
                opacity: isCurrent ? 1 : 0,
                pointerEvents: isCurrent ? 'auto' : 'none',
                zIndex: isCurrent ? 2 : 1,
                ['--tile-radius' as string]: `${radiusOf(square, c)}px`,
              }}
            >
              {visibleMap[c].map((i) => {
                const it = items[i]!
                return <Tile key={it.id} item={it} p={layouts[c].pos[i]} onOpen={openTile} onLongPress={onLongPress && longPressTile} hidden={it.id === hiddenId} mark={!!selected?.has(it.id)} fast={fastTiles} />
              })}
            </div>
          )
        })}
      </div>
      {footer}
    </div>
      {/* 捏合换栏的过程中网格临时撑到最高那一档、照片靠 transform 缩放,滚动条拿不准位置,先不显示,松手换好栏再量 */}
      <ScrollBar scroller={scroller} active={active && !isGestureActive.current} labelAt={sections ? labelAt : undefined} onDrag={setScrubbing} />
      {/* 可视区里有还没加载的位置(飞快地滑过来 / 拖进度条过来):格子空着,中间显示 Loading,照片到了自己填上;照片很快就到时不闪 */}
      {showLoading && (
        <div className="pointer-events-none absolute inset-x-0 z-[4] flex justify-center" style={{ top: 'calc(var(--grid-top) + (100% - var(--grid-top) - var(--grid-bottom)) / 2 - 18px)' }}>
          <LoadingPill />
        </div>
      )}
    </div>
  )
})