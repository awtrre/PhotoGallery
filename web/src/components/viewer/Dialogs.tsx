import { Glass } from 'konsta/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../../api/client'
import { geoNear, whenStoreReady } from '../../lib/photoStore'
import { patchAlbumEverywhere } from '../../hooks/useAlbums'
import { broadcastAlbumAdd } from '../../lib/itemEvents'
import { nearbyPlaces, searchPlaces, type PlaceHit } from '../../api/places'
import type { AlbumSummary, Item, Location } from '../../api/types'
import { softShadow } from '../glassStyle'
import AlbumEditSheet from '../collections/albums/AlbumEditSheet'
import { PickTile } from '../collections/albums/AlbumTile'
import AlbumContextMenu, { type CtxTarget } from '../collections/albums/AlbumContextMenu'
import { AddToAlbum, AllItemsIcon, ArchiveIcon, Copy, NotPersonIcon, PlusIcon, CalendarClock, Chevron, LocationPin, Magnifier, Slideshow, XMark, TrashIcon } from '../icons'
import { dateText, timeText } from './motion'
import { LoadingCenter } from '../common/Loading'
import { Sheet } from '../collections/shared/EditSheet'
import { TOP_X } from '../common/KeyboardSafe'

// ======================= Adjust Date & Time =======================

const pad = (n: number) => String(n).padStart(2, '0')
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const fullText = (ms: number) => `${dateText(ms)} at ${timeText(ms).replace(/^(\d+:\d+)/, `$1:${pad(new Date(ms).getUTCSeconds())}`)}`

