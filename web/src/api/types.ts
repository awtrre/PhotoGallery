// 与后端接口一一对应,字段见架构书第 10 节

export type Kind = 'photo' | 'live' | 'video'

/** 照片条目 */
export type Item = {
  id: string // 带斜杠,如 2026/12/2026-12-02-5;放进网址参数前要 encodeURIComponent
  kind: Kind
  takenAt: number // 毫秒,按 UTC 显示(用 getUTC* 取年月日时分,不要用本地时区)
  width: number | null // 可能为 null 或 0,瀑布流要有兜底比例
  height: number | null
  durationMs: number | null // 视频时长,照片为 null
  stillMs?: number | null // Live 图:封面(静态照片)在视频里的哪一刻,毫秒;不知道时为 null
  favorite: boolean
  archived: boolean
  category?: string | null // 大类(含"截图""录屏");还没分类时为 null
  thumb: string // 网格用
  preview: string // 查看器用
  video: string | null // 转换后的 MP4
  original: string // 原文件,只用于下载,可能是 HEIC
  originalVideo: string | null // 仅 Live 图有
  location?: Location | null // 地点(列表接口一起带回来,查看器顶部一打开就能显示地名)
}

/** 地点:country / province(省)/ place(市)/ district(区、县)是行政区,name 是具体地名;lat / lon 是手动选的地方的坐标 */
/** area:所在的校园 / 公园 / 商场 / 小区(比 name 粗一级) */
export type Location = { country?: string; province?: string; place?: string; district?: string; area?: string; name?: string; lat?: number; lon?: number }

/** 地图上的一张照片 */
export type MapItem = Item & { lat: number; lon: number }

export type PhotoInfo = Record<string, string | number | undefined> & { lat?: number; lon?: number }

export type Tag = { name: string }

export type PhotoPage = { items: Item[]; nextCursor: string | null }

export type PhotoQuery = {
  view?: 'home' | 'favorite' | 'archived'
  favorite?: boolean // 只看收藏的,和 view=archived 一起用 = 收藏了又归档了的
  q?: string // 搜索框原文:日期、标签前缀、地点前缀
  tag?: string // 精确标签
  country?: string
  province?: string
  place?: string
  noLocation?: boolean
  types?: string // 逗号分隔,取并集:photo(不含实况)、live、video、screenshot;不传不限
  notInAlbum?: boolean // 只看不属于任何手动创建的相册集的照片(自动生成的不算),和其他条件取交集
  hideScreenshots?: boolean // 不显示截图
  category?: string // 大类精确筛选(录屏、文档……)
  docKind?: 'receipt' | 'handwriting' | 'illustration' | 'qrcode' // 文档子类
  selfie?: boolean // 前置摄像头拍的
  recent?: boolean // 最近查看过的,按查看时间从新到旧(这时 order 不管用)
  featured?: boolean // 最近 30 天加进精选的,按加入先后(这时 order 不管用)
  dayTo?: number // 和 day 一起用:从 day 到 dayTo(含)这几天拍的(Trips 点进去)
  noDocs?: boolean // 不要截图 / 文档 / 录屏
  trip?: string // 旅行 id:去掉从这次旅行里移出的照片(和 day / dayTo 一起用)
  person?: number // 人物 id:有他的脸的照片
  memory?: string // 回忆 id:回忆选的照片(去掉移出的)
  day?: number // 某个逻辑日拍的(凌晨 4 点到次日 4 点;编号 = floor((taken_at − 4 小时) / 1 天))
  order?: 'asc' | 'desc' | 'added' // asc = 从旧到新,默认 desc;added = 按加入先后(收藏 / 归档的时间),最近的在前
  cursor?: string | null
  /** 不带 cursor 的第一页:一次返回从最前面到这张照片(id)或这个时刻(毫秒)为止、再多一页的全部(最多 3000 张),省得一页页请求去找那个位置。带了 cursor 的翻页不看这两个参数 */
  until?: string
  untilTime?: number
  limit?: number
  refresh?: number // 只用来让列表重新加载(上传完成后加一);后端会忽略它,但换了网址就不会读到浏览器缓存的旧总数
}

/** 详情里的相册集(含自动生成的) */
export type AlbumRef = { id: string; name: string; cover: { id: string; thumb: string } | null }

/** coords:照片在地图上的位置(手动选的地点优先,否则拍摄时的 GPS);地点被清空或都没有时为 null */
export type PhotoDetail = { item: Item; caption: string; tags: Tag[]; info: PhotoInfo | null; location: Location | null; coords: { lat: number; lon: number } | null; albums: AlbumRef[]; faces?: PhotoFace[] }
/** 照片里的一张脸(详情栏左下角的头像):named 已命名(或"我")/ unnamed 没命名、在 People 里显示的人 / new 还没归属的脸 */
export type PhotoFace = { id: number; kind: 'named' | 'unnamed' | 'new'; person: { id: number; name: string | null; isMe: boolean; visibility: Person['visibility'] } | null; box: [number, number, number, number]; width: number | null; height: number | null }

/** 网页上传:begin 领到的资产 ID 和原文件路径 */
export type UploadBegin = { id: string; key: string }

/** 网页上传的各个文件:thumb 缩略图、preview 预览图(都是 WebP)、converted 视频转换后的 MP4、original 原文件(原样) */
export type UploadPart = 'thumb' | 'preview' | 'converted' | 'original'

/** 网页上传:提交入库后的结果,item 和列表里的条目格式一样 */
export type UploadCommit = { id: string; item: Item | null }

