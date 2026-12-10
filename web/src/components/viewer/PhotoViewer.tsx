import { createLift, type Lift } from '../common/chrome'
import { fromHomeBar } from '../common/edgeBack'
import { lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flagChanges } from '../../lib/flags'
import { api } from '../../api/client'
import { broadcastItems } from '../../lib/itemEvents'
import type { Item, Location, MapItem, PhotoDetail } from '../../api/types'
import type { PhotoGridHandle, TileRect } from '../PhotoGrid'
import { ArchiveIcon, TrashIcon, Chevron, Ellipsis, HeartIcon, Info, LivePhotoIcon, NotPersonIcon, PauseFill, PlayFill, ProgressRing, Share, SpeakerSlash, SpeakerWave } from '../icons'
import DetailSheet from './DetailSheet'
import { placeTitle } from '../../api/places'

// 整页地图(连地图库一起)只在点了详情里的小地图时才加载
const MapPage = lazy(() => import('../map/MapPage'))
import { AddToAlbumSheet, AdjustDateSheet, AdjustLocationSheet, MoreMenu, type MenuAction } from './Dialogs'
import { usePhotoFaces } from './PhotoFaces'
import { SNAP, clamp, dayTitle, detailBox, easeOutCubic, fitBox, lerp, lerpBox, rubberBand, runSpring, runTween, springCurve, timeText, type Box, VIEWER_OPENED, VIEWER_START } from './motion'
import { copyImage, haptic, hasCachedOriginal, primeTick, shareItem, tick } from './share'
import { BAR_BOTTOM_STATIC, BAR_PX, TOP_X } from '../common/KeyboardSafe'
import { useLatest } from '../../hooks/useLatest'
import { setBarsTone } from '../common/systemBars'
import { ConfirmSheet } from '../collections/shared/Overlays'

const GAP = 24 // 相邻两张照片之间的缝(px)
/** 人物头像那一排的高度(头像 34 + 上下留白),底边贴着详情栏顶 */
const FACE_ROW_H = 48
const STRIP_W = 20 // 底部预览栏里一张缩略图的宽
const STRIP_EXTRA = 26 // 当前这张比别的宽多少
const STRIP_H = 30
const STRIP_RANGE = 12 // 预览栏当前张两侧各渲染多少张
const BAR_BOTTOM = BAR_BOTTOM_STATIC // 中心和主页的大搜索按钮一样高(见 KeyboardSafe)
const STRIP_BOTTOM = 'calc(env(safe-area-inset-bottom) + 14px + 48px + 18px)'
const CTRL_BOTTOM = 'calc(env(safe-area-inset-bottom) + 14px + 48px + 18px + 30px + 12px)'
// 照片在按钮显示时能占用的区域:上面让开顶栏,下面让开预览栏和底栏(按钮隐藏时照片可以铺满)
const TOP_INSET = 62
const BOTTOM_INSET = 14 + 48 + 18 + 30 + 10
const OPEN_MS = 320
const CLOSE_MS = 300
const TAP_SLOP = 10 // 手指移动不超过这么多还算点按(和 iOS 自己的点按容差差不多)
const LIVE_FREEZE_PX = 18 // 拖动超过这么远才把正在播的 Live 停在当前帧
/** 自动播放播哪一段:封面之前的 LIVE_PEEK_MS,停在封面那一刻。封面时间是入库时从原 MOV 读出来的(stillMs);
 *  老数据还没有的,按时长的 60% 估(图库里大多在 50%~75%) */
const peekRange = (item: Item, v: HTMLVideoElement) => {
  const known = v.duration > 0 && Number.isFinite(v.duration)
  const still = item.stillMs
  const end = still != null ? (known ? Math.min(still / 1000, v.duration) : still / 1000) : known ? v.duration * 0.6 : 0
  return { end, start: end ? Math.max(0, end - LIVE_PEEK_MS / 1000) : 0 }
}
const LIVE_PEEK_MS = 1200 // 自动播放封面之前的这么长一段(大部分 Live 图封面在 1.4 秒左右,前面够播;淡入会占掉开头一点)
// 自动播放淡入:封面是防抖裁切过的高清照片,和视频画面本来就对不齐,硬切会跳;但淡入太长两张错位的画面叠在一起就是残影。
// 淡入和淡出一样 150ms,等视频第一帧真的画出来再开始(见 onLivePlaying)
const LIVE_FADE_IN = 'opacity 150ms'
const HIDE_AFTER_S = 5 // 视频画面实际往前播了这么多秒(按 currentTime 累计,卡住不算)之后自动隐藏按钮;拖进度条、点控制条、关掉菜单都会从头算

export type PhotoViewerProps = {
  /** 当前列表(和瀑布流是同一份) */
  items: Item[]
  /** 点开的那张 */
  startId: string
  /** 瀑布流的句柄:取格子位置、把格子留成空位、滚到可视区 */
  grid: RefObject<PhotoGridHandle | null>
  /** 就地改列表里的某张(收藏、拍摄时间等),不重新请求 */
  onPatch: (id: string, changes: Partial<Item>) => void
  /** 查看器已经完全收起(动画结束)。removedIds = 这次期间被归档 / 取消归档而该从当前列表里去掉的照片 */
  onClose: (removedIds: string[]) => void
  /** 改完状态后这张照片还该不该留在当前列表里。不传 = 永远留(相册集页) */
  keep?: (item: Item) => boolean
  /** 归档的照片缩小消失、从查看器里移走的那一刻:让后面的列表也立刻拿掉(瀑布流 / 地图在查看器背后先排好,关掉时不再看到调整) */
  onRemove?: (id: string) => void
  /** 翻到快到末尾时,让父组件加载后面的照片 */
  onNearEnd?: () => void
  /** 翻到快到开头时,让父组件加载前面的照片(时间线从中间打开时用)。前面补进来的照片不会让当前这张跳走 */
  onNearStart?: () => void
  /** 点详情里的相册 */
  onOpenAlbum?: (albumId: string) => void
  /** 从这个位置飞出来(长按菜单里点放大的照片时);不传 = 从瀑布流里的格子飞出来 */
  fromRect?: TileRect | null
  /** 三个点里的 Show in All Photos(相册、搜索结果、地图里打开的才传):去 Library 的瀑布流里显示这张,查看器由上层关掉 */
  onShowInLibrary?: (item: Item) => void
  /** 精选 / 旅行里的移出(Remove from Featured / Remove from Trip):右下角的按钮换成它(归档还在三个点里),三个点里 Archive 下面也有一项;做完后这张从查看器里拿掉(和归档一样缩小消失) */
  extraAction?: { label: string; run: (item: Item) => Promise<unknown> }
}

type Ov = { from: Box; to: Box | null; dp0: number; dp1: number; t: number; fade: boolean }
type LiveMode = 'off' | 'peek' | 'hold'

/** 所有"每帧都在变"的量放在这里(ref),不走 React 状态:手势 / 动画直接改它们然后 paint() 写 DOM */
type Motion = {
  W: number
  H: number
  safeT: number // 刘海 / 底部横条的安全区高度
  safeB: number
  pos: number // 翻页位置(张数,带小数)
  zi: number // 放大 / 平移作用在第几张上(放大后翻页,放大的那张要跟着滑走,不能换成新的当前张)
  sp: number // 预览栏的位置:拖预览栏时它连续滚动,而 pos 是直接跳到整数
  scrub: boolean
  dx: number // 下拉 / 捏合关闭时,照片跟着手指的位移和缩放
  dy: number
  sc: number
  dp: number // 关闭进度 0..1(背景、按钮渐隐都由它推出来)
  rnd: number // 关闭手势时照片的圆角系数:下拉 1,捏合 0(没有圆角)
  z: number // 放大倍数和平移(相对照片居中位置)
  tx: number
  ty: number
  d: number // 详情栏展开进度 0..1
  hide: number // 归档时缩小消失的进度
  hideId: string // 正在缩小消失的是哪一张(按 id:滑到下一张的途中当前张会变、移走后序号也会变)
  zshow: number // 放大状态下单击显示上下栏的进度 0..1(预览栏不显示)
  zshowTo: number
  imm: number // 沉浸模式(隐藏按钮、背景变黑、照片铺满)0..1
  ov: Ov | null // 打开 / 关闭的飞行动画
  started: boolean // 打开动画是否已经开始(要等缩略图解码好再开始,避免灰色占位)
  busy: boolean // 飞行 / 归档动画期间不响应手势
  shown: Box | null // 当前这张最后一次画出来的位置(关闭动画从这里起飞)
}

let lastWheelT = 0 // 最近一次触控板 / 滚轮事件的时间
let lastWheelDY = 0 // 最近一次的竖向增量
/**
 * 双指下划关闭查看器时,触控板还在发惯性事件;查看器卸载后它们会落到下面的瀑布流上把它滑动。关闭后继续吞掉这一串惯性事件,
 * 但一旦认出是新的一次滚动就立刻放行:中间停顿 120ms 以上 / 反方向 / 力度连续 3 次增大(惯性只会递减)
 */
function swallowWheelMomentum() {
  const dir = Math.sign(lastWheelDY)
  let prevMag = 0
  let rise = 0
  const handler = (e: WheelEvent) => {
    const mag = Math.max(Math.abs(e.deltaX), Math.abs(e.deltaY))
    rise = mag > prevMag ? rise + 1 : 0
    const fresh = e.timeStamp - lastWheelT > 120 || (dir !== 0 && Math.sign(e.deltaY) === -dir && Math.abs(e.deltaY) > 2) || (rise >= 3 && mag > 8)
    prevMag = mag
    lastWheelT = e.timeStamp
    if (fresh) {
      window.removeEventListener('wheel', handler, true)
      return
    }
    e.preventDefault()
    e.stopPropagation()
  }
  window.addEventListener('wheel', handler, { capture: true, passive: false })
}

const ratioOf = (item: Item, natural: Map<string, number>) => (item.width && item.height ? item.width / item.height : (natural.get(item.id) ?? 4 / 3))

/**
 * 照片完整显示时的位置。按钮显示时上下各让开一样多(取上下两边较大的那个),所以照片始终在屏幕正中;
 * 单击隐藏按钮后让开的高度渐渐变成 0,照片只是放大铺满(宽图本来就占满宽度,位置不动),不会上下移动。
 */
function natBox(item: Item, s: Motion, natural: Map<string, number>): Box {
  const top = s.safeT + TOP_INSET + (item.kind === 'live' ? 26 : 0)
  const bottom = s.safeB + BOTTOM_INSET + (item.kind === 'video' ? 64 : 0)
  const inset = Math.max(top, bottom) * (1 - s.imm)
  return fitBox(ratioOf(item, natural), s.W, s.H, inset, inset)
}

const GlassBtn = ({ children, onClick, label, size = 44 }: { children: ReactNode; onClick: () => void; label: string; size?: number }) => (
  <button
    type="button"
    aria-label={label}
    onClick={onClick}
    className="pointer-events-auto flex items-center justify-center rounded-full bg-white/75 text-black shadow-[0_2px_16px_rgba(0,0,0,0.12)] backdrop-blur-xl transition-transform active:scale-95 dark:bg-neutral-800/75 dark:text-white"
    style={{ width: size, height: size }}
  >
    {children}
  </button>
)

/** 小图加载好之前不画灰块,加载好直接淡入 */
function StripThumb({ src }: { src: string }) {
  const [ok, setOk] = useState(false)
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      decoding="sync"
      ref={(n) => {
        if (n && !ok && n.complete && n.naturalWidth) setOk(true)
      }}
      onLoad={() => setOk(true)}
      className="h-full w-full object-cover"
      style={{ opacity: ok ? 1 : 0, transition: ok ? 'opacity 120ms' : 'none' }}
    />
  )
}

/**
 * 打开时照片框里的缩略图要是还没加载好,就从页面上已经显示着的同一张缩略图(格子、相册封面……)把像素画一份垫在下面,马上能飞。
 * 手机 Safari 新挂上的 <img> 即使地址和格子里的一样,也常常要等一个来回才好(R2 没给缓存时间,要重新验证;
 * 5G 下实测 0.6~1 秒),这段时间照片框是空的,飞的过程整块黑、最后一下子出现。框里自己的缩略图到了就把这份拿掉
 */
function borrowThumb(frame: HTMLElement | null | undefined, url: string, root: HTMLElement): boolean {
  if (!frame) return false
  const own = frame.querySelector('img')
  if (own?.complete && own.naturalWidth) return true
  const href = new URL(url, location.href).href
  for (const im of document.querySelectorAll('img')) {
    if (im.src !== href || root.contains(im) || !im.complete || !im.naturalWidth) continue
    const c = document.createElement('canvas')
    c.width = im.naturalWidth
    c.height = im.naturalHeight
    const ctx = c.getContext('2d')
    if (!ctx) return false
    ctx.drawImage(im, 0, 0)
    c.className = 'absolute inset-0 h-full w-full object-cover'
    frame.prepend(c)
    own?.addEventListener('load', () => c.remove(), { once: true })
    return true
  }
  return false
}

// ----------------------------------------------------------------------------------------------

