#!/usr/bin/env node
// 一键部署 / 更新到 Cloudflare(GitHub Actions 和本机都用这个)。可以反复跑:已经有的资源不重建,只补缺的、改不一样的。
//
//   node scripts/setup.mjs            真的做
//   node scripts/setup.mjs --dry-run  只读,打印要做什么
//   node scripts/setup.mjs --skip-build  不重新构建前端(web/dist 已经有了)
//
// 做的事(按顺序):
//   1. 找到 / 建好 D1 数据库、R2 桶、队列和死信队列
//   2. 按 api/wrangler.template.jsonc 生成 api/wrangler.jsonc(填上数据库 id、桶名、队列名、域名、vars)
//   3. 应用数据库迁移(新库从 0001 建到最新,原型数据也一起写进去)
//   4. 设置 Worker 的 secrets(口令、会话密钥、上传 / 管理 token;会话密钥没有就自动生成一个)
//   5. 构建前端、部署 Worker(绑定自定义域名,没有域名就用 workers.dev)
//   6. R2 事件通知:Photos/ 下新建、删除文件 → 队列(照片上传到 R2 后一分钟内自动入库)
//   7. R2 的 CORS(只有设了 R2_PUBLIC_URL 才需要)
//   8. WAF(设了 SITE_DOMAIN 才做):口令登录限速;开了口令时,没带凭证的 /api/admin/* 在边缘直接拦掉
//
// 设置都从环境变量读(GitHub Actions 里是仓库的 Secrets / Variables,见 README 的"部署"):
//   CLOUDFLARE_API_TOKEN(必填)  CLOUDFLARE_ACCOUNT_ID(账号下只有一个时可以不填)
//   SITE_DOMAIN  WORKER_NAME  D1_NAME  R2_BUCKET  R2_LOCATION  QUEUE_NAME  DLQ_NAME
//   TZ_OFFSET_MINUTES  GEO_CONTACT  R2_PUBLIC_URL  LOCK_WALLPAPER          (Worker 的 vars)
//   PASSCODE  SESSION_SECRET  UPLOAD_TOKEN  ADMIN_TOKEN                    (Worker 的 secrets)

import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const API = join(ROOT, 'api')
const WEB = join(ROOT, 'web')
const DRY = process.argv.includes('--dry-run')
const SKIP_BUILD = process.argv.includes('--skip-build')
const PREFIX = 'Photos/' // 和 api/src/media.ts 的 CONFIG.R2_PREFIX 一样
const WAF_TAG = '[photogallery]' // WAF 规则描述的前缀:重跑时只替换带这个前缀的,不动你自己的规则

