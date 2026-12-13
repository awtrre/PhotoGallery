import { syncStore } from './lib/photoStore'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { App, Glass } from 'konsta/react'
import PhotoGrid, { type PhotoGridHandle, type TileRect } from './components/PhotoGrid'
import FilterMenu from './components/FilterMenu'
import { useTimeline, useViewerList } from './hooks/useTimeline'
import { useLibraryOptions, buildQuery } from './hooks/useLibraryOptions'
import SearchPage from './components/SearchPage'
import { usePhotoMenu } from './components/photoMenu/usePhotoMenu'
import { softShadow } from './components/glassStyle'
import PhotoViewer from './components/viewer/PhotoViewer'
import { UploadButton, UploadPanel } from './components/UploadMenu'
import { useUploader } from './hooks/useUploader'
import Header from './components/common/Header'
import { blockEdgeBack } from './components/common/edgeBack'
import CollectionsPage, { type AlbumRequest } from './components/collections/CollectionsPage'
import { formatRange, itemsLabel } from './lib/format'
import type { Item, TimelineSource } from './api/types'

type Tab = 'library' | 'collections'

function TabButton({ active, label, onClick, children }: { active: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`flex h-[52px] min-w-[96px] flex-col items-center justify-center gap-0.5 rounded-full px-3 text-[11px] font-medium transition-colors ${
        active ? 'text-primary bg-black/5 font-semibold dark:bg-white/10' : 'text-black dark:text-white'
      }`}
    >
      <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
        {children}
      </svg>
      {label}
    </button>
  )
}

/** Library 标签的图标(实心:后面一张照片,前面一张带太阳和山;前一张周围留一圈空隙) */
const LibraryGlyph = () => (
  <>
    <path d="M5.8 2.2H13A3.6 3.6 0 0 1 16.59 5.6H10.6A5 5 0 0 0 5.6 10.6V16.59A3.6 3.6 0 0 1 2.2 13V5.8A3.6 3.6 0 0 1 5.8 2.2Z" />
    <path
      fillRule="evenodd"
      d="M10.9 7.3H18.1A3.6 3.6 0 0 1 21.7 10.9V18.1A3.6 3.6 0 0 1 18.1 21.7H10.9A3.6 3.6 0 0 1 7.3 18.1V10.9A3.6 3.6 0 0 1 10.9 7.3Z M10.7 12.4a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0Z M8.6 17.9L11.3 15.9L14 18.3L16.6 16.2L20.8 18.4A2.4 2.4 0 0 1 18.4 20.8H11A2.4 2.4 0 0 1 8.6 18.4Z"
    />
  </>
)

const MenuIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <path d="M3.5 7h17M6.5 12h11M9.5 17h5" />
  </svg>
)

// 顶部标题栏高度 = 安全区 + 68(标题行 + 副标题行) + 20(渐变),照片从这条线下面开始;底部给悬浮标签栏留位置
const GRID_VARS = { '--grid-top': 'calc(var(--k-safe-area-top) + 76px)', '--grid-bottom': 'calc(var(--k-safe-area-bottom) + 112px)' } as React.CSSProperties

/** 锁住整页:不能滚动、不能双指缩放。
 *  - 滚动:只有照片网格等内部容器能滚,标题栏和按钮不会被橡皮筋拖着晃,iOS 弹键盘也不会把整页顶上去
 *  - 缩放:双指捏合留给网格换列数,浏览器自己的缩放会和它冲突,所以全部拦掉 */
function useLockPage() {
  useEffect(() => {
    const els = [document.documentElement, document.body]
    const prev = els.map((e) => e.style.cssText)
    for (const e of els) Object.assign(e.style, { overflow: 'hidden', overscrollBehavior: 'none', width: '100%', height: '100%', touchAction: 'pan-x pan-y' })
    Object.assign(document.body.style, { position: 'fixed', inset: '0' })

    // 视口声明里禁止缩放(保留 viewport-fit=cover,安全区要用)
    let meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    const prevMeta = meta?.content
    if (!meta) {
      meta = document.createElement('meta')
      meta.name = 'viewport'
      document.head.appendChild(meta)
    }
    meta.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'

    // iOS Safari 会无视上面的 user-scalable=no,要靠拦截 gesture 事件和多指 touchmove
    const stop = (e: Event) => e.preventDefault()
    const stopMultiTouch = (e: TouchEvent) => {
      if (e.touches.length > 1) e.preventDefault()
    }
    document.addEventListener('gesturestart', stop)
    document.addEventListener('gesturechange', stop)
    document.addEventListener('gestureend', stop)
    document.addEventListener('touchmove', stopMultiTouch, { passive: false })
    // Safari 的屏幕边缘滑动前进 / 后退:全站拦掉(页面自己的右滑返回不受影响)
    const unblockEdge = blockEdgeBack(document)

    return () => {
      els.forEach((e, i) => (e.style.cssText = prev[i]))
      if (meta && prevMeta !== undefined) meta.content = prevMeta
      document.removeEventListener('gesturestart', stop)
      document.removeEventListener('gesturechange', stop)
      document.removeEventListener('gestureend', stop)
      document.removeEventListener('touchmove', stopMultiTouch)
      unblockEdge()
    }
  }, [])
}