function Slide({
  i,
  item,
  current,
  near,
  opened,
  liveMode,
  liveShown,
  liveRef,
  onLivePlaying,
  onNatural,
  videoRef,
  onVideoState,
}: {
  i: number
  item: Item
  current: boolean
  near: boolean // 当前张和左右相邻张:Live 的视频提前加载,长按时马上能播
  /** 打开动画放完了才挂视频:网慢时视频的元数据、第一帧正好在飞的途中陆续到,视频层重新配置、相邻张跳到起点解码,
   *  手机 Safari 会把飞行的每一帧拖住,照片整块是黑的、最后一下子出现(实况照片最明显) */
  opened: boolean
  liveMode: LiveMode
  liveShown: boolean // 视频真的开始出画面了(之前一直显示封面,不露出视频停着的旧画面)
  liveRef: RefObject<HTMLVideoElement | null>
  onLivePlaying: () => void
  onNatural: (id: string, ratio: number) => void
  videoRef: RefObject<HTMLVideoElement | null>
  onVideoState: (e: React.SyntheticEvent<HTMLVideoElement>) => void
}) {
  const [full, setFull] = useState(false)
  return (
    <div data-slide={i} className="pointer-events-none absolute inset-0 will-change-transform">
      <div data-frame className="sq absolute overflow-hidden" style={{ left: 0, top: 0, width: 0, height: 0 }}>
        <img src={item.thumb} alt="" draggable={false} decoding="sync" className="absolute inset-0 h-full w-full object-cover" />
        <img
          src={item.preview}
          alt=""
          draggable={false}
          decoding="async" // 大图在后台解码好再淡入:翻页途中新挂上的那张不会同步解码卡住主线程(缩略图垫在下面,不会闪)
          ref={(n) => {
            if (n && !full && n.complete && n.naturalWidth) setFull(true)
          }}
          onLoad={(e) => {
            const im = e.currentTarget
            if (im.naturalWidth && im.naturalHeight) onNatural(item.id, im.naturalWidth / im.naturalHeight)
            im.decode().then(
              () => setFull(true),
              () => setFull(true),
            )
          }}
          className="absolute inset-0 h-full w-full object-cover"
          style={{ opacity: full ? 1 : 0, transition: 'opacity 120ms' }}
        />
        {opened && current && item.kind === 'video' && item.video && (
          <video ref={videoRef} src={item.video} poster={item.preview} playsInline preload="metadata" style={{ transform: 'translateZ(0)' }} className="absolute inset-0 h-full w-full object-cover" onPlay={onVideoState} onPause={onVideoState} onEnded={onVideoState} onTimeUpdate={onVideoState} onVolumeChange={onVideoState} onSeeked={onVideoState} />
        )}
        {opened && item.kind === 'live' && item.video && (
          <>
            <video
              ref={current ? liveRef : undefined}
              src={item.video}
              muted
              playsInline
              preload={near ? 'auto' : 'none'}
              // 旁边那张提前跳到自动播放的起点:翻过来时不用再跳转,马上能顺畅地播
              onLoadedMetadata={(e) => {
                const v = e.currentTarget
                if (!current && v.paused) v.currentTime = peekRange(item, v).start
              }}
              className="absolute inset-0 h-full w-full object-cover"
              onPlaying={current ? onLivePlaying : undefined}
              style={{ opacity: current && liveMode !== 'off' && liveShown ? 1 : 0, transition: liveMode === 'hold' ? 'opacity 100ms' : liveMode === 'peek' ? LIVE_FADE_IN : 'opacity 150ms' }}
            />
            {/* 播放中开始翻页 / 拖动时,把视频当前帧画到这里、视频本身藏掉(见 freezeLive):画布和照片是同一层,跟着滑不会有视频层跟不上的残影 */}
            <canvas data-freeze className="absolute inset-0 h-full w-full object-cover" style={{ visibility: 'hidden' }} />
          </>
        )}
      </div>
    </div>
  )
}

// ----------------------------------------------------------------------------------------------

// 显示 / 隐藏按钮(沉浸模式)的时长,见 setImm。先快后慢,前一半就基本变完、手感不慢;
// 拖长的尾巴让它和 Safari 底部按钮换深 / 浅外观(真机上颜色变后约 0.3 秒走完)差不多同时结束。真机上试过 150 / 250 / 300 / 350 / 450,300 最合适
const IMM_MS = 300