const env = (k, d = '') => (process.env[k] ?? '').trim() || d
const TOKEN = env('CLOUDFLARE_API_TOKEN')
const WORKER = env('WORKER_NAME', 'photogallery')
const D1_NAME = env('D1_NAME', `${WORKER}_d1`)
const BUCKET = env('R2_BUCKET', WORKER)
const QUEUE = env('QUEUE_NAME', `${WORKER}-queue`)
const DLQ = env('DLQ_NAME', `${WORKER}-dlq`)
const DOMAIN = env('SITE_DOMAIN').replace(/^https?:\/\//, '').replace(/\/.*$/, '')
const R2_PUBLIC_URL = env('R2_PUBLIC_URL').replace(/\/+$/, '')

const log = (...a) => console.log(...a)
const step = (s) => log(`\n▶ ${s}`)
const warn = (s) => console.log(`::warning::${s}`)
const did = (s) => log(`  ${DRY ? '(dry-run,不做)' : '✓'} ${s}`)

if (!TOKEN) {
  console.error('缺 CLOUDFLARE_API_TOKEN(权限见 README 的"部署")')
  process.exit(1)
}

// ---------- Cloudflare API ----------

async function cf(method, path, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json.success === false) {
    const err = new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json.errors ?? json).slice(0, 400)}`)
    err.status = res.status
    throw err
  }
  return json
}
const write = async (method, path, body) => (DRY ? { result: {} } : cf(method, path, body))

/** 跑 wrangler(在 api 目录,用 api/node_modules 里的那个) */
function wrangler(args, { capture = false, input } = {}) {
  const bin = join(API, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler')
  const childEnv = { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, WRANGLER_SEND_METRICS: 'false' }
  if (capture) return execFileSync(bin, args, { cwd: API, env: childEnv, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] })
  const r = spawnSync(bin, args, { cwd: API, env: childEnv, stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`wrangler ${args.join(' ')} 失败(退出码 ${r.status})`)
  return ''
}

// ---------- 0. 账号 ----------

step('账号')
let ACCOUNT = env('CLOUDFLARE_ACCOUNT_ID')
if (!ACCOUNT) {
  const accounts = (await cf('GET', '/accounts?per_page=50')).result
  if (accounts.length !== 1) {
    console.error(`这个 token 能看到 ${accounts.length} 个账号,请设置 CLOUDFLARE_ACCOUNT_ID:\n${accounts.map((a) => `  ${a.id}  ${a.name}`).join('\n')}`)
    process.exit(1)
  }
  ACCOUNT = accounts[0].id
}
log(`  账号 ${ACCOUNT}`)
const A = `/accounts/${ACCOUNT}`

// ---------- 1. 资源 ----------

step(`D1 数据库 ${D1_NAME}`)
let d1 = (await cf('GET', `${A}/d1/database?name=${encodeURIComponent(D1_NAME)}`)).result.find((d) => d.name === D1_NAME)
if (d1) log(`  已有 ${d1.uuid}`)
else {
  d1 = (await write('POST', `${A}/d1/database`, { name: D1_NAME })).result
  did(`新建 ${d1.uuid ?? ''}`)
}

step(`R2 桶 ${BUCKET}`)
try {
  await cf('GET', `${A}/r2/buckets/${BUCKET}`)
  log('  已有')
} catch (e) {
  if (e.status !== 404) throw e
  await write('POST', `${A}/r2/buckets`, { name: BUCKET, ...(env('R2_LOCATION') ? { locationHint: env('R2_LOCATION') } : {}) })
  did('新建')
}

step(`队列 ${QUEUE}、死信队列 ${DLQ}`)
const listQueues = async () => {
  const out = []
  for (let page = 1; ; page++) {
    const r = await cf('GET', `${A}/queues?per_page=100&page=${page}`)
    out.push(...r.result)
    if (r.result.length < 100) return out
  }
}
const queues = await listQueues()
const queueIds = {}
for (const name of [QUEUE, DLQ]) {
  const q = queues.find((x) => x.queue_name === name)
  if (q) {
    queueIds[name] = q.queue_id
    log(`  ${name} 已有`)
  } else {
    queueIds[name] = (await write('POST', `${A}/queues`, { queue_name: name })).result.queue_id
    did(`新建 ${name}`)
  }
}

// ---------- 2. wrangler.jsonc ----------

step('生成 api/wrangler.jsonc')
const template = readFileSync(join(API, 'wrangler.template.jsonc'), 'utf8')
const conf = JSON.parse(template.replace(/^\s*\/\/.*$/gm, ''))
conf.name = WORKER
Object.assign(conf.d1_databases[0], { database_name: D1_NAME, database_id: d1.uuid ?? '00000000-0000-0000-0000-000000000000' })
conf.r2_buckets[0].bucket_name = BUCKET
conf.queues.producers[0].queue = QUEUE
Object.assign(conf.queues.consumers[0], { queue: QUEUE, dead_letter_queue: DLQ })
if (DOMAIN) conf.routes = [{ pattern: DOMAIN, custom_domain: true }]
else conf.workers_dev = true
for (const k of ['TZ_OFFSET_MINUTES', 'GEO_CONTACT', 'R2_PUBLIC_URL', 'LOCK_WALLPAPER']) if (env(k)) conf.vars[k] = env(k)
const generated = `// 由 scripts/setup.mjs 按 wrangler.template.jsonc 生成,不要手改(改模板或设置后重跑 setup)\n${JSON.stringify(conf, null, 2)}\n`
if (!DRY) writeFileSync(join(API, 'wrangler.jsonc'), generated)
did(`${DOMAIN ? `域名 ${DOMAIN}` : 'workers.dev'};vars: ${Object.keys(conf.vars).join(', ') || '无'}`)

