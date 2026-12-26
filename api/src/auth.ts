/// <reference types="@cloudflare/workers-types" />

// 访问口令(可选)。
// - 没设 PASSCODE:和以前一样,不做任何鉴权,照片走 R2 公开域名。
// - 设了 PASSCODE(必须同时设 SESSION_SECRET):网页先在锁屏页输口令,换一个签名 cookie;
//   除 /api/auth/* 外的 /api/* 和 /media/* 都要这个 cookie。照片改由 /media/<key> 从 R2 读出来给(不再给公开域名的地址)。
//   iOS 快捷指令这类不能登录的,用请求头 Authorization: Bearer <UPLOAD_TOKEN> 上传(只能上传);
//   桌面小组件用 Authorization: Bearer <WIDGET_TOKEN> 取随机一张精选(只有这一个接口);
//   /api/admin/* 另外认 Authorization: Bearer <ADMIN_TOKEN>(curl 用)。这些 token 都不设就只认 cookie。
// 这些都用 `wrangler secret put <名字>` 设置,不写进代码库。

import type { Context, Hono, MiddlewareHandler } from 'hono'
import { CONFIG, derivedKeys, isVideoKey } from './media'

export type AuthEnv = {
  photogallery_d1: D1Database
  R2_BUCKET: R2Bucket
  IMAGES?: ImagesBinding
  PASSCODE?: string
  SESSION_SECRET?: string
  UPLOAD_TOKEN?: string
  ADMIN_TOKEN?: string
  WIDGET_TOKEN?: string
  /** 锁屏背景用哪张照片(资产 id);不设就用最近一张精选 */
  LOCK_WALLPAPER?: string
}

type C = Context<{ Bindings: AuthEnv }>

const COOKIE = '__Host-pg_session'
const SESSION_DAYS = 30 // 会话有效期
const RENEW_DAYS = 15 // 剩不到这么多天时自动换一张新的(用着就一直不过期)
const DAY_MS = 86400000
/** 连续输错第 n 次后锁多久(学 iPhone):前 4 次不锁,第 5 次 1 分钟、第 6 次 5 分钟、第 7 次 15 分钟,之后每次 1 小时 */
const LOCK_STEPS_MS = [60_000, 300_000, 900_000, 3_600_000]
const FREE_TRIES = 4
const FAILS_FORGET_MS = DAY_MS // 这么久没再输错,次数清零

/** 开没开口令 */
export const authEnabled = (env: Partial<AuthEnv>) => !!env.PASSCODE

const enc = new TextEncoder()

const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

async function hmac(secret: string, msg: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', key, enc.encode(msg))
}

/** 定长比较两个字符串(先各自 HMAC 成 32 字节再比,长度不同也不会提前返回) */
async function sameSecret(secret: string, a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([hmac(secret, a), hmac(secret, b)])
  return crypto.subtle.timingSafeEqual(x, y)
}

// ---------------------------------------------------------------------------
// 会话 cookie:值是 "过期时间.签名",不查库
// ---------------------------------------------------------------------------

async function makeSession(secret: string): Promise<string> {
  const exp = Date.now() + SESSION_DAYS * DAY_MS
  return `${exp}.${b64url(await hmac(secret, `v1.${exp}`))}`
}

/** cookie 有效就返回过期时间,否则 null */
async function readSession(c: C): Promise<number | null> {
  const secret = c.env.SESSION_SECRET
  if (!secret) return null
  const raw = (c.req.header('Cookie') ?? '')
    .split(/;\s*/)
    .find((p) => p.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1)
  const m = raw?.match(/^(\d{10,16})\.([A-Za-z0-9_-]{43})$/)
  if (!m) return null
  const exp = Number(m[1])
  if (!(exp > Date.now())) return null
  return (await sameSecret(secret, m[2], b64url(await hmac(secret, `v1.${exp}`)))) ? exp : null
}

const sessionCookie = (value: string) => `${COOKIE}=${value}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`

