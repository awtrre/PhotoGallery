import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { Item, PhotoDetail } from '../../api/types'
import { LivePhotoIcon, LocationPin, ScreenRecordingIcon, ScreenshotIcon, VideoIcon } from '../icons'
import IncludedIn from './IncludedIn'
import { locationLines } from '../../api/places'

// 地图库比较大,详情里有位置时才加载
const PhotoMap = lazy(() => import('../map/PhotoMap'))
const MAP_BG = 'bg-[rgb(242,243,240)] dark:bg-[rgb(12,12,12)]' // 和地图底色一样(见 PhotoMap 的 MAP_BG)
import { dateText, fileNameOf, formatBytes, formatDuration, resolutionLabel, timeText, weekdayName } from './motion'

const BLUE = 'text-[#3478f6]'
const CARD = 'sq-14 bg-black/[0.055] dark:bg-white/[0.09]'
const GRAY = 'text-neutral-500 dark:text-neutral-400'

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const fmtShutter = (sec: number) => (sec >= 1 ? `${+sec.toFixed(1)} s` : `1/${Math.round(1 / sec)} s`)
/** 视频的 HDR 叫法:库里记的是 BT.2020 HLG / PQ。苹果手机的 HLG 视频就是杜比视界,苹果相册也这么叫;其他设备叫 HDR */
function hdrLabel(profile: unknown, make: string): string {
  if (typeof profile !== 'string') return ''
  if (/dolby/i.test(profile)) return 'Dolby Vision'
  if (/HLG|PQ|HDR/i.test(profile)) return /apple/i.test(make) ? 'Dolby Vision' : 'HDR'
  return ''
}
const trimNum = (n: number) => String(+n.toFixed(1))

