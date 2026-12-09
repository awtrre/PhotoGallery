/// <reference types="@cloudflare/workers-types" />

import { env as workerEnv } from 'cloudflare:workers'

// 全局配置。和部署有关的几项从 Worker 的环境变量读(wrangler.jsonc 的 vars,由 scripts/setup.mjs 按仓库变量生成):
// R2_PUBLIC_URL、TZ_OFFSET_MINUTES、GEO_CONTACT,见 README 的"配置"

const envVar = (name: string) => {
  const v = (workerEnv as Record<string, unknown>)[name]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

export const CONFIG = {
  /** R2 桶的公开域名(可选,如 https://photos-r2.example.com)。不设、或开了访问口令时,照片都走同源的 /media/<key> */
  get CUSTOM_DOMAIN() {
    return envVar('R2_PUBLIC_URL')?.replace(/\/+$/, '')
  },
  R2_PREFIX: 'Photos/', // 原文件前缀(只读)
  APP_PREFIX: 'Photos/_app/', // 程序唯一允许写入的前缀
  /** 你所在的时区(分钟,中国 = 480):视频创建时间是 UTC,按它换算成墙上时间;"今天"、每天的逻辑日也按它算 */
  get VIDEO_UTC_OFFSET_MINUTES() {
    const n = Number(envVar('TZ_OFFSET_MINUTES') ?? 480)
    return Number.isFinite(n) ? n : 480
  },
  EXIF_READ_BYTES: 2 * 1024 * 1024, // 读取 EXIF 时取文件开头的字节数

  // 浏览器里的照片分析(README「算法」)。模型名带版本:换模型、改预处理就改版本号,旧结果会重新进入待分析
  ANALYSIS_CLIP_MODEL: 'mobileclip2-s0-fp32@1',
  ANALYSIS_FACE_MODEL: 'yunet-2023mar+w600k_mbf@1',
  ANALYSIS_DIM: 512, // 图片向量和人脸特征的维度
  ANALYSIS_PENDING_MAX: 100, // 一次最多取多少张待分析的
  ANALYSIS_POST_MAX: 50, // 一次最多上报多少张
  ANALYSIS_FACES_MAX: 40, // 一张照片最多存多少张脸

  // 网页上传
  UPLOAD_MAX_BYTES: 100 * 1024 * 1024, // 单个文件大小上限
  ZIP_MAX_BYTES: 100 * 1024 * 1024, // zip 压缩包大小上限
  ZIP_MAX_MEDIA_FILES: 200, // zip 内最多接收的媒体文件数
  ZIP_MAX_FILE_BYTES: 40 * 1024 * 1024, // zip 内单个文件解压后的大小上限(解压时内存里同一时刻只留一个文件)
  ZIP_MAX_UNCOMPRESSED_BYTES: 300 * 1024 * 1024, // zip 内媒体解压后的累计体积上限
  INBOX_PREFIX: 'Photos/_inbox/', // zip 上传的暂存区:解压后按相对路径原样存放,由归位流程配对、命名、搬到 Photos/年/月/

  // 网页上传(浏览器转换):原文件原样上传,缩略图、预览图、转换后的 MP4 由浏览器做好一起传,服务端不再转换
  WEB_COVER_MAX_BYTES: 3 * 1024 * 1024, // 浏览器生成的缩略图/预览图大小上限

  // 每日定时任务
  SCAN_DAILY_LIMIT: 300, // 每天最多扫描多少个新文件投递入库(每张照片要用 2 次图片转换做缩略图和预览图,免费额度每月 5000 次;偶尔一天传得多可以,长期每天几百张会超)
  CRON_MAX_ATTEMPTS: 1, // 定时任务处理某个文件/照片失败这么多次后,就不再碰它(第二天也不会),只能手动 retry 或修复

  // 视频封面
  VIDEO_MAX_SIDE: 2000, // 视频转换输出的最大边长(Cloudflare 媒体转换允许的上限是 2000);只缩小不放大。不指定时 Cloudflare 自己决定输出尺寸,偏小会不清晰
  VIDEO_COVER_SECOND: 1, // 视频封面取第几秒的画面

  // 相册集
  ALBUM_NAME_MAX_LENGTH: 30, // 相册集名称最长字数

  // 列表分页
  PAGE_SIZE_DEFAULT: 60,
  PAGE_SIZE_MAX: 200,

  // 标签
  AI_MODEL: '@cf/google/gemma-4-26b-a4b-it', // 视觉模型;中文标签表现好。换模型时注意不同模型的请求参数可能不同
  AUTO_TAG_ON_INGEST: true, // true: 入库后立刻打标签;false: 只由每日定时任务按上限打(控制 AI 用量)
  AI_DAILY_LIMIT: 500, // 每天最多给多少张照片打标签
  AI_MAX_TAGS: 3, // AI 给每张照片最多打几个具体标签
  TAG_MAX_LENGTH: 20, // 单个标签最长字数
  TAG_MAX_PER_ASSET: 20, // 每张照片最多几个标签

  // 地点
  AUTO_GEO_ON_INGEST: true, // true: 入库后立刻解析地点;false: 只由每日定时任务按上限解析
  GEO_DAILY_LIMIT: 300, // 每天最多解析多少张照片的地点
  GEO_ENDPOINT: 'https://nominatim.openstreetmap.org/reverse', // 反向地理编码服务;公共服务要求每秒最多 1 次请求
  /** 请求 OpenStreetMap 公共服务的 User-Agent:要带上你的联系方式(GEO_CONTACT,邮箱或网址),否则可能被拒绝(403) */
  get GEO_USER_AGENT() {
    const contact = envVar('GEO_CONTACT')
    return contact ? `photo-gallery/1.0 (contact: ${contact})` : 'photo-gallery/1.0'
  },
  PLACE_SEARCH_ENDPOINT: 'https://photon.komoot.io', // 地名搜索 / 反向解析取地名(Photon,基于 OpenStreetMap,不用 key);网页上的地名搜索也直接请求它
  GEO_LANG: 'zh-CN', // 地点名称的语言
  GEO_INTERVAL_MS: 1100, // 两次真正发出的请求之间至少隔多久
  AREA_NEIGHBORS: 5, // 所在区域 k 近邻投票:和最近的几张照片一起投
  AREA_NEAR_M: 200, // 只算这么近(米)以内的照片
  CAPTION_MAX_LENGTH: 1000, // 照片说明最长字数
  LOCATION_MAX_LENGTH: 30, // 地点每一项最长字数
}

/**
 * 大类:AI 先从这里单选一个(每张照片一个大类,存在 assets.category)。
 * 第二项是写进提示词的说明,用来划清边界;"其他"是兜底,拿不准就选它。
 */
export const CATEGORY_DEFS: readonly (readonly [string, string])[] = [
  ['人物', '以人为主体:自拍、合影、家人朋友、儿童婴儿'],
  ['宠物', '以猫、狗等家养动物为主体'],
  ['风景', '自然景观:山海湖河、天空云彩、花草树木、野生动物'],
  ['城市', '城市和建筑:街道、楼宇、桥梁、夜景、室内空间、交通工具'],
  ['美食', '食物和饮品'],
  ['活动', '有事件感的场景:旅行打卡、运动、演出、聚会、节日、展览、婚礼'],
  ['文档', '以文字或资料为主:试卷、书页、证件、票据、白板、课件、海报'],
  ['物品', '以单个物品为主体:数码产品、衣物、家具、收藏、商品'],
  ['其他', '以上都不合适,或者看不清'],
]
export const CATEGORIES: string[] = CATEGORY_DEFS.map((d) => d[0])

/** 屏幕截图的大类名。由规则(EXIF UserComment)写入,不在 AI 的候选里;截图的具体标签照常由 AI 补(AI 返回的大类被忽略) */
export const SCREENSHOT_CATEGORY = '截图'
/** 屏幕录制的大类名。由规则(视频 udta 里的 auth = ReplayKitRecording)写入,不在 AI 的候选里;标签照常由 AI 补 */
export const SCREEN_RECORDING_CATEGORY = '录屏'
const SCREEN_RECORDING_AUTH = 'ReplayKitRecording'
/** assets.category 所有可能的值:AI 可选的大类 + 截图 + 录屏 */
export const ALL_CATEGORIES: string[] = [...CATEGORIES, SCREENSHOT_CATEGORY, SCREEN_RECORDING_CATEGORY]

/** "文档"大类名,大类为它的照片会在第二轮 AI 里进一步判定文档子类 */
export const DOC_CATEGORY = '文档'

/**
 * 文档子类:大类为"文档"的照片在第二轮 AI 里从这里多选(也可以一个都不选),存在 asset_doc_kinds。
 * 第一项是入库的 kind 标识,第二项是写进提示词的边界说明。
 */
export const DOC_KIND_DEFS: readonly (readonly [string, string])[] = [
  ['receipt', '票据/小票/发票/收据:购物或餐饮小票、纸质或电子发票、收据、缴费账单、报销或交易凭证(商品包装、价签、宣传单不算)'],
  ['handwriting', '手写内容:纸张、本子、便签、白板或黑板上大段或主体为手写的文字、笔记、公式、草稿、信件(纯印刷体或仅含零星签名/批注的不算)'],
  ['illustration', '插画/绘画/漫画:绘画作品、素描、水彩/油画、手绘涂鸦、漫画、绘本、卡通或二次元插画、以插画为主体的海报(纯文字文档、实拍照片、表格或简单示意图不算)'],
  ['qrcode', '画面里有二维码:画面中清晰可见的方形二维码,无论是单独展示(收款码、微信/活动/核销码)还是印在海报、票据、说明书、屏幕上都算(纯一维条形码不算)'],
]
export const DOC_KINDS: string[] = DOC_KIND_DEFS.map((d) => d[0])

const MEDIA_RE = /\.(heic|heif|jpg|jpeg|png|webp|gif|avif|tif|tiff|dng|mov|mp4|m4v|avi|webm|mkv|3gp)$/i
const VIDEO_RE = /\.(mov|mp4|m4v|avi|webm|mkv|3gp)$/i

/** 是不是要处理的媒体文件:Photos/ 下的图片或视频,不含 Photos/_app/ */
export function isMediaKey(key: string): boolean {
  // 文件名以 ._ 开头的是 Mac 生成的附属文件,不是真照片
  return key.startsWith(CONFIG.R2_PREFIX) && !key.startsWith(CONFIG.APP_PREFIX) && MEDIA_RE.test(key) && !/(^|\/)\._[^/]*$/.test(key)
}

/** 是否已经在正确位置、用着正确文件名: Photos/年/月/年-月-日-序号(-live).扩展名,且目录的年月和文件名里的日期一致 */
export function isCanonicalKey(key: string): boolean {
  const m = key.match(/^Photos\/(\d{4})\/(\d{2})\/(\d{4})-(\d{2})-(\d{2})-\d+(?:-live)?\.[a-z0-9]+$/i)
  return !!m && m[1] === m[3] && m[2] === m[4] && isMediaKey(key)
}

export const isLiveKey = (key: string) => /-live\.[^.]+$/i.test(key)
export const isVideoKey = (key: string) => VIDEO_RE.test(key)
export const fileExt = (key: string) => key.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? ''

/** 拍摄时间是否合理(1990 年到明天之间),EXIF 里常有 0 或乱码时间 */
export function plausibleTime(ms: number | null | undefined): ms is number {
  return typeof ms === 'number' && ms > Date.UTC(1990, 0, 1) && ms < Date.now() + 86400000
}

/** 毫秒时间戳(墙上时间按 UTC 记)转成年月日 */
export function dayFromMs(ms: number): { y: number; m: number; d: number } {
  const t = new Date(ms)
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

export type KeyInfo = { id: string; isVideo: boolean; isLive: boolean }

/**
 * 解析原文件 key,得到资产 ID 和类型。
 * 不是 Photos/ 下的媒体文件、或位于 Photos/_app/ 下的,返回 null(直接忽略)。
 */
export function parseKey(key: string): KeyInfo | null {
  if (!key.startsWith(CONFIG.R2_PREFIX) || key.startsWith(CONFIG.APP_PREFIX) || !MEDIA_RE.test(key)) return null
  const m = key.slice(CONFIG.R2_PREFIX.length).match(/^(.+?)(?:-live)?\.[^.]+$/i)
  if (!m) return null
  return { id: m[1], isVideo: VIDEO_RE.test(key), isLive: /-live\.[^.]+$/i.test(key) }
}

/** 视频封面取哪一秒的画面;视频本身不足这个时长时退回第 0 秒,保证一定取得到 */
export function coverTime(durationMs: number | null | undefined): string {
  const sec = CONFIG.VIDEO_COVER_SECOND
  return durationMs && durationMs <= sec * 1000 ? '0s' : `${sec}s`
}

/**
 * 判断 _app 里的文件是不是程序会生成的:
 * 只有 thumb/、preview/ 下的 .webp 和 video/ 下的 .mp4 三种,返回它属于哪一种以及对应的资产 ID。
 * 其他任何文件(非 webp 的图片、.DS_Store、放错目录的文件等)返回 null,扫描时会被清理。
 */
export function parseAppKey(key: string): { dir: 'thumb' | 'preview' | 'video'; id: string } | null {
  if (!key.startsWith(CONFIG.APP_PREFIX)) return null
  const rest = key.slice(CONFIG.APP_PREFIX.length)
  const m = rest.match(/^(thumb|preview)\/(.+)\.webp$/) ?? rest.match(/^(video)\/(.+)\.mp4$/)
  return m ? { dir: m[1] as 'thumb' | 'preview' | 'video', id: m[2] } : null
}

/** 由资产 ID 得到缩略图、预览图、转换后视频在 R2 里的 key */
export function derivedKeys(id: string) {
  return {
    thumb: `${CONFIG.APP_PREFIX}thumb/${id}.webp`,
    preview: `${CONFIG.APP_PREFIX}preview/${id}.webp`,
    video: `${CONFIG.APP_PREFIX}video/${id}.mp4`,
  }
}

/** 把 R2 key 变成可放进 URL 的路径(逐段编码,文件名里的 # ? & 空格等都安全) */
export function encodeKeyForUrl(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/')
}

export type ExistingRow = {
  key_original: string
  key_video: string | null
  width: number | null
}

/** 一条资产此刻已经有的两半:照片(静态图)和视频。只有视频的资产,照片这一半为 null */
export function halves(ex: { key_original: string; key_video: string | null }): { photo: string | null; video: string | null } {
  return { photo: isVideoKey(ex.key_original) ? null : ex.key_original, video: ex.key_video }
}

/**
 * 判断新文件是否和库里已有的资产"撞 ID"。
 * 允许的只有两种:同一文件重复处理;同一张 Live 的照片和视频(两个都带 -live)互相配对。
 * 照片和视频一视同仁:自己的那一格已被别的文件占了,或者两边不是 -live 配对,都算冲突,跳过后来的那个。
 */
export function hasConflict(ex: ExistingRow | null, key: string, info: KeyInfo): boolean {
  if (!ex) return false
  const { photo, video } = halves(ex)
  const [mine, other] = info.isVideo ? [video, photo] : [photo, video]
  if (mine === key) return false
  return mine !== null || !(info.isLive && other !== null && isLiveKey(other))
}

/**
 * Live 的另一半是不是已经入库了。
 * 这里只判断另一半是否存在;拍摄时间以先入库的一半为准,静态照片到达后封面优先使用照片。
 */
export function otherHalfIn(ex: ExistingRow | null, info: KeyInfo): boolean {
  if (!ex || !info.isLive) return false
  const { photo, video } = halves(ex)
  return (info.isVideo ? photo : video) !== null
}

/**
 * 统一的时间口径: 把"拍摄时当地的墙上时间"按 UTC 记成毫秒。
 * 10:30 拍的照片永远存成 10:30Z,前端用 UTC 方式显示即可,不受服务器和电脑时区影响。
 * 本地转换脚本使用同一规则。
 */
export function wallClockUtc(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds())
}

/**
 * 视频的墙上时间:优先用 iPhone 写的 com.apple.quicktime.creationdate(本身就是当地时间 + 时区,如 2025-03-02T15:03:23+0800);
 * 没有时才用 mvhd 的创建时间(UTC)按时区换算。有的 iPhone 视频 mvhd 比真实时间早 8 小时,不能优先用它。读不到返回 null
 */
export function videoWallTime(probe: { createdAtUtc: number | null; tzMin?: number | null; wallMs?: number | null } | null): number | null {
  if (probe?.wallMs != null) return probe.wallMs
  return probe?.createdAtUtc != null ? probe.createdAtUtc + (probe.tzMin ?? CONFIG.VIDEO_UTC_OFFSET_MINUTES) * 60000 : null
}

/** "2025-03-02T15:03:23+0800" 这类带时区的本地时间 → 墙上时间按 UTC 记的毫秒数(只取年月日时分秒,忽略时区);认不出返回 null */
export function wallFromIso(s: unknown): number | null {
  if (typeof s !== 'string') return null
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/)
  if (!m) return null
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  return plausibleTime(t) ? t : null
}

