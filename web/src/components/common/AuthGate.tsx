import { useEffect, useRef, useState, type ReactNode } from 'react'
import { App as KonstaApp } from 'konsta/react'
import { AUTH_REQUIRED_EVENT, authStatus, wallpaperUrl } from '../../api/auth'
import LockScreen from './LockScreen'

/**
 * 访问口令的门:启动时问后端开没开口令、登录没有。
 * - 没开(或已登录):直接显示网页,和以前一样
 * - 没登录:只显示锁屏,输对了再显示网页
 * - 用着用着会话过期(某个接口回 401):盖上锁屏,输对后整页重新加载
 * onReady:网页真正打开时调一次(后台照片分析等要等登录后才启动)
 */
/** 上次打开时已经能进(登录了,或者没开口令):这次先直接打开,后台再问;会话 30 天、用着会续,很少过期 */
const OK_KEY = 'auth.ok'
const wasOk = () => {
  try {
    return localStorage.getItem(OK_KEY) === '1'
  } catch {
    return false
  }
}
const rememberOk = (ok: boolean) => {
  try {
    if (ok) localStorage.setItem(OK_KEY, '1')
    else localStorage.removeItem(OK_KEY)
  } catch {}
}

export default function AuthGate({ children, onReady }: { children: ReactNode; onReady?: () => void }) {
  // unlocking:刚输对,照片库已经挂上,锁屏正往上滑走(滑完才算 open)
  // 上次能进:不等后端,一开始就是 open(照片和数据马上开始取,不先黑一下);后端说没登录就盖上锁屏
  const [state, setState] = useState<'checking' | 'open' | 'locked' | 'unlocking'>(() => (wasOk() ? 'open' : 'checking'))
  const [lockedUntil, setLockedUntil] = useState<number | null>(null)
  const [expired, setExpired] = useState(false)
  const ready = useRef(false)

  useEffect(() => {
    // 锁屏背景和口令状态一起取:要锁屏的话等背景图到了(最多等 1.5 秒)再和数字键一起出来,不先出灰底再换
    const bg = new Image()
    bg.src = wallpaperUrl
    const bgLoaded = Promise.race([bg.decode().catch(() => {}), new Promise((r) => setTimeout(r, 1500))])
    const optimistic = wasOk()
    authStatus()
      .then(async (s) => {
        rememberOk(s.authed)
        if (!s.authed && !optimistic) await bgLoaded // 已经打开着的话立刻盖上,不等背景图
        setLockedUntil(s.lockedUntil ?? null)
        if (optimistic && !s.authed) setExpired(true) // 已经打开了:盖上锁屏,输对后整页重新加载
        else setState(s.authed ? 'open' : 'locked')
      })
      // 问不到(网络、旧后端)就照常打开;真要口令的话接口会回 401,下面会盖上锁屏
      .catch(() => setState('open'))
  }, [])

  useEffect(() => {
    if (state !== 'open' || ready.current) return
    ready.current = true
    onReady?.()
  }, [state, onReady])

  useEffect(() => {
    const onExpired = () => {
      rememberOk(false)
      setExpired(true)
    }
    window.addEventListener(AUTH_REQUIRED_EVENT, onExpired)
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onExpired)
  }, [])

  const lock = (onUnlock: () => void, leaving = false) => (
    <KonstaApp theme="ios" safeAreas>
      <LockScreen initialLockedUntil={lockedUntil} onUnlock={onUnlock} leaving={leaving} onGone={() => setState('open')} />
    </KonstaApp>
  )

  if (state === 'checking') return null
  // 锁屏在 locked → unlocking 时位置不变(还是第二个),不会重新挂载:圆点保持填满、背景图不会重新淡入
  return (
    <>
      {state !== 'locked' && children}
      {state !== 'open' && lock(() => (rememberOk(true), setState('unlocking')), state === 'unlocking')}
      {expired && lock(() => (rememberOk(true), window.location.reload()))}
    </>
  )
}
