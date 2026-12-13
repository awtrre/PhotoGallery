import { useCallback, useEffect, useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import { login, wallpaperUrl } from '../../api/auth'

/** 口令位数(后端只比对字符串,改位数只改这里) */
const LENGTH = 6

const KEYS: [string, string][] = [
  ['1', ''],
  ['2', 'ABC'],
  ['3', 'DEF'],
  ['4', 'GHI'],
  ['5', 'JKL'],
  ['6', 'MNO'],
  ['7', 'PQRS'],
  ['8', 'TUV'],
  ['9', 'WXYZ'],
]

/** 锁着时的提示:"Try again in 5 minutes"(不到 1 分钟也说 1 minute,和 iPhone 一样) */
function retryText(ms: number) {
  const min = Math.max(1, Math.ceil(ms / 60000))
  return min >= 60 ? `Try again in ${Math.ceil(min / 60)} hour${min > 60 ? 's' : ''}` : `Try again in ${min} minute${min > 1 ? 's' : ''}`
}

/** 数字键:圆形玻璃,数字下面带字母;按下变亮(和 iPhone 一样) */
function Key({ digit, letters, disabled, onPress }: { digit: string; letters: string; disabled: boolean; onPress: (d: string) => void }) {
  return (
    <Glass
      component="button"
      highlight={false}
      aria-disabled={disabled}
      aria-label={digit}
      onPointerDown={(e: React.PointerEvent) => {
        e.preventDefault()
        if (!disabled) onPress(digit)
      }}
      colors={{ bgIos: disabled ? 'bg-white/[0.16] dark:bg-white/[0.07]' : 'bg-white/[0.16] active:bg-white/50 dark:bg-white/[0.07] dark:active:bg-white/30', shadowIos: 'shadow-none' }} // 锁住时按下不变亮
      className={`flex h-[78px] w-[78px] flex-col items-center justify-center rounded-full text-white dark:border dark:border-white/[0.14] transition-[background-color,opacity] duration-100 ${disabled ? 'opacity-40' : ''}`}
    >
      <span className="text-[36px] leading-[38px] font-normal">{digit}</span>
      {/* 1 没有字母也占着这一行,和同一排的 2、3 对齐;0 那一排只有它自己,数字垂直居中(和 iPhone 一样) */}
      {digit !== '0' && <span className="h-[12px] text-[10px] leading-[12px] font-semibold tracking-[0.18em]">{letters}</span>}
    </Glass>
  )
}

/** 解锁后锁屏往上滑走的时长和曲线(照 iPhone:先快后慢,没有回弹) */
const LEAVE_MS = 480
const LEAVE_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)'

/**
 * 输口令的锁屏(照 iPhone 的输入密码界面):Enter Passcode、6 个空心圆点、3×4 圆形玻璃数字键、右下 Delete(输了数字才有),背景是一张模糊的照片。
 * 输满 6 位自动提交;错了圆点左右抖一下并清空;连续输错被锁时显示要等多久,倒计时到了自动恢复。电脑上可以直接敲数字和退格
 */
