/**
 * 每一帧由主线程推进这些动画(先暂停,再每帧手动设 currentTime),放完后的下一帧调 onDone。
 * 不交给浏览器自己播:Safari 开始播一段整页的动画时,会先把页面要露出的范围多画一大圈,网格里几百张照片在这一刻一起解码,
 * 甩一下松手时页面停在原处两三百毫秒才走(手指拖着时也是主线程每帧改,就没有这个问题);
 * 合成线程上的 transform 和只能等主线程的 clip-path 也不会对不上。
 * 用在右滑返回(useSwipeBack)、相册页缩回封面(useAlbumTransition)、底部升起的页往下关(useSheetDrag)
 */
export function driveAnimations(anims: Animation[], ms: number, onDone: () => void) {
  for (const a of anims) a.pause()
  const t0 = performance.now()
  let done = false
  const finish = () => {
    if (done) return
    done = true
    window.clearTimeout(fallback)
    onDone()
  }
  const step = (now: number) => {
    if (done) return
    // rAF 给的是这一帧开始的时间,可能早于 t0(在滚轮事件 / 计时器里、一帧中间开始的):负的时间在 fill 'forwards' 下等于没动画
    const t = Math.min(ms, Math.max(0, now - t0))
    for (const a of anims) a.currentTime = t
    if (t >= ms) requestAnimationFrame(finish) // 最后一帧画出来以后再关
    else requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
  const fallback = window.setTimeout(() => {
    for (const a of anims) a.currentTime = ms
    finish()
  }, ms + 600) // 页面在后台时 requestAnimationFrame 不跑
}
