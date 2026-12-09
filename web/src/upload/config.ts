// 网页上传的转换参数。尺寸和后端一致(架构书第 2 节:thumb 400px、preview 1600px),大小上限和后端 CONFIG 一致。
// 原文件(照片、视频)原样上传,不转换不压缩;浏览器只生成三样东西:缩略图、预览图(都是 WebP)、视频转换后的 MP4。

export const UPLOAD = {
  MAX_BYTES: 100 * 1024 * 1024, // 原文件和转换后 MP4 的大小上限,同 CONFIG.UPLOAD_MAX_BYTES
  COVER_MAX_BYTES: 3 * 1024 * 1024, // 缩略图/预览图上限,同 CONFIG.WEB_COVER_MAX_BYTES

  THUMB_WIDTH: 400, // 网格用,只限宽度,不放大(和后端 width=400,fit=scale-down 一致)
  PREVIEW_WIDTH: 1600, // 查看器用,只限宽度,不放大
  THUMB_QUALITY: 0.75,
  PREVIEW_QUALITY: 0.8,

  // 视频转 MP4(H.264 + AAC):从上往下依次尝试,转出来超过 MAX_BYTES 就换下一档
  VIDEO_LADDER: [
    { maxEdge: 1920, bitrate: 6_000_000 },
    { maxEdge: 1280, bitrate: 3_000_000 },
    { maxEdge: 960, bitrate: 1_500_000 },
  ],
  VIDEO_MIN_BITRATE: 600_000, // 原视频本来码率低时,不为了凑档位去抬高码率,但也不低于这个值
  VIDEO_AUDIO_BITRATE: 128_000,
  VIDEO_REMUX_MAX_BYTES: 30 * 1024 * 1024, // 已经是 H.264、不超尺寸、不超过这个大小的视频,只换封装成 MP4,不重新编码
  COVER_SECOND: 1, // 视频封面取第几秒,同 CONFIG.VIDEO_COVER_SECOND(不足 1 秒取第 0 秒)
}

export type UploadKind = 'photo' | 'video' | 'zip'

const PHOTO_EXT = /\.(heic|heif|jpg|jpeg|png|webp|gif|avif|tif|tiff|dng)$/i
const VIDEO_EXT = /\.(mov|mp4|m4v|avi|webm|mkv|3gp)$/i

/** 按扩展名或类型判断是照片、视频还是 zip;都不是返回 null(和后端 UPLOAD_TYPES 一致) */
export function kindOf(file: File): UploadKind | null {
  if (/\.zip$/i.test(file.name)) return 'zip'
  if (VIDEO_EXT.test(file.name)) return 'video'
  if (PHOTO_EXT.test(file.name)) return 'photo'
  if (/zip/i.test(file.type)) return 'zip'
  if (file.type.startsWith('video/')) return 'video'
  if (file.type.startsWith('image/')) return 'photo'
  return null
}

/** 一次上传的单位:一张照片、一个视频、一对 Live(照片 + 视频)或一个 zip。kind 为 null 表示不支持的文件 */
export type Unit = { name: string; kind: 'photo' | 'video' | 'live' | 'zip' | null; photo?: File; video?: File; zip?: File }

const stemOf = (name: string) => name.replace(/\.[^.]+$/, '')
const oldestFirst = (a: File, b: File) => a.lastModified - b.lastModified || (a.name < b.name ? -1 : 1)

/**
 * 把选中的文件分成上传单位。配对规则和后端 relocate 完全一致:文件名主干(不含扩展名,区分大小写)相同的照片和视频,
 * 最早的照片配最早的视频,配完剩下的继续两两配对(后端按桶里的上传时间排,这里按文件修改时间排),配成一张 Live 图
 * (iPhone 导出的 IMG_1234.HEIC + IMG_1234.MOV);配不上的每个文件各自一个单位
 */
export function groupFiles(files: File[]): Unit[] {
  const groups = new Map<string, { photos: File[]; videos: File[] }>()
  for (const f of files) {
    const kind = kindOf(f)
    if (kind !== 'photo' && kind !== 'video') continue
    const g = groups.get(stemOf(f.name)) ?? { photos: [], videos: [] }
    g[kind === 'photo' ? 'photos' : 'videos'].push(f)
    groups.set(stemOf(f.name), g)
  }
  const partner = new Map<File, File>()
  for (const g of groups.values()) {
    g.photos.sort(oldestFirst)
    g.videos.sort(oldestFirst)
    for (let i = 0; i < Math.min(g.photos.length, g.videos.length); i++) {
      partner.set(g.photos[i], g.videos[i])
      partner.set(g.videos[i], g.photos[i])
    }
  }
  const units: Unit[] = []
  const emitted = new Set<File>()
  for (const f of files) {
    const kind = kindOf(f)
    if (kind === 'zip') units.push({ name: f.name, kind: 'zip', zip: f })
    else if (!kind) units.push({ name: f.name, kind: null })
    else if (partner.has(f)) {
      if (emitted.has(f)) continue
      const other = partner.get(f)!
      const [photo, video] = kind === 'photo' ? [f, other] : [other, f]
      emitted.add(f)
      emitted.add(other)
      units.push({ name: photo.name, kind: 'live', photo, video })
    } else units.push({ name: f.name, kind, [kind]: f })
  }
  return units
}

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'image/gif': 'gif', 'image/avif': 'avif', 'image/tiff': 'tiff',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/3gpp': '3gp',
}

/** 原文件的扩展名(小写),原文件在桶里就用它。文件名没有扩展名时按类型推;推不出返回 null */
export function extOf(file: File): string | null {
  const m = file.name.match(/\.([a-z0-9]+)$/i)
  return m ? m[1].toLowerCase() : (EXT_BY_TYPE[file.type] ?? null)
}

/** 文件的修改时间 → 本地日期 YYYY-MM-DD,用来决定归到哪一天的文件夹;时间不合理返回 undefined(服务端用今天) */
export function dateOf(file: File): string | undefined {
  const t = file.lastModified
  if (!(t > Date.UTC(1990, 0, 1)) || t > Date.now() + 86400000) return undefined
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
