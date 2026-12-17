import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import AuthGate from './components/common/AuthGate'
import { installKeyboardSafe } from './components/common/viewport'
import { installHScrollDrag } from './components/common/hscrollDrag'
import { installSystemBars } from './components/common/systemBars'
import { startAnalysis } from './analysis/analyzer'
import { startStore } from './lib/photoStore'
import { installImageRetry } from './lib/retryImages'

// 深浅色 + Safari 顶部状态栏、底部地址栏的颜色(见 systemBars.ts)
installSystemBars()

// 键盘弹出时整个 App 跟着可视区域走(见 KeyboardSafe)
installKeyboardSafe()

// 横着滚的一排:电脑上用鼠标拖动也能滚
installHScrollDrag()

// 没加载出来的图片,网络恢复后自动重取
installImageRetry()

// 除了输入框,哪里都不让开始选中文字(长按出现蓝色选框);CSS 的 user-select 之外再保险一层
const editable = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea, [contenteditable="true"]')
document.addEventListener('selectstart', (e) => {
  if (!editable(e.target instanceof Node && !(e.target instanceof Element) ? e.target.parentElement : e.target)) e.preventDefault()
})
// 电脑上:全选(⌘A)、在空白处拖动等还是会把图片选中、盖一层蓝色。选区不在输入框里就立刻清掉
document.addEventListener('selectionchange', () => {
  const sel = document.getSelection()
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return
  const node = sel.anchorNode
  if (editable(node instanceof Element ? node : (node?.parentElement ?? null))) return
  if (editable(document.activeElement)) return // 输入框里的选区:anchorNode 可能是输入框外层
  sel.removeAllRanges()
})

// 断网也能打开(见 sw-template.js);开发时不用,免得改了代码看到的还是旧的
if (import.meta.env.PROD && 'serviceWorker' in navigator) window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}))

const ready = () => {
  startStore()
  startAnalysis()
}

const start = () =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/* 访问口令(后端没设就直接打开);照片分析:旧照片在充电时后台补(见 analysis/analyzer.ts),登录后才启动;本地照片库也是登录后才同步(见 lib/photoStore) */}
      <AuthGate onReady={ready}>
        <App />
      </AuthGate>
    </StrictMode>,
  )

// 看不见的时候先不启动,等页面第一次显示出来:后台标签页、系统偷偷打开的网页(Safari 阅读列表会在后台反复打开来抓标题,
// 每秒十几个请求,一小时用掉近一半的每日额度)都不发请求
if (document.visibilityState === 'visible') start()
else
  document.addEventListener('visibilitychange', function shown() {
    if (document.visibilityState !== 'visible') return
    document.removeEventListener('visibilitychange', shown)
    start()
  })
