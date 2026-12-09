/** top:可视视口被 Safari 平移了多少(平时是 0);kb:键盘(连同 Safari 跟着键盘的工具条)挡住了底部多高 */
export type Viewport = { top: number; height: number; keyboard: boolean; kb: number }

let current: Viewport | null = null

/** 键盘升起 / 收起的动画大约这么长(iOS 模拟器里录屏量的),贴底的东西用同样的时长跟着走 */
const KB_MS = 300

/**
 * 启动时调用一次。键盘怎么摆只靠一个数:--kb(键盘挡住了底部多高),写在 html 上;
 * 页面和内容层不跟着键盘缩,只有贴底的东西(.kb-dock:底部搜索栏、按钮)按 --kb 往上抬,带一个和键盘一样长的过渡,和键盘一起动。
 * Safari 报的高度和键盘动画对不上(模拟器实测):
 * - 弹出:键盘刚开始动(聚焦后约 0.1 秒),visualViewport 一步跳到最终高度,键盘还要再升约 0.3 秒 → 收到就开始过渡,正好同步
 * - 收起:键盘已经下去了(约 0.45 秒后)才报高度恢复 → 不等它,失焦就开始往下落;这期间 Safari 报的还是旧高度,不信它
 */
export function installKeyboardSafe() {
  const vv = window.visualViewport
  if (!vv) return
  const html = document.documentElement
  let width = 0
  let closing = 0 // 失焦后到这个时刻之前,Safari 报的高度还是键盘在时的旧值,当作 0
  let raf = 0
  const update = (ms = KB_MS) => {
    if (vv.width !== width) {
      width = vv.width
      ms = 0 // 转屏:不要斜着飘过去
    }
    // 键盘挡住的高度 = 页面高度 - 可视视口高度。不减 offsetTop:Safari 平移了可视视口时整个 App 已经跟着下移(#root 的 --vv-top),
    // 挡住 App 底部的仍是这么多。页面高度用 clientHeight:从后台回来时 Safari 会把 innerHeight 改小、同时平移可视视口,clientHeight 不变
    // 添加到主屏幕后 App 比 clientHeight 高一个状态栏(index.css 的 standalone 修正),所以用 App 根元素的实际高度
    const appH = document.getElementById('root')?.offsetHeight || html.clientHeight
    const raw = Math.round(appH - vv.height)
    let kb = raw > 40 ? raw : 0
    if (closing) {
      if (kb === 0 || performance.now() > closing) closing = 0
      else kb = 0
    }
    const top = Math.round(vv.offsetTop)
    if (current && current.kb === kb && current.top === top && current.height === vv.height) return
    if (!current || current.kb !== kb) {
      html.style.setProperty('--kb-dur', `${ms}ms`)
      html.style.setProperty('--kb', `${kb}px`)
    }
    // Safari 平移了可视视口(我们自己聚焦都带 preventScroll,平时不会;从后台回来时会):整个 App 跟着下移,顶部不被顶出去。
    // Safari 把平移收回去时有时不发 scroll 事件:平移着的时候每帧看一眼,回到 0 就停
    html.style.setProperty('--vv-top', `${top}px`)
    if (top > 0 && !raf) {
      const follow = () => {
        update()
        raf = current && current.top > 0 ? requestAnimationFrame(follow) : 0
      }
      raf = requestAnimationFrame(follow)
    }
    current = { top, height: vv.height, keyboard: kb > 0, kb }
  }
  update(0)
  vv.addEventListener('resize', () => update())
  vv.addEventListener('scroll', () => update())

  // 切到后台(回主屏幕、切 App)时收起键盘:不然回来时 Safari 恢复成"键盘还在、光标没了、整页被平移"的状态,打不了字还错位。
  // 回来时把可能残留的平移收回去
  const hide = () => {
    const a = document.activeElement
    if (document.visibilityState === 'hidden' && (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement)) a.blur()
  }
  const show = () => {
    if (document.visibilityState !== 'visible') return
    const reset = () => {
      if (vv.offsetTop > 0 || window.scrollY > 0) window.scrollTo(0, 0)
      update(0)
    }
    reset()
    requestAnimationFrame(reset)
  }
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? hide() : show()))
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', show)

  const isText = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement
  document.addEventListener('focusin', (e) => {
    if (!isText(e.target)) return
    closing = 0
    update()
  })
  // 输入框失焦、焦点没换到另一个输入框:键盘开始收了,马上往下落(不等 Safari 晚到的高度)。
  // 但手指正按着某个按钮时(失焦往往就是点了别的按钮),要等这一下点击处理完再动,不然按钮先挪了位置,点击就落空了
  let pressing = false
  window.addEventListener('pointerdown', () => (pressing = true), true)
  const release = () => (pressing = false)
  window.addEventListener('pointerup', release, true)
  window.addEventListener('pointercancel', release, true)
  let pending = 0
  const close = () => {
    window.clearTimeout(pending)
    document.removeEventListener('click', close)
    pending = 0
    if (isText(document.activeElement)) return
    closing = performance.now() + 800
    update()
  }
  document.addEventListener('focusout', (e) => {
    if (!isText(e.target) || isText(e.relatedTarget) || !current?.keyboard || pending) return
    if (pressing) {
      // document 上冒泡阶段的 click 在 React 的 onClick 之后;手指拖走了没有 click 就 250ms 后
      document.addEventListener('click', close)
      pending = window.setTimeout(close, 250)
    } else pending = window.setTimeout(close, 0) // 键盘上的完成 / 搜索键
  })

  // 最好是 Safari 根本不去平移可视视口。点一个还没聚焦的文字输入框时,不让 Safari 自己聚焦(它会顺手把页面往上推),
  // 改成我们用 preventScroll 聚焦:键盘照样弹,页面原地不动,顶部那块不会变。只管"点"(手指没怎么动),拖动、滚动不管
  const typable = (t: EventTarget | null) => {
    const el = t instanceof Element ? t.closest('input, textarea') : null
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.disabled || el.readOnly) return null
    if (el instanceof HTMLInputElement && !/^(text|search|email|url|tel|password|number)$/.test(el.type)) return null
    return el
  }
  let start: { x: number; y: number } | null = null
  document.addEventListener('touchstart', (e) => {
    const p = e.touches[0]
    start = e.touches.length === 1 && p ? { x: p.clientX, y: p.clientY } : null
  }, { passive: true })
  document.addEventListener('touchend', (e) => {
    const el = typable(e.target)
    const p = e.changedTouches[0]
    if (!start || !p || !e.cancelable) return
    if (Math.abs(p.clientX - start.x) > 10 || Math.abs(p.clientY - start.y) > 10) return
    // 正在打字时点照片 / 相册封面:只是想收起键盘,这一下不打开它(吞掉这次点击,只让输入框失焦)
    const typing = typable(document.activeElement)
    if (typing && !el && e.target instanceof Element && e.target.closest('[data-photo-tile], [data-album-tile]')) {
      e.preventDefault()
      typing.blur()
      return
    }
    if (!el || el === document.activeElement) return
    e.preventDefault()
    el.focus({ preventScroll: true })
    // 光标放到最后(原来点哪就放哪,改成自己聚焦后统一放最后)
    const n = el.value.length
    try {
      el.setSelectionRange(n, n)
    } catch {
      /* number 之类不支持 */
    }
  }, { passive: false })

  // 键盘弹出时:手指下面没有能滚动的东西,就不让这次拖动去平移可视视口
  const canScroll = (t: EventTarget | null) => {
    for (let n = t as Element | null; n && n !== document.body; n = n.parentElement) {
      if (n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement) return true
      const s = getComputedStyle(n)
      if (/(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) return true
      if (/(auto|scroll)/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1) return true
    }
    return false
  }
  document.addEventListener('touchmove', (e) => current?.keyboard && e.cancelable && !canScroll(e.target) && e.preventDefault(), { passive: false })
}
