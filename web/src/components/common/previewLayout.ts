import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { chromeInsets, createLift, type Lift } from './chrome'

/**
 * 长按照片的摆法:预览和菜单作为一整块放到屏幕正中间(上面让开状态栏,下面让开底部横条),
 * 预览水平居中,菜单紧贴在预览下面、也水平居中。不管被按的那张原来在哪,都从原位置飞到这里。
 * 相册封面平时原地放大,只有菜单在下面放不下时才用这里的高度(见 AlbumContextMenu)。
 * W / H 是容器的宽高,w / h 是预览的大小,menuW / menuH 是菜单的大小(没有菜单传 0)
 */
export const PREVIEW_TOP = 68
export const PREVIEW_BOTTOM = 40
export const PREVIEW_GAP = 14

/** 预览上下要让开多少:至少 PREVIEW_TOP / PREVIEW_BOTTOM,还要让开标题栏、标签栏(飞到中间后不压在它们上面,见 chrome.ts)。el:预览层所在容器里的任意元素 */
export function previewEdges(el: HTMLElement | null): { top: number; bottom: number } {
  const ins = el ? chromeInsets(el) : { top: 0, bottom: 0 }
  return { top: Math.max(PREVIEW_TOP, ins.top + 10), bottom: Math.max(PREVIEW_BOTTOM, ins.bottom + 10) }
}

export function centerPreview(W: number, H: number, w: number, h: number, menuW: number, menuH: number, edges = { top: PREVIEW_TOP, bottom: PREVIEW_BOTTOM }) {
  const gap = menuH ? PREVIEW_GAP : 0
  const top = edges.top + Math.max(0, (H - edges.top - edges.bottom - h - gap - menuH) / 2)
  return {
    left: (W - w) / 2,
    top,
    menuLeft: Math.min(Math.max((W - menuW) / 2, 16), W - menuW - 16),
    menuTop: top + h + gap,
  }
}

/** 预览是从原来那张"飞"出来的:预览开着的时候,把原来那张(selector 选中的所有元素)藏起来,留成空位,关掉后恢复。
 *  预览层自己(标了 data-preview-layer)里面的不算。用 opacity,不和别处用 visibility 藏格子(查看器打开、相册页进出场)互相打架 */
export function useHideOrigin(selector: string | null) {
  useLayoutEffect(() => {
    if (!selector) return
    const els = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((e) => !e.closest('[data-preview-layer]'))
    for (const e of els) e.style.opacity = '0'
    return () => {
      for (const e of els) e.style.opacity = ''
    }
  }, [selector])
}

/**
 * 预览什么时候开始飞(照查看器打开照片的做法):浮起来的那张先藏着,等它的第一张图(缩略图)解码好了(最多等 350ms)才显示,
 * 同一帧把原来那张藏起来,下一帧开始放大。否则 Safari 给新插进来的图片异步解码,飞的过程中会有一段是空的(白 / 灰底,
 * 还能透过它看到后面的封面)。
 * key:这次预览的目标(null = 没开);floating:浮起来的那个元素(要在 key 有值的这次渲染里就已经挂上)。
 * 返回 ready:可以显示了(同时藏原来那张);on:开始放大;dismiss(done, ms):收回——on 变回 false(浮起来的那张沿原路缩回原位、
 * 菜单和暗罩淡掉),ms 之后再调 done 真正关掉(那时原来那张才重新显示,接得上)
 */
/** withChrome=false:预览开在 sheet 里(上面没有标题栏 / 标签栏要让),不管外框的上下层 */
export function usePreviewEnter(key: unknown, floating: RefObject<HTMLElement | null>, withChrome = true) {
  const [ready, setReady] = useState(false)
  const [on, setOn] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [prevKey, setPrevKey] = useState(key)
  if (key !== prevKey) {
    setPrevKey(key)
    setReady(false)
    setOn(false)
    setLeaving(false)
  }
  const leaveTimer = useRef(0)
  useEffect(() => {
    window.clearTimeout(leaveTimer.current)
    if (!key) return
    let alive = true
    let done = false
    let raf = 0
    const go = () => {
      if (!alive || done) return
      done = true
      setReady(true)
      raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => alive && setOn(true))))
    }
    // 缩略图已经下载好了:等它解码好再显示(一般很快);还没下载好(网络很差,格子里也是灰色占位):不等,马上用灰色占位浮起来,
    // 缩略图 / 预览图到了自己盖上去
    const img = floating.current?.querySelector('img')
    const timer = window.setTimeout(go, 350)
    if (img && img.complete && img.naturalWidth > 0) img.decode().then(go, go)
    else go()
    return () => {
      alive = false
      window.clearTimeout(timer)
      cancelAnimationFrame(raf)
    }
  }, [key, floating])
  useEffect(() => () => window.clearTimeout(leaveTimer.current), [])
  // 标题栏 / 标签栏(见 chrome.ts):一直显示,暗罩在它们下面。浮起来的照片和菜单(data-preview-layer 这一层)
  // 起步时和格子一样在它们下面,飞出它们的范围才升上来;收回时进它们的范围之前先降下去
  const lift = useRef<Lift | null>(null)
  useLayoutEffect(() => {
    if (!key || !withChrome) return
    const l = createLift([floating.current?.closest<HTMLElement>('[data-preview-layer]')])
    lift.current = l
    return () => {
      l.dispose()
      if (lift.current === l) lift.current = null
    }
  }, [key, floating, withChrome])
  useEffect(() => {
    if (on && !leaving) lift.current?.open()
    else if (leaving) lift.current?.close()
  }, [on, leaving])
  const dismiss = (done: () => void, ms = 260) => {
    if (leaving) return
    // 还没浮起来就收回:直接关
    if (!on) return done()
    setLeaving(true)
    leaveTimer.current = window.setTimeout(done, ms)
  }
  return { ready, on: on && !leaving, leaving, dismiss }
}