/** 详情栏里的各块信息。接口还没回来时先用列表里已有的字段(时间、文件名、尺寸),回来后补全 */
export default function DetailSheet({
  item,
  detail,
  error,
  onCaptionSave,
  onAdjustDate,
  onAdjustLocation,
  onOpenAlbum,
  onOpenMap,
}: {
  item: Item
  detail: PhotoDetail | null
  error: string | null
  onCaptionSave: (text: string) => void
  onAdjustDate: () => void
  onAdjustLocation: () => void
  onOpenAlbum?: (albumId: string) => void
  /** 点小地图:打开整页地图,停在这张照片的位置 */
  onOpenMap?: (at: { lat: number; lon: number }) => void
}) {
  const info = detail?.info ?? null
  const fileName = fileNameOf(item.kind === 'video' && item.originalVideo ? item.originalVideo : item.original)
  const ext = (fileName.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toUpperCase()

  // ---- caption:打字时只改本地,失去焦点才保存(没改就不请求)----
  const captionKey = `${item.id}\0${detail?.caption ?? ''}`
  const [prevCaptionKey, setPrevCaptionKey] = useState(captionKey)
  const [text, setText] = useState(detail?.caption ?? '')
  const saved = useRef(detail?.caption ?? '')
  const area = useRef<HTMLTextAreaElement>(null)
  if (captionKey !== prevCaptionKey) {
    // 换了一张照片、或详情回来了:同步文字(正在输入时 detail 不会变,不会冲掉输入)
    setPrevCaptionKey(captionKey)
    setText(detail?.caption ?? '')
  }
  useEffect(() => {
    saved.current = detail?.caption ?? ''
  }, [item.id, detail?.caption])
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.max(24, el.scrollHeight)}px`
  }, [text])
  const commit = () => {
    const t = text.trim()
    if (t === saved.current.trim()) return
    saved.current = t
    onCaptionSave(t)
  }

  // ---- 相机信息 ----
  const make = typeof info?.make === 'string' ? info.make : ''
  const model = typeof info?.model === 'string' ? info.model : ''
  const device = model ? (make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : model) : make
  const f35 = num(info?.focalLength35) ?? num(info?.focalLength)
  const fNum = num(info?.fNumber)
  const lensText = typeof info?.lens === 'string' ? info.lens.toLowerCase() : ''
  const lensName = lensText.includes('front') ? 'Front Camera' : lensText.includes('ultra') || (f35 !== null && f35 < 20) ? 'Ultra Wide Camera' : f35 !== null && f35 >= 60 ? 'Telephoto Camera' : f35 !== null ? 'Wide Camera' : ''
  const lensLine = [lensName, [f35 !== null ? `${trimNum(f35)} mm` : '', fNum !== null ? `ƒ${trimNum(fNum)}` : ''].filter(Boolean).join(' ')].filter(Boolean).join(' — ')
  const w = item.width ?? 0
  const h = item.height ?? 0
  const size = num(info?.fileSize)
  const isVideo = item.kind === 'video'
  // 录屏:大类是"录屏"(服务端按视频里 ReplayKit 写的标记识别),和苹果相册一样标题写 Screen Recording、没有镜头信息
  const isRecording = isVideo && item.category === '录屏'
  const dims = w && h ? `${w} × ${h}` : ''
  const line2 = [isVideo ? (w && h && !isRecording ? resolutionLabel(w, h) : '') : w && h ? `${Math.round((w * h) / 1e6)} MP` : '', dims, size ? formatBytes(size) : '', isVideo ? hdrLabel(info?.colorProfile, make) : '']
    .filter(Boolean)
    .join(' • ')
  const iso = num(info?.iso)
  const exposure = num(info?.exposureTime)
  const fps = num(info?.frameRate)
  const strip: string[] = isVideo
    ? [fps ? `${Math.round(fps)} FPS` : '', item.durationMs ? formatDuration(item.durationMs) : ''].filter(Boolean)
    : [iso !== null ? `ISO ${iso}` : '', f35 !== null ? `${trimNum(f35)} mm` : '', fNum !== null ? `ƒ${trimNum(fNum)}` : '', exposure ? fmtShutter(exposure) : ''].filter(Boolean)
  const badge = isVideo ? (typeof info?.videoCodec === 'string' ? info.videoCodec.toUpperCase() : ext) : ext === 'HEIC' ? 'HEIF' : ext // 苹果相册把 HEIC 文件叫 HEIF

  const isShot = /截图|screenshot/i.test(item.category ?? '') // 截图:标题写 Screenshot,右边是截图图标(和 Live Photo、视频一样)

  // ---- 地点 ----
  const loc = detail?.location
  const { title: locTitle, sub: locSub } = locationLines(loc)
  const coords = detail?.coords ?? null
  const pin = useMemo(() => (coords ? [{ ...item, lat: coords.lat, lon: coords.lon }] : []), [item, coords])

  return (
    <div className="text-[17px] text-black dark:text-white">
      {/* 详情栏外框是灰底(拉到底也是灰的),只有写说明这一块是白的 */}
      <div className="bg-white px-4 pt-3.5 pb-3 dark:bg-black">
        <textarea
          ref={area}
          value={text}
          rows={1}
          maxLength={1000}
          placeholder="Add a Caption"
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          className="block w-full resize-none bg-transparent text-[17px] leading-[24px] outline-none placeholder:text-neutral-300 dark:placeholder:text-neutral-600"
        />
      </div>

      <div className="bg-[#f6f6f8] px-4 pt-4 dark:bg-[#0b0b0c]" style={{ minHeight: 360, paddingBottom: 'max(env(safe-area-inset-bottom), 16px)' }}>
        <div className="flex items-baseline justify-between gap-3">
          <div className="text-[15px] leading-snug font-medium whitespace-nowrap">
            {weekdayName(item.takenAt)} <span className={GRAY}>•</span> {dateText(item.takenAt)} <span className={GRAY}>•</span> {timeText(item.takenAt)}
          </div>
          <button type="button" onClick={onAdjustDate} className={`shrink-0 text-[15px] font-medium ${BLUE}`}>
            Adjust
          </button>
        </div>
        <div className={`mt-0.5 truncate text-[15px] ${GRAY}`}>{fileName}</div>

        {/* 相机信息卡:详情没到之前先占好位置,到了再显示,下面的内容不会被挤动 */}
        {!detail && !error ? (
          <div className={`mt-4 h-[150px] ${CARD}`} />
        ) : (
        <div className={`mt-4 overflow-hidden ${CARD}`}>
          <div className="flex items-center justify-between gap-3 bg-black/[0.045] px-4 py-3 dark:bg-white/[0.05]">
            <span className="min-w-0 truncate text-[16px] font-medium">{isRecording ? 'Screen Recording' : device || (item.kind === 'live' ? 'Live Photo' : isVideo ? 'Video' : isShot ? 'Screenshot' : 'Photo')}</span>
            <span className="flex shrink-0 items-center gap-2.5">
              {badge && <span className="rounded bg-neutral-400/70 px-2 py-px text-[12px] font-semibold tracking-wide text-white dark:bg-neutral-500/70">{badge}</span>}
              {item.kind === 'live' ? <LivePhotoIcon size={22} className={GRAY} /> : isRecording ? <ScreenRecordingIcon size={22} className={GRAY} /> : isVideo ? <VideoIcon size={22} className={GRAY} /> : isShot ? <ScreenshotIcon size={22} className={GRAY} /> : null}
            </span>
          </div>
          {(lensLine || line2 || isRecording) && (
            <div className={`border-t border-black/10 px-4 py-2.5 text-[14px] leading-6 dark:border-white/10 ${GRAY}`}>
              {lensLine ? <div>{lensLine}</div> : isRecording && <div>No lens information</div>}
              {line2 && <div>{line2}</div>}
            </div>
          )}
          {strip.length > 0 && (
            <div className={`flex border-t border-black/10 py-2.5 text-[13px] dark:border-white/10 ${GRAY}`}>
              {strip.map((s, i) => (
                <div key={i} className={`flex-1 text-center ${i > 0 ? 'border-l border-black/10 dark:border-white/10' : ''}`}>
                  {s}
                </div>
              ))}
            </div>
          )}
        </div>
        )}

        {/* 地点 */}
        {!detail && !error ? (
          <div className={`mt-4 h-[46px] ${CARD}`} />
        ) : locTitle || coords ? (
          <div className={`mt-4 overflow-hidden ${CARD}`}>
            {/* 小地图:照片的缩略图钉在拍摄的地方,点一下打开整页地图(和苹果相册一样) */}
            {coords && (
              <Suspense fallback={<div className={`h-[180px] ${MAP_BG}`} />}>
                {/* 不按坐标重建:改了地点时地图自己跳过去(旧图盖着、新图画好再换,不闪) */}
                <PhotoMap items={pin} center={coords} zoom={14} interactive={false} onTap={() => onOpenMap?.(coords)} className="relative h-[180px]" />
              </Suspense>
            )}
            <div className="flex items-center gap-2.5 px-4 py-3">
              {!coords && <LocationPin size={20} className={GRAY} />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]">{locTitle || 'Unknown Location'}</span>
                {locSub && <span className={`block truncate text-[13px] ${GRAY}`}>{locSub}</span>}
              </span>
              <button type="button" onClick={onAdjustLocation} className={`shrink-0 text-[15px] font-medium ${BLUE}`}>
                Adjust
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={onAdjustLocation} className={`mt-4 block w-full py-3 text-center text-[16px] ${BLUE} ${CARD}`}>
            Add a location…
          </button>
        )}

        {/* 所在的相册集:1 个直接显示名字,2 个及以上显示 "N albums",点开再选(手机上也能点) */}
        {detail && detail.albums.length > 0 && <IncludedIn albums={detail.albums} onOpenAlbum={onOpenAlbum} />}

        {error && !detail && <div className="mt-6 text-center text-[15px] text-red-500">{error}</div>}
      </div>
    </div>
  )
}