export default function Shell() {
  useLockPage()
  const [tab, setTab] = useState<Tab>('library')
  const [searching, setSearching] = useState(false)
  const [tabsHidden, setTabsHidden] = useState(false) // Collections 的 People / Trips 页盖住标签栏

  // 排序 / 筛选 / 显示选项(右上角菜单)
  const [menuOpen, setMenuOpen] = useState(false)
  const [cols, setCols] = useState(4)
  const gridRef = useRef<PhotoGridHandle>(null)
  const { opts, patchOpts } = useLibraryOptions('gallery.home.viewOptions')
  // Favorites / Archive 决定看哪一类(都不选 = 全部未归档),Photos / Videos / Screenshots 是在其中再按类型取并集
  const query = useMemo(() => buildQuery(opts), [opts])
  const src = useMemo<TimelineSource>(() => ({ kind: 'photos', query }), [query])
  // 时间线:按位置加载。换筛选 / 排序时问网格现在屏幕上是哪些照片,新列表里把它们放回原位
  // 别处改了收藏 / 归档:不该留在这里的拿掉,该出现的(取消归档的)插进来;只有没按类型筛选时才插(类型这里判断不了)
  const photos = useTimeline(src, {
    snapshot: () => gridRef.current?.snapshot() ?? null,
    follow: {
      keep: (i) => keepInList(i),
      accept: (i) => !opts.types.length && !opts.notInAlbum && (opts.showScreenshots || (i.category !== '截图' && i.category !== '录屏')) && keepInList(i),
    },
  })
  // 上传:点右上角的「+」选照片、视频或 zip(同名的照片加视频自动配成 Live 图)。
  // 开始上传后「+」变成总进度圈,点开看每个文件的进度;有失败的变成叉;全部成功变成勾,点勾才把新照片放进瀑布流
  const [uploadOpen, setUploadOpen] = useState(false)
  const uploader = useUploader()
  if (uploadOpen && uploader.tasks.length === 0) setUploadOpen(false) // 记录都清完了:收起列表
  // 点勾之后重新取一遍时间线:屏幕上的照片留在原位;停在顶部时,新照片补进第一行的空位或在上面多一行,原来的第一张留在原来那一列
  const applyUploads = () => {
    const { reload } = uploader.take()
    setUploadOpen(false)
    // 先把新照片同步进本地照片库,再重新取
    void syncStore().then(photos.reload)
    if (reload) setTimeout(() => void syncStore().then(photos.reload), 12_000) // zip 在后端后台解压转换,过一会儿再刷新一次
  }

  // 查看器:点瀑布流里的照片打开,左右翻的范围是点开那张附近已经加载的照片,翻到两头会接着加载
  const [openId, setOpenId] = useState<string | null>(null)
  // 长按菜单里点放大的照片打开查看器时,从那张放大的照片的位置飞出去;点格子打开时为 null(从格子飞出去)
  const [openFrom, setOpenFrom] = useState<TileRect | null>(null)
  const viewer = useViewerList(photos, openId)
  const patchItem = photos.patch
  const removeItems = photos.remove
  // 改完收藏 / 归档后,这张照片在当前列表里还该不该留着
  const keepInList = (i: Item) => (opts.collection === 'archive' ? i.archived : !i.archived && (opts.collection !== 'favorite' || i.favorite))

  // 长按瀑布流里的照片:分享 / 收藏 / Add to Album / 归档。改完后照片在当前列表里不该留着了(比如归档)就拿掉
  const photoMenu = usePhotoMenu({
    variant: 'library',
    onOpen: (item, from) => {
      setOpenFrom(from)
      setOpenId(item.id)
    },
    onChanged: (item, changes) => {
      patchItem(item.id, changes)
      if (!keepInList({ ...item, ...changes })) removeItems([item.id])
    },
  })

  // 相册里长按照片 → Show in All Photos:筛选恢复成"全部"(这张是归档的就看 Archive),时间线直接查出这张排第几、
  // 取回它附近的一段,放到可视区正中间。等放好了再切到 Library,用户看到的就是已经停在这张照片上的瀑布流
  const [focusId, setFocusId] = useState<string | null>(null)
  // 切到 Library 那一刻要顺带做的事(关掉搜索页):等瀑布流放好再做,不先露出后面的旧画面
  const focusThen = useRef<(() => void) | null>(null)
  const showInLibrary = (item: Item, then?: () => void) => {
    focusThen.current = then ?? null
    const change = { collection: item.archived ? ('archive' as const) : null, types: [], notInAlbum: false, showScreenshots: true }
    const same = JSON.stringify(buildQuery({ ...opts, ...change })) === JSON.stringify(query)
    photos.focus(item.id, same)
    patchOpts(change)
    setFocusId(item.id)
  }
  useEffect(() => {
    if (!focusId) return
    if (photos.placedFocus !== focusId && !photos.error) return
    // 已经放好(Library 在后面,没显示,但排版是有的):等一帧再切过去
    const r = requestAnimationFrame(() => {
      setFocusId(null)
      setTab('library')
      focusThen.current?.()
      focusThen.current = null
    })
    return () => cancelAnimationFrame(r)
  }, [focusId, photos.placedFocus, photos.error])

  // 查看器里点"所在相册"→ 切到 Collections 并打开那个相册
  const [albumRequest, setAlbumRequest] = useState<string | AlbumRequest | null>(null)
  // 搜索页里点开集合前在哪个标签页:集合在 Collections 里打开(盖在搜索页上面),关掉回到搜索页时切回去
  const searchTab = useRef<Tab | null>(null)
  const total = photos.total

  // 网格当前可见照片的日期范围交给标题栏自己存(LibraryHeader):滑动时只有标题栏重新渲染,
  // 不然每滑一段整个 App(Collections 页、网格里几百个格子)都跟着重新渲染一遍,Safari 上滑动明显卡
  const showRange = useRef<(r: [number, number] | null) => void>(() => {})
  const onVisibleRange = useCallback((r: [number, number] | null) => showRange.current(r), [])
  const bindRange = useCallback((fn: (r: [number, number] | null) => void) => {
    showRange.current = fn
  }, [])


  const footer = photos.error ? (
    <div className="flex flex-col items-center gap-3 py-8 text-sm text-black/50 dark:text-white/50">
      <span>{photos.error}</span>
      <button className="text-primary text-base" onClick={photos.retry}>
        Try Again
      </button>
    </div>
  ) : total === 0 && !photos.switching ? (
    <div className="py-24 text-center text-black/50 dark:text-white/50">No Photos</div>
  ) : null

  return (
    <App theme="ios" safeAreas>
      <div className="fixed inset-0" style={GRID_VARS}>
        {/* 照片最上边和 Collections 第一栏标题的字顶齐平(比别的页的 --grid-top 低 3) */}
        <div className="absolute inset-0" style={{ '--grid-top': 'calc(var(--k-safe-area-top) + 79px)' } as React.CSSProperties}>
          <PhotoGrid
            ref={gridRef}
            items={photos.items}
            place={photos.place}
          loading={photos.loading}
            sections={photos.sections}
            onRange={photos.ensure}
            active={tab === 'library'}
            onOpen={(it) => {
              setOpenFrom(null)
              setOpenId(it.id)
            }}
            onLongPress={photoMenu.onLongPress}
            footer={footer}
            onVisibleRange={onVisibleRange}
            square={opts.square}
            onColsChange={setCols}
          />
        </div>

        {/* Collections:相册集页(自带标题栏) */}
        <CollectionsPage active={tab === 'collections'} onHideTabs={setTabsHidden} openAlbum={albumRequest}
          onOpenAlbumHandled={() => setAlbumRequest(null)}
          // 从搜索页打开的集合里 Show in All Photos:搜索页也关掉,才看得到 Library
          onShowInLibrary={(item, then) => showInLibrary(item, () => {
            if (searchTab.current) {
              searchTab.current = null
              setSearching(false)
            }
            then?.()
          })}
          onSearchDone={() => {
            if (searchTab.current) setTab(searchTab.current)
            searchTab.current = null
          }}
        />

        {/* 标题栏:固定在最顶端,不随内容滚动 */}
        <LibraryHeader
          visible={tab === 'library'}
          total={total}
          bind={bindRange}
          right={
            <div className="flex items-center gap-2">
              <Glass
                component="button"
                highlight={false}
                className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`}
                aria-label="Sort and filter"
                onClick={() => {
                  setMenuOpen((o) => !o)
                  setUploadOpen(false)
                }}
              >
                <MenuIcon />
              </Glass>
              <UploadButton
                tasks={uploader.tasks}
                pending={uploader.pending}
                onFiles={uploader.add}
                onPanel={() => {
                  setUploadOpen((o) => !o)
                  setMenuOpen(false)
                }}
                onApply={applyUploads}
              />
            </div>
          }
        />

        {/* 右上角菜单:排序、筛选、显示选项 */}
        <FilterMenu open={menuOpen && tab === 'library'} onClose={() => setMenuOpen(false)} options={opts} onChange={patchOpts} cols={cols} onZoom={(d) => gridRef.current?.zoom(d)} />

        {/* 底部:悬浮的玻璃胶囊标签栏 + 右侧圆形搜索按钮(搜索时收起) */}
        <div data-chrome className={`pointer-events-none fixed inset-x-0 bottom-[calc(var(--k-safe-area-bottom)+12px)] z-30 flex items-center justify-between px-5 transition-[opacity,visibility] duration-200 ease-out ${tabsHidden && tab === 'collections' ? 'invisible opacity-0' : ''}`}>
          <Glass highlight={false} className={`pointer-events-auto flex gap-1 rounded-full p-1.5 ${softShadow}`}>
            <TabButton active={tab === 'library'} label="Library" onClick={() => setTab('library')}>
              <LibraryGlyph />
            </TabButton>
            <TabButton active={tab === 'collections'} label="Collections" onClick={() => setTab('collections')}>
              {/* 实心:两条逐渐变宽的细条叠在一块大圆角矩形上 */}
              <rect x="7" y="2.2" width="10" height="1.7" rx=".85" />
              <rect x="5" y="5.4" width="14" height="1.9" rx=".95" />
              <rect x="3" y="8.8" width="18" height="13.2" rx="3.4" />
            </TabButton>
          </Glass>
          <Glass
            component="button"
            highlight={false}
            className={`pointer-events-auto grid h-16 w-16 place-items-center rounded-full text-black dark:text-white ${softShadow}`}
            aria-label="Search"
            onClick={() => setSearching(true)}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </Glass>
        </div>

        {/* 上传:点右上角的进度圈展开的进度列表 */}
        <UploadPanel open={uploadOpen} tasks={uploader.tasks} onClose={() => setUploadOpen(false)} onRetry={uploader.retry} onCancel={uploader.cancel} />

        {openId && (
          <PhotoViewer
            items={viewer.items}
            startId={openId}
          fromRect={openFrom}
            grid={gridRef}
            onPatch={patchItem}
            keep={keepInList}
            onRemove={(id) => removeItems([id])}
            onNearEnd={viewer.onNearEnd}
            onNearStart={viewer.onNearStart}
            onOpenAlbum={(id) => {
              setOpenId(null)
              setAlbumRequest(id)
              setTab('collections')
            }}
            onClose={(removed) => {
              setOpenId(null)
              removeItems([...removed, ...viewer.items.filter((i: Item) => !keepInList(i)).map((i: Item) => i.id)])
            }}
          />
        )}

        {/* 搜索:独立的整页,Library 和 Collections 都能进 */}
        {searching && (
          <SearchPage
            onClose={() => setSearching(false)}
            onOpenPhoto={() => {}}
            onShowInLibrary={(item) => showInLibrary(item, () => setSearching(false))}
            onOpenCollection={(id, from, face) => {
              // 搜索页留着:集合盖在它上面打开,关掉后回到搜索页
              searchTab.current = tab
              setAlbumRequest({ id, from, search: true, tile: face.id, cover: face.cover })
              setTab('collections')
            }}
          />
        )}

        {photoMenu.menu}
      </div>
    </App>
  )
}

/** Library 的标题栏:副标题是网格当前可见照片的日期范围(在最顶部时是总数)。范围存在这里,滑动时只重新渲染标题栏 */
function LibraryHeader({ visible, total, bind, right }: { visible: boolean; total: number | null | undefined; bind: (fn: (r: [number, number] | null) => void) => void; right: React.ReactNode }) {
  const [range, setRange] = useState<[number, number] | null>(null)
  useLayoutEffect(() => {
    bind(setRange)
    return () => bind(() => {})
  }, [bind])
  if (!visible) return null
  const subtitle = range ? formatRange(range[0], range[1]) : total != null ? itemsLabel(total) : undefined
  return <Header title="Library" subtitle={subtitle} overlay={range !== null} right={right} />
}