/** 改拍摄时间:日历选日期,时间用系统的时间选择器。takenAt 是墙上时间(按 UTC 记),所以全程用 UTC 字段,不涉及时区换算 */
export function AdjustDateSheet({ takenAt, onSubmit, onClose }: { takenAt: number; onSubmit: (ms: number) => Promise<void>; onClose: () => void }) {
  const orig = new Date(takenAt)
  const [y, setY] = useState(orig.getUTCFullYear())
  const [m, setM] = useState(orig.getUTCMonth())
  const [d, setD] = useState(orig.getUTCDate())
  const [time, setTime] = useState(`${pad(orig.getUTCHours())}:${pad(orig.getUTCMinutes())}`)
  const [viewY, setViewY] = useState(y)
  const [viewM, setViewM] = useState(m)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [hh, mm] = time.split(':').map(Number)
  const adjusted = Date.UTC(y, m, d, hh || 0, mm || 0, orig.getUTCSeconds())
  const changed = adjusted !== takenAt

  const first = (new Date(Date.UTC(viewY, viewM, 1)).getUTCDay() + 6) % 7 // 周一为一周的第一天
  const days = new Date(Date.UTC(viewY, viewM + 1, 0)).getUTCDate()
  const step = (n: number) => {
    const t = new Date(Date.UTC(viewY, viewM + n, 1))
    setViewY(t.getUTCFullYear())
    setViewM(t.getUTCMonth())
  }

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await onSubmit(adjusted)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t adjust the date')
      setBusy(false)
    }
  }

  return (
    <Sheet
      title="Adjust Date & Time"
      onClose={onClose}
      action={
        <button type="button" disabled={!changed || busy} onClick={submit} className="bg-primary h-11 rounded-full px-5 text-[17px] font-semibold text-white disabled:opacity-40">
          Adjust
        </button>
      }
    >
      {/* 照苹果:卡片圆角大、字号大(17pt),卡片之间、卡片里都留得宽 */}
      <div className="px-4 pt-5 pb-6">
        <div className="sq-22 bg-white px-4 dark:bg-neutral-800">
          <div className="flex items-center justify-between gap-3 border-b-[0.5px] border-black/[0.15] py-4 text-[17px] dark:border-white/[0.15]">
            <span className="shrink-0">Original</span>
            <span className="truncate text-neutral-400">{fullText(takenAt)}</span>
          </div>
          <div className="flex items-center justify-between gap-3 py-4 text-[17px]">
            <span className="shrink-0">Adjusted</span>
            <span className="truncate text-neutral-400">{fullText(adjusted)}</span>
          </div>
        </div>

        <div className="sq-22 mt-6 bg-white px-4 pt-6 pb-5 dark:bg-neutral-800">
          <div className="mb-4 flex h-10 items-center justify-between pr-1 pl-3">
            {/* 点月份标题:弹出系统自带的年月滚轮(上面盖一个透明的 month 输入框),快速跳到别的年月 */}
            <label className="relative flex items-center gap-1.5 text-[20px] font-bold">
              {MONTHS[viewM]} {viewY}
              <Chevron dir="right" size={16} className="text-[#007aff] dark:text-[#0a84ff]" />
              <input
                type="month"
                aria-label="Choose month and year"
                value={`${viewY}-${pad(viewM + 1)}`}
                onChange={(e) => {
                  const [yy, mo] = e.target.value.split('-').map(Number)
                  if (!yy || !mo) return
                  setViewY(yy)
                  setViewM(mo - 1)
                }}
                className="absolute inset-0 h-full w-full opacity-0"
              />
            </label>
            <div className="flex gap-2 text-[#007aff] dark:text-[#0a84ff]">
              <button type="button" aria-label="Previous month" className="grid h-10 w-10 place-items-center" onClick={() => step(-1)}>
                <Chevron dir="left" size={22} />
              </button>
              <button type="button" aria-label="Next month" className="grid h-10 w-10 place-items-center" onClick={() => step(1)}>
                <Chevron dir="right" size={22} />
              </button>
            </div>
          </div>
          <div className="grid grid-cols-7 text-center text-[13px] font-semibold text-neutral-400">
            {['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].map((w) => (
              <div key={w} className="pb-2">
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 text-center text-[20px]">
            {Array.from({ length: first }, (_, i) => (
              <div key={`b${i}`} />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const day = i + 1
              const on = viewY === y && viewM === m && day === d
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => {
                    setY(viewY)
                    setM(viewM)
                    setD(day)
                  }}
                  className={`mx-auto flex h-11 w-11 items-center justify-center rounded-full ${on ? 'bg-[#007aff] font-semibold text-white dark:bg-[#0a84ff]' : ''}`}
                >
                  {day}
                </button>
              )
            })}
            {/* 不管这个月几行,都补满 6 行:卡片高度固定,翻月、滚滚轮时下面不跳(苹果也是) */}
            {Array.from({ length: 42 - first - days }, (_, i) => (
              <div key={`a${i}`} className="h-11" />
            ))}
          </div>
          <div className="mt-4 flex items-center justify-between pl-3">
            <span className="text-[17px] font-semibold">Time</span>
            {/* iOS 时间框里的字默认靠左,改居中 */}
            <input type="time" value={time} onChange={(e) => e.target.value && setTime(e.target.value)} className="h-9 rounded-full bg-neutral-200/80 px-3.5 text-center text-[17px] dark:bg-neutral-700 [&::-webkit-date-and-time-value]:text-center" />
          </div>
        </div>
        {error && <p className="mt-3 text-center text-[15px] text-red-500">{error}</p>}
      </div>
    </Sheet>
  )
}

// ======================= Adjust Location =======================

/** 改地点页的图标,照苹果相册画:实心圆底(蓝 / 红),中间一个白色大头针(圆头带小孔 + 细针);
 *  crossed = No Location:大头针上压一道斜杠,斜杠两边用底色描一圈,像是把针切开 */