// ---------- 3. 迁移 ----------

step('数据库迁移')
if (DRY) did('wrangler d1 migrations apply --remote')
else wrangler(['d1', 'migrations', 'apply', D1_NAME, '--remote'])

// ---------- 4. secrets ----------

step('Worker secrets')
let existing = []
try {
  existing = JSON.parse(wrangler(['secret', 'list', '--format', 'json'], { capture: true })).map((s) => s.name)
} catch {
  existing = [] // Worker 还没部署过
}
const secrets = {}
for (const k of ['PASSCODE', 'SESSION_SECRET', 'UPLOAD_TOKEN', 'ADMIN_TOKEN']) if (env(k)) secrets[k] = env(k)
const passcodeOn = !!secrets.PASSCODE || existing.includes('PASSCODE')
if (passcodeOn && !secrets.SESSION_SECRET && !existing.includes('SESSION_SECRET')) secrets.SESSION_SECRET = randomBytes(32).toString('base64url')
if (secrets.PASSCODE && !/^\d{6}$/.test(secrets.PASSCODE)) warn('PASSCODE 建议是 6 位数字(锁屏页是数字键盘)')
if (!passcodeOn) warn('没有设置 PASSCODE:网站不需要登录,谁打开都能看到全部照片。建议在仓库 Secrets 里加 PASSCODE')
if (Object.keys(secrets).length) {
  // 先设 secrets 再部署:第一次部署时口令已经生效,不会有一段没锁的时间
  if (DRY) did(`设置 ${Object.keys(secrets).join(', ')}`)
  else {
    const dir = mkdtempSync(join(tmpdir(), 'pg-secrets-'))
    const file = join(dir, 'secrets.json')
    try {
      writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 })
      wrangler(['secret', 'bulk', file])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    did(`设置 ${Object.keys(secrets).join(', ')}`)
  }
} else log(`  没有要改的(已有:${existing.join(', ') || '无'})`)

// ---------- 5. 构建、部署 ----------