/** 时区偏移的文字("+08:00"、"+0800"、"-05:00"、"Z",或 ISO 时间末尾带的这些)换成分钟数;认不出返回 null */
export function parseTzOffset(s: unknown): number | null {
  if (typeof s !== 'string') return null
  const t = s.trim()
  if (/(^|\d)Z$/.test(t)) return 0
  const m = t.match(/([+-])(\d{2}):?(\d{2})$/)
  if (!m) return null
  const min = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
  return Math.abs(min) <= 14 * 60 ? min : null
}

/** 拍摄时间从哪来:exif = 文件自带的(照片 EXIF / 视频创建时间);name = 文件名里的日期 + 上传时刻;upload = 上传时刻;manual = 你在详情里手动改过 */
export type TimeSrc = 'exif' | 'name' | 'upload' | 'manual'

/**
 * 定拍摄时间:先用文件自带的(EXIF 或视频创建时间),不合理就用名字里的日期(只取年月日,几点几分用文件放进桶的时间,这样同一天里后上传的排在后面),名字里没有日期就整个用文件放进桶的时间。
 * 照片、视频、归位命名三处都用这一个口径,结果都是"拍摄地的墙上时间按 UTC 记"。
 */
export function pickTakenAt(own: number | null | undefined, name: string, uploaded: Date): number {
  return pickTakenAtSrc(own, name, uploaded).at
}

