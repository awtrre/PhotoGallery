import { notifyAuthRequired } from './auth'
import { enqueue, outboxIdle, setOutboxSender, writeSeq, wroteRecently } from './outbox'
import type { AlbumList, AlbumSummary, Bucket, Highlights, Item, TimelineSource, AlbumPhotoPage, AlbumPhotoQuery, AlbumSort, Location, MapItem, Pin, PhotoDetail, PhotoPage, PhotoQuery, UploadBegin, UploadCommit, UploadPart, Person, PersonFace, PersonCandidate } from './types'

// 生产环境前端和 API 在同一个 Worker 里,用相对路径即可;开发时由 vite 代理转发
const BASE = import.meta.env.VITE_API_BASE ?? ''

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** 真正发请求:统一处理 success:false 和网络错误,出错抛 ApiError(message 来自后端;上传相关接口是英文,其他接口可能是中文;网络不通 status = 0) */
async function send<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {}
  let res: Response
  try {
    res = await fetch(BASE + path, {
      ...rest,
      headers: json !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    })
  } catch {
    throw new ApiError('Network unavailable', 0)
  }
  const data = await res.json().catch(() => null)
  if (res.status === 401) notifyAuthRequired() // 会话过期:盖上锁屏(见 AuthGate)
  if (!res.ok || !data?.success) throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status)
  return data as T
}

/** 读接口(和不进发件箱的写接口):读之前等发件箱里的改动都写进去,不然会拿到改之前的数据把界面盖回去;刚改过就跳过浏览器缓存 */
async function request<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const read = !init?.method || init.method === 'GET'
  if (!read) return send<T>(path, init)
  // 读的途中又改了东西:这次读到的可能是改之前的,等改动写进去再读一遍
  for (;;) {
    await outboxIdle()
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const at = writeSeq()
    const r = await send<T>(path, wroteRecently() ? { ...init, cache: 'no-cache' } : init)
    if (writeSeq() === at) return r
  }
}

/** 改东西的接口:进发件箱(断网、关掉 App 都不丢,按顺序发,网络不通就过一会儿再试)。界面要先改好,不等它 */
const queued = <T,>(path: string, method: string, json?: unknown) => enqueue<T>(path, method, json)
setOutboxSender((op) => send(op.path, { method: op.method, json: op.json }))

/** 上传一个文件(请求体就是文件本身),带上传进度。fetch 拿不到上传进度,所以这里用 XMLHttpRequest;错误处理和 request 一致 */
function sendBlob<T>(method: 'PUT' | 'POST', path: string, blob: Blob, opts: { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal } = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const { onProgress, signal } = opts
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const xhr = new XMLHttpRequest()
    xhr.open(method, BASE + path)
    xhr.responseType = 'text'
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded, e.total)
    }
    xhr.onload = () => {
      let data: { success?: boolean; error?: string } | null = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {}
      if (xhr.status === 401) notifyAuthRequired()
      if (xhr.status >= 200 && xhr.status < 300 && data?.success) resolve(data as T)
      else reject(new ApiError(data?.error ?? `Request failed (${xhr.status})`, xhr.status))
    }
    xhr.onerror = () => reject(new ApiError('Network unavailable', 0))
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(blob)
  })
}

/** 把对象拼成查询串,跳过空值 */
function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === false) continue
    s.set(k, v === true ? '1' : String(v))
  }
  const text = s.toString()
  return text ? `?${text}` : ''
}

/** 后端的批量接口一次最多收 100 个 id,超过就分批 */
const IDS_PER_CALL = 100
function chunk<T>(list: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n))
  return out
}

/** 时间线接口的地址前缀和参数(去掉翻页相关、只用来刷新的参数) */
const timelineBase = (src: TimelineSource) => (src.kind === 'album' ? '/api/albums/photos' : '/api/photos')
function timelineParams(src: TimelineSource): Record<string, string | number | boolean | null | undefined> {
  const q: Record<string, unknown> = { ...src.query }
  delete q.cursor
  delete q.until
  delete q.untilTime
  delete q.limit
  delete q.refresh
  return { ...(q as Record<string, string | number | boolean | undefined>), albumId: src.kind === 'album' ? src.albumId : undefined }
}