function PinBadge({ crossed = false }: { crossed?: boolean }) {
  const bg = crossed ? '#eb4d3d' : '#0a84ff'
  return (
    <svg width={32} height={32} viewBox="0 0 32 32" className="shrink-0" aria-hidden>
      <circle cx="16" cy="16" r="16" fill={bg} />
      <path d="M16 15.2v9.6" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="16" cy="11" r="5" fill="#fff" />
      <circle cx="16" cy="11" r="1.7" fill={bg} />
      {crossed && <path d="M9.5 7.5 22.5 24.5" stroke={bg} strokeWidth="4.6" strokeLinecap="round" />}
      {crossed && <path d="M9.5 7.5 22.5 24.5" stroke="#fff" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  )
}

/** 改地点:输入地名,下面列出搜到的地方(带所在的区 / 市 / 省;同名的先列离这张照片拍摄地近的,别处的也在);
 *  还没输入时列出拍摄地附近的地方。只能从列表里选(带坐标),不能自己起名字。
 *  coords:这张照片自己的位置;没有就用拍摄时间最近的一张有位置的照片,当参考点 */
export function AdjustLocationSheet({ current, coords, takenAt, onSubmit, onClose }: { current: Location | null; coords: { lat: number; lon: number } | null; takenAt?: number; onSubmit: (loc: Location | null) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('')
  const [found, setFound] = useState<{ q: string; hits: PlaceHit[]; failed: boolean }>({ q: '', hits: [], failed: false })
  const [around, setAround] = useState<PlaceHit[] | null>(null)
  const [nearby, setNearby] = useState<{ lat: number; lon: number } | null>(null)
  const near = coords ?? nearby
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const t = window.setTimeout(() => input.current?.focus({ preventScroll: true }), 280) // 等升起动画走完再弹键盘,页面不会抖
    return () => window.clearTimeout(t)
  }, [])
  useEffect(() => {
    if (coords) return
    let live = true
    void whenStoreReady().then(() => {
      const near = geoNear(takenAt)
      if (live && near) setNearby(near)
    })
    return () => {
      live = false
    }
  }, [coords, takenAt])
  // 还没输入时的提示:参考点附近的地方
  useEffect(() => {
    if (!near) return
    const ctl = new AbortController()
    nearbyPlaces(near, ctl.signal).then(setAround).catch(() => !ctl.signal.aborted && setAround([]))
    return () => ctl.abort()
  }, [near])

  const q = text.trim()
  // 停下输入 300 毫秒再搜;换了文字就丢掉上一次还没回来的。结果记着是哪个词搜的,词变了就不显示旧结果
  useEffect(() => {
    if (!q) return
    const ctl = new AbortController()
    const t = window.setTimeout(() => {
      searchPlaces(q, near, ctl.signal)
        .then((hits) => setFound({ q, hits, failed: false }))
        .catch((e) => {
          if (ctl.signal.aborted) return
          console.warn('[地名搜索失败]', e)
          setFound({ q, hits: [], failed: true })
        })
    }, 300)
    return () => {
      ctl.abort()
      window.clearTimeout(t)
    }
  }, [q, near])
  const done = !!q && found.q === q
  const hits = q ? (done ? found.hits : []) : (around ?? [])

  const pick = async (loc: Location | null) => {
    setBusy(true)
    setError('')
    try {
      await onSubmit(loc)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t adjust the location')
      setBusy(false)
    }
  }

  // 和苹果相册一样的平铺列表:白底、没有卡片,分隔线是半像素细线、从文字处一直画到右边
  const row = (key: string, icon: ReactNode, title: string, sub: string, onClick: () => void) => (
    <button key={key} type="button" onClick={onClick} className="flex w-full items-center gap-3.5 pl-5 text-left active:bg-black/[0.04] dark:active:bg-white/[0.06]">
      {icon}
      {/* 最小高度按两行(名字 + 所在地)算,只有一行的 No Location 也一样高 */}
      <span className="flex min-h-[73px] min-w-0 flex-1 flex-col justify-center border-b-[0.5px] border-black/[0.15] py-3 pr-5 dark:border-white/[0.15]">
        <span className="block truncate text-[17px] font-medium">{title}</span>
        {sub && <span className="mt-0.5 block truncate text-[14px] text-neutral-400">{sub}</span>}
      </span>
    </button>
  )
  const note = (t: string) => <div className="px-4 py-6 text-center text-[15px] text-neutral-400">{t}</div>

  return (
    <Sheet title="Adjust Location" onClose={onClose} bg="bg-white dark:bg-[#1c1c1e]">
      <div className="pb-6">
        <div className="px-4">
          <div className="flex items-center gap-2.5 rounded-full bg-white px-4 py-2.5 shadow-sm dark:bg-neutral-800">
            <Magnifier size={18} className="text-neutral-500" />
            <input
              ref={input}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} // 回车只收起键盘,好看全列表;地点要点选
              placeholder="Enter New Location"
              maxLength={30}
              enterKeyHint="done"
              className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-neutral-400"
            />
            {text && (
              <button type="button" aria-label="Clear" onClick={() => (setText(''), input.current?.focus({ preventScroll: true }))} className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-neutral-400 text-white dark:bg-neutral-500">
                <XMark size={11} />
              </button>
            )}
          </div>
        </div>
        <div className={busy ? 'pointer-events-none opacity-60' : ''}>
          {current && <div className="mt-3">{row('none', <PinBadge crossed />, 'No Location', '', () => pick(null))}</div>}
          {/* 加载中、还没输入又没有参考点时都留空,不写字 */}
          {hits.length > 0 && <div className={current ? '' : 'mt-3'}>{hits.map((h) => row(`hit:${h.key}`, <PinBadge />, h.name, h.sub, () => pick(h.location)))}</div>}
          {q && done && hits.length === 0 && note(found.failed ? 'Couldn’t search places. Check the connection.' : 'No Results')}
        </div>
        {error && <p className="mt-3 text-center text-[15px] text-red-500">{error}</p>}
      </div>
    </Sheet>
  )
}