/** 同 pickTakenAt,另外返回时间的来源(见 TimeSrc) */
export function pickTakenAtSrc(own: number | null | undefined, name: string, uploaded: Date): { at: number; src: TimeSrc } {
  if (plausibleTime(own)) return { at: own, src: 'exif' }
  const uploadedWall = uploaded.getTime() + CONFIG.VIDEO_UTC_OFFSET_MINUTES * 60000
  const byName = dateFromName(name)
  if (byName === null) return { at: uploadedWall, src: 'upload' }
  // dateFromName 给的是当天中午 12 点:取它的日期,时间部分换成上传时的几点几分
  const DAY = 86400000
  return { at: byName - 12 * 3600000 + (((uploadedWall % DAY) + DAY) % DAY), src: 'name' }
}

/** 从资产 ID 里的 YYYY-MM-DD 取日期(中午 12 点),取不到返回 null */
export function dateFromName(id: string): number | null {
  const m = id.match(/(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return null
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], 12)
  return Number.isNaN(t) ? null : t
}

/** EXIF 里的宽高可能没按旋转调整,按预览图的横竖方向校正 */
export function orientDims(w: number, h: number, refW: number, refH: number): [number, number] {
  return w !== h && (w > h) !== (refW > refH) ? [h, w] : [w, h]
}

/** 读取 WebP 图片的宽高(用于从转换后的预览图得到准确比例) */
export function webpSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 30) return null
  const tag = (o: number, s: string) => [...s].every((ch, i) => b[o + i] === ch.charCodeAt(0))
  if (!tag(0, 'RIFF') || !tag(8, 'WEBP')) return null
  if (tag(12, 'VP8 ')) {
    return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff }
  }
  if (tag(12, 'VP8L')) {
    const [b1, b2, b3, b4] = [b[21], b[22], b[23], b[24]]
    return {
      width: 1 + (((b2 & 0x3f) << 8) | b1),
      height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
    }
  }
  if (tag(12, 'VP8X')) {
    return {
      width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)),
      height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)),
    }
  }
  return null
}

/** 读取 JPEG 的宽高;不是 JPEG 或读不到返回 null */
function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let p = 2
  while (p + 8 < b.length) {
    if (b[p] !== 0xff) {
      p++
      continue
    }
    const marker = b[p + 1]
    if (marker === 0xff || marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += marker === 0xff ? 1 : 2
      continue
    }
    const isFrameHeader = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isFrameHeader) return { width: (b[p + 7] << 8) | b[p + 8], height: (b[p + 5] << 8) | b[p + 6] }
    p += 2 + ((b[p + 2] << 8) | b[p + 3])
  }
  return null
}

/** 读取 PNG 的宽高(文件头 IHDR 块);不是 PNG 返回 null */
function pngSize(b: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (b.length < 24 || !sig.every((v, i) => b[i] === v)) return null
  const u32 = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
  return { width: u32(16), height: u32(20) }
}

/** 读取封面图的宽高。封面一般是 WebP;视频封面是视频截帧(JPEG 内容);Cloudflare 转换偶尔不按 format=webp 返回、会给 JPEG 或 PNG,三种都认 */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  return webpSize(b) ?? jpegSize(b) ?? pngSize(b)
}

/** 视频文件里能读到的设备、地点和编码信息,没有的字段不出现 */
export type VideoInfo = {
  make?: string
  model?: string
  software?: string
  lat?: number
  lon?: number
  videoCodec?: string
  frameRate?: number
  audioCodec?: string
  colorProfile?: string
  /** iPhone 屏幕录制:udta 里的 auth 是 ReplayKitRecording(录屏框架 ReplayKit 写进去的) */
  screenRecording?: boolean
}
/** stillMs:Live 图的视频里,和静态照片(封面)对应的那一刻,从视频开头算起的毫秒数(见 stillImageMs) */
/** tzMin / wallMs:拍摄地时区(分钟)和当地墙上时间,都从 iPhone 的 com.apple.quicktime.creationdate 读出;没有为 null */
export type VideoProbe = { durationMs: number; width: number; height: number; createdAtUtc: number | null; tzMin?: number | null; wallMs?: number | null; info?: VideoInfo; stillMs?: number }
type Box = { type: string; start: number; end: number }

function* readBoxes(buf: Uint8Array, start = 0, end = buf.length): Generator<Box> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let p = start
  while (p + 8 <= end) {
    let size = dv.getUint32(p)
    let headerLen = 8
    if (size === 1) {
      if (p + 16 > end) return
      size = Number(dv.getBigUint64(p + 8))
      headerLen = 16
    } else if (size === 0) {
      size = end - p
    }
    if (size < headerLen || p + size > end) return
    const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7])
    yield { type, start: p + headerLen, end: p + size }
    p += size
  }
}

const VIDEO_CODECS: Record<string, string> = {
  avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC', hev1: 'HEVC', dvh1: 'Dolby Vision', dvhe: 'Dolby Vision',
  av01: 'AV1', vp09: 'VP9', mp4v: 'MPEG-4', ap4h: 'ProRes', ap4x: 'ProRes', apch: 'ProRes', apcn: 'ProRes', apcs: 'ProRes', apco: 'ProRes',
}
const AUDIO_CODECS: Record<string, string> = {
  mp4a: 'AAC', alac: 'ALAC', 'ac-3': 'AC-3', 'ec-3': 'E-AC-3', opus: 'Opus', Opus: 'Opus', lpcm: 'PCM', sowt: 'PCM', twos: 'PCM', in24: 'PCM',
}
const COLOR_PRIMARIES: Record<number, string> = { 1: 'BT.709', 9: 'BT.2020', 12: 'Display P3' }
const COLOR_TRANSFER: Record<number, string> = { 16: 'PQ', 18: 'HLG' }

const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3])
const utf8 = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\u0000/g, '').trim()

/** 解析 ISO 6709 位置字符串(如 +22.5797+113.9380+028.396/),读不出返回 null */
export function parseIso6709(s: string): { lat: number; lon: number } | null {
  const m = s.match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/)
  return m ? { lat: Number(m[1]), lon: Number(m[2]) } : null
}

