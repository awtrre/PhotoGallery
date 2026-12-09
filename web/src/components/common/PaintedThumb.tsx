import { useLayoutEffect, useRef } from 'react'

/**
 * 立刻就有画面的缩略图:用 canvas 把页面上已经显示着的同一张图(格子里的那张)画过来,在画出来之前就画好。
 * 手机 Safari 新插进来的 <img>(还有 CSS 背景图)第一下常常没画出来(透明 / 只看到底色),
 * canvas 是现成的位图,不经过那一步。放在真正的 <img> 下面垫底:<img> 画出来以后盖住它,没画出来时看到的是它。
 * 页面上找不到已经加载好的同一张图,就自己加载一张,到了再画
 */
export default function PaintedThumb({ src, className = 'pointer-events-none absolute inset-0 h-full w-full object-cover', style }: { src: string; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const c = ref.current
    if (!c) return
    const draw = (img: HTMLImageElement) => {
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      c.getContext('2d')?.drawImage(img, 0, 0)
    }
    const href = new URL(src, location.href).href
    const have = Array.from(document.images).find((i) => i.src === href && i.complete && i.naturalWidth > 0)
    if (have) {
      draw(have)
      return
    }
    let alive = true
    const img = new Image()
    img.onload = () => alive && draw(img)
    img.src = src
    return () => {
      alive = false
    }
  }, [src])
  return <canvas ref={ref} width={1} height={1} className={className} style={style} />
}