export default function LockScreen({
  initialLockedUntil = null,
  onUnlock,
  leaving = false,
  onGone,
}: {
  initialLockedUntil?: number | null
  onUnlock: () => void
  /** 已解锁:整页往上滑出屏幕,露出下面已经挂好的照片库;滑完调 onGone */
  leaving?: boolean
  onGone?: () => void
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [lockedUntil, setLockedUntil] = useState<number | null>(initialLockedUntil)
  const [now, setNow] = useState(() => Date.now())
  // 背景图已经在浏览器缓存里(AuthGate 启动时先取好了):第一帧就直接画上,不淡入
  const [bgReady, setBgReady] = useState(() => {
    const i = new Image()
    i.src = wallpaperUrl
    return i.complete && i.naturalWidth > 0
  })
  const dotsRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const onGoneRef = useRef(onGone)
  useEffect(() => {
    onGoneRef.current = onGone
  })

  // 解锁:等下面的照片库先画出来一帧(它和这次一起挂上,第一帧最重),再往上滑;系统设了减弱动态效果就直接消失
  useEffect(() => {
    if (!leaving) return
    const el = rootRef.current
    if (!el || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      onGoneRef.current?.()
      return
    }
    let anim: Animation | null = null
    let r2 = 0
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => {
        anim = el.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }], { duration: LEAVE_MS, easing: LEAVE_EASE, fill: 'forwards' })
        anim.onfinish = () => onGoneRef.current?.()
      })
    })
    return () => {
      cancelAnimationFrame(r1)
      cancelAnimationFrame(r2)
      anim?.cancel()
    }
  }, [leaving])
  const locked = lockedUntil != null && lockedUntil > now

  // 锁着时每秒刷新一次提示,到点自动解开
  useEffect(() => {
    if (lockedUntil == null) return
    const t = window.setInterval(() => {
      const n = Date.now()
      setNow(n)
      if (n >= lockedUntil) setLockedUntil(null)
    }, 1000)
    return () => window.clearInterval(t)
  }, [lockedUntil])

  const shake = useCallback(() => {
    dotsRef.current?.animate(
      [0, -18, 16, -12, 9, -5, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
      { duration: 480, easing: 'ease-out' },
    )
    navigator.vibrate?.(200)
  }, [])

  // 当前输入同时记在 ref 里:连按很快时不会读到旧值,提交也不放进 setState 的回调里(开发模式下回调会跑两次)
  const codeRef = useRef('')
  const setBoth = (v: string) => {
    codeRef.current = v
    setCode(v)
  }

  const submit = useCallback(
    async (value: string) => {
      setBusy(true)
      try {
        const r = await login(value)
        if (r.ok) return onUnlock()
        shake()
        if (r.lockedUntil) {
          setNow(Date.now())
          setLockedUntil(r.lockedUntil)
        }
      } catch {
        shake()
      } finally {
        setBusy(false)
      }
      // 等抖完再清空圆点
      window.setTimeout(() => setBoth(''), 480)
    },
    [onUnlock, shake],
  )

  const press = useCallback(
    (d: string) => {
      if (busy || locked || codeRef.current.length >= LENGTH) return
      const next = codeRef.current + d
      setBoth(next)
      if (next.length === LENGTH) void submit(next)
    },
    [busy, locked, submit],
  )

  const back = useCallback(() => {
    if (!busy && codeRef.current.length < LENGTH) setBoth(codeRef.current.slice(0, -1))
  }, [busy])

  // 电脑键盘
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [press, back])

  return (
    <div ref={rootRef} className={`fixed inset-0 z-[1000] overflow-hidden bg-neutral-600 text-white select-none dark:bg-neutral-950 ${leaving ? 'pointer-events-none' : ''}`} style={{ willChange: leaving ? 'transform' : undefined }}>
      {/* 背景:后端给的是缩得很小的图,这里再放大、模糊;没取到就停在灰底 */}
      <img
        decoding="async"
        src={wallpaperUrl}
        alt=""
        aria-hidden
        onLoad={() => setBgReady(true)}
        className={`absolute inset-0 h-full w-full scale-125 object-cover blur-2xl transition-opacity duration-300 ${bgReady ? 'opacity-100' : 'opacity-0'}`}
      />
      {/* 深色模式:照 iOS 深色锁屏,背景压得很暗,按键更暗、带一圈细边 */}
      <div className="absolute inset-0 bg-black/25 dark:bg-black/75" />

      <div
        className="relative mx-auto flex h-full max-h-[860px] w-full max-w-[400px] flex-col items-center"
        style={{ paddingTop: 'calc(env(safe-area-inset-top) + 72px)', paddingBottom: 'calc(env(safe-area-inset-bottom) + 28px)' }}
      >
        <div className="text-[20px] leading-6 font-medium">{locked ? 'Unavailable' : 'Enter Passcode'}</div>
        <div className="mt-1 h-5 text-[15px] leading-5 text-white/85">{locked ? retryText(lockedUntil! - now) : ''}</div>
        <div ref={dotsRef} className="mt-4 flex gap-[22px]">
          {Array.from({ length: LENGTH }, (_, i) => (
            <span key={i} className={`h-[13px] w-[13px] rounded-full border-[1.5px] border-white transition-colors duration-75 ${i < code.length ? 'bg-white' : ''}`} />
          ))}
        </div>

        <div className="mt-[64px] grid grid-cols-3 gap-x-[24px] gap-y-[16px]">
          {KEYS.map(([d, l]) => (
            <Key key={d} digit={d} letters={l} disabled={locked} onPress={press} />
          ))}
          <span />
          <Key digit="0" letters="" disabled={locked} onPress={press} />
          <span />
        </div>

        <div className="mt-auto flex w-[282px] justify-end">
          {/* 只在输了数字时有 Delete(没有 Cancel);不显示时也占着位置,上面不跳 */}
          <button type="button" onClick={back} className={`h-11 px-1 text-[17px] text-white ${code.length > 0 ? '' : 'invisible'}`}>
            Delete
          </button>
        </div>
      </div>
    </div>
  )
}