/** moov/meta:iPhone 把设备、系统版本、位置放在这里(keys 是名字表,ilst 是按序号对应的值) */
function readMetaBox(moov: Uint8Array, box: Box): Record<string, string> {
  const out: Record<string, string> = {}
  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength)
  // QuickTime 写法的 meta 没有版本字段,标准 MP4 写法有 4 字节版本字段,两种都认
  const start = fourcc(moov, box.start + 4) === 'hdlr' ? box.start : box.start + 4
  const keys: string[] = []
  for (const sub of readBoxes(moov, start, box.end)) {
    if (sub.type === 'keys') {
      const count = dv.getUint32(sub.start + 4)
      let p = sub.start + 8
      for (let i = 0; i < count && p + 8 <= sub.end; i++) {
        const size = dv.getUint32(p)
        if (size < 8 || p + size > sub.end) break
        keys.push(utf8(moov.subarray(p + 8, p + size)))
        p += size
      }
    } else if (sub.type === 'ilst') {
      for (const item of readBoxes(moov, sub.start, sub.end)) {
        const index = dv.getUint32(item.start - 4) // 条目的类型字段(盒子头的后 4 字节)本身就是 keys 里的序号,从 1 起
        for (const data of readBoxes(moov, item.start, item.end)) {
          // data: 4 字节类型 + 4 字节语言,之后才是值;类型 1 是文本
          if (data.type === 'data' && dv.getUint32(data.start) === 1 && keys[index - 1]) out[keys[index - 1]] = utf8(moov.subarray(data.start + 8, data.end))
        }
      }
    }
  }
  return out
}

/** moov/udta:安卓和部分相机把位置、设备写在这里,每项是 2 字节长度 + 2 字节语言 + 文本 */
function readUdta(moov: Uint8Array, box: Box): Record<string, string> {
  const out: Record<string, string> = {}
  for (const sub of readBoxes(moov, box.start, box.end)) {
    if (['\u00a9xyz', '\u00a9mak', '\u00a9mod'].includes(sub.type) && sub.end - sub.start > 4) out[sub.type] = utf8(moov.subarray(sub.start + 4, sub.end))
    // 3GPP 的 auth:4 字节版本 + 2 字节语言,后面是以 0 结尾的字符串
    if (sub.type === 'auth' && sub.end - sub.start > 6) out.auth = utf8(moov.subarray(sub.start + 6, sub.end))
  }
  return out
}

const STILL_KEY = 'com.apple.quicktime.still-image-time'

/**
 * Live 图的封面在视频里的哪一刻。iPhone 在 MOV 里放一条只有一个样本的元数据轨(mebx,键是 still-image-time),
 * 用编辑列表(elst)把这个样本挪到拍下静态照片的那一刻:前面一段"空编辑"(media_time = -1)的长度就是封面时间。
 * movieScale 是 mvhd 的时间单位(空编辑的时长按它算);找不到这条轨道返回 null
 */
function stillImageMs(moov: Uint8Array, trak: Box, movieScale: number): number | null {
  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength)
  const find = (parent: Box, type: string): Box | null => {
    for (const b of readBoxes(moov, parent.start, parent.end)) if (b.type === type) return b
    return null
  }
  const mdia = find(trak, 'mdia')
  const hdlr = mdia && find(mdia, 'hdlr')
  if (!mdia || !hdlr || fourcc(moov, hdlr.start + 8) !== 'meta') return null
  const mdhd = find(mdia, 'mdhd')
  const minf = find(mdia, 'minf')
  const stbl = minf && find(minf, 'stbl')
  const stsd = stbl && find(stbl, 'stsd')
  if (!mdhd || !stsd) return null
  // 样本描述 mebx 里的 keys 盒子:每个键是一个小盒子,里面的 keyd 是"4 字节命名空间 + 键名"
  let found = false
  for (const entry of readBoxes(moov, stsd.start + 8, stsd.end)) {
    if (entry.type !== 'mebx') continue
    const keys = find({ type: 'mebx', start: entry.start + 8, end: entry.end }, 'keys') // 样本条目前 8 字节是固定字段
    if (!keys) continue
    for (const k of readBoxes(moov, keys.start, keys.end)) {
      const keyd = find(k, 'keyd')
      if (keyd && utf8(moov.subarray(keyd.start + 4, keyd.end)) === STILL_KEY) found = true
    }
  }
  if (!found) return null
  const v1 = dv.getUint8(mdhd.start) === 1
  const mediaScale = dv.getUint32(mdhd.start + (v1 ? 20 : 12))
  // 编辑列表:先累加开头的空编辑,再减去第一段真编辑的起点(样本本身在轨道里的时间是 0)
  let ms = 0
  const edts = find(trak, 'edts')
  const elst = edts && find(edts, 'elst')
  if (elst && movieScale > 0 && mediaScale > 0) {
    const ev1 = dv.getUint8(elst.start) === 1
    const n = dv.getUint32(elst.start + 4)
    for (let i = 0, p = elst.start + 8; i < n && p + (ev1 ? 20 : 12) <= elst.end; i++, p += ev1 ? 20 : 12) {
      const dur = ev1 ? Number(dv.getBigUint64(p)) : dv.getUint32(p)
      const mediaTime = ev1 ? Number(dv.getBigInt64(p + 8)) : dv.getInt32(p + 4)
      if (mediaTime === -1) ms += (dur / movieScale) * 1000
      else {
        ms -= (mediaTime / mediaScale) * 1000
        break
      }
    }
  }
  return Math.max(0, Math.round(ms))
}

/** 一条 trak:画面轨取编码、帧率、色彩;声音轨取编码 */
function readTrak(moov: Uint8Array, trak: Box, info: VideoInfo): void {
  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength)
  const find = (parent: Box, type: string): Box | null => {
    for (const b of readBoxes(moov, parent.start, parent.end)) if (b.type === type) return b
    return null
  }
  const mdia = find(trak, 'mdia')
  const hdlr = mdia && find(mdia, 'hdlr')
  if (!mdia || !hdlr) return
  const kind = fourcc(moov, hdlr.start + 8) // 4 字节版本 + 4 字节预留之后是 vide / soun
  const minf = find(mdia, 'minf')
  const stbl = minf && find(minf, 'stbl')
  const stsd = stbl && find(stbl, 'stsd')
  if (!stbl || !stsd) return
  for (const entry of readBoxes(moov, stsd.start + 8, stsd.end)) {
    if (kind === 'soun' && !info.audioCodec) info.audioCodec = AUDIO_CODECS[entry.type] ?? entry.type.trim()
    if (kind !== 'vide' || info.videoCodec) continue
    info.videoCodec = VIDEO_CODECS[entry.type] ?? entry.type.trim()
    // 画面样本条目前 78 字节是固定字段,之后是子盒子(其中 colr 记录色彩)
    for (const sub of readBoxes(moov, entry.start + 78, entry.end)) {
      if (sub.type !== 'colr' || sub.end - sub.start < 10) continue
      const t = fourcc(moov, sub.start)
      if (t !== 'nclx' && t !== 'nclc') continue
      const primaries = COLOR_PRIMARIES[dv.getUint16(sub.start + 4)]
      const transfer = COLOR_TRANSFER[dv.getUint16(sub.start + 6)]
      if (primaries) info.colorProfile = transfer ? `${primaries} ${transfer}` : primaries
    }
  }
  if (kind !== 'vide') return
  // 帧率 = 总帧数 ÷ 总时长(stts 记录每段帧的数量和时长)
  const mdhd = find(mdia, 'mdhd')
  const stts = find(stbl, 'stts')
  if (!mdhd || !stts) return
  const v1 = dv.getUint8(mdhd.start) === 1
  const timescale = dv.getUint32(mdhd.start + (v1 ? 20 : 12))
  const entries = dv.getUint32(stts.start + 4)
  let frames = 0
  let ticks = 0
  for (let i = 0, p = stts.start + 8; i < entries && p + 8 <= stts.end; i++, p += 8) {
    const n = dv.getUint32(p)
    frames += n
    ticks += n * dv.getUint32(p + 4)
  }
  if (timescale > 0 && ticks > 0) info.frameRate = Number(((frames * timescale) / ticks).toFixed(2))
}