// ======================= Add to Album =======================

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))


/**
 * Add to Album(照苹果):弹出一页,三列相册封面,点哪个就把照片(查看器里是当前这张,相册里选了几张就是几张)加进去。
 * 右上角的 + 新建相册:直接用相册页的"新建相册"面板(名字可以不写、可以再加照片、换封面),这些照片已经预先放在里面。
 * 加完滑下去,onDone 收到一句提示("Added to …")
 */
export function AddToAlbumSheet({ photos, onDone, onError, onClose }: { photos: Item[]; onDone: (message: string) => void; /** 后台保存失败(面板已经关了) */ onError?: (message: string) => void; onClose: () => void }) {
  const [albums, setAlbums] = useState<AlbumSummary[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  // 长按出来的封面预览;点它加进去时要用 Sheet 给的 close(滑下去再关)
  const [peek, setPeek] = useState<CtxTarget | null>(null)
  const closeRef = useRef<() => void>(() => {})
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    api
      .albums('modified')
      .then((r) => alive && setAlbums(r.albums))
      .catch((e) => alive && (setAlbums([]), setError(errText(e))))
    return () => {
      alive = false
    }
  }, [])

  // 点了就关,在后台存;失败由 onError 提示
  const addTo = (a: AlbumSummary, close: () => void) => {
    if (busy) return
    setBusy(true)
    close()
    // 和换封面一样:先在界面上加好(相册里插进这些照片、张数和封面跟着变),改动进发件箱;只有被拒才提示
    const fresh = photos.filter((p) => !a.cover || p.id !== a.cover.id)
    patchAlbumEverywhere(a.id, { count: a.count + fresh.length, cover: a.cover ?? (photos[0] ? { id: photos[0].id, thumb: photos[0].thumb } : null) })
    broadcastAlbumAdd(a.id, photos)
    onDone(`Added to “${a.name}”`)
    api.albumAdd(a.id, photos.map((p) => p.id)).catch((e) => onError?.(errText(e)))
  }

  return (
    <>
      <Sheet
        title="Add to Album"
        onClose={onClose}
        action={
          <Glass component="button" highlight={false} aria-label="New Album" onClick={() => setCreating(true)} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`}>
            <PlusIcon size={22} />
          </Glass>
        }
      >
        {(close) => (
          <div className="px-6 pt-3 pb-8">
            {albums === null && <LoadingCenter />}
            {albums && albums.length === 0 && !error && <p className="py-16 text-center text-[15px] text-neutral-400">No albums yet. Tap + to create one.</p>}
            <div className={`grid grid-cols-3 gap-3 ${busy ? 'pointer-events-none opacity-60' : ''}`}>
              {albums?.map((a) => (
                <PickTile key={a.id} album={a} onTap={() => addTo(a, close)} onLongPress={(info) => ((closeRef.current = close), setPeek({ ...info, album: a }))} />
              ))}
            </div>
            {error && <p className="mt-4 text-center text-[15px] text-red-500">{error}</p>}
          </div>
        )}
      </Sheet>
      {/* 比 sheet(z-50)高;点浮起来的封面 = 加进这个相册 */}
      <AlbumContextMenu
        target={peek}
        onClose={() => setPeek(null)}
        onOpen={(a) => addTo(a, closeRef.current)}
        origin={(a) => `[data-pick-tile="${CSS.escape(a.id)}"]`}
        z={[55, 56]}
      />
      {creating && (
        <AlbumEditSheet
          mode={{ type: 'create' }}
          level={2}
          initialPhotos={photos}
          contained
          onClose={() => setCreating(false)}
          onSaved={(album) => {
            onDone(`Added to “${album.name}”`)
            onClose()
          }}
        />
      )}
    </>
  )
}

// ======================= 右上角 … 菜单 =======================

export type MenuAction = 'copy' | 'library' | 'slideshow' | 'album' | 'date' | 'location' | 'hide' | 'extra'

/** canCopy:视频不能复制 */
/** 分组:Copy / Show in All Photos / Slideshow,Add to Album,改日期 / 地点,最下面归档和移除(相册、精选、旅行、人物里的)。
 *  canCopy:视频不能复制;inLibrary:有 Show in All Photos(相册、搜索结果、地图里打开的才有) */
export function MoreMenu({ archived, canCopy, inLibrary, extra, onPick, onClose }: { archived: boolean; canCopy: boolean; inLibrary: boolean; /** Archive 下面多一项(精选里的 Remove from Featured) */ extra?: string; onPick: (a: MenuAction) => void; onClose: () => void }) {
  const row = (action: MenuAction, icon: ReactNode, label: string, danger = false) => (
    <button key={action} type="button" onClick={() => onPick(action)} className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-left text-[17px] active:bg-black/5 dark:active:bg-white/10 ${danger ? 'text-[#ff3b30]' : ''}`}>
      <span className="grid w-6 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 flex-1">{label}</span>
    </button>
  )
  const divider = <div className="mx-3 my-1 h-px bg-black/10 dark:bg-white/15" />
  return (
    <div className="absolute inset-0 z-40" onClick={onClose}>
      <Glass
        highlight={false}
        // 位置和 Filter 菜单一致:顶端、右边缘和右上角的 ... 按钮对齐,弹出时刚好盖住它,圆角也贴着它
        className={`vwr-menu absolute w-[250px] rounded-[26px] p-1.5 text-black dark:text-white ${softShadow}`}
        style={{ top: 'calc(env(safe-area-inset-top) + 8px)', right: TOP_X, transformOrigin: 'calc(100% - 22px) 22px', animation: 'vwr-menu-in 200ms cubic-bezier(0.22,1,0.36,1)' }}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        {canCopy && row('copy', <Copy size={24} />, 'Copy')}
        {inLibrary && row('library', <AllItemsIcon size={24} />, 'Show in All Photos')}
        {row('slideshow', <Slideshow size={24} />, 'Slideshow')}
        {divider}
        {row('album', <AddToAlbum size={24} />, 'Add to Album')}
        {divider}
        {row('date', <CalendarClock size={24} />, 'Adjust Date & Time')}
        {row('location', <LocationPin size={24} />, 'Adjust Location')}
        {/* 归档、移除放最下面,单独一组,红色(Unarchive 不算) */}
        {divider}
        {row('hide', <ArchiveIcon size={24} />, archived ? 'Unarchive' : 'Archive', !archived)}
        {/* 人物里是 This Is Not 某某:和头像菜单一样的禁止图标;相册 / 精选 / 旅行里的移除用垃圾桶 */}
        {extra && row('extra', extra.startsWith('This Is Not') ? <NotPersonIcon size={24} /> : <TrashIcon size={24} />, extra, true)}
      </Glass>
    </div>
  )
}
