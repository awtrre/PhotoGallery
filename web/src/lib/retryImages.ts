// 没加载出来的图片(和视频),网络恢复或回到前台时马上重取一次;全站统一在这里做,各个组件不用管。
// 浏览器自己不会再取:格子一直是灰的,查看器里一直是模糊的小图
type Media = HTMLImageElement | HTMLVideoElement

const failed = new Set<Media>()

function retry() {
  const list = [...failed]
  failed.clear()
  for (const m of list) {
    if (!m.isConnected) continue
    if (m instanceof HTMLVideoElement) m.load()
    else m.src = m.src // eslint-disable-line no-self-assign -- 重新赋一次地址,浏览器才会再取
  }
}

export function installImageRetry() {
  // error / load 不冒泡,在捕获阶段能收到页面上所有图片的
  document.addEventListener(
    'error',
    (e) => {
      if (e.target instanceof HTMLImageElement || e.target instanceof HTMLVideoElement) failed.add(e.target)
    },
    true,
  )
  document.addEventListener(
    'load',
    (e) => {
      if (e.target instanceof HTMLImageElement) failed.delete(e.target) // 换了地址、已经好了的
    },
    true,
  )
  window.addEventListener('online', () => {
    for (const im of document.images) if (!im.complete && im.loading !== 'lazy') failed.add(im) // 断网那一刻卡在半路的
    retry()
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) retry()
  })
}
