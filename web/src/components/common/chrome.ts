/**
 * 外框(chrome):页面上常驻的标题栏、标签栏、底部按钮等,标了 data-chrome,层级 z-30。像一层盖在页面上的玻璃。
 *
 * 照片 / 封面从格子里飞出来、飞回去时(查看器、相册页、长按预览),格子可能压在外框底下。外框自己从不藏起来 / 显出来,
 * 只看层和层的关系:
 * - 新打开的一层(查看器、相册页)盖在原来的页面上,它的背景(cover 0~1)把页面连同外框一起盖住,外框和旁边的内容一样渐渐被盖掉。
 * - 飞的东西从外框底下起飞:这一层先放在外框下面(这时外框在上面,用透明度装成被背景盖着,和真盖着一样深),
 *   照片一离开外框的范围、或者外框已经被盖得看不见,整层就升到外框上面——换层的那一刻看不出来。
 * - 飞回去:这一层留在上面,只有压着目标格子的外框提到这一层上面(同样装成被背景盖着),背景变淡时它和页面一起露出来,照片落在它下面。
 * - 长按预览(没有背景):照片离开外框的范围就升上去,收回时进外框范围之前先降下去;实在换不了才把重叠的外框淡掉。
 *
 * 外框归属:外框属于离它最近的 data-overlay 祖先(相册页、sheet、查看器……,没有就是整个页面);
 * 一层飞的东西只管和它在同一个 data-overlay 里的外框(查看器开在相册页里,管的是相册页自己的标题栏和按钮)。
 */

const BELOW = 29 // 外框是 z-30
const GONE = 0.04 // 外框透明度低于这个就当看不见

const ctxOf = (el: Element) => el.parentElement?.closest('[data-overlay]') ?? null
/** 藏着的外框不算(比如没在看的那个标签页的标题栏:还挂着,只是 visibility: hidden) */
const shown = (c: HTMLElement) => getComputedStyle(c).visibility !== 'hidden' && c.getClientRects().length > 0

/** layer 所在层(context)里的外框 */
function chromesFor(layer: HTMLElement): HTMLElement[] {
  const ctx = ctxOf(layer)
  return Array.from(document.querySelectorAll<HTMLElement>('[data-chrome]')).filter((c) => !layer.contains(c) && ctxOf(c) === ctx && shown(c))
}

