// 视频:原文件原样上传(MOV 就是 MOV),浏览器另外生成两样东西:
//  1. 转换后的 MP4(H.264 + AAC,压缩过)——对应后端的 _app/video/,网页播放用
//  2. 封面(缩略图和预览图,WebP)——从原视频截取第 1 秒的画面
// 用 mediabunny(基于浏览器自带的 WebCodecs,有硬件加速),能读 MOV、MP4、WebM、MKV。AVI、3GP 读不了,会提示改用 zip 或 r2-drive 上传。

import { ALL_FORMATS, BlobSource, BufferTarget, CanvasSink, Conversion, ConversionCanceledError, Input, Mp4OutputFormat, Output, Quality } from 'mediabunny'
import { UPLOAD } from './config'
import { fitEdge, makeCovers } from './encode'
import type { ConvertedImage } from './image'

/** thumb、preview 在不需要封面时(Live 图的视频,封面由照片提供)为 null */
export type ConvertedVideo = { converted: Blob; thumb: Blob | null; preview: Blob | null; warnings: string[] }

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
const openInput = (file: File) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS })

/** 从原视频截封面:第 1 秒(视频不足 1 秒取第 0 秒),缩到预览图宽度再生成预览图和缩略图 */
async function grabCovers(file: File): Promise<ConvertedImage> {
  const input = openInput(file)
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new Error('No video track found')
    const duration = await input.computeDuration()
    const first = await track.getFirstTimestamp()
    const sink = new CanvasSink(track, { width: Math.min(UPLOAD.PREVIEW_WIDTH, track.displayWidth) })
    const at = Math.max(first, duration <= UPLOAD.COVER_SECOND ? 0 : UPLOAD.COVER_SECOND)
    let frame = await sink.getCanvas(at)
    if (!frame) {
      for await (const f of sink.canvases(first)) {
        frame = f
        break
      }
    }
    if (!frame) throw new Error('Could not read a frame from this video')
    return await makeCovers(frame.canvas, frame.canvas.width, frame.canvas.height)
  } finally {
    input.dispose()
  }
}

type Plan = { transcode: false } | { transcode: true; width: number; height: number; bitrate: number }

/** 按计划转一遍,返回 MP4。remux 时只换封装,不重新编码 */
async function runConversion(file: File, plan: Plan, onProgress: (p: number) => void, signal: AbortSignal, warnings: string[]): Promise<Blob> {
  const input = openInput(file)
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() }) // 元数据放文件开头,网页边下边播
  let conversion: Conversion | null = null
  const abort = () => void conversion?.cancel()
  try {
    conversion = await Conversion.init({
      input,
      output,
      video: plan.transcode ? { width: plan.width, height: plan.height, fit: 'fill', codec: 'avc', quality: new Quality({ bitrate: plan.bitrate }) } : {},
      // 原视频的声音已经是 AAC(iPhone 都是)就原样复制;其他编码转成 AAC
      audio: { codec: 'aac', quality: new Quality({ bitrate: UPLOAD.VIDEO_AUDIO_BITRATE }) },
    })
    if (!conversion.isValid) throw new Error("This browser can't convert this video. Try uploading it as a ZIP instead.")
    const note = 'The sound could not be converted and was removed.'
    for (const d of conversion.discardedTracks) {
      if (d.reason !== 'discarded_by_user' && d.track.type === 'audio' && !warnings.includes(note)) warnings.push(note)
    }
    conversion.onProgress = onProgress
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    signal.addEventListener('abort', abort, { once: true })
    await conversion.execute()
    const buffer = output.target.buffer
    if (!buffer) throw new Error('Video conversion produced no output')
    return new Blob([buffer], { type: 'video/mp4' })
  } catch (e) {
    if (e instanceof ConversionCanceledError) throw new DOMException('Aborted', 'AbortError')
    throw e
  } finally {
    signal.removeEventListener('abort', abort)
    input.dispose()
  }
}

export async function convertVideo(file: File, onProgress: (p: number) => void, signal: AbortSignal, withCovers = true): Promise<ConvertedVideo> {
  const warnings: string[] = []

  // 先看这个浏览器能不能解码,不能就别白转
  const probe = openInput(file)
  let width: number, height: number, duration: number, codec: string | null
  try {
    const track = await probe.getPrimaryVideoTrack()
    if (!track) throw new Error('No video track found. Videos in AVI or 3GP format are not supported here.')
    if (!(await track.canDecode())) throw new Error("This browser can't decode this video format. Try Safari, or upload it as a ZIP instead.")
    ;[width, height, codec] = [track.displayWidth, track.displayHeight, track.codec]
    duration = await probe.computeDuration()
  } finally {
    probe.dispose()
  }

  const covers = withCovers ? await grabCovers(file) : { thumb: null, preview: null }
  const srcBitrate = duration > 0 ? (file.size * 8) / duration : Infinity
  const done = (converted: Blob): ConvertedVideo => ({ converted, ...covers, warnings })

  // 1. 已经是 H.264、尺寸不超、文件不大:只换封装
  const top = UPLOAD.VIDEO_LADDER[0]
  if (codec === 'avc' && Math.max(width, height) <= top.maxEdge && file.size <= UPLOAD.VIDEO_REMUX_MAX_BYTES) {
    const video = await runConversion(file, { transcode: false }, onProgress, signal, warnings)
    if (video.size <= UPLOAD.MAX_BYTES) return done(video)
  }

  // 2. 重新编码,超过上限就换更低的一档
  for (const rung of UPLOAD.VIDEO_LADDER) {
    const [w, h] = fitEdge(width, height, rung.maxEdge)
    const bitrate = Math.round(Math.max(UPLOAD.VIDEO_MIN_BITRATE, Math.min(rung.bitrate, srcBitrate * 0.9)))
    const video = await runConversion(file, { transcode: true, width: even(w), height: even(h), bitrate }, onProgress, signal, warnings)
    if (video.size <= UPLOAD.MAX_BYTES) return done(video)
  }
  throw new Error(`The converted video is still over ${UPLOAD.MAX_BYTES / 1024 / 1024} MB. Try trimming it first.`)
}