/** 相册集列表里的一项(含自动生成的);count 包含已归档的照片;cover 为 null 表示没有可显示的照片 */
export type AlbumSummary = { id: string; name: string; count: number; createdAt: number; updatedAt: number; cover: { id: string; thumb: string; /** 人物封面:按人脸框裁(见 FaceCover) */ crop?: FaceCrop } | null; /** 名字下面的一行小字(Recent Days 的地点) */ subtitle?: string; /** 收藏的人:名字前面一个小爱心(照苹果) */ favorite?: boolean }

/** Collections 首页的 Featured Photos 和 Recent Days(/api/collections/highlights)。days 新的在前;place 是当天最主要的地点,没有地点时 tag 是当天最多的标签 */
export type Highlights = { today: number; featured: Item[]; days: Day[]; trips?: Trip[]; memories?: Memory[] }
/** Recent Days 的一天:day = 逻辑日编号,count = 这天没归档的照片数,cover = 照片分最高的一张,place = 最主要的地点,没有地点时 tag = 当天最多的标签 */
export type Day = { day: number; count: number; cover: { id: string; thumb: string } | null; place: string | null; tag: string | null }

/** 在架的一条回忆(第 10 节):type = trip / otd(往年今日)/ person / with(你和 TA)/ event / theme / season / month;start / end 是逻辑日编号;favorite = 收藏的(一直留着) */
export type Memory = { id: string; type: string; title: string; subtitle: string | null; start: number; end: number; favorite?: boolean; cover: { id: string; thumb: string } | null }

/** 一次旅行(第 9 节):start / end 是第一天和最后一天的逻辑日编号;status = trip(旅行)/ suspected(没有地点证据的"可能的旅行",等你确认);
 *  title 是目的地(suspected 的为 null);count 是摄影类照片数;ongoing = 还在旅行中 */
export type Trip = { id: string; start: number; end: number; status: 'trip' | 'suspected'; title: string | null; count: number; cover: { id: string; thumb: string } | null; ongoing: boolean }

export type AlbumList = { albums: AlbumSummary[]; counts: { favorite: number; archived: number } }

/** 一个相册集里的照片(含已归档的,条目里 archived 为 true),按拍摄时间从新到旧 */
export type AlbumPhotoPage = { album: { id: string; name: string }; items: Item[]; nextCursor: string | null; total?: number /* 只有第一页(不带 cursor)才有:当前筛选下相册里一共多少张 */ }

/** 相册集页的排序:modified = 最后修改时间从新到旧(默认),name = 名字 A 到 Z */
export type AlbumSort = 'modified' | 'name'

/** 相册里照片的筛选和排序(后端 /api/albums/photos 的参数) */
export type AlbumPhotoQuery = {
  view?: 'home' | 'favorite' | 'archived' // home(默认)不含已归档的,和瀑布流一致;archived = 只看已归档的
  types?: string // 同 PhotoQuery.types
  hideScreenshots?: boolean
  order?: 'asc' | 'desc' | 'added' // added = 按加进相册的先后,最近加的在前
  q?: string // 搜索框原文:日期、标签 / 大类 / 地点的前缀(同 PhotoQuery.q)
}

/** 时间线:当前条件下某个月有多少张(month = 'YYYY-MM',UTC),按当前排序方向排好 */
export type Bucket = { month: string; count: number }

/** 时间线的数据来源:Library / 搜索(photos)或某个相册集(album),筛选参数和对应的列表接口一样 */
export type TimelineSource = { kind: 'photos'; query: PhotoQuery } | { kind: 'album'; albumId: string; query: AlbumPhotoQuery }

/** Collections 页 Pinned 里的一项(后端 /api/pins,按顺序)。
 *  固定入口(favorites / videos / albums / people / trips / memories / featured / recentDays……):cover = 点进去看到的第一张(People 是排第一的人的脸),没有照片时为 null;
 *  相册集:id = 'album:' + 相册集 ID,album 和相册集列表里的一项一样;
 *  一个人 / 一次旅行 / 一条回忆 / 某一天:id = 'person:' / 'trip:' / 'memory:' / 'day:' + ID,和 People、Trips、Memories、Recent Days 里的一项一样(回忆下了架、删掉了,某一天过了 30 天,也照样在) */
export type Pin =
  | { id: string; cover: AlbumSummary['cover'] }
  | { id: string; album: AlbumSummary }
  | { id: string; person: Person }
  | { id: string; trip: Trip }
  | { id: string; memory: Memory }
  | { id: string; day: Day }


/** 人脸附近的一块(People 的封面在浏览器里按它从预览图裁):box = 人脸框 [x, y, w, h](0~1,相对照片) */
export type FaceCrop = { assetId: string; preview: string; /** 网格用的小图(和预览图谁先到用谁) */ thumb: string; box: [number, number, number, number]; width: number | null; height: number | null }
/** 一个人(第 6 节)。visibility:normal / favorite(置顶)/ less(排最后)/ hidden(不显示) */
export type Person = { id: number; name: string | null; isMe: boolean; visibility: 'normal' | 'favorite' | 'hidden'; count: number; cover: FaceCrop | null }
/** Review Photos:一张脸,sim = 和他范例的相似度 */
export type PersonFace = FaceCrop & { id: number; sim: number; confirmed: boolean }
/** People 页 + 里的一个候选:person = 没过显示门槛的簇;否则 faces 是临时归成一堆的没归属的脸 */
export type PersonCandidate = { key: string; person: number | null; faces: number[]; photos: number; cover: FaceCrop }