/** 解析 moov 盒子,得到时长、画面宽高(含旋转)、创建时间,以及设备、位置、编码等信息 */
export function parseMoov(moov: Uint8Array): VideoProbe | null {
  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength)
  let durationMs = 0
  let movieScale = 0
  let stillMs: number | null = null
  let createdAtUtc: number | null = null
  let width = 0
  let height = 0
  let tags: Record<string, string> = {}
  let udta: Record<string, string> = {}
  const info: VideoInfo = {}
  for (const box of readBoxes(moov)) {
    if (box.type === 'mvhd') {
      const b = box.start
      const v1 = dv.getUint8(b) === 1
      const creation = v1 ? Number(dv.getBigUint64(b + 4)) : dv.getUint32(b + 4)
      const timescale = v1 ? dv.getUint32(b + 20) : dv.getUint32(b + 12)
      const duration = v1 ? Number(dv.getBigUint64(b + 24)) : dv.getUint32(b + 16)
      if (timescale > 0) durationMs = Math.round((duration / timescale) * 1000)
      movieScale = timescale
      if (creation > 0) {
        const unixMs = (creation - 2082844800) * 1000 // MP4 的时间从 1904 年起算
        if (unixMs > Date.UTC(1990, 0, 1)) createdAtUtc = unixMs
      }
    } else if (box.type === 'trak') {
      if (width === 0) {
        for (const sub of readBoxes(moov, box.start, box.end)) {
          if (sub.type !== 'tkhd') continue
          const b = sub.start
          const v1 = dv.getUint8(b) === 1
          const matrix = v1 ? b + 52 : b + 40
          const w = dv.getUint32(v1 ? b + 88 : b + 76) / 65536
          const h = dv.getUint32(v1 ? b + 92 : b + 80) / 65536
          if (w > 0 && h > 0) {
            const rotated = dv.getInt32(matrix) === 0 && dv.getInt32(matrix + 4) !== 0
            width = Math.round(rotated ? h : w)
            height = Math.round(rotated ? w : h)
          }
        }
      }
      try {
        readTrak(moov, box, info)
        if (stillMs === null) stillMs = stillImageMs(moov, box, movieScale)
      } catch {} // 某条轨道的结构读不懂,只是少几项信息,不影响时长和宽高
    } else if (box.type === 'meta') {
      try {
        tags = readMetaBox(moov, box)
      } catch {}
    } else if (box.type === 'udta') {
      try {
        udta = readUdta(moov, box)
        // 有的软件把 meta 放在 udta 里面而不是 moov 下面,两处都认
        for (const sub of readBoxes(moov, box.start, box.end)) if (sub.type === 'meta') tags = { ...readMetaBox(moov, sub), ...tags }
      } catch {}
    }
  }
  const make = tags['com.apple.quicktime.make'] ?? udta['\u00a9mak']
  const model = tags['com.apple.quicktime.model'] ?? udta['\u00a9mod']
  const software = tags['com.apple.quicktime.software']
  if (make) info.make = make
  if (model) info.model = model
  if (software) info.software = software
  if (udta.auth === SCREEN_RECORDING_AUTH) info.screenRecording = true
  const gps = parseIso6709(tags['com.apple.quicktime.location.ISO6709'] ?? udta['\u00a9xyz'] ?? '')
  if (gps) Object.assign(info, gps)
  if (!(durationMs > 0 || width > 0)) return null
  const created = tags['com.apple.quicktime.creationdate']
  const probe: VideoProbe = { durationMs, width, height, createdAtUtc, tzMin: parseTzOffset(created), wallMs: wallFromIso(created), info }
  if (stillMs !== null && (!durationMs || stillMs <= durationMs)) probe.stillMs = stillMs
  return probe
}

/** 按偏移和长度读文件的一段;读不到返回 null。R2 和本地文件各自提供一个 */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array | null>

/**
 * 读出视频的时长、宽高、创建时间和设备、位置、编码信息。
 * 只读文件头和 moov 盒子(iPhone 的 MOV 里 moov 在文件末尾),不读整个视频。
 * 线上(读 R2)和 Mac 本地脚本(读文件)共用这一份解析。
 */
export async function probeVideoWith(read: RangeReader, size: number): Promise<VideoProbe | null> {
  let offset = 0
  while (offset + 8 <= size) {
    const hdr = await read(offset, Math.min(16, size - offset))
    if (!hdr) return null
    const dv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength)
    let boxSize = dv.getUint32(0)
    let headerLen = 8
    if (boxSize === 1 && hdr.length >= 16) {
      boxSize = Number(dv.getBigUint64(8))
      headerLen = 16
    } else if (boxSize === 0) {
      boxSize = size - offset
    }
    if (boxSize < headerLen) return null
    const type = String.fromCharCode(hdr[4], hdr[5], hdr[6], hdr[7])
    if (type === 'moov') {
      if (boxSize > 16 * 1024 * 1024) return null
      const body = await read(offset + headerLen, boxSize - headerLen)
      return body ? parseMoov(body) : null
    }
    offset += boxSize
  }
  return null
}

/** 从 R2 里的视频文件读取,见 probeVideoWith */
export function probeVideo(bucket: R2Bucket, key: string, size: number): Promise<VideoProbe | null> {
  return probeVideoWith(async (offset, length) => {
    const obj = await bucket.get(key, { range: { offset, length } })
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null
  }, size)
}

// ---------------------------------------------------------------------------
// 网页上传:文件名和路径
// ---------------------------------------------------------------------------

/** 网页上传允许的文件类型(只收静态图和普通视频;Live 图请用 r2-drive 放进桶里) */
const UPLOAD_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  gif: 'image/gif',
  avif: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  dng: 'image/x-adobe-dng',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
}

/** 根据上传文件名得到小写扩展名和 Content-Type;不支持的类型返回 null */
export function uploadType(filename: string): { ext: string; contentType: string } | null {
  const ext = filename.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()
  return ext && UPLOAD_TYPES[ext] ? { ext, contentType: UPLOAD_TYPES[ext] } : null
}

