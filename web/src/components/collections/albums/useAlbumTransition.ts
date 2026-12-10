import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { OpenFrom } from './AlbumTile'
import { createLift, type Lift } from '../../common/chrome'
import { spendWheelBack, wheelBackCanStart, wheelBackSpent } from '../../common/wheelBack'
import { useLatest } from '../../../hooks/useLatest'
import { useSwipeBack } from '../../common/useSwipeBack'

// 曲线照查看器(springCurve):一开始走得快、后面慢慢停稳;时长比查看器略短一点
const OPEN_MS = 280
const CLOSE_MS = 260
const springCurve = (t: number) => (t >= 1 ? 1 : 1 - (1 + 6.5 * t) * Math.exp(-6.5 * t))
const SPRING = (() => {
  const pts = Array.from({ length: 25 }, (_, i) => springCurve(i / 24).toFixed(4)).join(', ')
  return typeof CSS !== 'undefined' && CSS.supports('animation-timing-function', 'linear(0, 1)') ? `linear(${pts})` : 'cubic-bezier(0.2, 0.9, 0.25, 1)'
})()
const EASE_OPEN = SPRING
const EASE_CLOSE = SPRING
const CARD_R = 38 // 右滑时页面缩成卡片的圆角(屏幕上的 px)

/** 页面在屏幕上的位置,不算正在进行的 transform(动画进行中量 getBoundingClientRect 会量到缩小后的样子) */
const boxOf = (el: HTMLElement) => {
  const left = el.offsetLeft
  const top = el.offsetTop
  return { left, top, width: el.offsetWidth, height: el.offsetHeight, right: left + el.offsetWidth, bottom: top + el.offsetHeight }
}

/** 页面的一个状态:transform(以左上角为原点)+ clip-path(在页面自己的坐标里)+ 透明度 */
type Pose = { transform: string; clipPath: string; opacity: number }

/**
 * 相册页的进出场(照 iOS 相册):
 * - 点封面进来:整页(连同顶栏、底栏)从封面的位置等比放大到全屏;只露出页面顶部的一个正方形,和封面重合,
 *   同时一张封面图盖在上面渐渐淡掉,看起来就是封面变成了相册页
 * - 返回:反过来缩回封面现在的位置(封面不在屏幕里就缩小、淡出)
 * - 从左往右滑(手机手指 / Mac 触控板两指):页面跟着手指一边移动一边缩小成圆角卡片;
 *   松手时滑得够远或甩得够快,就从当前的样子接着缩回封面,否则弹回全屏
 * 用 transform 而不是 clip-path 直接框住封面:transform 会让页面里 fixed 定位的顶栏、底栏也一起缩放,不会提前完整露出来
 */