export const api = {
  photos: (query: PhotoQuery = {}, signal?: AbortSignal) => request<PhotoPage>(`/api/photos${qs({ ...query })}`, { signal }),
  /** 当前条件下的总数(单独的接口:排序、翻页都不用重数) */
  photoTotal: (query: PhotoQuery = {}, signal?: AbortSignal) => request<{ total: number }>(`/api/photos/total${qs({ ...query })}`, { signal }),
  detail: (id: string) => request<PhotoDetail>(`/api/assets/detail${qs({ id })}`),
  /** 收藏 / 归档 / 移出精选:超过 100 个自动分批,各批一起进发件箱 */
  favorite: (ids: string[], value: boolean) => Promise.all(chunk(ids, IDS_PER_CALL).map((part) => queued<{ updated: number }>('/api/assets/favorite', 'POST', { ids: part, value }))),
  archive: (ids: string[], value: boolean) => Promise.all(chunk(ids, IDS_PER_CALL).map((part) => queued<{ updated: number }>('/api/assets/archive', 'POST', { ids: part, value }))),
  /** Utilities / Media Types 列表页每项的张数(键是 Pin 的 ID) */
  /** A/B 标注(13.1):下一批照片对和标注进度;记结果(a / b 是页面上的左右);撤销 */
  /** 确认是旅行(可带名字)/ 否掉 / 改名 */
  /** 回忆:hide = 删除这条;fewer = 少显示这样的(这条留着,以后同一个人 / 主题 / 类型少出);exclude = 从回忆里移出这些照片;favorite = 收藏 / 取消收藏;cover = 换封面 */
  memoryUpdate: (id: string, patch: { hide?: true; fewer?: true; exclude?: string[]; favorite?: boolean; cover?: string }) => queued<{ success: boolean }>('/api/memories/update', 'POST', { id, ...patch }),
  tripUpdate: (id: string, patch: { status?: 'trip' | 'hidden'; title?: string; exclude?: string[]; cover?: string }) => queued<{ updated: number }>('/api/trips/update', 'POST', { id, ...patch }),
  /** People(第 6 节) */
  people: () => request<{ people: Person[] }>('/api/people'),
  personUpdate: (id: number, patch: { name?: string | null; visibility?: Person['visibility']; isMe?: true; coverAsset?: string }) => queued<object>('/api/people/update', 'POST', { id, ...patch }),
  peopleMerge: (ids: number[]) => queued<{ into: number }>('/api/people/merge', 'POST', { ids }),
  personRemove: (id: number, what: { assets?: string[]; faces?: number[] }) => queued<object>('/api/people/remove', 'POST', { id, ...what }),
  /** Review Photos:他的脸;suggest = 可能是他的脸 */
  personFaces: (id: number, suggest = false) => request<{ faces: PersonFace[] }>(`/api/people/faces${qs(suggest ? { id, suggest: 1 } : { id })}`),
  /** 给脸起名 / 归到已有的人:whole = 这些脸所在的(没命名的)人整个处理;否则只动这些脸 */
  personNameFace: (faces: number[], to: { name: string } | { person: number }, whole = false) =>
    queued<{ person: number }>('/api/people/name-face', 'POST', { faces, ...to, ...(whole ? { whole: true } : {}) }),
  /** People 页 +:还没在 People 里的人(没过门槛的簇、没归属的脸临时归成的堆) */
  personCandidates: () => request<{ candidates: PersonCandidate[] }>('/api/people/candidates'),
  /** + 里一个候选的照片(新建人物面板预先全勾上) */
  candidatePhotos: (c: { person: number } | { faces: number[] }) => request<{ items: Item[]; checked: string[] }>(`/api/people/candidate-photos${qs('person' in c ? { person: c.person } : { faces: c.faces.join(',') })}`),
  /** 新建人物面板保存:勾着的照片各取一张脸归给这个人(名字可以不写) */
  personCreate: (body: { person?: number; faces?: number[]; assets: string[]; name?: string; cover?: string }) => request<{ person: number }>('/api/people/create', { method: 'POST', json: body }),
  personReview: (id: number, yes: number[], no: number[]) => queued<object>('/api/people/review', 'POST', { id, yes, no }),
  featuredRemove: (ids: string[]) => Promise.all(chunk(ids, IDS_PER_CALL).map((part) => queued<{ removed: number }>('/api/featured/remove', 'POST', { ids: part }))),
  highlights: (today: number) => request<Highlights>(`/api/collections/highlights${qs({ today })}`),
  collectionCounts: () => request<{ counts: Record<string, number> }>('/api/collections/counts'),
  /** 固定入口(videos、favorites、map……)的封面,不管固定没固定 */
  collectionCovers: (ids: string[]) => request<{ covers: Record<string, AlbumSummary['cover']> }>(`/api/collections/covers?ids=${ids.map(encodeURIComponent).join(',')}`),
  /** 照片分析(见 analysis/):进度、待分析的照片、上报结果 */
  analysisStatus: () => request<{ total: number; pending: number; clipModel: string; faceModel: string }>('/api/analysis/status'),
  /** cursor:上一批返回的 next;返回的 next 为 null 表示找完了 */
  analysisPending: (limit: number, skip: string[], cursor: string | null) =>
    request<{ items: Item[]; next: string | null }>(`/api/analysis/pending${qs({ limit, skip: skip.join(',') || undefined, cursor: cursor ?? undefined })}`),
  analysisPost: (items: unknown[]) => request<{ saved: number; rejected: { id: string; error: string }[] }>('/api/analysis', { method: 'POST', json: { items } }),
  /** 记一次查看(Recently Viewed) */
  viewed: (id: string) => request<unknown>('/api/assets/viewed', { method: 'POST', json: { id } }),
  caption: (id: string, caption: string) => queued<{ caption: string }>('/api/assets/caption', 'PUT', { id, caption }),
  /** 改拍摄时间:takenAt 是毫秒,和 Item.takenAt 一样,墙上时间按 UTC 记 */
  takenAt: (id: string, takenAt: number) => queued<{ takenAt: number }>('/api/assets/taken-at', 'PUT', { id, takenAt }),
  /** 设置地点;传 null 清空(清空后不会再被自动解析) */
  location: (id: string, location: Location | null) => queued<{ updated: number }>('/api/assets/location', 'PUT', { id, location }),
  /** 下载原文件的地址(附件);Live 图要视频传 part=video */
  downloadUrl: (id: string, part?: 'photo' | 'video') => BASE + `/api/assets/download${qs({ id, part })}`,
  // 网页上传:begin 领序号 → part 传缩略图、预览图、(视频)转换后的 MP4、原文件 → commit 入库。原文件原样上传,其余由浏览器做好,服务端不再转换
  // Live 图:照片和视频共用一个 id,part、commit 都带 live=1,照片和视频各传、各提交一次
  /** ext:原文件的扩展名(小写),原文件在桶里就用它 */
  uploadBegin: (ext: string, date?: string, live?: boolean) => request<UploadBegin>(`/api/upload/begin${qs({ ext, date, live })}`, { method: 'POST' }),
  uploadPart: (id: string, part: UploadPart, blob: Blob, opts: { ext: string; live?: boolean; onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal }) =>
    sendBlob<{ key?: string; width?: number; height?: number }>('PUT', `/api/upload/part${qs({ id, part, ext: part === 'converted' ? undefined : opts.ext, live: opts.live })}`, blob, opts),
  /** size:这个原文件的字节数,服务端用它核对有没有传完整 */
  uploadCommit: (id: string, ext: string, size: number, opts: { live?: boolean; signal?: AbortSignal } = {}) =>
    request<UploadCommit>(`/api/upload/commit${qs({ id, ext, size, live: opts.live })}`, { method: 'POST', signal: opts.signal }),
  /** 上传 zip(服务端解压、自动配对 Live、转换入库,在后台进行,列表要等一会儿才出现) */
  uploadZip: (file: File, opts: { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal } = {}) =>
    sendBlob<{ batch: string; staged: number; queued: number }>('POST', '/api/upload/zip', file, opts),

  // ---------- 相册集 ----------
  /** 相册集列表;sort:modified(默认,最后修改时间从新到旧)或 name */
  albums: (sort: AlbumSort = 'modified') => request<AlbumList>(`/api/albums${qs({ sort })}`),
  /** 一个相册集里的照片,支持排序和筛选(query);一页最多 200 张,翻页用 nextCursor;第一页还会带 total */
  albumPhotos: (albumId: string, query: AlbumPhotoQuery = {}, cursor?: string | null, signal?: AbortSignal) =>
    request<AlbumPhotoPage>(`/api/albums/photos${qs({ albumId, ...query, cursor, limit: 100 })}`, { signal }),
  /** 新建相册集,可同时放入照片(超过 100 张的部分分批加)。不放照片就别传 ids:后端不收空数组 */
  createAlbum: async (name: string, ids: string[] = []) => {
    const [first = [], ...rest] = chunk(ids, IDS_PER_CALL)
    const res = await request<{ album: { id: string; name: string } }>('/api/albums', { method: 'POST', json: first.length ? { name, ids: first } : { name } })
    for (const part of rest) await request<{ added: number }>('/api/albums/add', { method: 'POST', json: { albumId: res.album.id, ids: part } })
    return res
  },
  renameAlbum: (albumId: string, name: string) => queued<{ album: { id: string; name: string } }>('/api/albums/name', 'PUT', { albumId, name }),
  /** 把照片加进相册集,已经在里面的跳过;返回新加入的总张数 */
  albumAdd: async (albumId: string, ids: string[]) => {
    // 各批一起放进发件箱(关掉 App 也不会只存了前一半)
    const rs = await Promise.all(chunk(ids, IDS_PER_CALL).map((part) => queued<{ added: number }>('/api/albums/add', 'POST', { albumId, ids: part })))
    return { added: rs.reduce((n, r) => n + r.added, 0) }
  },
  /** 把照片移出相册集(照片本身不动);返回移出的总张数 */
  albumRemove: async (albumId: string, ids: string[]) => {
    const rs = await Promise.all(chunk(ids, IDS_PER_CALL).map((part) => queued<{ removed: number }>('/api/albums/remove', 'POST', { albumId, ids: part })))
    return { removed: rs.reduce((n, r) => n + r.removed, 0) }
  },
  /** 设封面;assetId 传 null 恢复默认(最早加入的那张) */
  albumCover: (albumId: string, assetId: string | null) => queued<{ cover: { id: string; thumb: string } | null }>('/api/albums/cover', 'PUT', { albumId, assetId }),
  /** 删除相册集,只删集本身,照片和文件都不动 */
  deleteAlbum: (albumId: string) => queued<{ success: true }>(`/api/albums${qs({ albumId })}`, 'DELETE'),
  /** Collections 页的排版(栏的顺序、封面大小);没存过的项没有 */
  collectionsLayout: () => request<{ layout: { order?: string[]; size?: string } }>('/api/collections/layout'),
  /** 只传要改的项 */
  setCollectionsLayout: (patch: { order?: string[]; size?: string }) => queued<{ success: true }>('/api/collections/layout', 'PUT', patch),
  /** Collections 页 Pinned 里固定的集合(按顺序) */
  pins: () => request<{ pins: Pin[] }>('/api/pins'),
  /** 整体替换固定的集合(增、删、排序);返回新的列表 */
  setPins: (ids: string[]) => queued<{ pins: Pin[] }>('/api/pins', 'PUT', { ids }),
  /** 智能集合的封面;assetId 传 null 恢复默认(最新的一张) */
  pinCover: (id: string, assetId: string | null) => queued<{ pins: Pin[] }>('/api/pins/cover', 'PUT', { id, assetId }),

  // ---------- 时间线(按位置加载,见后端 timelineRoutes) ----------
  /** 每个月多少张,按当前排序方向排好 */
  buckets: (src: TimelineSource, signal?: AbortSignal) => request<{ buckets: Bucket[] }>(`${timelineBase(src)}/buckets${qs(timelineParams(src))}`, { signal }),
  /** 从某个月的第 skip 张开始取 limit 张(不够会接着取后面月份的) */
  slice: (src: TimelineSource, month: string, skip: number, limit: number, signal?: AbortSignal) =>
    request<{ items: Item[] }>(`${timelineBase(src)}/slice${qs({ ...timelineParams(src), month, skip, limit })}`, { signal }),
  /** 按优先级找第一张在当前条件里的照片,返回它所在的月和月内排在它前面的张数 */
  locateIds: (src: TimelineSource, ids: string[], signal?: AbortSignal) =>
    request<{ hit: { id: string; month: string; before: number } | null }>(`${timelineBase(src)}/locate${qs({ ...timelineParams(src), ids: ids.join(',') })}`, { signal }),
  /** 某个时刻在当前条件下的位置:所在的月,和月内排在它前面的张数 */
  locateTime: (src: TimelineSource, time: number, signal?: AbortSignal) =>
    request<{ month: string; before: number }>(`${timelineBase(src)}/locate${qs({ ...timelineParams(src), time })}`, { signal }),

  /** 前 200 个标签;prefix:以它开头的(最多 50 个) */
  tags: (prefix?: string) => request<{ tags: { name: string; count: number }[] }>(prefix ? `/api/tags?prefix=${encodeURIComponent(prefix)}` : '/api/tags'),
  /** 地图:所有有坐标的照片 */
  map: (q?: string, signal?: AbortSignal) => request<{ items: MapItem[] }>(`/api/map${qs({ q })}`, { signal }),
  /** 拍摄时间离 at 最近的一张有坐标的照片的位置,搜索地名时当参考点 */
  geoNear: (at?: number) => request<{ near: { lat: number; lon: number; takenAt: number } | null }>(`/api/geo/near${qs({ at })}`),
  places: () => request<{ places: { country: string | null; province: string | null; place: string | null; count: number }[] }>('/api/places'),
}