/** 外框看得见的实体部分:有背景(渐变 / 模糊底)的整块算;否则只算里面的按钮(标签栏那一排的空隙不算) */
function solidsOf(c: HTMLElement): DOMRect[] {
  const cs = getComputedStyle(c)
  const own = c.tagName === 'HEADER' || cs.backgroundImage !== 'none' || (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent')
  // 只有文字、没有子元素的(搜索页的 "N Results")按它自己的大小算
  const rects = own || !c.children.length ? [c.getBoundingClientRect()] : Array.from(c.children).map((k) => k.getBoundingClientRect())
  return rects.filter((r) => r.width > 0 && r.height > 0)
}

const hit = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

type Styled = HTMLElement | SVGElement
const hasGlass = (e: Element) => {
  const cs = getComputedStyle(e) as CSSStyleDeclaration & { webkitBackdropFilter?: string }
  return (cs.backdropFilter || 'none') !== 'none' || (cs.webkitBackdropFilter || 'none') !== 'none'
}
/**
 * 淡外框时实际改透明度的元素。毛玻璃(backdrop-filter)外面套着的元素一旦变透明,毛玻璃就只能模糊到它自己里面的东西,
 * 模糊不到后面的照片:看起来变成透明的、阴影也没了,淡完才突然变回毛玻璃。
 * 所以往下拆到「里面没有毛玻璃」的元素(毛玻璃自己可以),各自淡
 */
function fadeTargets(e: Styled): Styled[] {
  const kids = Array.from(e.children) as Styled[]
  if (!kids.some((k) => hasGlass(k) || Array.from(k.querySelectorAll('*')).some(hasGlass))) return [e]
  return kids.flatMap(fadeTargets)
}
const targetsOf = new WeakMap<HTMLElement, Styled[]>()

// 每个外框的透明度 = 所有正在管它的层给的系数相乘
const factors = new Map<HTMLElement, Map<object, number>>()
const current = new WeakMap<HTMLElement, number>() // 现在设上去的透明度
/** 用 filter: opacity() 而不是 opacity:不覆盖外框里元素自己的透明度(标题栏的底随滚动淡入淡出用的是 opacity) */
function paintOpacity(c: HTMLElement, p: number, transition = '') {
  let ts = targetsOf.get(c)
  if (!ts) targetsOf.set(c, (ts = fadeTargets(c)))
  current.set(c, p)
  for (const t of ts) {
    t.style.transition = transition
    t.style.filter = p >= 0.999 ? '' : `opacity(${p})`
  }
}
function setFactor(c: HTMLElement, owner: object, f: number | null) {
  let m = factors.get(c)
  if (!m) factors.set(c, (m = new Map()))
  if (f === null) m.delete(owner)
  else m.set(owner, f)
  let p = 1
  for (const v of m.values()) p *= v
  if (!m.size) factors.delete(c)
  // 有层在管它的时候外框点不了(长按预览开着时点标签栏 = 点到下面的暗罩,关掉预览)
  c.inert = m.size > 0
  paintOpacity(c, p)
  return p
}

/** 外框的上下各占了多少(相对 container 的上下边):长按预览摆在中间时让开它们 */
export function chromeInsets(container: HTMLElement): { top: number; bottom: number } {
  const box = container.getBoundingClientRect()
  const ctx = container.closest('[data-overlay]')
  let top = 0
  let bottom = 0
  for (const c of document.querySelectorAll<HTMLElement>('[data-chrome]')) {
    if ((c.parentElement?.closest('[data-overlay]') ?? null) !== ctx || container.contains(c) || !shown(c)) continue
    for (const r of solidsOf(c)) {
      if (r.bottom <= box.top || r.top >= box.bottom) continue
      if (r.top + r.height / 2 < box.top + box.height / 2) top = Math.max(top, r.bottom - box.top)
      else bottom = Math.max(bottom, box.bottom - r.top)
    }
  }
  return { top, bottom }
}

export type Lift = {
  /** 要飞到外框上面了(打开) */
  open: () => void
  /**
   * 要回到外框下面了(关闭)。
   * 不传 target:整层降到所有外框下面(长按预览)。
   * 传 target(飞回去的目标格子 / 封面在屏幕上的位置,null = 没有目标、原地淡掉):这一层留在上面,
   * 只把压着目标的那几个外框趁看不见时提到这一层上面——比如封面压在标签栏底下,就只有标签栏盖到相册页上面,
   * 顶上的标题栏还在相册页下面,不会和缩小中的相册页叠在一起
   */
  close: (target?: { left: number; top: number; width: number; height: number } | null) => void
  /** 有东西在动(背景透明度、照片位置变了):接着盯一会儿 */
  kick: () => void
  /** 这一层拿掉了:外框恢复 */
  dispose: () => void
}

type Rect = { left: number; top: number; right: number; bottom: number }

/**
 * layers:要换层的元素(第一个是主层;其余跟着它,依次放在更下面,比如相册页后面的模糊底)。一开始放在外框下面。
 * cover:这一层的背景盖住了多少(0~1);不传 = 没有背景(长按预览)。
 * fly:正在飞的东西(照片、相册页露出来的那块)现在在屏幕上的位置;不传就找主层里标了 data-fly 的元素。和外框不重叠时就可以换层
 */
export function createLift(
  layers: (HTMLElement | null | undefined)[],
  { cover, fly }: { cover?: () => number; fly?: () => Rect[] } = {},
): Lift {
  const els = layers.filter((e): e is HTMLElement => !!e)
  const owner = {}
  const main = els[0]
  const chromes = main ? chromesFor(main) : []
  for (const c of chromes) if (!factors.has(c)) targetsOf.delete(c) // 外框里的元素可能变过,重新拆
  let side: 'below' | 'above' = 'below'
  let want: 'below' | 'above' = 'below'
  let hold = 1 // 长按预览换层被挡住时把重叠的外框淡掉
  let raf = 0
  let still = 0
  let lastCover = -1
  let dead = false
  let pendingSince = 0 // 想换层从什么时候开始一直没换成
  let raise: HTMLElement[] = [] // 关闭时要提到这一层上面的外框
  let raiseSince = 0
  const raised = new Set<HTMLElement>()
  let raiseZ = 0
  const place = (s: 'below' | 'above') => {
    side = s
    els.forEach((el, i) => (el.style.zIndex = s === 'below' ? String(BELOW - i) : ''))
  }
  place('below')

  const flyRects = (): Rect[] => (fly ? fly() : main ? Array.from(main.querySelectorAll<HTMLElement>('[data-fly]')).map((e) => e.getBoundingClientRect()) : [])
  const step = () => {
    raf = 0
    if (dead) return
    const cv = cover ? Math.min(1, Math.max(0, cover())) : 0
    const vis = 1 - cv // 外框没被背景盖住的程度
    const rects = flyRects()
    const clear = (c: HTMLElement) => !solidsOf(c).some((r) => rects.some((f) => hit(r, f as DOMRect)))
    // 关闭(传了目标):压着目标的外框提到这一层上面。照片没压着它、或者它已经被背景盖得看不见时提,看不出来;
    // 照片已经压在它上面(拖着照片停在标签栏上松手)等一小会儿还不行就直接提
    for (const c of raise) {
      if (raised.has(c)) continue
      if (vis * hold < GONE || clear(c) || performance.now() - raiseSince > 120) {
        c.style.zIndex = String(raiseZ)
        raised.add(c)
      }
    }
    const raising = raise.length > raised.size
    let blocked = raising
    if (side !== want) {
      if (vis * hold < GONE || chromes.every(clear)) place(want)
      else blocked = true
    }
    if (!blocked) pendingSince = 0
    else if (!pendingSince) pendingSince = performance.now()
    // 长按预览(没有背景)换不了层:先等它飞完(飞的途中多半会离开外框的范围),等了还是不行再把重叠的外框淡掉。
    // 有背景的层不淡外框,等背景把外框盖住
    const dip = !cover && blocked && performance.now() - pendingSince > 350
    const h = dip ? 0 : 1
    hold += (h - hold) * 0.3
    if (Math.abs(h - hold) < 0.01) hold = h
    // 外框在这一层下面:被背景真的盖着,不用管。外框在这一层上面(这一层还没升上去 / 被提上来的):
    // 用透明度装成被背景盖着的样子(1 - cv),和旁边被盖住的页面一样深,不会自己先藏起来或者先显出来
    for (const c of chromes) setFactor(c, owner, (side === 'below' || raised.has(c) ? vis : 1) * hold)
    // 停下来:层已经换好、外框没在淡、背景好几帧没变
    still = Math.abs(cv - lastCover) < 0.001 && side === want && !raising && hold === 1 ? still + 1 : 0
    lastCover = cv
    if (still < 6) raf = requestAnimationFrame(step)
  }
  const kick = () => {
    if (dead) return
    still = 0
    if (!raf) raf = requestAnimationFrame(step)
  }
  kick()
  return {
    open: () => {
      want = 'above'
      kick()
    },
    close: (target) => {
      if (target !== undefined && side === 'above' && main) {
        // 这一层留在上面;只把压着目标的外框提上来
        const box = target ? new DOMRect(target.left, target.top, target.width, target.height) : null
        raise = box ? chromes.filter((c) => solidsOf(c).some((r) => hit(r, box))) : []
        raiseZ = (parseInt(getComputedStyle(main).zIndex, 10) || 0) + 1
        raiseSince = performance.now()
      } else want = 'below'
      kick()
    },
    kick,
    dispose: () => {
      dead = true
      cancelAnimationFrame(raf)
      for (const c of chromes) {
        const before = current.get(c) ?? 1
        const after = setFactor(c, owner, null)
        if (after - before > 0.05) {
          // 拿掉时外框还没完全显出来:补一个淡入,不跳
          paintOpacity(c, before)
          void c.offsetWidth
          paintOpacity(c, after, 'filter 180ms ease-out')
          window.setTimeout(() => !factors.has(c) && paintOpacity(c, after), 220)
        }
      }
      els.forEach((el) => (el.style.zIndex = ''))
      for (const c of raised) c.style.zIndex = ''
    },
  }
}