/** 解析 YYYY-MM-DD 并校验是真实存在的日期,不合法返回 null */
export function parseDateParam(s: string | null | undefined): { y: number; m: number; d: number } | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  const [y, mo, d] = [+m[1], +m[2], +m[3]]
  const t = new Date(Date.UTC(y, mo - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? { y, m: mo, d } : null
}

/** 拍摄地今天的日期(YYYY-MM-DD),用于上传时没指定日期的情况 */
export function todayLocal(offsetMinutes: number): string {
  return new Date(Date.now() + offsetMinutes * 60000).toISOString().slice(0, 10)
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 某一天的文件名前缀,例如 Photos/2026/12/2026-12-02- */
export function uploadPrefix(date: { y: number; m: number; d: number }): string {
  return `${CONFIG.R2_PREFIX}${date.y}/${pad2(date.m)}/${date.y}-${pad2(date.m)}-${pad2(date.d)}-`
}

/** 在同一天已有文件的基础上,取下一个可用序号(已有 -4 和 -5-live 时返回 6) */
export function nextSeq(prefix: string, existingKeys: string[]): number {
  let max = 0
  for (const k of existingKeys) {
    const m = k.slice(prefix.length).match(/^(\d+)(?:-live)?\.[^.]+$/i)
    if (k.startsWith(prefix) && m) max = Math.max(max, Number(m[1]))
  }
  return max + 1
}

/** 是否是网页上传允许新建的路径:Photos/年/月/文件名,且不在 _app 下 */
export function isUploadKey(key: string): boolean {
  return /^Photos\/\d{4}\/\d{2}\/[^/]+$/.test(key) && !key.startsWith(CONFIG.APP_PREFIX)
}

// ---------------------------------------------------------------------------
// 网页上传(浏览器转换):资产 ID 和图片类型校验
// ---------------------------------------------------------------------------

/** 解析上传中的资产 ID(如 2026/12/2026-12-02-5):格式不对、目录和文件名的年月不一致返回 null。day 和 seq 用来核对 id_claims */
export function parseUploadId(id: string | null | undefined): { day: string; seq: number } | null {
  const m = id?.match(/^(\d{4})\/(\d{2})\/(\d{4})-(\d{2})-(\d{2})-(\d+)$/)
  if (!m || m[1] !== m[3] || m[2] !== m[4] || !parseDateParam(`${m[3]}-${m[4]}-${m[5]}`)) return null
  return { day: `${m[3]}-${m[4]}-${m[5]}`, seq: Number(m[6]) }
}

/** 看文件内容判断缩略图/预览图是 WebP、JPEG 还是 PNG(浏览器传来的、或 Cloudflare 转换返回的),并带出宽高。都不是、或读不出宽高返回 null。存进 R2 时用这里的 contentType,不要硬写 image/webp */
export function sniffCover(b: Uint8Array): { contentType: 'image/webp' | 'image/jpeg' | 'image/png'; width: number; height: number } | null {
  const size = imageSize(b)
  if (!size || size.width <= 0 || size.height <= 0) return null
  return { contentType: webpSize(b) ? 'image/webp' : jpegSize(b) ? 'image/jpeg' : 'image/png', ...size }
}

// ---------------------------------------------------------------------------
// zip 上传:暂存区
// ---------------------------------------------------------------------------

/**
 * 整理 zip 里文件的相对路径(如 "IMG_0001/IMG_0001.HEIC"),拆成路径段。
 * 拒绝 ..、控制字符、macOS 的 __MACOSX 目录、层级过深或名字过长的路径,返回 null
 */
export function cleanRelPath(raw: string): string[] | null {
  const segs = raw.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.')
  if (segs.length < 1 || segs.length > 6) return null
  if (segs.some((s) => s === '..' || s === '__MACOSX' || s.length > 200 || /[\u0000-\u001f]/.test(s))) return null
  return segs
}

/** 暂存区里的 key: Photos/_inbox/批次号/相对路径 */
export const inboxKey = (batch: string, segs: string[]) => `${CONFIG.INBOX_PREFIX}${batch}/${segs.join('/')}`

/** 是否是暂存区里的媒体文件(允许新建) */
export const isInboxKey = (key: string) => key.startsWith(CONFIG.INBOX_PREFIX) && isMediaKey(key)

/** 路径最后一段是不是值得收的媒体文件:类型受支持,且不是 Mac 的 ._ 附属文件 */
export function stagedType(segs: string[]): { ext: string; contentType: string } | null {
  const name = segs[segs.length - 1]
  return name.startsWith('._') ? null : uploadType(name)
}

// ---------------------------------------------------------------------------
// 列表和搜索
// ---------------------------------------------------------------------------

/**
 * 前端拿到的照片地址:默认是同源的 /media/<key>,由 Worker 从 R2 读(开了访问口令时先验 cookie,见 auth.ts)。
 * 没开口令、又设了 R2_PUBLIC_URL 时直接给 R2 公开域名下的地址(省 Worker 请求;这时桶要配 CORS,setup 会配)
 */
export const publicUrl = (key: string) => (!envVar('PASSCODE') && CONFIG.CUSTOM_DOMAIN ? `${CONFIG.CUSTOM_DOMAIN}/` : '/media/') + encodeKeyForUrl(key)

/** 相册集封面用的缩略图地址 */
export const coverThumb = (id: string) => publicUrl(derivedKeys(id).thumb)

/**
 * 前端展示一条资产要用的地址:缩略图、预览图、转换后的视频、原文件。
 * Live 图有两个原文件:original 是照片,originalVideo 是视频;其他资产 originalVideo 为 null
 */
export function assetUrls(row: { id: string; key_original: string; key_video: string | null }) {
  const d = derivedKeys(row.id)
  const { photo, video } = halves(row)
  return {
    thumb: publicUrl(d.thumb),
    preview: publicUrl(d.preview),
    video: row.key_video ? publicUrl(d.video) : null,
    original: publicUrl(row.key_original),
    originalVideo: photo && video ? publicUrl(video) : null,
  }
}

/**
 * 解析搜索框输入。
 * 能识别成日期("2026年12月"、"2026-12-02"、"2026")就按拍摄时间范围查,否则当作标签前缀。
 * 范围是 [from, to),和 taken_at 的"墙上时间按 UTC 记"口径一致。
 */
export function parseSearch(input: string): { kind: 'date'; from: number; to: number } | { kind: 'tag'; prefix: string } | null {
  const s = input.trim()
  if (!s) return null
  const m = s.match(/^(\d{4})(?:\s*(?:年|[-/.])\s*(\d{1,2})(?:\s*(?:月|[-/.])\s*(?:(\d{1,2})\s*[日号]?)?)?)?\s*年?$/)
  if (m) {
    const y = +m[1]
    const mo = m[2] ? +m[2] : null
    const d = m[3] ? +m[3] : null
    if ((mo === null || (mo >= 1 && mo <= 12)) && (d === null || (d >= 1 && d <= 31))) {
      const from = Date.UTC(y, mo ? mo - 1 : 0, d ?? 1)
      const to = d ? Date.UTC(y, mo! - 1, d + 1) : mo ? Date.UTC(y, mo, 1) : Date.UTC(y + 1, 0, 1)
      // 2 月 30 日这类不存在的日期,Date.UTC 会自动进位,这里拒绝掉
      if (!d || new Date(from).getUTCDate() === d) return { kind: 'date', from, to }
    }
  }
  return { kind: 'tag', prefix: s }
}

/** 列表游标:"拍摄时间_资产ID" */
export const makeCursor = (takenAt: number, id: string) => `${takenAt}_${id}`

export function parseCursor(s: string | undefined): { takenAt: number; id: string } | null {
  const m = s?.match(/^(\d+)_([\s\S]+)$/)
  return m ? { takenAt: Number(m[1]), id: m[2] } : null
}

// ---------------------------------------------------------------------------
// 标签
// ---------------------------------------------------------------------------

/** 整理用户输入的标签:去首尾空格、合并连续空白;空或超长返回 null */
export function normalizeTag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim().replace(/\s+/g, ' ')
  return t.length >= 1 && t.length <= CONFIG.TAG_MAX_LENGTH ? t : null
}

/** 从 Workers AI 的返回里取出文本。不同模型的返回格式不同:OpenAI 风格在 choices[0].message.content,老模型在 response */
export function extractAiText(result: any): string | null {
  const content = result?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((p: any) => (typeof p === 'string' ? p : p?.text ?? '')).join('')
  const r = result?.response
  if (typeof r === 'string') return r
  if (r && typeof r === 'object') return JSON.stringify(r)
  return null
}

function parseAiJson(raw: unknown): any | null {
  let data: any = raw
  if (typeof raw === 'string') {
    const text = raw.replace(/```(?:json)?/gi, '').trim()
    // 先整体解析(能处理对象和数组);失败再逐个取"平衡的"对象
    try {
      data = JSON.parse(text)
    } catch {
      data = firstBalancedObject(text)
    }
  }
  // 模型返回数组时,取第一个有效对象(最主要的那个)
  if (Array.isArray(data)) data = data.find((x) => x && typeof x === 'object') ?? null
  return data && typeof data === 'object' ? data : null
}

// 从文本里取第一个括号配平的 {...},避免贪婪匹配吞掉多个对象
function firstBalancedObject(text: string): any | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
    } else if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) {
      try { return JSON.parse(text.slice(start, i + 1)) } catch { return null }
    }
  }
  return null
}

// 标签去空白、去重,最多 AI_MAX_TAGS 个
function cleanAiTags(list: unknown): string[] {
  const items: unknown[] = Array.isArray(list) ? list : []
  return [...new Set(items.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean))].slice(0, CONFIG.AI_MAX_TAGS)
}

/**
 * 把 AI 的回复整理成 { category, tags }。
 * 回复不是 JSON,或者大类不在 CATEGORIES 里,都视为无法解析(返回 null,走失败重试);标签可以为空。
 * 所有照片共用同一套提示词,调用方按需取用:截图的大类早已写好,AI 返回的大类不会写入,只用它的标签。
 */
export function parseAiResult(raw: unknown): { category: string; tags: string[] } | null {
  const data = parseAiJson(raw)
  if (!data) return null
  const category = typeof data.category === 'string' ? data.category.trim() : ''
  if (!CATEGORIES.includes(category)) return null
  return { category, tags: cleanAiTags(data.tags) }
}

/**
 * 把第二轮 AI(文档子类判定)的回复整理成 kind 数组(可以为空数组)。
 * 回复不是 JSON、缺少 kinds 数组,或出现不在 DOC_KINDS 里的项,都视为无法解析(返回 null,走失败重试)。
 */
export function parseAiDocKinds(raw: unknown): string[] | null {
  const data = parseAiJson(raw)
  if (!data || !Array.isArray(data.kinds)) return null
  const out: string[] = []
  for (const item of data.kinds) {
    if (typeof item !== 'string') return null
    const k = item.trim().toLowerCase()
    if (!DOC_KINDS.includes(k)) return null
    if (!out.includes(k)) out.push(k)
  }
  return out
}

// ---------------------------------------------------------------------------
// iPhone 屏幕截图识别
// ---------------------------------------------------------------------------

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0))
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const SCREENSHOT_WORD = ascii('Screenshot')
// EXIF 规范里 UserComment 的值以 8 字节编码标记开头,ASCII 文本是 "ASCII\0\0\0"
const SCREENSHOT_USERCOMMENT = [...ascii('ASCII'), 0, 0, 0, ...SCREENSHOT_WORD]

function indexOfBytes(buf: Uint8Array, pattern: number[], from = 0, to = buf.length): number {
  const last = Math.min(to, buf.length) - pattern.length
  outer: for (let i = from; i <= last; i++) {
    if (buf[i] !== pattern[0]) continue
    for (let j = 1; j < pattern.length; j++) if (buf[i + j] !== pattern[j]) continue outer
    return i
  }
  return -1
}

/**
 * 是不是 iPhone 屏幕截图:EXIF 的 UserComment 是 "Screenshot"。
 * 不依赖 exifr(它默认跳过 UserComment),直接在文件字节里找:
 * PNG 先逐块找 eXIf 块,在块里找 "Screenshot";其他格式或没找到 eXIf 块时,找 "ASCII\0\0\0Screenshot"。
 * 传入文件开头的一段字节即可(EXIF 在文件靠前的位置)。scripts/screenshot-to-sql.ts 里有同样逻辑的一份拷贝,改这里要同步改那里。
 */
export function isScreenshotBytes(buf: Uint8Array): boolean {
  if (PNG_SIGNATURE.every((b, i) => buf[i] === b)) {
    let p = 8
    while (p + 8 <= buf.length) {
      const len = ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0
      const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7])
      const start = p + 8
      if (type === 'eXIf') return indexOfBytes(buf, SCREENSHOT_WORD, start, start + len) >= 0
      if (type === 'IEND') break
      p = start + len + 4 // 跳过数据和 4 字节 CRC
    }
  }
  return indexOfBytes(buf, SCREENSHOT_USERCOMMENT) >= 0
}

// ---------------------------------------------------------------------------
// 地点
// ---------------------------------------------------------------------------

/** 照片地点:国家、省(州)、地点(市或更小的地方),每一项都可以没有 */
/** 地点。country / province(省、州)/ place(市)/ district(区、县)是行政区;name 是具体地名(学校、景点、商场等,可能没有);
 *  area 是包住这个点的"大地方"(校园、公园、商场、小区、景区),比 name 粗一级(name 是三号楼,area 是某某大学),可能没有;
 *  lat / lon 是手动选地点时那个地方的坐标(自动解析的照片用拍摄时的 GPS,不存这里) */
export type Location = { country?: string; province?: string; place?: string; district?: string; area?: string; name?: string; lat?: number; lon?: number }

const LOCATION_TEXT = ['country', 'province', 'place', 'district', 'area', 'name'] as const

/** 整理地点:只认上面这些字段,文字去首尾空格;至少要有一项文字,有一项超长或类型不对返回 null。坐标要成对、在合法范围内 */
export function normalizeLocation(raw: unknown): Location | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const out: Location = {}
  for (const key of LOCATION_TEXT) {
    const v = r[key]
    if (v === undefined || v === null) continue
    if (typeof v !== 'string') return null
    const t = v.trim().replace(/\s+/g, ' ')
    if (t.length > CONFIG.LOCATION_MAX_LENGTH) return null
    if (t) out[key] = t
  }
  if (!Object.keys(out).length) return null
  if (r.lat !== undefined && r.lat !== null) {
    const lat = Number(r.lat)
    const lon = Number(r.lon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
    out.lat = Math.round(lat * 1e6) / 1e6
    out.lon = Math.round(lon * 1e6) / 1e6
  }
  return out
}

/** 库里存的地点文字转成对象。NULL、'{}'(解析过但没有结果,或手动清空)和损坏的内容都返回 null */
export function parseLocation(text: string | null | undefined): Location | null {
  if (!text) return null
  try {
    return normalizeLocation(JSON.parse(text))
  } catch {
    return null
  }
}

// 反向解析落到这些小东西上时,它的名字当不了地名
const TINY_POI = new Set(['atm', 'bench', 'vending_machine', 'waste_basket', 'toilets', 'parking', 'parking_entrance', 'bicycle_parking', 'charging_station', 'post_box', 'telephone', 'fountain', 'drinking_water', 'photopoint', 'information', 'entrance', 'bus_stop', 'stop', 'platform', 'track', 'pitch'])

// 适合当地名的地方(学校、景点、公园、商场、小区、车站等,按 OSM 的类型)。Photon 反向解析会把包含这个点的区域一起列出来,从里面挑第一个
const AREA_POI = new Set([
  'university', 'college', 'school', 'kindergarten', 'hospital', 'library', 'townhall', 'place_of_worship', 'monastery', 'temple',
  'park', 'garden', 'nature_reserve', 'zoo', 'theme_park', 'water_park', 'attraction', 'museum', 'gallery', 'viewpoint', 'aquarium',
  'stadium', 'sports_centre', 'golf_course', 'resort', 'hotel', 'camp_site', 'beach', 'peak', 'island', 'lake', 'reservoir',
  'castle', 'memorial', 'monument', 'ruins', 'archaeological_site', 'square', 'mall', 'department_store', 'marketplace',
  'station', 'aerodrome', 'terminal', 'ferry_terminal', 'residential', 'commercial', 'retail', 'industrial', 'military',
])

// 找"所在区域"时问 Photon 的类型(osm_key:osm_value)
export const AREA_TAGS = [
  'amenity:university', 'amenity:college', 'amenity:school', 'amenity:hospital',
  'leisure:park', 'leisure:nature_reserve', 'leisure:stadium', 'tourism:theme_park', 'tourism:zoo', 'tourism:attraction',
  'shop:mall', 'landuse:residential', 'boundary:national_park',
]

/** 从 Photon 按 AREA_TAGS 反向查到的结果里挑出范围框(extent,[西, 北, 东, 南])包住这个点的区域,从大到小排。
 *  范围框只是外接矩形,还要用真实轮廓确认(见 inShape)。没有 extent 的是一个点,不算 */
export function areaCandidates(features: any[] | undefined, lat: number, lon: number): { name: string; osm: string; size: number }[] {
  const out: { name: string; osm: string; size: number }[] = []
  for (const f of features ?? []) {
    const p = f?.properties
    const e = p?.extent
    if (typeof p?.name !== 'string' || p.name.trim().length < 2 || !Array.isArray(e) || e.length !== 4) continue
    const [w, n, east, s] = e as number[]
    if (lon < w || lon > east || lat < s || lat > n) continue
    out.push({ name: p.name.trim().slice(0, CONFIG.LOCATION_MAX_LENGTH), osm: `${p.osm_type}${p.osm_id}`, size: (east - w) * (n - s) })
  }
  return out.sort((a, b) => b.size - a.size)
}

/** 点在不在真实轮廓(GeoJSON Polygon / MultiPolygon,带洞)里;不是面(点、线)返回 null,表示判断不了 */
export function inShape(lat: number, lon: number, geo: any): boolean | null {
  const polys: number[][][][] | null = geo?.type === 'Polygon' ? [geo.coordinates] : geo?.type === 'MultiPolygon' ? geo.coordinates : null
  if (!polys) return null
  const inRing = (ring: number[][]) => {
    let c = false
    for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      const [x1, y1] = ring[i]
      const [x2, y2] = ring[k]
      if (y1 > lat !== y2 > lat && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) c = !c
    }
    return c
  }
  return polys.some(([outer, ...holes]) => inRing(outer) && !holes.some(inRing))
}

/** k 近邻投票:这张照片自己查到的区域('' 表示没有)和附近几张照片的区域一起投票,票最多的胜出,平票留自己的。
 *  附近的照片常在同一个地方,GPS 偏一点、范围框差一点时,靠它们拉回来 */
export function voteArea(own: string, neighbors: string[]): string {
  const n = new Map<string, number>()
  for (const a of [own, ...neighbors]) n.set(a, (n.get(a) ?? 0) + 1)
  const top = Math.max(...n.values())
  return n.get(own) === top ? own : [...n].find(([, v]) => v === top)![0]
}

/** 两点距离(米,平面近似,几百米内够用) */
export function meters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180)) * 111320
  const y = (b.lat - a.lat) * 110540
  return Math.hypot(x, y)
}

/** 从 Photon 反向解析的结果(GeoJSON features)里挑一个适合当地名的名字,没有返回 undefined */
export function pickPlaceName(features: any[] | undefined): string | undefined {
  for (const f of features ?? []) {
    const p = f?.properties
    if (typeof p?.name === 'string' && p.name.length >= 2 && AREA_POI.has(p.osm_value)) return p.name.trim().slice(0, CONFIG.LOCATION_MAX_LENGTH)
  }
  return undefined
}

/** 把 Nominatim 反向解析(format=geocodejson)的结果整理成地点。没有国家(比如在海上)返回 null。
 *  行政区按 OSM 的 admin 级别取,不看 city / district 这些字段(那些字段在国内经常错位:把区当成市、把开发区当成区):
 *  level4 = 省(直辖市也在这一级),level5 = 地级市,level6 = 区 / 县 / 县级市。直辖市没有 level5,市就用 level4。
 *  国外的级别各不一样,市取 level5 起第一个有的,区取再往下一个 */
export function locationFromGeocoding(g: any): Location | null {
  if (!g?.country) return null
  const admin: Record<string, string> = g.admin ?? {}
  const lv = (n: number) => admin[`level${n}`] as string | undefined
  const province = lv(4) ?? lv(3) ?? g.state
  let place: string | undefined
  let district: string | undefined
  if (g.country_code === 'cn') {
    place = lv(5) ?? lv(4)
    district = lv(6)
  } else {
    const levels = [5, 6, 7, 8]
    const i = levels.findIndex((n) => lv(n))
    place = i >= 0 ? lv(levels[i]) : g.city
    district = i >= 0 ? levels.slice(i + 1).map(lv).find(Boolean) : undefined
  }
  place ??= g.city ?? province
  // 具体地名:点落在学校、景点这类有名字的地方才用它的名字;落在 ATM、长椅这种小东西上时不用,退回到所在的路
  const named = typeof g.name === 'string' && g.name.length >= 2 && !TINY_POI.has(g.osm_value) ? g.name : undefined
  const name = named ?? g.street
  const clip = (s: unknown) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, CONFIG.LOCATION_MAX_LENGTH) : undefined)
  return normalizeLocation({
    country: clip(g.country),
    province: clip(province),
    place: clip(place),
    district: district && district !== place ? clip(district) : undefined,
    name: name && ![place, district, province].includes(name) ? clip(name) : undefined,
  })
}

/** 从拍摄信息(meta 的 JSON 文本)里取经纬度,没有返回 null */
export function gpsOf(meta: string | null | undefined): { lat: number; lon: number } | null {
  if (!meta) return null
  try {
    const m = JSON.parse(meta)
    return typeof m?.lat === 'number' && typeof m?.lon === 'number' ? { lat: m.lat, lon: m.lon } : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// 相册集
// ---------------------------------------------------------------------------

/** 整理相册集名称:去首尾空格、合并连续空白;空或超长返回 null */
export function normalizeAlbumName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim().replace(/\s+/g, ' ')
  return t.length >= 1 && t.length <= CONFIG.ALBUM_NAME_MAX_LENGTH ? t : null
}

// ---------------------------------------------------------------------------
// 拍摄信息(设备、镜头、光圈快门、地点等),存在 assets.meta 里,详情栏用。照片和视频共用这一份,没有的字段不存
// ---------------------------------------------------------------------------

export type PhotoMeta = {
  make?: string // 设备厂商,如 Apple
  model?: string // 设备型号,如 iPhone 13
  software?: string // 系统/软件版本,如 17.1
  lens?: string // 镜头(照片)
  focalLength?: number // 焦距,毫米(照片)
  focalLength35?: number // 等效 35mm 焦距,毫米(照片)
  fNumber?: number // 光圈值,如 1.6(照片)
  exposureTime?: number // 快门时间,秒(照片;前端小于 1 秒时显示成 1/x)
  iso?: number // (照片)
  exposureProgram?: string // 曝光程序,exifr 原文,如 Normal program(照片)
  meteringMode?: string // 测光模式,exifr 原文,如 Pattern(照片)
  colorProfile?: string // 色彩配置:照片如 Display P3,视频如 BT.709、BT.2020 HLG
  videoCodec?: string // 视频编码,如 HEVC、H.264(视频)
  frameRate?: number // 帧率,如 29.97、60(视频)
  audioCodec?: string // 音频编码,如 AAC(视频,没有声音轨则不存)
  bitrate?: number // 平均码率,bit/s(视频)
  lat?: number // 拍摄地纬度
  lon?: number // 拍摄地经度
  fileSize?: number // 原文件大小,字节
}

// 曝光程序、测光模式的英文名照搬 exifr 自带的对照表,不翻译;0(未定义/未知)没有信息量,不记录
const EXPOSURE_PROGRAMS: Record<number, string> = {
  1: 'Manual', 2: 'Normal program', 3: 'Aperture priority', 4: 'Shutter priority', 5: 'Creative program', 6: 'Action program', 7: 'Portrait mode', 8: 'Landscape mode',
}
const METERING_MODES: Record<number, string> = {
  1: 'Average', 2: 'CenterWeightedAverage', 3: 'Spot', 4: 'MultiSpot', 5: 'Pattern', 6: 'Partial', 255: 'Other',
}

const metaText = (v: unknown) => {
  const t = typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, 100) : ''
  return t || undefined
}
const metaNum = (v: unknown, digits: number) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Number(n.toPrecision(digits)) : undefined
}

/** 经纬度合理才写入(0,0 多半是没定位的占位值) */
function putGps(meta: PhotoMeta, lat: unknown, lon: unknown) {
  const la = Number(lat)
  const lo = Number(lon)
  if (Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 && !(la === 0 && lo === 0)) {
    meta.lat = Number(la.toFixed(6))
    meta.lon = Number(lo.toFixed(6))
  }
}

/** 把 exifr 解析出的结果整理成拍摄信息,没有的字段不出现 */
export function buildPhotoMeta(p: any, fileSize?: number): PhotoMeta {
  const meta: PhotoMeta = {}
  const put = <K extends keyof PhotoMeta>(key: K, value: PhotoMeta[K] | undefined) => {
    if (value !== undefined) meta[key] = value
  }
  put('make', metaText(p?.Make))
  put('model', metaText(p?.Model))
  put('software', metaText(p?.Software))
  put('lens', metaText(p?.LensModel))
  put('focalLength', metaNum(p?.FocalLength, 3))
  put('focalLength35', metaNum(p?.FocalLengthIn35mmFormat, 3))
  put('fNumber', metaNum(p?.FNumber, 3))
  put('exposureTime', metaNum(p?.ExposureTime, 4))
  put('iso', metaNum(p?.ISO, 6))
  put('exposureProgram', EXPOSURE_PROGRAMS[Number(p?.ExposureProgram)])
  put('meteringMode', METERING_MODES[Number(p?.MeteringMode)])
  put('colorProfile', metaText(p?.ProfileDescription))
  putGps(meta, p?.latitude, p?.longitude)
  put('fileSize', metaNum(fileSize, 15))
  return meta
}

/** 把视频探测结果整理成拍摄信息(和照片同一个结构);读不到的字段不出现,至少有文件大小 */
export function buildVideoMeta(probe: VideoProbe | null, fileSize?: number): PhotoMeta {
  const meta: PhotoMeta = {}
  const i = probe?.info
  const put = <K extends keyof PhotoMeta>(key: K, value: PhotoMeta[K] | undefined) => {
    if (value !== undefined) meta[key] = value
  }
  put('make', metaText(i?.make))
  put('model', metaText(i?.model))
  put('software', metaText(i?.software))
  put('videoCodec', metaText(i?.videoCodec))
  put('frameRate', metaNum(i?.frameRate, 5))
  put('audioCodec', metaText(i?.audioCodec))
  put('colorProfile', metaText(i?.colorProfile))
  if (probe && probe.durationMs > 0 && fileSize) put('bitrate', Math.round((fileSize * 8) / (probe.durationMs / 1000)))
  putGps(meta, i?.lat, i?.lon)
  put('fileSize', metaNum(fileSize, 15))
  return meta
}