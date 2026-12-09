import { api } from '../../api/client'
import type { Item } from '../../api/types'
import { corsUrl } from '../../lib/corsUrl'

/** 苹果设备(iPhone / iPad / Mac):分享走系统分享栏;其他设备直接下载原文件 */
export const isApple = () => {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  return /iPhone|iPad|iPod|Macintosh/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/** 直接下载原文件(接口返回附件,浏览器会存成原文件名) */
export function downloadOriginal(item: Item) {
  const a = document.createElement('a')
  a.href = api.downloadUrl(item.id, item.kind === 'video' ? 'video' : 'photo')
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

const MIME: Record<string, string> = { heic: 'image/heic', heif: 'image/heif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v' }

// 下好的原文件先留着(最多 3 个):下载太久时浏览器会收回"用户刚点了一下"的许可,不让弹系统分享栏;文件留着,再点一下分享就是立刻的
const fileCache = new Map<string, File>()
export const hasCachedOriginal = (id: string) => fileCache.has(id)

/** 把原文件下载到内存,带进度(0..1;服务器没给长度时不回调)。文件类型按扩展名定,服务器给的 Content-Type 不一定是 image/heic 这种系统认的 */
async function fetchOriginal(item: Item, onProgress?: (p: number) => void): Promise<File> {
  const res = await fetch(api.downloadUrl(item.id, item.kind === 'video' ? 'video' : 'photo'))
  if (!res.ok || !res.body) throw new Error('download failed')
  const total = Number(res.headers.get('Content-Length')) || 0
  const reader = res.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let got = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value as Uint8Array<ArrayBuffer>)
    got += value.length
    if (total) onProgress?.(got / total)
  }
  const name = decodeURIComponent((res.headers.get('Content-Disposition') ?? '').match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? item.id.split('/').pop() ?? 'photo')
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return new File(chunks, name, { type: MIME[ext] ?? res.headers.get('Content-Type') ?? 'application/octet-stream' })
}

/** 把已经在内存里的文件存到设备(不再发请求) */
function saveFile(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}

/**
 * 分享。苹果:下载原文件(HEIC / MOV 原样分享;下载期间 onProgress 回报 0..1),下载完直接调系统分享栏;
 * 系统分享栏拒绝(下载太久、浏览器收回了点按许可)或失败,就把已经下好的文件存到设备。不是苹果就直接下载。
 * onSheet 在系统分享栏即将弹出时调用。用户自己关掉分享栏不算失败,什么都不做。
 */
export async function shareItem(item: Item, onProgress?: (p: number) => void, onSheet?: () => void): Promise<void> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
  if (!isApple() || !nav.share) return downloadOriginal(item)
  let file = fileCache.get(item.id)
  if (!file) {
    try {
      file = await fetchOriginal(item, onProgress)
    } catch {
      return downloadOriginal(item)
    }
    fileCache.set(item.id, file)
    if (fileCache.size > 3) fileCache.delete(fileCache.keys().next().value!)
  }
  onSheet?.()
  try {
    await nav.share({ files: [file] })
  } catch (e) {
    if ((e as Error)?.name !== 'AbortError') saveFile(file)
  }
}

// 最近一次"分享多张"下好的文件:分享失败(下载太久、浏览器收回了点按许可)时留着,再点一次分享就是立刻的;分享成功后清掉,不占内存
let multiCache: { key: string; files: File[] } | null = null
export const hasCachedOriginals = (ids: string[]) => (ids.length === 1 ? hasCachedOriginal(ids[0]) : multiCache?.key === ids.join('|'))

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms))

/**
 * 分享多张(相册里 Select 之后)。逻辑和 shareItem 一样:
 * 苹果:把每张的原文件下载到内存(onProgress 报告整体进度 0..1),下载完一次交给系统分享栏;系统分享栏拒绝或失败,就把已经下好的文件逐个存到设备。
 * 不是苹果:逐个下载原文件。只选一张就直接走 shareItem。用户自己关掉分享栏不算失败
 */
export async function shareItems(items: Item[], onProgress?: (p: number) => void, onSheet?: () => void): Promise<void> {
  if (items.length === 0) return
  if (items.length === 1) return shareItem(items[0], onProgress, onSheet)
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
  const downloadAll = async () => {
    for (const it of items) {
      downloadOriginal(it)
      await sleep(400) // 浏览器一次性触发很多个下载会拦掉后面的,隔开一点
    }
  }
  if (!isApple() || !nav.share) return downloadAll()
  const key = items.map((i) => i.id).join('|')
  let files = multiCache?.key === key ? multiCache.files : null
  if (!files) {
    try {
      const out: File[] = []
      for (let i = 0; i < items.length; i++) {
        out.push(fileCache.get(items[i].id) ?? (await fetchOriginal(items[i], (p) => onProgress?.((i + p) / items.length))))
        onProgress?.((i + 1) / items.length)
      }
      files = out
      multiCache = { key, files }
    } catch {
      return downloadAll()
    }
  }
  onSheet?.()
  try {
    if (nav.canShare && !nav.canShare({ files })) throw new Error('unsupported')
    await nav.share({ files })
    multiCache = null
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') return
    for (const f of files) {
      saveFile(f)
      await sleep(300)
    }
  }
}

/** 复制照片到剪贴板(PNG)。视频不支持。Safari 要求在点击的同一个手势里创建 ClipboardItem,所以传 Promise 进去 */
export async function copyImage(item: Item): Promise<void> {
  if (item.kind === 'video') throw new Error('Videos can’t be copied')
  const toPng = async () => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = corsUrl(item.preview)
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    canvas.getContext('2d')!.drawImage(img, 0, 0)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Copy failed'))), 'image/png'))
  }
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') throw new Error('Copy isn’t supported here')
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPng() })])
}

/**
 * 轻触觉反馈。安卓用 vibrate;iPhone 的 Safari 不支持 vibrate,但点击一个 switch 样式的 checkbox 会有系统触觉(Safari 17.4+),借这个。
 * 不支持的设备静默忽略。
 */
export function haptic() {
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(8)
      return
    }
    const label = document.createElement('label')
    label.setAttribute('aria-hidden', 'true')
    label.style.cssText = 'position:fixed;left:-100px;top:-100px;opacity:0;pointer-events:none'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.setAttribute('switch', '')
    label.appendChild(input)
    document.body.appendChild(label)
    label.click()
    label.remove()
  } catch {}
}

// ---- 拖动预览栏时的"嗒"声 ----
let audio: AudioContext | null = null
/** 在用户手势(按下)里调用一次:创建 / 唤醒音频,浏览器不允许没有手势时出声 */
export function primeTick() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    audio ??= new Ctx()
    if (audio.state === 'suspended') void audio.resume()
  } catch {}
}
/** 切到下一张的反馈:触觉 + 一声很短的"嗒"(约 25 毫秒的衰减正弦,音量很小)。iPhone 开着静音键时网页音频不出声,只剩触觉 */
export function tick() {
  haptic()
  try {
    if (!audio || audio.state !== 'running') return
    const t = audio.currentTime
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(2400, t)
    osc.frequency.exponentialRampToValueAtTime(1500, t + 0.025)
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.18, t + 0.002)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.03)
    osc.connect(gain).connect(audio.destination)
    osc.start(t)
    osc.stop(t + 0.04)
  } catch {}
}
