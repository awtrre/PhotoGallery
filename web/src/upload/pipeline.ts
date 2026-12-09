// 网页上传的完整流程:先在浏览器里生成预览图、缩略图(视频还有转换后的 MP4)(prepare),再把它们和原文件一起传给后端(send)。
// zip 不在浏览器里处理,整个传给后端的 zip 接口(sendZip)

import { api, ApiError } from '../api/client'
import type { Item, UploadPart } from '../api/types'
import { dateOf, extOf, UPLOAD, type Unit } from './config'
import { convertImage } from './image'
import { convertVideo } from './video'

export type Prepared = { thumb: Blob; preview: Blob; converted: Blob | null; warnings: string[] }

const tooBig = () => new Error(`Files over ${UPLOAD.MAX_BYTES / 1024 / 1024} MB can't be uploaded here. Use a ZIP or r2-drive instead.`)

/** 生成缩略图、预览图,视频还要转成 MP4。Live 图的封面取自照片,视频只转 MP4。视频转换比较久,onProgress 报告 0 到 1 的进度;signal 取消时视频转换会中止 */
export async function prepare(unit: Unit, onProgress: (p: number) => void, signal: AbortSignal): Promise<Prepared> {
  const { photo, video } = unit
  for (const f of [photo, video]) {
    if (!f) continue
    if (!extOf(f)) throw new Error('Unsupported file type')
    // 原文件原样上传,超过上限的先拦住,别白白转换
    if (f.size > UPLOAD.MAX_BYTES) throw tooBig()
  }
  if (photo) {
    const covers = await convertImage(photo)
    const vid = video ? await convertVideo(video, onProgress, signal, false) : null
    return { ...covers, converted: vid?.converted ?? null, warnings: vid?.warnings ?? [] }
  }
  const vid = await convertVideo(video!, onProgress, signal, true)
  return { thumb: vid.thumb!, preview: vid.preview!, converted: vid.converted, warnings: vid.warnings }
}

/** 一次上传已经走到哪一步:失败后重试时沿用同一个 id,已经传上去的文件不重传 */
export type Session = { id: string | null; done: Set<string> }
export const newSession = (): Session => ({ id: null, done: new Set() })

/**
 * 上传:领序号 → 缩略图、预览图、(视频的)转换后 MP4 → 原文件(最后传)→ 全部传完再提交入库。
 * Live 图照片和视频各传各提交。onProgress 是上传字节的进度 0 到 1
 */
export async function send(unit: Unit, prep: Prepared, session: Session, onProgress: (p: number) => void, signal: AbortSignal): Promise<Item | null> {
  const { photo, video } = unit
  const live = !!(photo && video)
  const main = photo ?? video!
  const coverExt = extOf(main)!
  const parts: { name: string; part: UploadPart; blob: Blob; ext: string }[] = [
    { name: 'thumb', part: 'thumb', blob: prep.thumb, ext: coverExt },
    { name: 'preview', part: 'preview', blob: prep.preview, ext: coverExt },
    ...(prep.converted ? [{ name: 'converted', part: 'converted' as const, blob: prep.converted, ext: extOf(video!)! }] : []),
    ...[photo, video].flatMap((f) => (f ? [{ name: `original:${f.name}`, part: 'original' as const, blob: f, ext: extOf(f)! }] : [])),
  ]
  const total = parts.reduce((n, p) => n + p.blob.size, 0)
  try {
    if (!session.id) {
      session.id = (await api.uploadBegin(coverExt, dateOf(main), live)).id
      session.done.clear()
    }
    const id = session.id
    let sent = 0
    for (const p of parts) {
      if (!session.done.has(p.name)) {
        try {
          await api.uploadPart(id, p.part, p.blob, { ext: p.ext, live, signal, onProgress: (loaded) => onProgress((sent + loaded) / total) })
        } catch (e) {
          // 原文件已存在:多半是上次传上去了但没收到回复,交给提交时核对大小
          if (!(p.part === 'original' && e instanceof ApiError && e.status === 409)) throw e
        }
        session.done.add(p.name)
      }
      sent += p.blob.size
      onProgress(sent / total)
    }
    let item: Item | null = null
    for (const f of [photo, video]) {
      if (f) item = (await api.uploadCommit(id, extOf(f)!, f.size, { live, signal })).item
    }
    return item
  } catch (e) {
    // 服务端明确拒绝(参数不对、文件对不上、id 被占用)时,这个 id 作废,重试从头领新的;网络问题则沿用
    if (e instanceof ApiError && (e.status === 400 || e.status === 409 || e.status === 413 || e.status === 415)) session.id = null
    throw e
  }
}

/** 上传 zip:整个交给后端,解压、配对、转换都在后端后台进行 */
export async function sendZip(file: File, onProgress: (p: number) => void, signal: AbortSignal): Promise<void> {
  await api.uploadZip(file, { signal, onProgress: (loaded, total) => onProgress(loaded / total) })
}