export default function PhotoViewer({ items, startId, grid, onPatch, onClose, keep, onRemove, onNearEnd, onNearStart, onOpenAlbum, fromRect, onShowInLibrary, extraAction }: PhotoViewerProps) {
  // ---------- 列表:去掉本次已归档移走的 ----------
  const [removed, setRemoved] = useState<Set<string>>(() => new Set())
  const removedRef = useRef<string[]>([])
  // 实际在用的列表。父组件给的列表前面补进了照片(往前翻时加载出来的)时,当前这张的序号会变:
  // 等手指离开、动画结束后再换上,同时把翻页位置平移同样的张数,屏幕上不会跳
  const [base, setBase] = useState(items)
  const list = useMemo(() => base.filter((i) => !removed.has(i.id)), [base, removed])
  const listRef = useLatest(list)

  const [index, setIndex] = useState(() => Math.max(0, list.findIndex((i) => i.id === startId)))
  const idxRef = useRef(index)
  const cur: Item | undefined = list[clamp(index, 0, list.length - 1)]

  const [ready, setReady] = useState(false) // 打开动画结束
  const [detailOpen, setDetailOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<'date' | 'location' | 'album' | null>(null)
  /** 归档 / 移出前的确认(取消归档不用确认) */
  const [asking, setAsking] = useState<'archive' | 'extra' | null>(null)
  const askingRef = useLatest(asking) // 确认面板开着时方向键 / Esc 不翻页、不关查看器
  // 详情里点了小地图:整页地图盖在查看器上面,停在这个位置
  const [mapAt, setMapAt] = useState<MapItem | null>(null)
  const [liveMode, setLiveModeState] = useState<LiveMode>('off')
  const [liveShown, setLiveShown] = useState(false)
  const [toast, setToast] = useState('')
  const [sharing, setSharing] = useState<{ state: 'idle' | 'loading'; p: number }>({ state: 'idle', p: 0 })
  const [details, setDetails] = useState<Record<string, PhotoDetail>>({})
  const [detailErrs, setDetailErrs] = useState<Record<string, string>>({})
  const inflight = useRef(new Set<string>())
  // 视频控制条显示的状态(播放 / 静音 / 进度),由当前这张的视频事件更新;记着是哪一张的,换了一张就当作还没开始播
  const [videoUi, setVideoUi] = useState<{ id: string | null; playing: boolean; muted: boolean; progress: number }>({ id: null, playing: false, muted: false, progress: 0 })
  // 换了一张:分享按钮回到原样(渲染期间按上一张调整,见 React 文档「根据 props 调整 state」)
  const [sharingFor, setSharingFor] = useState(cur?.id)
  if (sharingFor !== cur?.id) {
    setSharingFor(cur?.id)
    setSharing({ state: 'idle', p: 0 })
  }

  const S = useRef<Motion>({ W: 0, H: 0, safeT: 0, safeB: 0, pos: index, zi: index, sp: index, scrub: false, dx: 0, dy: 0, sc: 1, dp: 1, rnd: 1, z: 1, tx: 0, ty: 0, d: 0, hide: 0, hideId: '', zshow: 0, zshowTo: 0, imm: 0, ov: null, started: false, busy: true, shown: null })
  // 归档移走的那张已经不在列表里了:缩小消失的进度清零
  useLayoutEffect(() => {
    const s = S.current
    if (s.hideId && !list.some((x) => x.id === s.hideId)) {
      s.hide = 0
      s.hideId = ''
    }
  }, [list])
  const natural = useRef(new Map<string, number>())
  const cancels = useRef(new Set<() => void>())
  const rootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const bgRef = useRef<HTMLDivElement>(null)
  const blackRef = useRef<HTMLDivElement>(null)
  // 标题栏 / 标签栏(见 chrome.ts):照片压在它们底下时先在它们下面起飞,一离开它们(或者它们被背景盖得看不见)就升上来;
  // 它们自己不淡,只是被背景盖住。关闭时压着目标格子的那几个提到上面,背景变淡时一起露出来,照片落在它们下面
  const lift = useRef<Lift | null>(null)
  const flyBox = useRef<Box | null>(null) // 当前这张照片画在屏幕上的位置(包括飞行中)
  useLayoutEffect(() => {
    const l = createLift([rootRef.current], {
      cover: () => Math.max(...[bgRef.current, blackRef.current].map((e) => (e ? Number(getComputedStyle(e).opacity) : 0))),
      fly: () => {
        const b = flyBox.current
        return b ? [{ left: b.x, top: b.y, right: b.x + b.w, bottom: b.y + b.h }] : []
      },
    })
    lift.current = l
    l.open()
    return () => l.dispose()
  }, [])
  const topRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const ctrlRef = useRef<HTMLDivElement>(null)
  const liveBadgeRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const facesRef = useRef<HTMLDivElement>(null) // 人物头像那一排:贴在详情栏顶上、照片左下角
  const videoRef = useRef<HTMLVideoElement>(null)
  const liveRef = useRef<HTMLVideoElement>(null)
  const toastTimer = useRef(0)
  const liveModeRef = useRef<LiveMode>('off')
  /** 视频层现在是不是露着(liveMode 状态不是 off;冻结在某一帧时 liveModeRef 已经是 off,但画面还在) */
  const liveUpRef = useRef(false)
  /** 放大时调用:Live 停下并淡回静态照片(见 paint) */
  const zoomStopLiveRef = useRef<() => void>(() => {})
  const peekTimer = useRef(0)
  const peekEnd = useRef(0) // 自动播放停在哪一秒(封面那一帧)
  const peekedOnce = useRef(false) // 打开后第一张马上播;之后翻到的要停稳再播
  const immTo = useRef(0) // 沉浸模式要去的终点(状态栏、地址栏直接按终点变色,见 paint)
  const immTween = useRef<(() => void) | null>(null) // 显示 / 隐藏按钮的动画单独管理:手指按下时的 stopAll 不会把它打断在半路
  const zshowTween = useRef<(() => void) | null>(null)
  const zShowRef = useRef<(to: number) => void>(() => {})
  const zPrev = useRef({ z: 1, tx: 0, ty: 0 })
  const blockTapUntil = useRef(0) // 系统分享栏关闭后一小段时间内,忽略落在照片上的点按(点边缘关闭分享栏的那一下不该算单击照片)
  const posCancel = useRef<(() => void) | null>(null)
  const posRunning = useRef(false)
  const playingRef = useRef(false)
  /** 这一轮播放要不要自动隐藏按钮:开始播放时按钮显示着才要;暂停 / 播完取消,下次播放再按当时情况决定 */
  const autoHideRef = useRef(false)
  /** 这一张上用户自己点过显示 / 隐藏按钮:之后这张不再自动隐藏(换一张才恢复) */
  const userImmRef = useRef(false)
  /** 菜单、详情栏、弹窗、分享这类盖在上面的东西开着没有(每次渲染更新,给计时器回调读) */
  const overlayRef = useRef(false)
  const armHideRef = useRef<() => void>(() => {})
  /** 自动隐藏的进度:这一轮已经实际播了多少秒、上次看到的 currentTime(-1 = 还没开始量) */
  const hideAcc = useRef({ played: 0, last: -1 })
  const trackRef = useRef<HTMLDivElement>(null)

  // 手指 / 鼠标按着、滚轮刚动过:这时不平移翻页位置
  const touching = useRef(0)
  const lastWheel = useRef(0)
  // 关掉查看器:状态栏、地址栏恢复成页面底色
  useEffect(() => () => setBarsTone(0), [])
  // 盖在查看器上面的页(地图、改时间 / 地点、加入相册)不是黑底:这时状态栏、地址栏不跟着黑
  const coveredRef = useRef(false)
  const covered = !!dialog || !!mapAt
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const down = () => touching.current++
    const up = () => {
      touching.current = Math.max(0, touching.current - 1)
      if (touching.current === 0) armHideRef.current() // 松手:自动隐藏从头计时(拖进度条、翻页、点按钮都算操作)
    }
    const wheel = () => (lastWheel.current = performance.now())
    root.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    root.addEventListener('wheel', wheel, { capture: true, passive: true })
    return () => {
      root.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      root.removeEventListener('wheel', wheel, true)
    }
  }, [])
  const [baseRetry, setBaseRetry] = useState(0)
  useLayoutEffect(() => {
    if (items === base) return
    const curId = listRef.current[idxRef.current]?.id
    const next = items.filter((i) => !removed.has(i.id))
    const j = curId ? next.findIndex((i) => i.id === curId) : -1
    const shift = j >= 0 ? j - idxRef.current : 0
    if (!shift) {
      setBase(items)
      return
    }
    const s = S.current
    const busyNow = touching.current > 0 || posRunning.current || cancels.current.size > 0 || s.scrub || s.busy || !!s.ov || performance.now() - lastWheel.current < 350
    if (busyNow) {
      const t = window.setTimeout(() => setBaseRetry((n) => n + 1), 120)
      return () => window.clearTimeout(t)
    }
    s.pos += shift
    s.zi += shift
    s.sp += shift
    idxRef.current = j
    listRef.current = next
    setIndex(j)
    setBase(items)
  }, [items, base, removed, baseRetry, listRef])

  const say = useCallback((msg: string) => {
    setToast(msg)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2200)
  }, [])

  /** 登记一个动画,卸载时统一停掉 */
  const track = (cancel: () => void) => {
    cancels.current.add(cancel)
    return () => {
      cancel()
      cancels.current.delete(cancel)
    }
  }
  /** 停掉所有动画。keepPos:保留翻页结算动画(按下时用,让它继续走完) */
  const stopAll = (keepPos = false) => {
    cancels.current.forEach((c) => c())
    cancels.current.clear()
    if (!keepPos) posCancel.current?.()
    posRunning.current = keepPos ? posRunning.current : false
  }

  // ============================== 绘制:把 Motion 写进 DOM ==============================
  const paint = useCallback(() => {
    lift.current?.kick()
    const s = S.current
    const { W, H } = s
    const L = listRef.current
    const stage = stageRef.current
    if (!W || !stage || !L.length) return

    // 翻页位置 -> 当前张(round)
    const n = L.length
    const r = clamp(Math.round(s.pos), 0, n - 1)
    if (r !== idxRef.current) {
      idxRef.current = r
      startTransition(() => setIndex(r)) // 翻页途中换当前张:重新渲染排在手指跟随的帧后面,不抢帧
      if (r >= n - 8) onNearEnd?.()
      if (r <= 8) onNearStart?.()
    }
    const ci = idxRef.current
    // 放大了(双指、双击、触控板)就不让 Live 接着播:停下并淡回静态照片(放大看的是照片本身,视频 / 冻结帧分辨率不够)
    if (s.z > 1.01 && (liveModeRef.current !== 'off' || liveUpRef.current)) zoomStopLiveRef.current()
    // 放大后翻到别的照片:放大的那张完全滑出去之后还原
    if (s.zi !== ci && Math.abs(s.pos - s.zi) >= 0.99) {
      s.z = 1
      s.tx = s.ty = 0
    }
    if (s.z === 1 && !s.tx && !s.ty) s.zi = ci

    // 飞行动画的进度 / 关闭进度
    const ov = s.ov
    const e = ov ? springCurve(ov.t) : 0
    const dp = ov ? lerp(ov.dp0, ov.dp1, e) : s.dp
    const d = s.d

    stage.querySelectorAll<HTMLElement>('[data-slide]').forEach((el) => {
      const i = Number(el.dataset.slide)
      const item = L[i]
      const frame = el.firstElementChild as HTMLElement | null
      if (!item || !frame) return
      el.style.transform = `translate3d(${(i - s.pos) * (W + GAP)}px,0,0)`
      const nat = natBox(item, s, natural.current)
      let b: Box = nat
      let opacity = 1
      if (i === ci && d > 0) b = lerpBox(nat, detailBox(W, H), d) // 详情栏:照片从完整显示 -> 顶部铺满的裁切区域
      if (i === s.zi && (s.z !== 1 || s.tx || s.ty)) {
        // 放大 / 平移
        const w = b.w * s.z
        const h = b.h * s.z
        b = { x: b.x + b.w / 2 + s.tx - w / 2, y: b.y + b.h / 2 + s.ty - h / 2, w, h, r: 0 }
      }
      // 归档:那一张缩小到看不见。按归档的那一张算,不按当前张:之后滑到下一张,过了一半当前张就换了,
      // 按当前张算的话被归档的会重新冒出来、下一张反而被藏起来(闪一下)
      if (s.hide > 0 && item.id === s.hideId) {
        const k = 1 - s.hide
        b = { x: b.x + (b.w * (1 - k)) / 2, y: b.y + (b.h * (1 - k)) / 2, w: b.w * k, h: b.h * k, r: b.r }
        opacity = 1 - s.hide
      }
      if (i === ci) {
        // 下拉 / 捏合关闭时跟随手指:缩放 + 位移(下拉时带一点圆角,捏合不要圆角)
        if (s.sc !== 1 || s.dx || s.dy) {
          const w = b.w * s.sc
          const h = b.h * s.sc
          b = { x: b.x + b.w / 2 + s.dx - w / 2, y: b.y + b.h / 2 + s.dy - h / 2, w, h, r: Math.min(1, s.dp * 2) * 22 * s.rnd }
        }
        s.shown = b
        // 打开 / 关闭的飞行
        if (ov) {
          const to = ov.to ?? (ov.fade ? { x: b.x + b.w * 0.2, y: b.y + b.h * 0.2, w: b.w * 0.6, h: b.h * 0.6, r: 22 } : b)
          b = lerpBox(ov.from, to, e)
          if (ov.fade) opacity = 1 - e
        }
        if (!s.started) opacity = 0 // 打开前等缩略图解码好,不闪灰块
      }
      if (i === ci) flyBox.current = b
      // 视频当前张在静止 / 手势状态下(没有飞行、没开详情栏)用 transform 缩放:框按"铺满屏幕"的尺寸固定不变,
      // 按钮显示 / 隐藏时的放大缩小只改 transform。Safari 里视频层跟不上父元素宽高的动画,会先缩小一点再放大,transform 不会
      const asTransform = item.kind === 'video' && i === ci && !ov && d === 0
      // 打开 / 关闭的飞行:框固定成完整显示时的大小(nat),只改 transform 和 clip-path(露出和当前形状一样的那一块,照 object-cover 裁)。
      // 不能每帧改框的宽高和圆角:手机 Safari 每帧都要按新尺寸重画整张照片(还有连续圆角的遮罩),跟不上就整块是白的,
      // 看起来是格子先空了一下、照片飞的过程看不见、最后一下子出现
      const flying = i === ci && !!ov
      let sig: string
      let F: Box | null = null
      let k = 1
      let tx = 0
      let ty = 0
      if (asTransform) {
        F = fitBox(ratioOf(item, natural.current), W, H)
        k = b.w / F.w
        tx = b.x + b.w / 2 - (F.x + F.w / 2)
        ty = b.y + b.h / 2 - (F.y + F.h / 2)
        sig = `T|${F.x}|${F.y}|${F.w}|${F.h}|${tx}|${ty}|${k}|${b.r}|${opacity}`
      } else if (flying) {
        F = nat
        k = Math.max(b.w / F.w, b.h / F.h)
        tx = b.x + b.w / 2 - (F.x + F.w / 2)
        ty = b.y + b.h / 2 - (F.y + F.h / 2)
        sig = `C|${F.x}|${F.y}|${F.w}|${F.h}|${b.x}|${b.y}|${b.w}|${b.h}|${b.r}|${opacity}`
      } else sig = `${b.x}|${b.y}|${b.w}|${b.h}|${b.r}|${opacity}`
      if (frame.dataset.sig !== sig) {
        // 位置没变就不写样式
        frame.dataset.sig = sig
        const L = F ?? b
        frame.style.left = `${L.x}px`
        frame.style.top = `${L.y}px`
        frame.style.width = `${L.w}px`
        frame.style.height = `${L.h}px`
        frame.style.setProperty('--r', flying ? '0px' : `${F ? b.r / k : b.r}px`) // 连续圆角(index.css 的 sq)
        frame.style.transform = F ? `translate(${tx}px,${ty}px) scale(${k})` : ''
        frame.style.opacity = String(opacity)
        if (flying && F) {
          const ix = Math.max(0, (F.w - b.w / k) / 2)
          const iy = Math.max(0, (F.h - b.h / k) / 2)
          frame.style.clipPath = `inset(${iy}px ${ix}px round ${b.r / k}px)`
        } else if (frame.style.clipPath) frame.style.clipPath = ''
        // 没有圆角时(放大、平时铺在屏幕上)不挂连续圆角的遮罩:遮罩要按框的大小整块画,放大 4、5 倍时框有几千像素宽,
        // 手机 Safari 给遮罩开的图层能有上百 MB,放大时偶发整页崩溃就是它。只有下拉关闭时带圆角才需要
        const masked = !flying && (F ? b.r / k : b.r) >= 0.5
        if (masked) frame.style.removeProperty('-webkit-mask-box-image')
        else frame.style.setProperty('-webkit-mask-box-image', 'none')
        // 放大时 Live 的视频和冻结帧整个摘掉(display: none):视频是单独的合成层,挂在放大了几倍的框里会把整个框也拖成一个巨大的合成层
        if (item.kind === 'live' && i === s.zi && s.z > 1.01) frame.dataset.zoomed = '1'
        else delete frame.dataset.zoomed
      }
    })

    // 背景和按钮:关闭进度越大越淡;按钮比背景淡得快,预览栏最快
    // 放大后:按钮、预览栏、进度条淡出,背景变黑(和单击隐藏一样)。放大状态下单击可以把上下栏(含视频进度条,不含预览栏)再显示出来,
    // 缩放或移动后自动再隐藏;回到原始大小后按单击隐藏的状态正常显示 / 隐藏
    const zp = zPrev.current
    if (s.z <= 1.01 && !s.tx && !s.ty) {
      if (s.zshowTo) {
        s.zshowTo = 0
        s.zshow = 0
      }
    } else if (s.zshowTo && (Math.abs(s.z - zp.z) > 0.002 || Math.abs(s.tx - zp.tx) > 0.5 || Math.abs(s.ty - zp.ty) > 0.5)) zShowRef.current(0)
    zp.z = s.z
    zp.tx = s.tx
    zp.ty = s.ty
    const zoomHide = clamp((s.z - 1) * 6, 0, 1)
    const bgHide = Math.max(s.imm, zoomHide)
    // 放大后上下栏的显示完全由"单击临时显示"决定(不管放大前是显示还是隐藏);缩回原始大小后恢复放大前单击设定的状态
    const barsHide = s.imm * (1 - zoomHide) + (1 - s.zshow) * zoomHide
    const barOp = (1 - clamp(dp * 1.7, 0, 1)) * (1 - barsHide)
    const stripOp = (1 - clamp(dp * 4, 0, 1)) * (1 - bgHide) * (1 - d)
    const ctrlOp = (1 - clamp(dp * 4, 0, 1)) * (1 - barsHide) * (1 - d)
    const topOp = barOp * (1 - d)
    // 背景比照片飞得快:弹簧曲线的尾巴很长,背景跟着走的话最后一截后面的页面一直淡淡地留着,显得拖沓
    const bgDp = ov ? lerp(ov.dp0, ov.dp1, Math.min(1, e / 0.7)) : dp
    if (bgRef.current) bgRef.current.style.opacity = String(1 - bgDp)
    if (blackRef.current) blackRef.current.style.opacity = String(bgHide * (1 - dp))
    // Safari 顶部状态栏、底部地址栏跟着背景一起变黑。单击显示 / 隐藏:第一帧就直接给终点色(Safari 底部按钮要颜色跨过阈值、
    // 再等一小段才换深 / 浅外观,早给它就早开始);手拖的(放大、下拉关闭)背景多黑它们就多黑,中途停住就停在那个灰度。
    // 详情栏升起时下面是浅色的,地址栏按详情栏升起的程度退回页面底色
    const bv = coveredRef.current ? 0 : Math.max(immTo.current, zoomHide) * (1 - dp)
    setBarsTone(bv, bv * (1 - d))
    const fade = (el: HTMLElement | null, op: number) => {
      if (!el) return
      el.style.opacity = String(op)
      // 隐藏后里面所有按钮都点不到(按钮自己带 pointer-events:auto,只设父元素没用),点那个位置等于点照片
      if (op > 0.5) delete el.dataset.off
      else el.dataset.off = '1'
    }
    fade(topRef.current, topOp)
    fade(liveBadgeRef.current, topOp)
    fade(bottomRef.current, barOp)
    fade(stripRef.current, stripOp)
    fade(ctrlRef.current, ctrlOp)

    // 详情栏:从底部升起,贴在照片下面
    const sheet = sheetRef.current
    if (sheet) {
      const h0 = detailBox(W, H).h
      sheet.style.top = `${h0}px`
      sheet.style.transform = `translate3d(0,${(1 - d) * (H - h0)}px,0)`
      sheet.style.visibility = d > 0.001 ? 'visible' : 'hidden'
      sheet.style.opacity = String(1 - clamp(dp * 1.7, 0, 1))
      const fr = facesRef.current
      if (fr) {
        // 不用 transform:里面的头像要量位置弹菜单
        fr.style.top = `${h0 - FACE_ROW_H + (1 - d) * (H - h0)}px`
        fr.style.visibility = sheet.style.visibility
        fr.style.opacity = String(clamp((d - 0.5) * 2, 0, 1) * (1 - clamp(dp * 1.7, 0, 1)))
      }
    }

    // 预览栏:当前张最宽,两侧窄;位置是小数时宽度跟着平滑过渡,当前张始终在屏幕正中
    const strip = stripRef.current
    if (strip) {
      const sp = s.scrub ? s.sp : s.pos
      const els = Array.from(strip.querySelectorAll<HTMLElement>('[data-strip]'))
      if (els.length) {
        const idxs = els.map((el) => Number(el.dataset.strip))
        const widths = idxs.map((i) => STRIP_W + STRIP_EXTRA * clamp(1 - Math.abs(i - sp), 0, 1))
        const lefts: number[] = []
        let x = 0
        widths.forEach((w) => {
          lefts.push(x)
          x += w + 2
        })
        const centerOf = (i: number) => {
          const k = idxs.indexOf(i)
          return k < 0 ? null : lefts[k] + widths[k] / 2
        }
        const a = Math.floor(sp)
        const ca = centerOf(a) ?? centerOf(idxs[0])!
        const cb = centerOf(a + 1) ?? ca
        const c = lerp(ca, cb, sp - a)
        els.forEach((el, k) => {
          el.style.width = `${widths[k]}px`
          el.style.transform = `translate3d(${W / 2 - c + lefts[k]}px,0,0)`
        })
      }
    }
  }, [onNearEnd, onNearStart, listRef])
  // 地图等页盖上来 / 关掉:画面不动时不会每帧重画,马上重算一次颜色
  useEffect(() => {
    coveredRef.current = covered
    paint()
  }, [covered, paint])

  // 列表 / 当前张变了就重画(新挂载的幻灯片、预览栏要立刻摆到位)
  useLayoutEffect(() => {
    paint()
  })

  // ============================== 打开:从格子飞到中间 ==============================
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const s = S.current
    const measure = () => {
      const r = root.getBoundingClientRect()
      s.W = r.width
      s.H = r.height
    }
    measure()
    // 安全区(刘海、底部横条)的像素高度
    const probe = document.createElement('div')
    probe.style.cssText = 'position:absolute;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)'
    root.appendChild(probe)
    const cs = getComputedStyle(probe)
    s.safeT = parseFloat(cs.paddingTop) || 0
    s.safeB = parseFloat(cs.paddingBottom) || 0
    probe.remove()

    const start = listRef.current[idxRef.current]
    if (!start) return
    const rect = fromRect ?? grid.current?.getRect(start.id)
    s.started = false
    s.busy = true
    s.dp = 1
    s.ov = { from: rect ?? natBox(start, s, natural.current), to: null, dp0: 1, dp1: 0, t: 0, fade: false }
    paint()

    // 等当前张的缩略图或预览图(谁先到用谁)解码好再起飞,不会飞出一块空白;最多等 350ms。按下格子时已经开始预加载预览图了
    let cancelled = false
    let stopTween = () => {}
    const go = () => {
      if (cancelled || s.started) return
      s.started = true
      grid.current?.hide(start.id) // 这一刻格子才变成空位,和照片起飞同一帧
      // 从长按预览里打开时,预览(连同暗罩)一直留着等这一刻,才把浮起来的那张藏掉(见 PhotoContextMenu)
      window.dispatchEvent(new Event(VIEWER_START))
      paint()
      stopTween = track(
        runTween(
          OPEN_MS,
          (t) => {
            s.ov!.t = t
            paint()
          },
          () => {
            s.ov = null
            s.dp = 0
            s.busy = false
            paint()
            setReady(true)
            window.dispatchEvent(new Event(VIEWER_OPENED))
          },
        ),
      )
    }
    const imgs = Array.from(stageRef.current?.querySelectorAll<HTMLImageElement>(`[data-slide="${idxRef.current}"] img`) ?? [])
    const timer = window.setTimeout(go, 350)
    if (borrowThumb(stageRef.current?.querySelector<HTMLElement>(`[data-slide="${idxRef.current}"] [data-frame]`), start.thumb, root)) go()
    else if (imgs.length) Promise.any(imgs.map((im) => im.decode())).then(go, go)
    else go()

    const ro = new ResizeObserver(() => {
      measure()
      paint()
    })
    ro.observe(root)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      stopTween()
      ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(
    () => () => {
      stopAll()
      window.clearTimeout(toastTimer.current)
      window.clearTimeout(peekTimer.current)
      immTween.current?.()
      zshowTween.current?.()
      posCancel.current?.()
    },
    [],
  )

  // 当前这张的格子留成空位,并让瀑布流跟着翻页滚到这张的位置——趁查看器还盖着,滚动用户看不到;关闭时就不会突然跳
  useEffect(() => {
    if (!cur || !S.current.started) return
    grid.current?.hide(cur.id)
    // 点开的那张不滚(关闭时也是原来在哪就回哪):缩略图现成时起飞是同步的,这里会在打开的同一刻跑,底下露出一半的格子会让瀑布流跟着往上走
    if (cur.id !== startId) grid.current?.reveal(cur.id)
  }, [cur?.id, grid]) // eslint-disable-line react-hooks/exhaustive-deps
  // 查看器没走关闭动画就没了(All Photos of 某某、Show in All Photos、打开相册……):网格里藏起来的那一格放回来,
  // 不然回到那个网格时这里一直是个黑洞。走了关闭动画的,这时格子已经放回来了,再放一次没影响
  useEffect(() => () => grid.current?.hide(null), [grid])

  // 提前加载前后两张的预览图
  useEffect(() => {
    for (const k of [-2, -1, 1, 2]) {
      const it = list[index + k]
      if (it) new Image().src = it.preview
    }
  }, [index, list])

  // ============================== 动画小工具 ==============================
  /** 翻页:按剩余距离算时长,快速减速到位,不回弹 */
  const tweenPos = (to: number, done?: () => void) => {
    const s = S.current
    posCancel.current?.()
    posRunning.current = true
    const from = s.pos
    const ms = clamp(120 + 200 * Math.abs(to - from), 140, 320)
    // 翻页结算动画单独管理(不进 cancels):按下鼠标 / 手指时普通的 stopAll 不会把它打断在半路,照片不会停在两张之间
    const stop = runTween(
      ms,
      (t) => {
        s.pos = lerp(from, to, easeOutCubic(t))
        paint()
      },
      () => {
        posRunning.current = false
        s.pos = to
        paint()
        done?.()
      },
    )
    posCancel.current = () => {
      stop()
      posRunning.current = false
    }
  }
  const setDetail = (open: boolean) => {
    const s = S.current
    if (open) {
      setDetailOpen(true)
      freezeLive() // 打开详情:Live 停在当前帧
    }
    track(
      runSpring(
        s.d,
        open ? 1 : 0,
        (v) => {
          s.d = clamp(v, 0, 1)
          paint()
        },
        () => {
          s.d = open ? 1 : 0
          paint()
          setDetailOpen(open)
        },
        SNAP,
      ),
    )
  }
  /** 显示 / 隐藏按钮(沉浸模式) */
  const setImm = (to: number) => {
    const s = S.current
    const from = s.imm
    immTween.current?.()
    immTo.current = to
    immTween.current = runTween(
      IMM_MS,
      (t) => {
        s.imm = lerp(from, to, easeOutCubic(t))
        paint()
      },
      () => {
        s.imm = to
        paint()
      },
    )
  }
  /** 放大状态下显示 / 隐藏上下栏 */
  const setZShow = (to: number) => {
    const s = S.current
    const from = s.zshow
    s.zshowTo = to
    zshowTween.current?.()
    zshowTween.current = runTween(
      150,
      (t) => {
        s.zshow = lerp(from, to, easeOutCubic(t))
        paint()
      },
      () => {
        s.zshow = to
        paint()
      },
    )
  }
  useLayoutEffect(() => {
    zShowRef.current = setZShow
  })
  /** 视频真的在往下播(不是刚调用 play、也不是在缓冲)时才算数 */
  /** 这一轮还该不该自动隐藏:开始播放时按钮显示着、用户没在这张上手动切换过、按钮还显示着 */
  const hideWanted = () => autoHideRef.current && !userImmRef.current && S.current.imm < 0.5
  /** 暂时不能隐藏:有东西盖在上面(菜单 / 详情栏 / 弹窗 / 分享)、手指按着、放大着、正在关闭 / 飞行 / 拖预览栏、页面在后台 */
  const hideBlocked = () => {
    const s = S.current
    return overlayRef.current || touching.current > 0 || s.d > 0.001 || s.z > 1.01 || s.dp > 0.001 || s.scrub || s.busy || !!s.ov || document.hidden
  }
  /**
   * 自动隐藏不按墙上时间算,按视频实际播出去的长度算:每次 timeupdate 看 currentTime 往前走了多少,累计满 HIDE_AFTER_S 秒才隐藏。
   * 网不好卡住时 currentTime 不动,自然不算时间(不依赖浏览器有没有发 waiting,iOS 上不一定发)。
   * 从头算(armHide):开始播放、跳转完成、松手、关掉菜单 / 详情栏;被挡住的时候一直清零,挡住的东西没了还要再完整播一轮
   */
  const armHide = () => {
    const v = videoRef.current
    hideAcc.current = { played: 0, last: v ? v.currentTime : -1 }
  }
  useLayoutEffect(() => {
    armHideRef.current = armHide
  })
  const stopHide = () => (hideAcc.current = { played: 0, last: -1 })
  const tickHide = (v: HTMLVideoElement) => {
    const a = hideAcc.current
    const t = v.currentTime
    const step = a.last >= 0 ? t - a.last : 0
    a.last = t
    if (!hideWanted() || v.paused || v.seeking || hideBlocked()) {
      a.played = 0
      return
    }
    if (step > 0 && step < 1) a.played += step // 往回(循环播放)或一下跳很远(拖进度条)不算
    if (a.played < HIDE_AFTER_S) return
    autoHideRef.current = false
    setImm(1)
  }
  const toggleImmersive = () => {
    userImmRef.current = true // 用户自己显示 / 隐藏过:这张之后不再自动隐藏
    stopHide()
    setImm(S.current.imm > 0.5 ? 0 : 1)
  }
  const onVideoState = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = videoRef.current
    if (!v || e.currentTarget !== v) return
    setVideoUi({ id: cur?.id ?? null, playing: !v.paused && !v.ended, muted: v.muted, progress: v.duration ? v.currentTime / v.duration : 0 })
    if (e.type === 'timeupdate') return tickHide(v)
    if (e.type === 'seeked') return armHide() // 跳转后从头算
    const playing = !v.paused && !v.ended
    if (playing && !playingRef.current) {
      playingRef.current = true
      autoHideRef.current = S.current.imm < 0.5 && !userImmRef.current
      armHide()
    } else if (!playing && playingRef.current) {
      playingRef.current = false
      autoHideRef.current = false
      stopHide() // 暂停 / 播完:按钮保持现状(隐藏着就继续隐藏)
    }
  }
  const seek = (clientX: number) => {
    const el = videoRef.current
    const track = trackRef.current
    if (!el || !track || !el.duration) return
    const box = track.getBoundingClientRect()
    el.currentTime = clamp((clientX - box.left) / box.width, 0, 1) * el.duration
  }

  // Live 图:peek = 点进去后自动播放封面之前的一小段(LIVE_PEEK_MS),停在封面上再淡回预览图;hold = 长按从头播,播完停在最后一帧,松手回到预览图
  const setLive = (m: LiveMode) => {
    window.clearTimeout(peekTimer.current)
    liveModeRef.current = m
    liveUpRef.current = m !== 'off'
    setLiveModeState(m)
    setLiveShown(false)
    const v = liveRef.current
    if (!v) return
    unfreeze(v)
    if (m === 'off') v.pause()
    else {
      v.muted = m === 'peek' // 自动预览静音;长按播放有声音
      const go = () => {
        if (liveModeRef.current !== m || liveRef.current !== v) return
        // 自动播放播的是封面之前的一小段,正好停在封面那一刻再淡回封面,不会像从第 0 帧开始那样跳一下;长按照旧从头播
        const it = listRef.current[idxRef.current]
        const { start, end } = m === 'peek' && it ? peekRange(it, v) : { start: 0, end: 0 }
        peekEnd.current = end
        const play = () => {
          if (liveModeRef.current !== m || liveRef.current !== v) return
          v.play().catch(() => {
            if (!v.muted) {
              v.muted = true // 浏览器不让带声音自动播放:退回静音
              v.play().catch(() => {})
            }
          })
        }
        // 先跳到起点、跳好了再播:Safari 里跳转还没完成就 play,会先从旧位置播几帧再跳过去,看起来就是少帧 / 卡一下
        if (Math.abs(v.currentTime - start) > 0.04) {
          v.addEventListener('seeked', play, { once: true })
          v.currentTime = start
        } else play()
      }
      if (m === 'peek' && v.readyState < 1) v.addEventListener('loadedmetadata', go, { once: true }) // 还不知道时长:等知道了再定从哪开始
      else go()
    }
  }
  useLayoutEffect(() => {
    zoomStopLiveRef.current = () => setLive('off')
  })
  /** 开始拖动(翻页、拉详情)、捏合、打开详情时停掉正在播的 Live:就停在当前这一帧,不切回封面(切回去很突兀);
   *  只改 ref、不改 state,不让整个查看器在手势开始那一刻重新渲染(iOS 上翻页会卡一下)。之后翻走了,这张的视频自然就隐藏了 */
  const freezeLive = () => {
    window.clearTimeout(peekTimer.current)
    if (liveModeRef.current === 'off') return
    liveModeRef.current = 'off'
    const v = liveRef.current
    if (!v) return
    v.pause()
    // Safari 的视频是单独一层,跟着照片滑的时候会慢一拍,翻过一半时它再淡出就叠出残影:
    // 把当前帧画到同一格里的画布上,视频立刻藏掉(画面不变,还是停在这一帧)
    const c = v.parentElement?.querySelector<HTMLCanvasElement>('canvas[data-freeze]')
    if (!c || v.readyState < 2 || !v.videoWidth || Number(getComputedStyle(v).opacity) < 0.05) return
    try {
      // 按屏幕上显示的大小画就够了(原尺寸一张要十几 MB 显存)
      const k = Math.min(1, (Math.max(v.clientWidth, v.clientHeight) * (window.devicePixelRatio || 1)) / Math.max(v.videoWidth, v.videoHeight))
      c.width = Math.round(v.videoWidth * k)
      c.height = Math.round(v.videoHeight * k)
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height)
      c.style.opacity = getComputedStyle(v).opacity // 正在淡入 / 淡出的中途也一样
      c.style.visibility = 'visible'
      v.dataset.frozen = '1'
    } catch {
      /* 画不了就照旧 */
    }
  }
  /** 把画布藏回去、视频恢复(重新播放、或者整张换掉时) */
  const unfreeze = (v: HTMLVideoElement | null) => {
    if (!v) return
    delete v.dataset.frozen
    const c = v.parentElement?.querySelector<HTMLCanvasElement>('canvas[data-freeze]')
    if (c) c.style.visibility = 'hidden'
  }
  // 每次翻到 / 打开一张 Live 图都会自动播一小段(静音)。
  // 翻页时拖过一半当前张就换了,这时照片还在滑;等手松开、翻页动画走完、停稳一会儿再播(连续翻的时候不会每张都闪一下)
  useEffect(() => {
    if (!ready || !cur) return // 飞完再播(飞的时候开始解码视频会抢帧)
    const opening = !peekedOnce.current
    peekedOnce.current = true
    if (cur.kind !== 'live') return
    let t = 0
    let calm = 0
    const check = () => {
      const s = S.current
      if (liveModeRef.current === 'hold') return
      // 看位置不看动画有没有走完:翻页动画最后那一截(先快后慢的尾巴)照片其实已经不动了,不用等它
      const settled = touching.current === 0 && Math.abs(s.pos - idxRef.current) < 0.01 && s.d <= 0.01 && s.z <= 1.01 && performance.now() - lastWheel.current > 250
      calm = settled ? calm + 1 : 0
      if (calm < (opening ? 1 : 3)) {
        t = window.setTimeout(check, 40) // 打开查看器时马上播;翻页后照片落定(离终点不到 1% 屏宽)再等约 0.1 秒就播,滑动过程中不播
        return
      }
      setLive('peek')
      peekTimer.current = window.setTimeout(() => setLive('off'), LIVE_PEEK_MS) // 视频一段动画的时间内还没开始播(没加载好)就不播了;开始播放后改成从那一刻起播满 LIVE_PEEK_MS
    }
    t = window.setTimeout(check, 0)
    return () => {
      window.clearTimeout(t)
      window.clearTimeout(peekTimer.current)
      liveModeRef.current = 'off'
      liveUpRef.current = false
      setLiveModeState('off')
      setLiveShown(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur?.id, ready])

  // 换了一张:视频的播放状态重置
  useEffect(() => {
    playingRef.current = false
    autoHideRef.current = false
    userImmRef.current = false
    hideAcc.current = { played: 0, last: -1 }
  }, [cur?.id])

  /** 点预览栏:直接切过去(不滑动),预览栏自己滚过去;和拖动预览栏一样有触觉 */
  const jumpTo = (i: number) => {
    const s = S.current
    const target = clamp(i, 0, listRef.current.length - 1)
    if (s.busy || s.d > 0.01 || target === Math.round(s.pos)) return
    stopAll()
    s.sp = s.pos
    s.scrub = true
    s.pos = target
    tick()
    const from = s.sp
    track(
      runTween(
        180,
        (t) => {
          s.sp = lerp(from, target, easeOutCubic(t))
          paint()
        },
        () => {
          s.scrub = false
          paint()
        },
      ),
    )
  }
  const stepTo = (i: number) => {
    const s = S.current
    const target = clamp(i, 0, listRef.current.length - 1)
    if (s.busy || s.d > 0.01) return
    stopAll()
    tweenPos(target)
  }

  /** 关闭:照片边变小边飞回格子里;格子在列表里已经不存在就缩小淡出 */
  const closeViewer = () => {
    const s = S.current
    if (s.ov || !cur) return // 正在飞(打开或关闭中)就不重复触发
    stopAll()
    setMenuOpen(false)
    setDialog(null)
    setLive('off')
    videoRef.current?.pause()
    s.busy = true
    // 没翻到别的照片:瀑布流不动,原来在哪就飞回哪(不挪到中间);翻过页才保证这张在可视区里(翻页时已经滚过了,这里只是保险)
    if (cur.id !== startId) grid.current?.reveal(cur.id)
    const rect = grid.current?.getRect(cur.id) ?? null
    // 照片一直在上面飞回去,标题栏 / 标签栏在它下面显出来;只有压着目标格子的那几个趁看不见时提到上面,照片落地时正好在它们下面
    lift.current?.close(rect ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h } : null)
    const from = s.shown ?? natBox(cur, s, natural.current)
    const d0 = s.d
    s.ov = { from, to: rect, dp0: s.dp, dp1: 1, t: 0, fade: !rect }
    track(
      runTween(
        CLOSE_MS,
        (t) => {
          s.ov!.t = t
          s.d = d0 * (1 - clamp(springCurve(t) * 1.4, 0, 1)) // 详情栏跟着收回去
          paint()
        },
        () => {
          grid.current?.hide(null)
          if (performance.now() - lastWheelT < 200) swallowWheelMomentum()
          onClose(removedRef.current)
        },
      ),
    )
  }
  /** 开始下拉 / 捏合关闭的那一刻(背景还没变淡),先把瀑布流滚到这张照片的位置,松手后照片就直接飞到最终的格子,不会从下面跳到中间 */
  const prereveal = () => {
    const c = listRef.current[idxRef.current]
    if (c && c.id !== startId) grid.current?.reveal(c.id) // 没翻页:原来在哪就回哪
  }
  const closeRef = useLatest(closeViewer)

  // ============================== 手势 ==============================
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const s = S.current
    const pts = new Map<number, { x: number; y: number }>()
    type G = { mode: 'none' | 'page' | 'dismiss' | 'detail-up' | 'detail-drag' | 'pan' | 'pinch' | 'ignore'; sx: number; sy: number; lx: number; ly: number; t0: number; lt: number; vx: number; vy: number; startPos: number; startIdx: number; edge: number; second: boolean }
    let g: G = { mode: 'ignore', sx: 0, sy: 0, lx: 0, ly: 0, t0: 0, lt: 0, vx: 0, vy: 0, startPos: 0, startIdx: 0, edge: 0, second: false }
    let lastMid = { x: 0, y: 0 }
    let pinch = { dist0: 1, mx0: 0, my0: 0, z0: 1, tx0: 0, ty0: 0, dismiss: false }
    let liveTimer = 0
    let tapTimer = 0
    let lastTap = { x: 0, y: 0 }
    let tapPending = false // 上一次单击还在等:这段时间内再按下就是双击的第二下
    const stride = () => s.W + GAP
    const curItem = () => listRef.current[idxRef.current]
    const nat = () => {
      const it = curItem()
      return it ? natBox(it, s, natural.current) : { x: 0, y: 0, w: s.W, h: s.H, r: 0 }
    }
    const panLimit = (z: number) => {
      const b = nat()
      return { x: Math.max(0, (b.w * z - s.W) / 2), y: Math.max(0, (b.h * z - s.H) / 2) }
    }
    const stopLive = () => {
      window.clearTimeout(liveTimer)
      if (liveModeRef.current === 'hold') setLive('off')
    }
    /** 把几个量一起从当前值弹到目标值 */
    const settle = (to: Partial<Pick<Motion, 'dx' | 'dy' | 'sc' | 'dp' | 'z' | 'tx' | 'ty'>>, opts: { stiffness?: number; damping?: number } = {}) => {
      const from = { dx: s.dx, dy: s.dy, sc: s.sc, dp: s.dp, z: s.z, tx: s.tx, ty: s.ty }
      const keys = Object.keys(to) as (keyof typeof from)[]
      track(
        runSpring(
          0,
          1,
          (u) => {
            for (const k of keys) s[k] = lerp(from[k], to[k]!, u)
            paint()
          },
          () => {
            for (const k of keys) s[k] = to[k]!
            paint()
          },
          { stiffness: opts.stiffness ?? SNAP.stiffness, damping: opts.damping ?? SNAP.damping },
        ),
      )
    }

    // ---- 捏合(触摸屏两指、Mac 触控板、Safari 的 gesture 事件共用)----
    const startPinch = (mx: number, my: number, dist0 = 1) => {
      pinch = { dist0, mx0: mx, my0: my, z0: s.z, tx0: s.tx, ty0: s.ty, dismiss: s.z <= 1.01 }
      s.dx = s.dy = 0
      s.sc = 1
      s.dp = 0
      s.rnd = 0 // 捏合关闭没有圆角
    }
    const applyPinch = (zRaw: number, mx: number, my: number) => {
      lastMid = { x: mx, y: my }
      if (zRaw < 1 && pinch.dismiss) {
        // 收缩:照片缩小并跟着两指中点走 -> 关闭
        s.z = 1
        s.tx = s.ty = 0
        s.sc = clamp(zRaw, 0.4, 1)
        s.dx = mx - pinch.mx0
        s.dy = my - pinch.my0
        s.dp = clamp((1 - zRaw) / 0.5, 0, 1)
      } else {
        // 放大:两指(光标)下面的那一点始终留在原处
        const z = zRaw > 5 ? 5 + rubberBand(zRaw - 5, 1) : Math.max(1, zRaw)
        const ox = (pinch.mx0 - (s.W / 2 + pinch.tx0)) / pinch.z0
        const oy = (pinch.my0 - (s.H / 2 + pinch.ty0)) / pinch.z0
        s.z = z
        s.tx = mx - ox * z - s.W / 2
        s.ty = my - oy * z - s.H / 2
        s.sc = 1
        s.dx = s.dy = 0
        s.dp = 0
      }
      paint()
    }
    const endPinch = () => {
      if (s.sc < 0.82 || s.dp > 0.4) return closeRef.current()
      if (s.sc < 1) settle({ dx: 0, dy: 0, sc: 1, dp: 0 })
      else if (s.z < 1.2) settle({ z: 1, tx: 0, ty: 0 }) // 只放大了一点点:弹回正常位置(否则按钮只淡出一半、背景是灰的)
      else {
        // 超过最大倍数松手:缩回 4 倍,并且以两指中点为不动点缩,画面不会被扯到一边
        const z = Math.min(s.z, 4)
        const k = z / s.z
        const px = lastMid.x - s.W / 2
        const py = lastMid.y - s.H / 2
        const lim = panLimit(z)
        settle({ z, tx: clamp(px - (px - s.tx) * k, -lim.x, lim.x), ty: clamp(py - (py - s.ty) * k, -lim.y, lim.y) })
      }
    }

    const down = (e: PointerEvent) => {
      if (s.busy) return
      if (!pts.size && fromHomeBar(e)) return // 从 Home 指示条上滑:让系统退出,查看器不跟着动
      if (e.pointerType === 'mouse' && e.button !== 0) return
      if (e.pointerType === 'mouse') pts.clear() // 鼠标只有一个指针:清掉没收到抬起事件而残留的旧记录
      stage.setPointerCapture(e.pointerId)
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pts.size === 1) {
        stopAll(true) // 动画进行中被按住:其他动画停住,从当前位置接着走;翻页结算动画继续走完,只有真的开始拖动翻页时才接管
        // 双击的判定看"第二下是不是在单击的等待时间内按下的",不看两次抬手的间隔(那个会把按住的时间也算进去,正常速度的双击经常超时)
        const second = tapPending && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 60
        tapPending = false
        window.clearTimeout(tapTimer)
        g = { mode: 'none', sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, t0: e.timeStamp, lt: e.timeStamp, vx: 0, vy: 0, startPos: s.pos, startIdx: idxRef.current, edge: 0, second }
        const it = curItem()
        if (it?.kind === 'live' && s.z <= 1.01 && s.d < 0.01) {
          // 按下时不停 Live(轻点不该打断它);真的开始拖动 / 捏合时才停(见下面的 freezeLive),长按会从头播
          liveTimer = window.setTimeout(() => {
            setLive('hold') // 长按:从头播放(有声音)
            haptic()
          }, 380)
        }
      } else if (pts.size === 2) {
        window.clearTimeout(liveTimer)
        freezeLive()
        if (s.d > 0.5) {
          g.mode = 'ignore'
          return
        }
        const [a, b] = [...pts.values()]
        if (g.mode === 'page') s.pos = g.startIdx
        prereveal()
        startPinch((a.x + b.x) / 2, (a.y + b.y) / 2, Math.hypot(a.x - b.x, a.y - b.y) || 1)
        g.mode = 'pinch'
        paint()
      }
    }

    const move = (e: PointerEvent) => {
      const p = pts.get(e.pointerId)
      if (!p) return
      // 鼠标左键其实已经松开了(快速拖动时抬起事件可能丢失,或在窗口外松开),就按抬起处理,不再跟着鼠标走
      if (e.pointerType === 'mouse' && e.buttons === 0) return up(e)
      p.x = e.clientX
      p.y = e.clientY
      if (g.mode === 'ignore') return

      if (g.mode === 'pinch' && pts.size >= 2) {
        const [a, b] = [...pts.values()]
        applyPinch((pinch.z0 * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.dist0, (a.x + b.x) / 2, (a.y + b.y) / 2)
        return
      }
      if (pts.size > 1) return

      const dx = e.clientX - g.sx
      const dy = e.clientY - g.sy
      const dt = Math.max(1, e.timeStamp - g.lt)
      g.vx = 0.6 * ((e.clientX - g.lx) / dt) + 0.4 * g.vx
      g.vy = 0.6 * ((e.clientY - g.ly) / dt) + 0.4 * g.vy
      const ddx = e.clientX - g.lx
      const ddy = e.clientY - g.ly
      g.lx = e.clientX
      g.ly = e.clientY
      g.lt = e.timeStamp

      if (g.mode === 'none') {
        if (Math.hypot(dx, dy) < TAP_SLOP) return
        window.clearTimeout(liveTimer)
        if (s.z > 1.01) g.mode = 'pan'
        else if (s.d > 0.5) g.mode = dy > 0 && Math.abs(dy) > Math.abs(dx) ? 'detail-drag' : 'ignore'
        else if (Math.abs(dx) > Math.abs(dy) * 0.7) {
          // 偏横一点就算翻页(手指斜着划很常见),免得被当成下拉关闭、弹回来
          g.mode = 'page'
          posCancel.current?.() // 手指 / 鼠标接管翻页:从当前位置继续拖
          g.startPos = s.pos
          g.startIdx = Math.round(s.pos)
        }
        else if (dy > 0) {
          g.mode = 'dismiss'
          s.rnd = 1
          prereveal()
        } else {
          g.mode = 'detail-up'
          setDetailOpen(true)
        }
      }

      // 真的拖开一段了才停 Live:手指点按时总会晃几个像素,不该把正在播的打断
      if (liveModeRef.current !== 'off' && Math.hypot(dx, dy) > LIVE_FREEZE_PX) freezeLive()
      const n = listRef.current.length
      if (g.mode === 'page' && s.z > 1.01 && g.edge && (e.clientX - g.sx) * g.edge <= 0) {
        g.mode = 'pan' // 放大后翻页:往回拖到边上就回到平移
        g.edge = 0
        s.pos = g.startIdx
      } else if (g.mode === 'page') {
        const raw = clamp(g.startPos - dx / stride(), g.startIdx - 1, g.startIdx + 1)
        s.pos = raw < 0 ? -rubberBand(-raw, 0.35) : raw > n - 1 ? n - 1 + rubberBand(raw - (n - 1), 0.35) : raw
      } else if (g.mode === 'dismiss') {
        s.dx = dx
        s.dy = dy
        s.sc = clamp(1 - Math.max(dy, 0) / (s.H * 1.1), 0.45, 1)
        s.dp = clamp(dy / (s.H * 0.45), 0, 1)
      } else if (g.mode === 'detail-up') {
        s.d = clamp(-dy / (s.H * 0.4), 0, 1)
      } else if (g.mode === 'detail-drag') {
        s.d = clamp(1 - dy / (s.H * 0.4), 0, 1)
      } else if (g.mode === 'pan') {
        const lim = panLimit(s.z)
        const want = s.tx + ddx
        const tx = clamp(want, -lim.x, lim.x)
        const over = want - tx
        s.tx = tx
        if (over !== 0 && Math.abs(dx) > Math.abs(dy)) {
          // 放大后平移到边上还继续往外拖:翻页
          g.mode = 'page'
          g.startPos = s.pos
          g.startIdx = idxRef.current
          g.sx = e.clientX - over
          g.edge = Math.sign(over)
        } else s.ty = clamp(s.ty + ddy, -lim.y, lim.y)
      }
      paint()
    }

    const up = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return
      pts.delete(e.pointerId)
      if (g.mode === 'pinch') {
        if (pts.size > 0) return // 还有一根手指没抬:等它抬起
        g.mode = 'ignore'
        endPinch()
        return
      }
      if (pts.size > 0) return
      stopLive()
      const mode = g.mode
      g.mode = 'ignore'
      const n = listRef.current.length

      if (mode === 'none') {
        // 点按:单击 = 显示 / 隐藏按钮(等 280ms 确认没有第二下);双击 = 照片放大 / 还原,视频播放 / 暂停
        if (s.d > 0.5 || e.timeStamp - g.t0 > 350 || performance.now() < blockTapUntil.current) return
        const x = e.clientX
        const y = e.clientY
        if (g.second) {
          if (curItem()?.kind === 'video') {
            const v = videoRef.current
            if (v) void (v.paused ? v.play() : v.pause())
          } else if (s.z > 1.05) settle({ z: 1, tx: 0, ty: 0 })
          else {
            const z = 2.6
            const lim = panLimit(z)
            settle({ z, tx: clamp(-(x - s.W / 2) * (z - 1), -lim.x, lim.x), ty: clamp(-(y - s.H / 2) * (z - 1), -lim.y, lim.y) }, { stiffness: 500, damping: 46 })
          }
        } else {
          lastTap = { x, y }
          tapPending = true
          tapTimer = window.setTimeout(() => {
            tapPending = false
            if (s.z <= 1.05) toggleImmersive()
            else zShowRef.current(s.zshowTo ? 0 : 1) // 放大状态:单击临时显示 / 隐藏上下栏
          }, 280)
        }
      } else if (mode === 'page') {
        // 一次到位:按位置和速度决定去哪张,然后快速减速停住,不回弹
        // 手指停住一会儿才松开:之前的速度不算
        const vx = e.timeStamp - g.lt > 90 ? 0 : g.vx
        const off = s.pos - g.startIdx // 已经拖出去多少张
        // 轻轻一甩(速度够、方向和拖的方向一致)就翻过去;慢慢拖的话过 35% 就翻
        let dir = 0
        if (Math.abs(vx) > 0.18 && Math.sign(-vx) === Math.sign(off || -vx)) dir = Math.sign(-vx)
        else if (Math.abs(off) > 0.35) dir = Math.sign(off)
        const target = clamp(g.startIdx + dir, 0, n - 1)
        tweenPos(target)
      } else if (mode === 'dismiss') {
        if ((s.dy > s.H * 0.14 && g.vy > -0.1) || (g.vy > 0.55 && s.dy > 20)) closeRef.current()
        else settle({ dx: 0, dy: 0, sc: 1, dp: 0 })
      } else if (mode === 'detail-up') {
        setDetail((s.d > 0.35 && g.vy > -0.1) || g.vy < -0.45)
      } else if (mode === 'detail-drag') {
        setDetail(!(s.d < 0.65 || g.vy > 0.45))
      }
    }

    // ---- Mac 触控板 / 滚轮:双指横滑翻页、竖滑开 / 关详情、捏合缩放 / 关闭 ----
    // 触控板松手后系统还会继续发"惯性"事件,所以不能用"一段时间没事件"来判断下一次手势开始。
    // 办法:每个事件的力度(|delta|)在惯性阶段是递减的,一旦又变大,就是新的一次手势。
    const wheel = { mode: 'none' as 'none' | 'page' | 'vert' | 'pinch', accX: 0, accY: 0, startPos: 0, startIdx: 0, lock: false, zcum: 0, timer: 0, prevMag: 0, lastT: 0, lockT: 0, rise: 0, dir: 0 }
    const wheelReset = () => {
      wheel.mode = 'none'
      wheel.lock = false
      wheel.rise = wheel.dir = 0
      wheel.accX = wheel.accY = 0
    }
    const settlePos = () => {
      // 保证翻页位置最后一定落在整数上(竖滑 / 被打断时不会停在半截)
      const r = clamp(Math.round(s.pos), 0, listRef.current.length - 1)
      if (!posRunning.current && Math.abs(s.pos - r) > 0.002) tweenPos(r)
    }
    const wheelIdle = () => {
      if (wheel.mode === 'page' && !wheel.lock) {
        const dir = Math.sign(wheel.accX)
        tweenPos(Math.abs(wheel.accX) > 30 ? clamp(wheel.startIdx + dir, 0, listRef.current.length - 1) : wheel.startIdx)
      } else if (wheel.mode === 'pinch') endPinch()
      wheelReset()
      settlePos()
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      lastWheelT = e.timeStamp
      lastWheelDY = e.deltaY
      if (s.busy) return
      const mag = Math.max(Math.abs(e.deltaX), Math.abs(e.deltaY))
      // 已经翻过一页(lock)之后,后面是松手后的惯性事件(力度一路递减、方向不变),全部忽略,否则一次滑动会翻好几页。
      // 新的一次滑动的特征:中间停顿超过 90ms / 往反方向划 / 力度连续 3 次增大(惯性只会减小)
      wheel.rise = mag > wheel.prevMag ? wheel.rise + 1 : 0
      const reversed = wheel.dir !== 0 && Math.sign(e.deltaX) === -wheel.dir && Math.abs(e.deltaX) > 4
      if (wheel.lock && (e.timeStamp - wheel.lastT > 90 || reversed || (wheel.rise >= 3 && mag > 10 && e.timeStamp - wheel.lockT > 200))) wheelReset()
      wheel.lastT = e.timeStamp
      wheel.prevMag = mag
      window.clearTimeout(wheel.timer)
      wheel.timer = window.setTimeout(wheelIdle, 100)
      if (e.ctrlKey) {
        // 触控板捏合(Chrome / Firefox 以 ctrl+滚轮的形式发来)
        if (wheel.mode !== 'pinch') {
          if (s.d > 0.5) return
          stopAll()
          wheel.mode = 'pinch'
          wheel.zcum = 0
          prereveal()
          startPinch(e.clientX, e.clientY)
        }
        wheel.zcum += -e.deltaY
        applyPinch(pinch.z0 * Math.exp(wheel.zcum * 0.012), e.clientX, e.clientY)
        return
      }
      if (wheel.mode === 'pinch') return
      if (s.d > 0.5) {
        // 详情栏打开:在照片区域往下划 = 收起
        wheel.accY += e.deltaY
        if (!wheel.lock && wheel.accY < -60) {
          wheel.lock = true
          wheel.lockT = e.timeStamp
          setDetail(false)
        }
        return
      }
      if (s.z > 1.01) {
        const lim = panLimit(s.z)
        s.tx = clamp(s.tx - e.deltaX, -lim.x, lim.x)
        s.ty = clamp(s.ty - e.deltaY, -lim.y, lim.y)
        paint()
        return
      }
      if (wheel.lock) return
      // 先累计一小段再判断是横滑还是竖滑(第一个事件的方向常常不准)
      wheel.accX += e.deltaX
      wheel.accY += e.deltaY
      if (wheel.mode === 'none') {
        if (Math.max(Math.abs(wheel.accX), Math.abs(wheel.accY)) < 6) return
        wheel.mode = Math.abs(wheel.accX) >= Math.abs(wheel.accY) ? 'page' : 'vert'
        if (wheel.mode === 'page') {
          posCancel.current?.() // 只打断翻页动画,接着当前位置继续
          posRunning.current = false
          wheel.accX = e.deltaX
          wheel.startPos = s.pos
          wheel.startIdx = Math.round(s.pos)
        }
      }
      const n = listRef.current.length
      if (wheel.mode === 'page') {
        const raw = clamp(wheel.startPos + wheel.accX / stride(), wheel.startIdx - 1, wheel.startIdx + 1)
        s.pos = raw < 0 ? -rubberBand(-raw, 0.35) : raw > n - 1 ? n - 1 + rubberBand(raw - (n - 1), 0.35) : raw
        paint()
        if (Math.abs(wheel.accX) > stride() * 0.2) {
          wheel.lock = true // 已经决定翻页:后面惯性事件都忽略,直到新的手势
          wheel.dir = Math.sign(wheel.accX)
          wheel.lockT = e.timeStamp
          tweenPos(clamp(wheel.startIdx + Math.sign(wheel.accX), 0, n - 1))
        }
      } else if (wheel.mode === 'vert' && wheel.accY > 60) {
        wheel.lock = true
        wheel.lockT = e.timeStamp
        setDetail(true) // 双指上划:打开详情
      } else if (wheel.mode === 'vert' && wheel.accY < -80) {
        wheel.lock = true
        wheel.lockT = e.timeStamp
        closeRef.current() // 双指下划:关闭查看器
      }
    }
    // Safari 桌面版的触控板捏合(手机上的触摸捏合由 pointer 事件处理,这里必须忽略 gesture 事件,否则两套逻辑互相打架)
    const gStart = (e: Event) => {
      e.preventDefault()
      if (pts.size > 0 || s.busy || s.d > 0.5) return
      stopAll()
      const ev = e as unknown as { clientX?: number; clientY?: number }
      startPinch(ev.clientX ?? s.W / 2, ev.clientY ?? s.H / 2)
      wheel.mode = 'none'
    }
    const gChange = (e: Event) => {
      e.preventDefault()
      if (pts.size > 0 || s.busy || s.d > 0.5) return
      const ev = e as unknown as { clientX?: number; clientY?: number; scale: number }
      applyPinch(pinch.z0 * ev.scale, ev.clientX ?? s.W / 2, ev.clientY ?? s.H / 2)
    }
    const gEnd = (e: Event) => {
      e.preventDefault()
      if (pts.size === 0 && !s.busy && s.d <= 0.5) endPinch()
    }

    // 窗口失去焦点(切走、鼠标在窗口外松开)时,把还没结束的拖动结束掉
    const cancelAll = () => {
      for (const id of [...pts.keys()]) up({ pointerId: id, pointerType: 'mouse', clientX: g.lx, clientY: g.ly, timeStamp: performance.now() } as PointerEvent)
    }

    const key = (e: KeyboardEvent) => {
      if (askingRef.current) return
      if (e.key === 'Escape') return closeRef.current()
      if (e.key === 'ArrowLeft') stepTo(idxRef.current - 1)
      if (e.key === 'ArrowRight') stepTo(idxRef.current + 1)
    }

    stage.addEventListener('pointerdown', down)
    stage.addEventListener('pointermove', move)
    stage.addEventListener('pointerup', up)
    stage.addEventListener('pointercancel', up)
    stage.addEventListener('lostpointercapture', up)
    window.addEventListener('blur', cancelAll)
    stage.addEventListener('wheel', onWheel, { passive: false })
    stage.addEventListener('gesturestart', gStart)
    stage.addEventListener('gesturechange', gChange)
    stage.addEventListener('gestureend', gEnd)
    window.addEventListener('keydown', key)
    return () => {
      stage.removeEventListener('pointerdown', down)
      stage.removeEventListener('pointermove', move)
      stage.removeEventListener('pointerup', up)
      stage.removeEventListener('pointercancel', up)
      stage.removeEventListener('lostpointercapture', up)
      window.removeEventListener('blur', cancelAll)
      stage.removeEventListener('wheel', onWheel)
      stage.removeEventListener('gesturestart', gStart)
      stage.removeEventListener('gesturechange', gChange)
      stage.removeEventListener('gestureend', gEnd)
      window.removeEventListener('keydown', key)
      window.clearTimeout(liveTimer)
      window.clearTimeout(tapTimer)
      window.clearTimeout(wheel.timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 详情栏里:滚动到顶后继续往下拉 = 收起详情(原生滚动容器拦不住,所以用 touch 事件接管)
  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return
    const s = S.current
    let sy = 0
    let pulling = false
    let lastY = 0
    let lastT = 0
    let vy = 0
    const start = (e: TouchEvent) => {
      sy = lastY = e.touches[0].clientY
      lastT = e.timeStamp
      pulling = false
      vy = 0
    }
    const move = (e: TouchEvent) => {
      const y = e.touches[0].clientY
      if (sheet.scrollTop > 0 && !pulling) {
        sy = y // 还没滚到顶:以滚到顶的那一刻为起点
        return
      }
      const dy = y - sy
      if (!pulling && dy > 8) pulling = true
      if (!pulling) return
      if (e.cancelable) e.preventDefault()
      vy = 0.6 * ((y - lastY) / Math.max(1, e.timeStamp - lastT)) + 0.4 * vy
      lastY = y
      lastT = e.timeStamp
      s.d = clamp(1 - (y - sy) / (s.H * 0.4), 0, 1)
      paint()
    }
    const end = () => {
      if (!pulling) return
      pulling = false
      setDetail(!(s.d < 0.65 || vy > 0.45))
    }
    let wAcc = 0
    let wLock = false
    let wTimer = 0
    const wheel = (e: WheelEvent) => {
      window.clearTimeout(wTimer)
      wTimer = window.setTimeout(() => {
        wAcc = 0
        wLock = false
      }, 120)
      if (sheet.scrollTop > 0 || e.deltaY >= 0) {
        wAcc = 0
        return
      }
      wAcc += e.deltaY
      if (!wLock && wAcc < -70) {
        wLock = true
        setDetail(false)
      }
    }
    sheet.addEventListener('wheel', wheel, { passive: true })
    sheet.addEventListener('touchstart', start, { passive: true })
    sheet.addEventListener('touchmove', move, { passive: false })
    sheet.addEventListener('touchend', end)
    sheet.addEventListener('touchcancel', end)
    return () => {
      sheet.removeEventListener('wheel', wheel)
      sheet.removeEventListener('touchstart', start)
      sheet.removeEventListener('touchmove', move)
      sheet.removeEventListener('touchend', end)
      sheet.removeEventListener('touchcancel', end)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 预览栏:点一下直接切过去;按住左右拖 = 照片随手指经过的缩略图直接切换(不滑动),每切一张有一下触觉
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const s = S.current
    let down: { x: number; sp: number; moved: boolean; target: number | null } | null = null
    const onDown = (e: PointerEvent) => {
      if (s.busy || s.d > 0.01) return
      strip.setPointerCapture(e.pointerId)
      primeTick() // 在按下的手势里唤醒音频,之后拖动时才能出声
      stopAll()
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-strip]')
      down = { x: e.clientX, sp: s.scrub ? s.sp : s.pos, moved: false, target: el ? Number(el.dataset.strip) : null }
    }
    const onMove = (e: PointerEvent) => {
      if (!down) return
      const dx = e.clientX - down.x
      if (!down.moved && Math.abs(dx) < 6) return
      if (!down.moved) {
        down.moved = true
        s.scrub = true
      }
      s.sp = clamp(down.sp - dx / (STRIP_W + 2), 0, listRef.current.length - 1)
      const r = Math.round(s.sp)
      if (r !== s.pos) {
        s.pos = r // 照片直接跳到这张
        tick() // 像 iOS 调时间那样:一下触觉 + 轻轻的"嗒"一声
      }
      paint()
    }
    const onUp = () => {
      if (!down) return
      const d = down
      down = null
      if (!d.moved) return jumpTo(d.target ?? Math.round(s.pos))
      // 松手:预览栏滚到最近的一张,照片不动
      const from = s.sp
      const to = Math.round(s.sp)
      track(
        runTween(
          140,
          (t) => {
            s.sp = lerp(from, to, easeOutCubic(t))
            paint()
          },
          () => {
            s.scrub = false
            paint()
          },
        ),
      )
    }
    strip.addEventListener('pointerdown', onDown)
    strip.addEventListener('pointermove', onMove)
    strip.addEventListener('pointerup', onUp)
    strip.addEventListener('pointercancel', onUp)
    return () => {
      strip.removeEventListener('pointerdown', onDown)
      strip.removeEventListener('pointermove', onMove)
      strip.removeEventListener('pointerup', onUp)
      strip.removeEventListener('pointercancel', onUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ============================== 详情数据 ==============================
  // 提前取详情:打开动画结束后取当前张和左右相邻张的,翻到哪张详情都已经在手里,打开详情栏时表格不会再变化
  useEffect(() => {
    const ids = ready ? [cur?.id, list[index + 1]?.id, list[index - 1]?.id, list[index + 2]?.id, list[index - 2]?.id] : [cur?.id]
    for (const id of ids) {
      if (!id || details[id] || inflight.current.has(id)) continue
      inflight.current.add(id)
      api
        .detail(id)
        .then((r) => setDetails((m) => ({ ...m, [id]: r })))
        .catch((e) => setDetailErrs((m) => ({ ...m, [id]: e instanceof Error ? e.message : 'Couldn’t load details' })))
        .finally(() => inflight.current.delete(id))
    }
  }, [ready, cur?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Recently Viewed:在一张照片上停够 1 秒才算看过(快速翻过去的不算),失败了不提示
  useEffect(() => {
    const id = ready ? cur?.id : undefined
    if (!id) return
    const t = window.setTimeout(() => void api.viewed(id).catch(() => {}), 1000)
    return () => window.clearTimeout(t)
  }, [ready, cur?.id])

  const detail = cur ? (details[cur.id] ?? null) : null
  const detailErr = cur ? (detailErrs[cur.id] ?? null) : null
  // 详情回来之前先用列表里带的地点(改过地点后以详情为准)
  const place = placeTitle(detail ? detail.location : cur?.location)
  const patchDetail = (id: string, changes: Partial<PhotoDetail>) => setDetails((m) => (m[id] ? { ...m, [id]: { ...m[id], ...changes } } : m))
  // 详情栏打开后照片左下角的人物头像(和它们的菜单、起名面板)
  const faces = usePhotoFaces({
    item: cur,
    faces: detail?.faces ?? [],
    onChanged: () => {
      const id = cur?.id
      if (id) api.detail(id).then((r) => setDetails((m) => ({ ...m, [id]: r }))).catch(() => {})
    },
    onOpenPerson: onOpenAlbum && ((pid) => onOpenAlbum(`person:${pid}`)),
    say,
  })

  // ============================== 操作 ==============================
  /** 收藏 / 归档:改完后这张在当前列表里不该留着了(Favorites 里取消收藏、Archive 里取消归档、别处归档)就缩小消失,滑到下一张;只剩这一张就收起查看器 */
  const setFlag = (kind: 'favorite' | 'archived') => {
    const s = S.current
    if (!cur) return
    const item = cur
    const next = kind === 'favorite' ? !item.favorite : !item.archived
    const changes = flagChanges(kind, next) // 收藏和归档互斥:收藏归档的照片会取消归档,归档收藏的照片会取消收藏
    const gone = !!keep && !keep({ ...item, ...changes })
    if (gone && s.busy) return
    onPatch(item.id, changes)
    broadcastItems([item], changes) // 别的列表(Library、Favorites、Archive……)也跟着变
    ;(kind === 'favorite' ? api.favorite : api.archive)([item.id], next).catch((e) => {
      onPatch(item.id, { archived: item.archived, favorite: item.favorite })
      broadcastItems([{ ...item, ...changes }], { archived: item.archived, favorite: item.favorite })
      say(e instanceof Error ? e.message : kind === 'favorite' ? 'Couldn’t update favorite' : 'Couldn’t update')
    })
    if (gone) vanish(item)
  }
  const toggleFavorite = () => setFlag('favorite')
  const archive = () => setFlag('archived')
  const askArchive = () => {
    if (!cur) return
    if (cur.archived) archive()
    else setAsking('archive')
  }

  /** 当前这张从列表里拿掉:缩小到看不见,然后滑到右边的下一张(最后一张就滑到上一张) */
  const vanish = (item: Item) => {
    const s = S.current
    stopAll()
    setMenuOpen(false)
    setLive('off')
    videoRef.current?.pause()
    s.busy = true
    removedRef.current.push(item.id)
    if (s.d > 0.01) setDetail(false)
    const idx = idxRef.current
    const n = listRef.current.length
    s.hideId = item.id
    const finishRemoval = (newIdx: number) => {
      // s.hide 不在这里清零:列表要等 React 重新渲染才真正去掉这张,这之间要是画了一帧它会重新冒出来;清零放在 removed 生效之后(见上面的 layout effect)
      s.pos = newIdx
      idxRef.current = newIdx
      setRemoved((r) => new Set(r).add(item.id))
      setIndex(newIdx)
      onRemove?.(item.id)
      s.busy = false
    }
    track(
      runTween(
        200,
        (t) => {
          s.hide = easeOutCubic(t)
          paint()
        },
        () => {
          if (n <= 1) {
            s.hide = 1
            onRemove?.(item.id)
            closeRef.current() // 没有别的照片了:收起查看器
            return
          }
          const toNext = idx < n - 1 // 滑到右边的下一张;已经是最后一张就滑到左边
          tweenPos(toNext ? idx + 1 : idx - 1, () => finishRemoval(toNext ? idx : idx - 1))
        },
      ),
    )
  }

  /** 移出相册 / 精选 / 旅行:确认后先缩小消失、滑到旁边那张,请求失败再提示 */
  const runExtra = () => {
    if (!cur || !extraAction || S.current.busy) return
    const item = cur
    vanish(item)
    extraAction.run(item).catch((e) => say(e instanceof Error ? e.message : String(e)))
  }

  const onMenu = (a: MenuAction) => {
    setMenuOpen(false)
    if (!cur) return
    // Copy 要在这次点击里就写剪贴板(Safari 过了这个手势就不让写)
    if (a === 'copy') copyImage(cur).catch((e) => say(e instanceof Error ? e.message : 'Couldn’t copy'))
    else if (a === 'library') onShowInLibrary?.(cur)
    else if (a === 'date') setDialog('date')
    else if (a === 'location') {
      setDialog('location')
      if (!details[cur.id]) api.detail(cur.id).then((r) => setDetails((m) => ({ ...m, [cur.id]: r }))).catch(() => {}) // 弹窗要知道现在有没有地点
    } else if (a === 'album') setDialog('album')
    else if (a === 'hide') askArchive()
    else if (a === 'extra') setAsking('extra')
    // slideshow:先不做
  }

  const onShare = async () => {
    if (!cur || sharing.state === 'loading') return
    const item = cur
    if (!hasCachedOriginal(item.id)) setSharing({ state: 'loading', p: 0 }) // 下载期间分享按钮变成进度环
    try {
      // 系统分享栏弹出期间一直屏蔽照片上的点按:点边缘关闭分享栏时,那一下可能先于分享的 Promise 结束到达页面
      await shareItem(item, (p) => setSharing({ state: 'loading', p }), () => (blockTapUntil.current = Infinity))
    } finally {
      blockTapUntil.current = performance.now() + 700
      setSharing({ state: 'idle', p: 0 })
    }
  }

  const saveCaption = (text: string) => {
    if (!cur) return
    const id = cur.id
    // 先显示,存好后换成服务端整理过的;失败就改回去
    const before = details[id]?.caption
    patchDetail(id, { caption: text.trim() })
    api
      .caption(id, text)
      .then((r) => patchDetail(id, { caption: r.caption }))
      .catch((e) => {
        patchDetail(id, { caption: before ?? '' })
        say(e instanceof Error ? e.message : 'Couldn’t save caption')
      })
  }
  const submitDate = async (ms: number) => {
    if (!cur) return
    // 先改好、关掉弹窗,再存;失败就改回去
    const item = cur
    const { id, takenAt } = item
    onPatch(id, { takenAt: ms })
    broadcastItems([item], { takenAt: ms })
    setDialog(null)
    api.takenAt(id, ms).catch((e) => {
      onPatch(id, { takenAt })
      broadcastItems([{ ...item, takenAt: ms }], { takenAt })
      say(e instanceof Error ? e.message : 'Couldn’t adjust the date')
    })
  }
  const submitLocation = async (loc: Location | null) => {
    if (!cur) return
    const id = cur.id
    // 先在界面上改好、立刻关掉(动画不等网络);服务端要按坐标重新解析省 / 市 / 区,可能要几秒,在后台慢慢存
    const before = detail
    // 搜索结果里的「区」其实常是街道(Photon 的数据),保存后服务端会换成真正的区和所在区域:等它回来之前先不显示这两项,免得闪一下错的
    const shown = loc && { ...loc, district: undefined, area: undefined }
    patchDetail(id, { location: shown, coords: loc?.lat != null && loc.lon != null ? { lat: loc.lat, lon: loc.lon } : null })
    const item = cur
    broadcastItems([item], { location: shown }) // 列表里的地名(别的地方打开这张时顶部显示的)
    setDialog(null)
    api
      .location(id, loc)
      // 存好后重新取一次详情:拿到服务端解析出来的省 / 市 / 区
      .then(() => api.detail(id).then((r) => setDetails((m) => ({ ...m, [id]: r }))))
      .catch((e) => {
        if (before) setDetails((m) => ({ ...m, [id]: before }))
        broadcastItems([{ ...item, location: shown }], { location: item.location ?? null })
        say(e instanceof Error ? e.message : 'Couldn’t adjust the location')
      })
  }

  // ============================== 视频控制条 ==============================
  // 盖在上面的东西开着时不自动隐藏;关掉之后从头计时
  const overlayOpen = menuOpen || dialog !== null || asking !== null || detailOpen || sharing.state === 'loading'
  useEffect(() => {
    overlayRef.current = overlayOpen
    if (overlayOpen) stopHide()
    else armHide()
  }, [overlayOpen])
  const vu = videoUi.id === cur?.id ? videoUi : null
  const vPlaying = !!vu?.playing
  const vMuted = !!vu?.muted
  const vProgress = vu?.progress ?? 0

  if (!cur) return null
  const stripFrom = Math.max(0, index - STRIP_RANGE)
  const stripTo = Math.min(list.length - 1, index + STRIP_RANGE)
  const slideIdx = [index - 2, index - 1, index, index + 1, index + 2].filter((i) => i >= 0 && i < list.length)

  return (
    <div ref={rootRef} data-overlay className="vwr-root fixed inset-0 z-[100] overflow-hidden text-black select-none dark:text-white" style={{ overscrollBehavior: 'none' }}>
      <style>{CSS}</style>
      <div ref={bgRef} className="absolute inset-0 bg-white dark:bg-black" style={{ opacity: 0 }} />
      <div ref={blackRef} className="absolute inset-0 bg-black" style={{ opacity: 0 }} />

      {/* 照片区:手势都在这里 */}
      <div ref={stageRef} className="absolute inset-0 z-0 overflow-hidden" style={{ touchAction: 'none' }}>
        {slideIdx.map((i) => (
          <Slide
            key={list[i].id}
            i={i}
            item={list[i]}
            current={i === index}
            near={Math.abs(i - index) <= 1}
            opened={ready}
            liveMode={liveMode}
            liveShown={liveShown}
            liveRef={liveRef}
            onLivePlaying={() => {
              // 等视频第一帧真的送上屏幕再显示,不然淡入的那一下露出的是还没解码好的旧画面
              const v = liveRef.current
              const show = () => {
                if (liveModeRef.current !== 'off') setLiveShown(true)
              }
              if (v && 'requestVideoFrameCallback' in v) v.requestVideoFrameCallback(show)
              else show()
              if (liveModeRef.current === 'peek') {
                window.clearTimeout(peekTimer.current)
                peekTimer.current = window.setTimeout(() => setLive('off'), LIVE_PEEK_MS) // 从真正开始播放算起固定播满这么久(封面靠前的会多播过封面一点,没关系)
              }
            }}
            videoRef={videoRef}
            onVideoState={onVideoState}
            onNatural={(id, ratio) => {
              if (!natural.current.has(id)) {
                natural.current.set(id, ratio)
                paint()
              }
            }}
          />
        ))}
      </div>

      {/* 详情栏 */}
      <div ref={sheetRef} className="absolute inset-x-0 bottom-0 z-10 overflow-y-auto overscroll-contain bg-[#f6f6f8] dark:bg-[#0b0b0c]" style={{ visibility: 'hidden', touchAction: 'pan-y' }}>
        <div style={{ paddingBottom: 96 }}>
          <DetailSheet
            item={cur}
            detail={detail}
            error={detailErr}
            onCaptionSave={saveCaption}
            onAdjustDate={() => setDialog('date')}
            onAdjustLocation={() => onMenu('location')}
            onOpenAlbum={onOpenAlbum}
            onOpenMap={(at) => cur && setMapAt({ ...cur, lat: at.lat, lon: at.lon })}
          />
        </div>
      </div>

      <div ref={facesRef} className="pointer-events-none absolute left-3 z-10 flex items-center" style={{ visibility: 'hidden', height: FACE_ROW_H }}>
        {faces.row}
      </div>
      {faces.overlays}

      {/* 顶部:返回 / 日期 / 更多 */}
      <div ref={topRef} className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 8px)', paddingLeft: TOP_X, paddingRight: TOP_X, opacity: 0 }}>
        <GlassBtn label="Back" onClick={closeViewer}>
          <Chevron dir="left" size={22} />
        </GlassBtn>
        <button type="button" aria-label="Details" onClick={() => setDetail(true)} className="pointer-events-auto flex h-11 min-w-[170px] flex-col items-center justify-center rounded-full bg-white/75 px-6 shadow-[0_2px_16px_rgba(0,0,0,0.12)] backdrop-blur-xl transition-transform active:scale-95 dark:bg-neutral-800/75">
          {/* 有地点:标题是地名,下面一行是日期 + 时间(照苹果);没有:标题是日期,下面是时间 */}
          <span className="max-w-[56vw] truncate text-[16px] leading-[18px] font-semibold">{place || dayTitle(cur.takenAt)}</span>
          <span className="text-[12px] leading-[14px]">{place ? `${dayTitle(cur.takenAt)}  ${timeText(cur.takenAt)}` : timeText(cur.takenAt)}</span>
        </button>
        <GlassBtn label="More" onClick={() => setMenuOpen(true)}>
          <Ellipsis size={22} />
        </GlassBtn>
      </div>

      {/* LIVE 标记:只是标记,不用点(进来自动播一下,长按从头播) */}
      {cur.kind === 'live' && (
        <div ref={liveBadgeRef} className="pointer-events-none absolute z-20" style={{ left: TOP_X, top: 'calc(env(safe-area-inset-top) + 8px + 44px + 8px)', opacity: 0 }}>
          <div className="flex items-center gap-1 rounded-full bg-black/10 px-2 py-[3px] text-[11px] leading-none font-semibold tracking-wide text-neutral-500 backdrop-blur-md dark:bg-white/15 dark:text-neutral-300">
            <LivePhotoIcon size={13} /> LIVE
          </div>
        </div>
      )}

      {/* 视频控制条 */}
      {cur.kind === 'video' && cur.video && (
        <div
          ref={ctrlRef}
          className="absolute inset-x-4 z-20 flex h-[48px] items-center gap-4 rounded-full bg-white/75 px-5 shadow-[0_2px_16px_rgba(0,0,0,0.12)] backdrop-blur-xl dark:bg-neutral-800/75"
          style={{ bottom: CTRL_BOTTOM, opacity: 0 }}
        >
          <button type="button" aria-label={vPlaying ? 'Pause' : 'Play'} onClick={() => (vPlaying ? videoRef.current?.pause() : void videoRef.current?.play())}>
            {vPlaying ? <PauseFill size={22} /> : <PlayFill size={22} />}
          </button>
          {/* 进度条:看得见的条只有 8px 高,能按的范围撑满控制条的高度、左右再伸进按钮之间的空隙,手指按偏一点也拖得动 */}
          <div
            className="-mx-2 flex h-full flex-1 touch-none items-center px-2"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              seek(e.clientX)
            }}
            onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && seek(e.clientX)}
          >
            <div ref={trackRef} className="relative h-[8px] w-full rounded-full bg-black/10 dark:bg-white/20">
              <div className="h-full rounded-full bg-neutral-500 dark:bg-neutral-300" style={{ width: `${vProgress > 0 ? Math.max(2, vProgress * 100) : 0}%` }} />
            </div>
          </div>
          <button
            type="button"
            aria-label={vMuted ? 'Unmute' : 'Mute'}
            onClick={() => {
              if (videoRef.current) videoRef.current.muted = !videoRef.current.muted
            }}
          >
            {vMuted ? <SpeakerSlash size={22} /> : <SpeakerWave size={22} />}
          </button>
        </div>
      )}

      {/* 预览栏 */}
      <div ref={stripRef} className="absolute inset-x-0 z-20 overflow-hidden" style={{ bottom: STRIP_BOTTOM, height: STRIP_H, opacity: 0, touchAction: 'none' }}>
        {Array.from({ length: stripTo - stripFrom + 1 }, (_, k) => {
          const i = stripFrom + k
          return (
            <div key={list[i].id} data-strip={i} className="absolute top-0 left-0 h-full overflow-hidden rounded-[3px]" style={{ width: STRIP_W }}>
              <StripThumb src={list[i].thumb} />
            </div>
          )
        })}
      </div>

      {/* 底部:分享 | 收藏 信息 | 归档 */}
      <div ref={bottomRef} className={`absolute inset-x-0 z-20 flex items-center justify-between ${BAR_PX}`} style={{ bottom: BAR_BOTTOM, opacity: 0 }}>
        <GlassBtn label="Share" size={48} onClick={() => void onShare()}>
          {sharing.state === 'loading' ? <ProgressRing progress={sharing.p} /> : <Share size={24} />}
        </GlassBtn>
        <div className="flex h-12 items-center rounded-full bg-white/75 px-1.5 shadow-[0_2px_16px_rgba(0,0,0,0.12)] backdrop-blur-xl dark:bg-neutral-800/75">
          <button type="button" aria-label={cur.favorite ? 'Unfavorite' : 'Favorite'} onClick={toggleFavorite} className="flex h-12 w-[52px] items-center justify-center">
            <HeartIcon size={24} filled={cur.favorite} />
          </button>
          <button type="button" aria-label="Info" onClick={() => setDetail(S.current.d < 0.5)} className="flex h-12 w-[52px] items-center justify-center">
            <Info size={24} filled={detailOpen} />
          </button>
        </div>
        {extraAction ? (
          <GlassBtn label={extraAction.label} size={48} onClick={() => setAsking('extra')}>
            {extraAction.label.startsWith('This Is Not') ? <NotPersonIcon size={24} /> : <TrashIcon size={24} />}
          </GlassBtn>
        ) : (
          <GlassBtn label={cur.archived ? 'Unarchive' : 'Archive'} size={48} onClick={askArchive}>
            <ArchiveIcon size={24} />
          </GlassBtn>
        )}
      </div>

      <ConfirmSheet
        open={!!asking && !!cur}
        title={asking === 'extra' && extraAction ? `${extraAction.label}?` : 'Archive This Photo?'}
        message={asking === 'extra' ? 'The photo stays in your library.' : 'You can still find it in Archive.'}
        confirmLabel={asking === 'extra' && extraAction ? extraAction.label : 'Archive Photo'}
        onConfirm={() => {
          const a = asking
          setAsking(null)
          if (a === 'extra') runExtra()
          else archive()
        }}
        onCancel={() => setAsking(null)}
      />
      {menuOpen && <MoreMenu archived={cur.archived} canCopy={cur.kind !== 'video'} inLibrary={!!onShowInLibrary} extra={extraAction?.label} onPick={onMenu} onClose={() => setMenuOpen(false)} />}
      {dialog === 'date' && <AdjustDateSheet takenAt={cur.takenAt} onSubmit={submitDate} onClose={() => setDialog(null)} />}
      {dialog === 'location' && <AdjustLocationSheet current={detail?.location ?? null} coords={detail?.coords ?? null} takenAt={cur?.takenAt} onSubmit={submitLocation} onClose={() => setDialog(null)} />}
      {mapAt && (
        <Suspense fallback={null}>
          <MapPage focus={mapAt} onClose={() => setMapAt(null)} />
        </Suspense>
      )}
      {dialog === 'album' && (
        <AddToAlbumSheet
          photos={[cur]}
          onError={say}
          onClose={() => setDialog(null)}
          onDone={() => {
            const id = cur.id
            api.detail(id).then((r) => setDetails((m) => ({ ...m, [id]: r }))).catch(() => {}) // 详情栏里的「所在相册集」跟着更新
          }}
        />
      )}

      {toast && (
        <div className="pointer-events-none absolute inset-x-0 z-[60] flex justify-center" style={{ top: 'calc(env(safe-area-inset-top) + 66px)', animation: 'vwr-fade-in 160ms ease' }}>
          <div className="rounded-full bg-neutral-900/85 px-5 py-2.5 text-[15px] text-white shadow-lg backdrop-blur-md">{toast}</div>
        </div>
      )}
    </div>
  )
}

const CSS = `
@keyframes vwr-fade-in{from{opacity:0}to{opacity:1}}
@keyframes vwr-fade-out{from{opacity:1}to{opacity:0}}
@keyframes vwr-sheet-in{from{transform:translateY(100%)}to{transform:none}}
@keyframes vwr-sheet-out{from{transform:none}to{transform:translateY(100%)}}
@keyframes vwr-menu-in{from{opacity:0;transform:scale(.7)}to{opacity:1;transform:none}}
.vwr-root{--viewer-fill-contrast:#fff}
.vwr-root [data-off],.vwr-root [data-off] *{pointer-events:none !important}
.vwr-root video[data-frozen]{visibility:hidden}
.vwr-root [data-frame][data-zoomed] video,.vwr-root [data-frame][data-zoomed] canvas{display:none}
.vwr-menu{--viewer-menu-bg:#f3f3f1}
@media (prefers-color-scheme: dark){.vwr-root{--viewer-fill-contrast:#000}.vwr-menu{--viewer-menu-bg:#2b2b2d}}
`