// 访问口令(后端没设 PASSCODE 时 enabled = false,网页和以前一样直接打开,见 api/src/auth.ts)

const BASE = import.meta.env.VITE_API_BASE ?? ''

/** 任何接口回 401(会话过期)时发这个事件,AuthGate 收到就盖上锁屏 */
export const AUTH_REQUIRED_EVENT = 'pg:auth-required'
export const notifyAuthRequired = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT))
}

export type AuthStatus = { enabled: boolean; authed: boolean; lockedUntil?: number | null }

export async function authStatus(): Promise<AuthStatus> {
  const res = await fetch(`${BASE}/api/auth/status`, { cache: 'no-store' })
  const data = await res.json()
  if (!res.ok || !data?.success) throw new Error(`status ${res.status}`)
  return data
}

/** 输口令:ok = 对了(cookie 已下发);否则 lockedUntil = 锁到什么时候(没锁为 null) */
export async function login(passcode: string): Promise<{ ok: boolean; lockedUntil: number | null }> {
  const res = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode }) })
  const data = await res.json().catch(() => null)
  return { ok: res.ok && !!data?.success, lockedUntil: typeof data?.lockedUntil === 'number' ? data.lockedUntil : null }
}

export const wallpaperUrl = `${BASE}/api/auth/wallpaper`
