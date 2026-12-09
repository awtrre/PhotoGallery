import { useEffect, useRef, useState, type ReactNode } from 'react'
import { App as KonstaApp } from 'konsta/react'
import { AUTH_REQUIRED_EVENT, authStatus } from '../../api/auth'
import LockScreen from './LockScreen'

/**
 * 访问口令的门:启动时问后端开没开口令、登录没有。
 * - 没开(或已登录):直接显示网页,和以前一样
 * - 没登录:只显示锁屏,输对了再显示网页
 * - 用着用着会话过期(某个接口回 401):盖上锁屏,输对后整页重新加载
 * onReady:网页真正打开时调一次(后台照片分析等要等登录后才启动)
 */
export default function AuthGate({ children, onReady }: { children: ReactNode; onReady?: () => void }) {
  const [state, setState] = useState<'checking' | 'open' | 'locked'>('checking')
  const [lockedUntil, setLockedUntil] = useState<number | null>(null)
  const [expired, setExpired] = useState(false)
  const ready = useRef(false)

  useEffect(() => {
    authStatus()
      .then((s) => {
        setLockedUntil(s.lockedUntil ?? null)
        setState(s.authed ? 'open' : 'locked')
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
    const onExpired = () => setExpired(true)
    window.addEventListener(AUTH_REQUIRED_EVENT, onExpired)
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onExpired)
  }, [])

  const lock = (onUnlock: () => void) => (
    <KonstaApp theme="ios" safeAreas>
      <LockScreen initialLockedUntil={lockedUntil} onUnlock={onUnlock} />
    </KonstaApp>
  )

  if (state === 'checking') return null
  if (state === 'locked') return lock(() => setState('open'))
  return (
    <>
      {children}
      {expired && lock(() => window.location.reload())}
    </>
  )
}