/** Authorization: Bearer <token> 是否等于配置的 token(没配置就一律 false) */
async function bearerIs(c: C, token: string | undefined): Promise<boolean> {
  const got = c.req.header('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  return !!token && !!got && sameSecret(token, got, token)
}

// ---------------------------------------------------------------------------
// 中间件:挂在 /api/* 和 /media/* 上
// ---------------------------------------------------------------------------

const isUploadRoute = (c: C) => c.req.method === 'POST' && (c.req.path === '/api/upload' || c.req.path === '/api/upload/zip')

export const requireAuth: MiddlewareHandler<{ Bindings: AuthEnv }> = async (c, next) => {
  if (!authEnabled(c.env)) return next()
  if (c.req.path.startsWith('/api/auth/')) return next()
  if (!c.env.SESSION_SECRET) return c.json({ success: false, error: 'PASSCODE is set but SESSION_SECRET is missing' }, 500)
  const exp = await readSession(c)
  if (exp) {
    await next()
    // 用着就续期:剩不到 RENEW_DAYS 天时换一张新的
    if (exp - Date.now() < RENEW_DAYS * DAY_MS) {
      const res = new Response(c.res.body, c.res)
      res.headers.append('Set-Cookie', sessionCookie(await makeSession(c.env.SESSION_SECRET)))
      c.res = res
    }
    return
  }
  if (isUploadRoute(c) && (await bearerIs(c, c.env.UPLOAD_TOKEN))) return next()
  if (c.req.path.startsWith('/api/admin/') && (await bearerIs(c, c.env.ADMIN_TOKEN))) return next()
  if (c.req.method === 'GET' && c.req.path === '/api/widget/featured' && (await bearerIs(c, c.env.WIDGET_TOKEN))) return next()
  return c.json({ success: false, error: 'Passcode required' }, 401)
}

// ---------------------------------------------------------------------------
// 登录和失败锁定
// ---------------------------------------------------------------------------

/** 按来源计数:IPv4 用整个地址,IPv6 用前 64 位(一个用户手里通常有整段 /64,按单个地址算等于没限) */
function clientKey(c: C): string {
  const ip = c.req.header('CF-Connecting-IP') ?? 'unknown'
  if (!ip.includes(':')) return ip
  const parts = ip.split('::')
  const head = parts[0].split(':').filter(Boolean)
  const tail = parts.length > 1 ? parts[1].split(':').filter(Boolean) : []
  const full = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail]
  return full.slice(0, 4).map((h) => h.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

const lockFor = (fails: number) => (fails <= FREE_TRIES ? 0 : LOCK_STEPS_MS[Math.min(fails - FREE_TRIES, LOCK_STEPS_MS.length) - 1])

/**
 * 先记一次尝试再核对口令(一条 SQL,D1 单写,是原子的):
 * - 正锁着:不更新、不返回行 → 拒绝,口令根本不比对
 * - 没锁:次数 +1(上次输错已过 FAILS_FORGET_MS 的从 1 算),到了要锁的次数就先把锁加上;输对了再整行删掉。
 *   这样同时发一堆请求也只有锁之前那几次能被比对
 */
async function takeAttempt(db: D1Database, key: string, now: number): Promise<{ ok: true; fails: number; lockedUntil: number } | { ok: false; lockedUntil: number }> {
  const next = `CASE WHEN auth_attempts.updated_at < ?2 - ${FAILS_FORGET_MS} THEN 1 ELSE auth_attempts.fails + 1 END`
  const lockCase = `CASE ${LOCK_STEPS_MS.map((ms, i) => `WHEN ${next} = ${FREE_TRIES + 1 + i} THEN ?2 + ${ms}`).join(' ')} WHEN ${next} > ${FREE_TRIES + LOCK_STEPS_MS.length} THEN ?2 + ${LOCK_STEPS_MS[LOCK_STEPS_MS.length - 1]} ELSE 0 END`
  const row = await db
    .prepare(
      `INSERT INTO auth_attempts (ip, fails, locked_until, updated_at) VALUES (?1, 1, 0, ?2)
       ON CONFLICT(ip) DO UPDATE SET fails = ${next}, locked_until = ${lockCase}, updated_at = ?2
       WHERE auth_attempts.locked_until <= ?2
       RETURNING fails, locked_until`,
    )
    .bind(key, now)
    .first<{ fails: number; locked_until: number }>()
  if (row) return { ok: true, fails: row.fails, lockedUntil: row.locked_until }
  const cur = await db.prepare('SELECT locked_until FROM auth_attempts WHERE ip = ?1').bind(key).first<{ locked_until: number }>()
  return { ok: false, lockedUntil: cur?.locked_until ?? now + LOCK_STEPS_MS[0] }
}

async function lockedUntilOf(db: D1Database, key: string, now: number): Promise<number | null> {
  const row = await db.prepare('SELECT locked_until FROM auth_attempts WHERE ip = ?1').bind(key).first<{ locked_until: number }>()
  return row && row.locked_until > now ? row.locked_until : null
}

/** 注册 /api/auth/* 和 /media/*。要在其他路由之前、requireAuth 之后调用 */
export function authRoutes<E extends { Bindings: AuthEnv }>(hono: Hono<E>) {
  const app = hono as unknown as Hono<{ Bindings: AuthEnv }>
  // 网页启动时问一下:开没开口令、当前登录没有、(没登录时)是不是正锁着
  app.get('/api/auth/status', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!authEnabled(c.env)) return c.json({ success: true, enabled: false, authed: true })
    if (await readSession(c)) return c.json({ success: true, enabled: true, authed: true })
    const lockedUntil = await lockedUntilOf(c.env.photogallery_d1, clientKey(c), Date.now()).catch(() => null)
    return c.json({ success: true, enabled: true, authed: false, lockedUntil })
  })

  // 输口令。body: { passcode }。对了下发 cookie;错了 401(到次数会带 lockedUntil);锁着 429
  app.post('/api/auth/login', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!authEnabled(c.env)) return c.json({ success: true })
    const secret = c.env.SESSION_SECRET
    if (!secret) return c.json({ success: false, error: 'PASSCODE is set but SESSION_SECRET is missing' }, 500)
    const body = await c.req.json().catch(() => null)
    const passcode = typeof body?.passcode === 'string' ? body.passcode : ''
    if (!passcode || passcode.length > 64) return c.json({ success: false, error: 'Passcode required' }, 400)
    const db = c.env.photogallery_d1
    const key = clientKey(c)
    const now = Date.now()
    const t = await takeAttempt(db, key, now)
    if (!t.ok) return c.json({ success: false, error: 'Locked', lockedUntil: t.lockedUntil }, 429)
    if (await sameSecret(secret, passcode, c.env.PASSCODE!)) {
      await db.prepare('DELETE FROM auth_attempts WHERE ip = ?1').bind(key).run()
      c.header('Set-Cookie', sessionCookie(await makeSession(secret)))
      return c.json({ success: true })
    }
    return c.json({ success: false, error: 'Wrong passcode', lockedUntil: t.lockedUntil > now ? t.lockedUntil : null }, 401)
  })

  // 锁屏背景:一张照片缩成很小的图再模糊(看不出内容),登录前也能取;边缘缓存一天
  app.get('/api/auth/wallpaper', async (c) => {
    if (!authEnabled(c.env) || !c.env.IMAGES) return c.body(null, 404)
    const cache = caches.default
    const cacheKey = new Request(new URL('/api/auth/wallpaper', c.req.url).toString())
    const hit = await cache.match(cacheKey)
    if (hit) return hit
    try {
      const id =
        c.env.LOCK_WALLPAPER ||
        (await c.env.photogallery_d1
          .prepare("SELECT f.asset_id AS id FROM featured f JOIN assets a ON a.id = f.asset_id WHERE f.removed = 0 AND a.archived = 0 AND a.kind != 'video' ORDER BY f.added_at DESC LIMIT 1")
          .first<{ id: string }>()
          .then((r) => r?.id))
      if (!id) return c.body(null, 404)
      const obj = await c.env.R2_BUCKET.get(derivedKeys(id).thumb)
      if (!obj) return c.body(null, 404)
      const out = await c.env.IMAGES.input(obj.body).transform({ width: 48, blur: 12 }).output({ format: 'image/webp', quality: 60 })
      const res = new Response(out.image(), { headers: { 'Content-Type': out.contentType(), 'Cache-Control': 'public, max-age=86400' } })
      c.executionCtx.waitUntil(cache.put(cacheKey, res.clone()))
      return res
    } catch (e) {
      console.warn('[锁屏背景]', e)
      return c.body(null, 404)
    }
  })

  // 照片文件:/media/<R2 key>,只给 Photos/ 下的(桶里别的东西读不到)。支持 Range(视频拖动)和 304
  app.get('/media/*', async (c) => {
    let key: string
    try {
      key = c.req.path.slice('/media/'.length).split('/').map(decodeURIComponent).join('/')
    } catch {
      return c.body(null, 400)
    }
    if (!key.startsWith(CONFIG.R2_PREFIX) || key.startsWith(CONFIG.INBOX_PREFIX) || key.split('/').some((s) => s === '..' || s === '.' || s === '')) return c.body(null, 404)
    const headers = c.req.raw.headers
    const obj = await c.env.R2_BUCKET.get(key, { range: headers, onlyIf: headers })
    if (!obj) return c.body(null, 404)
    const h = new Headers()
    obj.writeHttpMetadata(h)
    h.set('ETag', obj.httpEtag)
    h.set('Accept-Ranges', 'bytes')
    // 对象自己带了缓存期限(视频截帧做的临时封面 5 分钟)就照它,否则浏览器缓存 30 天;private:不让中间的共享缓存存
    const own = obj.httpMetadata?.cacheControl?.match(/max-age=(\d+)/)?.[1]
    h.set('Cache-Control', `private, max-age=${own ?? 2592000}`)
    if (!h.has('Content-Type') && isVideoKey(key)) h.set('Content-Type', 'video/mp4')
    if (!('body' in obj)) return new Response(null, { status: 304, headers: h })
    const range = obj.range as { offset?: number; length?: number; suffix?: number } | undefined
    if (range && headers.has('Range')) {
      const offset = range.suffix != null ? obj.size - range.suffix : (range.offset ?? 0)
      const length = range.suffix != null ? range.suffix : (range.length ?? obj.size - offset)
      h.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${obj.size}`)
      h.set('Content-Length', String(length))
      return new Response(obj.body, { status: 206, headers: h })
    }
    h.set('Content-Length', String(obj.size))
    return new Response(obj.body, { status: 200, headers: h })
  })
}
