// iOS Safari 26 顶部状态栏、底部地址栏的颜色不看 theme-color,取的是贴着屏幕上 / 下边缘的 fixed 元素(没有就用页面底色)。
// App 里的标题栏、标签栏在 #root 里(#root 有 transform,它们不算真正的 fixed),所以单独在 body 上放两条"取色条":
// 上下各一条、最上层、不接收点击,用 background-clip: text 让它一个像素都不画(没有文字)。
// Safari 取过一次颜色就缓存着,几何变了才重新取:所以每次换颜色都把高度在 11px / 12px 之间换一下(10px 及以下 Safari 不直接取色)

// Konsta 的深色模式靠 <html class="dark"> 触发,这里让它跟随系统的深浅色设置
const media = window.matchMedia('(prefers-color-scheme: dark)')
let samplers: HTMLDivElement[] = []
let flip = false
// 查看器背景有多黑(0 = 页面底色,1 = 全黑),上(状态栏)、下(地址栏)分开
let tone = { top: 0, bottom: 0 }

function samplerBar(edge: 'top' | 'bottom') {
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText = `position:fixed;left:0;right:0;${edge}:0;height:11px;z-index:2147483647;pointer-events:none;background-clip:text;-webkit-background-clip:text`
  document.body.appendChild(el)
  return el
}

/** 页面底色和黑色之间按 t 混合(深色模式本来就是黑的) */
const shade = (t: number) => {
  if (media.matches) return '#000000'
  const v = Math.round(255 * (1 - t))
  return `rgb(${v},${v},${v})`
}

const paint = () => {
  const top = shade(tone.top)
  const bottom = shade(tone.bottom)
  // 页面底色也跟着顶部:Safari 偶尔平移可视视口时,露出来的是它
  document.documentElement.style.backgroundColor = top
  document.body.style.backgroundColor = top
  flip = !flip
  samplers.forEach((el, i) => {
    el.style.backgroundColor = i === 0 ? top : bottom
    el.style.height = flip ? '12px' : '11px'
  })
}

const applyScheme = () => {
  const dark = media.matches
  document.documentElement.classList.toggle('dark', dark)
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.remove()
  const meta = document.createElement('meta')
  meta.name = 'theme-color'
  meta.content = dark ? '#000000' : '#ffffff'
  document.head.appendChild(meta)
  paint()
}

/** 启动时调用一次 */
export function installSystemBars() {
  samplers = [samplerBar('top'), samplerBar('bottom')]
  applyScheme()
  media.addEventListener('change', applyScheme)
  window.addEventListener('pageshow', paint) // 从后台 / 往返缓存回来时也重新取一次
}

/**
 * 查看器背景变黑(单击隐藏、放大)时,状态栏(top)、地址栏(bottom)跟着一起变黑:
 * 传背景现在有多黑(0~1),每帧跟着淡入淡出、拖动走,中途停住就停在那个灰度。关掉查看器时传 0
 */
export function setBarsTone(top: number, bottom = top) {
  const q = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 32) / 32 // 分 32 级,够平滑,也不会每帧都动 DOM
  const t = q(top)
  const b = q(bottom)
  if (t === tone.top && b === tone.bottom) return
  tone = { top: t, bottom: b }
  paint()
}