step('构建前端')
if (SKIP_BUILD && existsSync(join(WEB, 'dist', 'index.html'))) log('  跳过(--skip-build)')
else if (DRY) did('npm --prefix web run build')
else {
  const r = spawnSync('npm', ['--prefix', WEB, 'run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) throw new Error('前端构建失败')
}

step('部署 Worker')
if (DRY) did('wrangler deploy --minify')
else wrangler(['deploy', '--minify'])

// ---------- 6. R2 事件通知 ----------

step('R2 事件通知 → 队列')
const ACTIONS = ['PutObject', 'CopyObject', 'CompleteMultipartUpload', 'DeleteObject', 'LifecycleDeletion']
let notif = []
try {
  notif = (await cf('GET', `${A}/event_notifications/r2/${BUCKET}/configuration`)).result?.queues ?? []
} catch (e) {
  if (e.status !== 404) throw e
}
const mine = notif.find((q) => q.queueId === queueIds[QUEUE] || q.queueName === QUEUE)
const covered = mine?.rules?.some((r) => (r.prefix ?? '') === PREFIX && ACTIONS.every((a) => r.actions?.includes(a)))
if (covered) log('  已有')
else {
  await write('PUT', `${A}/event_notifications/r2/${BUCKET}/configuration/queues/${queueIds[QUEUE]}`, { rules: [{ prefix: PREFIX, actions: ACTIONS, description: 'photogallery: 新文件入库、删文件清理' }] })
  did(`${PREFIX} 的 ${ACTIONS.join(', ')} → ${QUEUE}`)
}

// ---------- 7. CORS ----------

step('R2 CORS')
if (R2_PUBLIC_URL && !passcodeOn) {
  const origins = [DOMAIN ? `https://${DOMAIN}` : null, 'http://localhost:5173'].filter(Boolean)
  await write('PUT', `${A}/r2/buckets/${BUCKET}/cors`, { rules: [{ allowed: { origins, methods: ['GET', 'HEAD'] }, maxAgeSeconds: 86400 }] })
  did(`允许 ${origins.join(', ')} 读(GET、HEAD)`)
} else {
  log('  不需要:照片走同源的 /media/')
  if (R2_PUBLIC_URL && passcodeOn) warn('开了口令却还设了 R2_PUBLIC_URL:网页不会用它,但只要桶还绑着公开域名,知道地址的人就能绕过口令直接打开原图。建议在 R2 桶设置里把公开域名关掉')
}

// ---------- 8. WAF ----------

step('WAF')
if (!DOMAIN) log('  跳过:没有设置 SITE_DOMAIN(workers.dev 上不能配 WAF)')
else {
  try {
    const parts = DOMAIN.split('.')
    let zone = null
    for (let i = 0; i < parts.length - 1 && !zone; i++) zone = (await cf('GET', `/zones?name=${parts.slice(i).join('.')}&account.id=${ACCOUNT}`)).result[0] ?? null
    if (!zone) throw new Error(`账号下找不到 ${DOMAIN} 所在的域(zone)`)
    const host = `http.host eq "${DOMAIN}"`
    const rules = {
      // 免费计划:1 条限速规则,窗口 10 秒。口令本身还有按 IP 的错误次数锁定(auth.ts),这里挡的是刷请求
      http_ratelimit: [
        {
          description: `${WAF_TAG} 口令登录限速`,
          expression: `(${host} and http.request.uri.path eq "/api/auth/login")`,
          action: 'block',
          ratelimit: { characteristics: ['cf.colo.id', 'ip.src'], period: 10, requests_per_period: 5, mitigation_timeout: 10 },
        },
      ],
      // 开了口令时:/api/admin/* 既没带 Authorization 头、也没带登录 cookie 的,在边缘就拦掉(不进 Worker,不算请求数)
      http_request_firewall_custom: passcodeOn
        ? [
            {
              description: `${WAF_TAG} 没带凭证的管理接口`,
              expression: `(${host} and starts_with(http.request.uri.path, "/api/admin/") and not any(lower(http.request.headers.names[*])[*] eq "authorization") and not http.cookie contains "__Host-pg_session=")`,
              action: 'block',
            },
          ]
        : [],
    }
    for (const [phase, ours] of Object.entries(rules)) {
      let current = []
      try {
        current = (await cf('GET', `/zones/${zone.id}/rulesets/phases/${phase}/entrypoint`)).result.rules ?? []
      } catch (e) {
        if (e.status !== 404) throw e
      }
      const keep = current.filter((r) => !(r.description ?? '').startsWith(WAF_TAG)).map(({ version, last_updated, ref, ...r }) => r)
      const same = JSON.stringify(current.filter((r) => (r.description ?? '').startsWith(WAF_TAG)).map((r) => [r.description, r.expression, r.action])) === JSON.stringify(ours.map((r) => [r.description, r.expression, r.action]))
      if (same) {
        log(`  ${phase}:已经是最新的`)
        continue
      }
      try {
        await write('PUT', `/zones/${zone.id}/rulesets/phases/${phase}/entrypoint`, { rules: [...keep, ...ours] })
        did(`${phase}:${ours.length ? ours.map((r) => r.description).join('、') : '去掉本项目的规则'}`)
      } catch (e) {
        warn(`${phase} 没配上(免费计划规则数用完了?):${e.message}`)
      }
    }
  } catch (e) {
    warn(`WAF 没配上:${e.message}。token 要有 Zone → Zone WAF: Edit 和 Zone: Read;不配也能用`)
  }
}

// ---------- 完成 ----------

let url = DOMAIN ? `https://${DOMAIN}` : null
if (!url) {
  const sub = await cf('GET', `${A}/workers/subdomain`).catch(() => null)
  url = sub?.result?.subdomain ? `https://${WORKER}.${sub.result.subdomain}.workers.dev` : '(workers.dev 地址见 Cloudflare 后台)'
}
log(`\n✔ 完成${DRY ? '(dry-run,什么都没改)' : ''}:${url}`)
if (!DRY && secrets.SESSION_SECRET && !env('SESSION_SECRET')) log('  会话密钥是自动生成的,存在 Worker 的 secrets 里;以后重跑不会换掉它(换了所有人都要重新输口令)')