export function useAlbumTransition({
  albumId,
  from,
  returnTo,
  onBack,
  blocked,
  visible = true,
  edge,
}: {
  /** 相册 id:打开期间把页面上这个相册原来的封面藏起来(和查看器打开时格子留空位一样),关掉后再显示 */
  albumId: string
  from: OpenFrom | null | undefined
  returnTo?: () => OpenFrom | null
  onBack: () => void
  /** 查看器开着、选择模式中等:不响应右滑 */
  blocked: () => boolean
  /** 所在的标签页是不是正在显示(Show in All Photos 切到 Library 后相册还开着,只是看不见):看不见时不再管标题栏、标签栏 */
  visible?: boolean
  /** 只有从左边缘这么多 px 以内按下才算右滑返回(地图:中间拖动是挪地图);不传 = 哪里都行 */
  edge?: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const cover = useRef<HTMLDivElement>(null)
  /** 相册页后面那层模糊的底(照查看器:打开时盖住后面的页面,返回 / 右滑时跟着渐渐淡掉,露出后面) */
  const veil = useRef<HTMLDivElement>(null)
  const lift = useRef<Lift | null>(null)
  const leaving = useRef(false)
  /** 正在放大 / 缩回:相册页这时只挂一屏照片(见 PhotoGrid 的 lean),停稳后再补齐上下几屏 */
  const [moving, setMoving] = useState(true)
  const onBackRef = useLatest(onBack)
  const returnRef = useLatest(returnTo)
  const blockedRef = useLatest(blocked)
  const openedFrom = useRef(from) // 打开时是从封面放大出来的,还是从右边滑进来的

  const FULL: Pose = { transform: 'translate(0px, 0px) scale(1)', clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 }

  /** 页面左上角和封面重合的那一块(页面自己的坐标):宽高比和封面一样,尽量大。
   *  一般是宽 = 页面宽;电脑上窗口比封面扁(高度不够一个正方形)时以高度为准,右边多出来的裁掉,不然底下一截会被页面的下边缘切掉 */
  const faceBox = (c: OpenFrom, b: ReturnType<typeof boxOf>) => {
    const w = Math.min(b.width, (b.height * c.rect.width) / c.rect.height)
    return { w, h: (w * c.rect.height) / c.rect.width }
  }
  /** 页面缩到和封面重合的样子 */
  const coverPose = (c: OpenFrom): Pose => {
    const b = boxOf(root.current!)
    const f = faceBox(c, b)
    const s = c.rect.width / f.w
    return {
      transform: `translate(${c.rect.left - b.left}px, ${c.rect.top - b.top}px) scale(${s})`,
      clipPath: `inset(0px ${Math.max(0, b.width - f.w)}px ${Math.max(0, b.height - f.h)}px 0px round ${c.radius / s}px)`,
      opacity: 1,
    }
  }
  /** 右滑到 p(0~1)时的卡片:缩小、跟着手指移动、带圆角 */
  const cardPose = (rawDx: number, dy: number): Pose => {
    const b = boxOf(root.current!)
    // 拉过半屏以后越拉越沉:触控板松手后的惯性滚动会一直往上加,不然卡片会先飞到最右边、再从那里飞回封面
    const L = b.width * 0.5
    const dx = rawDx <= L ? rawDx : L + (b.width * 0.25 * (rawDx - L)) / (rawDx - L + b.width * 0.25)
    const p = Math.min(1, Math.max(0, dx / b.width))
    const k = 1 - 0.38 * p
    const tx = ((1 - k) * b.width) / 2 + dx * 0.55
    const ty = ((1 - k) * b.height) / 2 + dy * 0.45
    // 圆角在页面坐标里固定不变:clip-path 每帧都变的话 Safari 每帧都要重画整页(照片多时拖起来卡);只变 transform 的话只是合成。
    // 屏幕本身就是圆角,一开始就带圆角看不出来
    return { transform: `translate(${tx}px, ${ty}px) scale(${k})`, clipPath: `inset(0px 0px 0px 0px round ${CARD_R / 0.8}px)`, opacity: 1 }
  }
  /** 模糊底的浓淡 0~1(0 时整个藏起来,平时被相册页完全盖住,不用一直算模糊) */
  const setVeil = (o: number) => {
    const v = veil.current
    if (!v) return
    for (const a of v.getAnimations()) a.cancel()
    v.style.opacity = String(o)
    v.style.visibility = o > 0 ? 'visible' : 'hidden'
    lift.current?.kick() // 外框跟着模糊底走(见 chrome.ts)
  }
  const fadeVeil = (to: number, ms: number, easing: string) => {
    const v = veil.current
    if (!v) return
    const now = Number(getComputedStyle(v).opacity)
    setVeil(Math.max(now, to))
    const a = v.animate([{ opacity: now }, { opacity: to }], { duration: ms, easing, fill: 'forwards' })
    if (to === 0) return
    a.onfinish = () => setVeil(0) // 停在全屏:相册页盖住了,藏起来
  }
  const apply = (p: Pose) => {
    const el = root.current!
    el.style.transformOrigin = '0 0'
    el.style.transform = p.transform
    el.style.clipPath = p.clipPath
    el.style.opacity = String(p.opacity)
    // 右滑时:滑得越远(卡片缩得越小),后面越清楚
    const k = /scale\(([\d.]+)\)/.exec(p.transform)
    if (k) setVeil(Math.max(0.001, 1 - (1 - Number(k[1])) / 0.38))
    lift.current?.kick()
  }
  const clearStyle = () => {
    const el = root.current
    if (!el) return
    el.style.transform = ''
    el.style.clipPath = ''
    el.style.opacity = ''
  }
  /** 盖在最上面的封面图:页面自己坐标里的左上角正方形(随页面一起缩放,所以在屏幕上正好盖住封面) */
  // 自己也带圆角(= 封面圆角换算到页面坐标):Safari 里它在单独的图层上做透明度动画时,页面的 clip-path 不一定裁得到它,会露出直角
  const showCover = (keys: number[], opts: KeyframeAnimationOptions, to: OpenFrom) => {
    const c = cover.current
    const b = root.current ? boxOf(root.current) : null
    if (!c || !b) return
    const f = faceBox(to, b)
    const radius = (to.radius * f.w) / to.rect.width
    Object.assign(c.style, { display: 'block', left: '0px', top: '0px', width: `${f.w}px`, height: `${f.h}px`, borderRadius: `${radius}px` })
    c.querySelector('[data-cover-copy]')?.remove()
    for (const ch of Array.from(c.children) as HTMLElement[]) ch.style.visibility = ''
    // 长条 / 列表行(data-cover-clone):盖上去的是它自己的一份拷贝(图标 + 名字),不是灰底,缩回去时名字一直看得见
    // 首页的长条和列表页的行是同一个 id:挑位置和这次的起止框对得上的那个
    const near = (e: HTMLElement) => {
      const r = e.getBoundingClientRect()
      return Math.abs(r.left - to.rect.left) + Math.abs(r.top - to.rect.top)
    }
    const src = Array.from(document.querySelectorAll<HTMLElement>(`[data-album-tile="${CSS.escape(albumId)}"][data-cover-clone]`)).sort((a, b) => near(a) - near(b))[0]
    if (src) {
      const k = f.w / to.rect.width
      const bgOf = (e: Element | null) => (e ? getComputedStyle(e).backgroundColor : '')
      const clear = (v: string) => !v || v === 'transparent' || /rgba\(.*,\s*0\)$/.test(v)
      const own = bgOf(src)
      const tint = clear(own) ? bgOf(src.parentElement) : '' // 列表行自己没底色,用卡片的灰
      // 灰是半透明的:先垫一层页面底色(往上找第一个有实底色的祖先;首页长条所在的那层自己没底色,以前退回白色,深色模式下闪白)
      const solid = (v: string) => /^rgb\(/.test(v) || /^rgba\(.*,\s*1\)$/.test(v)
      let base = ''
      for (let e: Element | null = src.parentElement; e && !solid(base); e = e.parentElement) base = bgOf(e)
      if (!solid(base)) base = bgOf(document.body)
      if (!solid(base)) base = matchMedia('(prefers-color-scheme: dark)').matches ? '#000' : '#fff'
      const copy = document.createElement('div')
      copy.setAttribute('data-cover-copy', '')
      Object.assign(copy.style, { position: 'absolute', left: '0px', top: '0px', width: `${to.rect.width}px`, height: `${to.rect.height}px`, transform: `scale(${k})`, transformOrigin: '0 0', background: base })
      const node = src.cloneNode(true) as HTMLElement
      node.removeAttribute('data-album-tile')
      Object.assign(node.style, { visibility: 'visible', width: '100%', height: '100%', margin: '0px', background: clear(tint) ? '' : tint })
      copy.appendChild(node)
      for (const ch of Array.from(c.children) as HTMLElement[]) ch.style.visibility = 'hidden'
      c.appendChild(copy)
      c.style.height = `${to.rect.height * k}px`
      c.style.background = 'transparent'
    } else c.style.background = ''
    // 名字和渐变阴影(AlbumFace 的 px-3.5 pt-8 pb-3):按封面上的真实字号、宽度排版,再整块放大 k 倍到页面坐标,
    // 随页面缩回封面大小时和封面上的一模一样,跟着封面图一起显出 / 淡掉。
    // 不能直接用 k 倍的字号:苹果的系统字体字号越大字距越紧,缩回来比封面上的字挤,换成真封面的那一下字距会突然变大
    const label = c.querySelector<HTMLElement>('[data-cover-label]')
    if (label) {
      const k = f.w / to.rect.width
      Object.assign(label.style, to.font
        ? { display: '', right: 'auto', width: `${to.rect.width}px`, fontSize: `${to.font}px`, padding: '32px 14px 12px', transform: `scale(${k})`, transformOrigin: '0 100%' }
        : { display: 'none' })
    }
    const a = c.animate(
      keys.map((opacity, i) => ({ opacity, offset: i / (keys.length - 1) })),
      { ...opts, fill: 'both' }, // 'both':时间还没到 0 时也停在第一帧(见 leave 里的说明)
    )
    return a
  }

  // 原来的封面:打开期间留成空位(相册页就是从它"飞"出来的),关掉后恢复
  useLayoutEffect(() => {
    if (!openedFrom.current) return // 从右边滑进来的:不是从封面飞出来的,原处不留空位
    const els = Array.from(document.querySelectorAll<HTMLElement>(`[data-album-tile="${CSS.escape(albumId)}"]`))
    for (const e of els) e.style.visibility = 'hidden'
    return () => {
      for (const e of els) e.style.visibility = ''
    }
  }, [albumId])

  /** 进场动画放完:手机 Safari 在主线程忙(比如头一次打开、照片还在加载)时,动画结束后页面有时停在最后一帧之前不重画
   *  (稍微缩小、往右下偏几 px,四周露出一圈细边),等照片到了才补上。动画结束时 transform 已经是 none,再写一次 none 不算变化,
   *  所以这里给一个真的变化(换成 3D 图层、透明度 0.999)逼它重画,两帧后再恢复 */
  const settle = () => {
    const el = root.current
    if (!el || leaving.current) return
    startTransition(() => setMoving(false))
    el.style.transform = 'translateZ(0)'
    el.style.opacity = '0.999'
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const r = root.current
        if (!r || leaving.current) return
        r.style.transform = ''
        r.style.opacity = ''
      }),
    )
  }

  // ---------- 进场 ----------
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    el.style.transformOrigin = '0 0'
    // 整页一直放在单独的图层里(开着期间不拿掉):页面一动(右滑、缩回封面),Safari 要先给它建图层、把整页照片重画进去,
    // 照片多时这一下两三百毫秒,正好卡在动画开头;打开动画放完它又会把图层丢掉,下次再动还得重建
    el.style.willChange = 'transform'
    for (const a of el.getAnimations()) a.cancel() // 开发模式下 effect 会跑两次:前一次的动画不留
    if (!from) {
      setVeil(0.001)
      fadeVeil(1, 340, 'ease-out')
      el.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], { duration: 340, easing: EASE_OPEN }).onfinish = settle
      return
    }
    setVeil(0.001)
    fadeVeil(1, OPEN_MS, 'ease-out')
    el.animate([coverPose(from), FULL], { duration: OPEN_MS, easing: EASE_OPEN }).onfinish = settle
    // 封面图在前三分之一里就淡掉,露出相册页本身
    const a = showCover([1, 0, 0], { duration: OPEN_MS, easing: 'ease-out' }, from)
    if (a) a.onfinish = () => cover.current && (cover.current.style.display = 'none')
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // 标题栏 / 标签栏(见 chrome.ts):封面压在它们底下时相册页先在它们下面放大,离开它们 / 它们被模糊底盖得看不见就升上来;
  // 它们自己不淡。关闭时压着封面的那几个提到相册页上面,随模糊底变淡一起露出来,相册页在它们下面缩回封面
  // 相册开着时切到别的标签页(比如 Show in All Photos 跳到 Library):放开外框,不然那边的标签栏一直被藏着、点不了;
  // 切回来时相册页本来就整个盖着,直接放在外框上面,外框下一帧藏掉,不会闪
  const resumed = useRef(false)
  useLayoutEffect(() => {
    if (!visible) return
    const l = createLift([root.current, veil.current], {
      // 相册页露出来的那块:打开时只露出顶上和封面重合的一块(clip-path 往下收),不是整页
      fly: () => {
        const el = root.current
        if (!el) return []
        const r = el.getBoundingClientRect()
        const k = el.offsetWidth ? r.width / el.offsetWidth : 1
        // 算出来的 clip-path 会把相同的边合并着写(inset(0px round …)、inset(0px 300px 0px 0px …)),按 CSS 的 1~4 个值补全
        const m = /inset\(([^)]*?)(?:round|\))/.exec(getComputedStyle(el).clipPath + ')')
        const v = m ? m[1].trim().split(/\s+/).map((x) => parseFloat(x)).filter((x) => Number.isFinite(x)) : []
        if (!v.length) return [r]
        const [t, ri = t, bo = t, le = ri] = v
        return [{ left: r.left + le * k, top: r.top + t * k, right: r.right - ri * k, bottom: r.bottom - bo * k }]
      },
      cover: () => {
        const v = veil.current
        if (!v) return 1
        if (v.style.visibility !== 'visible') return leaving.current ? 0 : 1 // 模糊底藏着 = 相册页整个盖住了(开着)
        return Number(getComputedStyle(v).opacity)
      },
    })
    lift.current = l
    l.open()
    if (resumed.current) for (const e of [root.current, veil.current]) if (e) e.style.zIndex = ''
    resumed.current = true
    return () => {
      l.dispose()
      if (lift.current === l) lift.current = null
    }
  }, [visible])

  /** 从当前的样子(start)退场:能找到封面就缩回封面,找不到就缩小淡出 */
  const leave = useCallback((start: Pose, ms = CLOSE_MS) => {
    const el = root.current
    if (!el || leaving.current) return
    leaving.current = true
    // 不再切回只挂一屏(setMoving(true)):那样关闭动画的第一帧要先卸掉几百个格子,正好和动画抢主线程,照片多的相册关起来一顿一顿的。
    // 格子原样留着随页面一起缩,动画放完整页卸掉时页面已经看不见了
    // 从右边滑进来的(没有封面,比如点长条):原路往右滑出去,不缩回长条
    const to = openedFrom.current ? (returnRef.current?.() ?? null) : null
    clearStyle()
    let end: Pose
    let coverAnim: Animation | undefined
    if (to) {
      end = coverPose(to)
      // 封面图跟着页面缩小的进度一起渐渐显出来(同一条曲线):页面缩到一半时封面也显出一半,不会到最后才突然盖上去
      coverAnim = showCover([0, 1], { duration: ms, easing: EASE_CLOSE }, to)
    } else if (!openedFrom.current) {
      // 是从右边滑进来的(没有封面,比如点 Featured Photos 的标题):原路往右滑出去
      const b = boxOf(el)
      end = { transform: `translate(${b.width}px, 0px) scale(1)`, clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 }
    } else {
      const b = boxOf(el)
      end = { transform: `translate(${b.width * 0.35}px, ${b.height * 0.2}px) scale(0.6)`, clipPath: `inset(0px 0px 0px 0px round ${CARD_R / 0.6}px)`, opacity: 0 }
    }
    if (veil.current && veil.current.style.visibility !== 'visible') setVeil(1) // 按返回键:从全模糊开始
    fadeVeil(0, ms, 'ease-out')
    // 相册页一直在上面缩回去,标题栏 / 标签栏在它下面显出来;只有压着封面的那几个(比如封面在标签栏底下)趁看不见时提到相册页上面,
    // 封面落地时正好在它们下面。不压着封面的(顶上的 Collections 标题)始终在相册页下面,不会和缩小中的相册页叠在一起
    lift.current?.close(to ? to.rect : null)
    // 每一帧由主线程推进(暂停的动画手动设 currentTime),而不是交给浏览器自己播:手机 Safari 里 transform 在合成线程上走,
    // clip-path 只能等主线程,主线程一卡(关闭时后面的页面在重画、封面在解码)裁切就跟不上缩放,封面下面会露出一截相册里的照片。
    // 两样在同一帧里一起改,卡的时候顶多不够顺,不会对不上;封面图的淡入也一起推进
    const anim = el.animate([start, end], { duration: ms, easing: EASE_CLOSE, fill: 'both' })
    const anims = [anim, coverAnim].filter((a): a is Animation => !!a)
    for (const a of anims) a.pause()
    const t0 = performance.now()
    let done = false
    const finish = () => {
      if (done) return
      done = true
      window.clearTimeout(fallback)
      onBackRef.current()
    }
    const step = (now: number) => {
      if (done) return
      // rAF 给的是这一帧开始的时间,可能早于 t0(触控板两指横滑时是在滚轮事件 / 计时器里、一帧中间开始退场的):
      // 负的时间在 fill 'forwards' 下等于没动画,页面会弹回全屏、封面图不透明地盖满一帧
      const t = Math.min(ms, Math.max(0, now - t0))
      for (const a of anims) a.currentTime = t
      if (t >= ms) requestAnimationFrame(finish) // 最后一帧(正好盖在封面上)画出来以后再关
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
    const fallback = window.setTimeout(() => {
      for (const a of anims) a.currentTime = ms
      finish()
    }, ms + 600) // 页面在后台时 requestAnimationFrame 不跑
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /** 返回按钮 */
  const exit = useCallback(() => leave(FULL), [leave]) // eslint-disable-line react-hooks/exhaustive-deps

  /** 松手:够远 / 够快就退场(缩回封面),否则弹回全屏 */
  const release = (dx: number, dy: number, v: number) => {
    const el = root.current
    if (!el) return
    const W = boxOf(el).width
    const now = cardPose(dx, dy)
    if (dx > W * 0.25 || v > 0.5) leave(now, CLOSE_MS)
    else {
      clearStyle()
      fadeVeil(1, 260, 'ease-out')
      lift.current?.kick()
      el.animate([now, FULL], { duration: 260, easing: EASE_OPEN })
    }
  }

  // ---------- 从左往右滑:手指 / 鼠标 ----------
  useEffect(() => {
    const el = root.current
    if (!el) return
    let g: { id: number; x: number; y: number; mode: 'none' | 'swipe' | 'skip'; lx: number; ly: number; lt: number; v: number } | null = null
    let suppressClick = false
    const down = (e: PointerEvent) => {
      if (g) {
        if (g.mode === 'none') g.mode = 'skip' // 第二根手指(捏合):不是返回
        return
      }
      if (leaving.current || blockedRef.current() || (e.pointerType === 'mouse' && e.button !== 0)) return
      if (edge !== undefined && e.clientX > edge) return
      // 滚动条、搜索框(选文字、移光标)、搜索联想上按下不算右滑
      if ((e.target as HTMLElement).closest('[role=scrollbar], input, textarea, [data-suggest]')) return
      g = { id: e.pointerId, x: e.clientX, y: e.clientY, mode: 'none', lx: e.clientX, ly: e.clientY, lt: e.timeStamp, v: 0 }
    }
    const move = (e: PointerEvent) => {
      if (!g || e.pointerId !== g.id || g.mode === 'skip') return
      const mx = e.clientX - g.x
      const my = e.clientY - g.y
      if (g.mode === 'none') {
        // 手指要明显偏横向(1.6 倍),不然容易误触、和上下滚动抢;鼠标拖动稍微宽一点(1.3 倍,约 37° 以内)
        if (mx > 12 && mx > Math.abs(my) * (e.pointerType === 'mouse' ? 1.3 : 1.6)) {
          g.mode = 'swipe'
        }
        else if (Math.abs(my) > 12 || mx < -12) g.mode = 'skip'
        else return
      }
      if (g.mode !== 'swipe') return
      const dt = Math.max(1, e.timeStamp - g.lt)
      g.v = 0.7 * g.v + 0.3 * ((e.clientX - g.lx) / dt)
      g.lx = e.clientX
      g.ly = e.clientY
      g.lt = e.timeStamp
      apply(cardPose(Math.max(0, mx), my))
    }
    const up = (e: PointerEvent) => {
      if (!g || e.pointerId !== g.id) return
      const mode = g.mode
      const v = g.v
      // pointercancel(浏览器把这次触摸当成滚动接管走了)的坐标常常是 (0,0):不能拿来当松手的位置,
      // 不然算出来像是往上拖了几百 px,相册页先跳上去再弹回来。用最后一次移动的位置
      const cancel = e.type === 'pointercancel'
      const rx = (cancel ? g.lx : e.clientX) - g.x
      const ry = (cancel ? g.ly : e.clientY) - g.y
      g = null
      if (mode !== 'swipe') return
      suppressClick = true
      window.setTimeout(() => (suppressClick = false), 60)
      release(Math.max(0, rx), ry, v)
    }
    const click = (e: MouseEvent) => {
      if (suppressClick) {
        e.stopPropagation()
        e.preventDefault()
      }
    }

    // ---------- Mac 触控板两指横滑(滚轮的横向分量) ----------
    // 手指离开触控板时浏览器没有事件,只能看滚轮停了多久;松手后的惯性滚动不再算(见 wheelBack)
    let wx = 0
    let wv = 0
    let wActive = false
    let wTimer = 0
    const wheel = (e: WheelEvent) => {
      if (leaving.current || e.ctrlKey || (!wActive && wheelBackSpent())) return
      if (!wActive) {
        if (blockedRef.current() || !wheelBackCanStart()) return
        wActive = true
        wx = 0
        wv = 0
      }
      e.preventDefault()
      wx = Math.max(0, wx - e.deltaX) // 两指往右滑 = deltaX 为负
      wv = 0.6 * wv + 0.4 * (-e.deltaX / 16)
      apply(cardPose(wx, 0))
      window.clearTimeout(wTimer)
      // 拉过半屏就直接当松手、开始缩回封面:手指离开后的惯性会连着再来将近一秒,等它停下来才退场,
      // 卡片就一直停在右边(半屏以后是橡皮筋,走不动),停完才飞回去。剩下的惯性不再算(见 wheelBack)
      if (wx >= boxOf(el).width * 0.5) {
        wActive = false
        spendWheelBack()
        release(wx, 0, wv)
        return
      }
      wTimer = window.setTimeout(() => {
        wActive = false
        spendWheelBack()
        release(wx, 0, wv)
      }, 120)
    }

    // 手机上:认定是右滑以后不让浏览器再把这次触摸当成上下滚动接管走(否则会发 pointercancel,相册页拉到一半就停住)
    const tmove = (e: TouchEvent) => {
      if (e.cancelable && (leaving.current || (g && g.mode === 'swipe'))) e.preventDefault() // 退场途中也不再上下滚
    }
    el.addEventListener('touchmove', tmove, { capture: true, passive: false })
    el.addEventListener('pointerdown', down, true)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    el.addEventListener('click', click, true)
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('touchmove', tmove, true)
      el.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      el.removeEventListener('click', click, true)
      el.removeEventListener('wheel', wheel)
      window.clearTimeout(wTimer)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // 没有封面、从右边滑进来的(点长条进的集合、查看器里点所在相册……):整套换成和所有相册集页一样的滑动(useSwipeBack)——
  // 从右边滑进来,返回 / 右滑时页面跟着往右滑出去,原路反过来;不缩成卡片,也没有后面的模糊底。
  // 这时页面挂的是 useSwipeBack 的 root,上面那些放大 / 缩回的 effect 拿不到页面,什么都不做
  const [slid] = useState(() => !from) // 打开时定下来,之后不变
  const swipe = useSwipeBack(onBack, blocked, { edge })
  useEffect(() => {
    if (!slid) return
    const t = window.setTimeout(() => startTransition(() => setMoving(false)), 300) // 滑进来的动画走完再补齐照片
    return () => window.clearTimeout(t)
  }, [slid])
  if (slid) return { root: swipe.root, cover, veil, exit: swipe.exit, moving }
  return { root, cover, veil, exit, moving }
}
