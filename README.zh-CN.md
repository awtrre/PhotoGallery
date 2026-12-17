# PhotoGallery

[English](README.md) | 中文

一个跑在 Cloudflare 免费计划上的私人相册，按 iPhone「照片」App 的样子做：照片放在你自己的 R2 桶里，网页装到手机主屏幕上当 App 用。

- **图库**:按天、月、年浏览，捏合缩放网格，查看器支持 Live Photo、视频、地图和 EXIF 信息，可以收藏、归档、删除、改日期和地点
- **Collections**:相册、置顶、最近几天、人物、旅行、回忆、精选照片、媒体类型(截图、自拍、Live、视频……)、地图
- **自动整理**:按画面打标签、按标签 / 地点 / 日期搜索、认人脸、找连拍和相似照片、判断旅行、每天挑精选照片、按主题和人物生成回忆
- **上传**:网页拖进去(支持 zip)、iOS 快捷指令，或者直接用 rclone / 任何 S3 工具传进 R2,一分钟内自动入库
- **口令锁**(可选):设了口令就要先在锁屏页输入 6 位数字，原图和缩略图也走同一个鉴权

> 照片分析(图片向量、美学分、人脸)在**浏览器里**跑:手机、电脑打开网页时后台算好再传回服务器。服务器端不需要 GPU,也不花钱。

---

## 目录

- [一键部署](#一键部署)
- [配置](#配置)
- [上传照片](#上传照片)
- [口令和 token](#口令和-token)
- [架构](#架构)
- [算法](#算法)
- [免费计划的预算](#免费计划的预算)
- [管理接口](#管理接口)
- [本地开发](#本地开发)
- [离线工具：美学头和文本原型](#离线工具美学头和文本原型)
- [模型和许可](#模型和许可)
- [许可](#许可)

---

## 一键部署

推到 `main` 时,GitHub Actions 会跑 `scripts/setup.mjs`,把下面这些都配好。脚本可以反复跑：已经有的不重建，只补缺的、改不一样的。

| 步骤 | 内容 |
|---|---|
| 资源 | 建 D1 数据库、R2 桶、队列、死信队列(已有就跳过) |
| 配置 | 按 `api/wrangler.template.jsonc` 生成 `api/wrangler.jsonc`(填上 id、名字、域名、vars) |
| 数据库 | 应用 `api/migrations/` 的全部迁移，新库从空建到最新(分析用的原型向量也一起写进去) |
| Secrets | 设置口令、会话密钥、上传 / 管理 token。会话密钥没给就自动生成。**先设 secrets 再部署**,不会有一段没锁的时间 |
| 部署 | 构建前端，部署 Worker,绑定自定义域名(没有域名就用 `*.workers.dev`) |
| 事件通知 | R2 桶 `Photos/` 下新建、删除文件 → 队列(直接传进 R2 的照片也会自动入库) |
| WAF | 设了 `SITE_DOMAIN` 才配:`/api/auth/login` 限速(每 IP 10 秒 5 次);开了口令时，没带凭证的 `/api/admin/*` 在边缘直接拦掉。只增删带 `[photogallery]` 前缀的规则，不动你自己的 |

### 1. Fork 这个仓库

Fork 到自己的账号下(或者下载代码推到你自己的仓库)。部署只用你自己仓库里的设置，不会碰别人的 Cloudflare 账号。

### 2. 建 Cloudflare API token

Cloudflare 后台 → My Profile → API Tokens → Create Token → Custom token,权限：

| 范围 | 权限 |
|---|---|
| Account | Workers Scripts: Edit |
| Account | D1: Edit |
| Account | Workers R2 Storage: Edit |
| Account | Queues: Edit |
| Account | Workers AI: Read(打标签用) |
| Account | Account Settings: Read |
| Zone | Zone: Read、Workers Routes: Edit、DNS: Edit(绑自定义域名) |
| Zone | Zone WAF: Edit(配 WAF;没有这项会跳过 WAF,其他照常) |

Zone 的范围选你要用的那个域名。不用自定义域名的话,Zone 那几行都可以不要。

> R2、Images、Media 第一次用要先在 Cloudflare 后台点一下开通(免费计划也要)。Images 和 Media 有免费额度，超出要付费，见 Cloudflare 的价格页。

### 3. 在 GitHub 仓库里填设置

Settings → Secrets and variables → Actions:

**Secrets**

| 名字 | 必填 | 说明 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | ✓ | 上一步的 token |
| `PASSCODE` | 建议 | 6 位数字口令。不设就是公开相册，谁打开都能看 |
| `SESSION_SECRET` | | 会话 cookie 的签名密钥。不填会自动生成一个，存在 Worker 里，以后不会换 |
| `UPLOAD_TOKEN` | | iOS 快捷指令这类不能登录的工具上传用(只能上传) |
| `WIDGET_TOKEN` | | iPhone 桌面小组件用(只能随机取一张精选照片) |
| `ADMIN_TOKEN` | | 用 curl 调 `/api/admin/*` 用 |

Secrets 不填的项，不会改 Worker 上已有的值(可以直接在 Cloudflare 后台改)。

**Variables**(都可以不填)

| 名字 | 默认 | 说明 |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | 自动 | token 能看到多个账号时要填 |
| `SITE_DOMAIN` | 无(用 workers.dev) | 例如 `photos.example.com`,要是这个账号下的域名 |
| `WORKER_NAME` | `photogallery` | |
| `D1_NAME` | `<WORKER_NAME>_d1` | |
| `R2_BUCKET` | `<WORKER_NAME>` | 用已有的桶就填它的名字。照片放在桶里的 `Photos/` 下 |
| `R2_LOCATION` | 自动 | 新建桶的位置提示:`apac`、`weur`、`enam`…… |
| `QUEUE_NAME` / `DLQ_NAME` | `<WORKER_NAME>-queue` / `-dlq` | |
| `TZ_OFFSET_MINUTES` | `480` | 你所在的时区(分钟)。视频的拍摄时间、"今天"按它算 |
| `GEO_CONTACT` | 无 | 反向地理编码(OpenStreetMap Nominatim)的联系方式，按它的使用政策建议填 |
| `LOCK_WALLPAPER` | 无 | 锁屏页的壁纸(R2 里的 key 或图片地址) |

### 4. 跑一次

Actions → Deploy → Run workflow(或者推一次 `main`)。完成后日志最后一行是网址。

Pull request 只做类型检查和构建，不部署。没设 `CLOUDFLARE_API_TOKEN` 的仓库只检查不部署。

### 不用 GitHub,在本机部署

```bash
npm ci --prefix api && npm ci --prefix web
```

```bash
CLOUDFLARE_API_TOKEN=... SITE_DOMAIN=photos.example.com PASSCODE=123456 node scripts/setup.mjs
```

先加 `--dry-run` 看看要做什么(只读，什么都不改)。

---

## 配置

部署设置都在上面的表里。代码里其他可调的数值集中在:

- `api/src/media.ts` 的 `CONFIG`:缩略图 / 预览图尺寸、上传上限、地理编码、分析模型名
- `api/src/weights.ts`:照片分的各项权重
- `api/src/memories.ts` 的 `M`:回忆的各种门槛和节奏
- `api/src/index.ts` 开头的常量：每次任务的照片数、写入预算、入库延迟

---

## 上传照片

照片放在 R2 桶的 `Photos/` 下，按拍摄日期命名:`Photos/2026/12/2026-12-09-1.heic`。程序自己生成的文件(缩略图、预览图、转码的视频)放在 `Photos/_app/`。原文件的内容不会被改动。

| 方式 | 做法 |
|---|---|
| 网页 | Library 右上角上传，或者把文件 / zip 拖进窗口。大文件分片上传 |
| iOS 快捷指令 | `POST https://你的域名/api/upload?filename=IMG_0001.HEIC&date=2026-12-09`,请求头 `Authorization: Bearer <UPLOAD_TOKEN>`,请求体是文件本身。`date` 不填就是今天 |
| rclone / S3 工具 | 直接传进 `Photos/` 下任意位置、用任意文件名。R2 事件通知约 1 分钟后入库(等 Live Photo 的照片和视频都到齐),并把文件**搬到**上面的按日期命名的位置(搬空的文件夹会删掉) |
| 删除 | 在网页里删，或者直接从 R2 删原文件，派生文件和数据库记录会跟着清理 |

支持 HEIC / JPEG / PNG / WebP / GIF / AVIF / TIFF / DNG 和 MOV / MP4 / M4V / WebM / MKV / 3GP。同名的照片 + 视频自动配成 Live Photo。每天早上的 cron 还会再扫一遍，补上漏掉的文件。

**iPhone 桌面小组件**:[`tools/scriptable-widget.js`](tools/scriptable-widget.js) 用免费的 [Scriptable](https://scriptable.app) App 在桌面上随机显示一张精选照片。把内容贴进新脚本，运行一次，填网址和 `WIDGET_TOKEN`，再添加 Scriptable 小组件。

每张照片做缩略图和预览图要用 2 次 Cloudflare Images 转换(免费额度每月 5000 次),所以每天最多入库 300 个新文件(`CONFIG.SCAN_DAILY_LIMIT`),多出来的排到第二天。一次导入几千张的存量会分好几天跑完;付费了可以调大。

入库做的事：读 EXIF(时间、地点、相机)、生成缩略图和预览图(Cloudflare Images)、视频转码和截帧(Cloudflare Media)、Workers AI 打标签、反向地理编码。之后照片进"待分析",等浏览器来算向量和人脸。

---

## 口令和 token

设了 `PASSCODE` 后:

- 打开网页先看到锁屏页，输入 6 位数字。登录后发一个 `__Host-pg_session` cookie(HttpOnly、Secure、SameSite),长期有效
- 输错 5 次后按 IP 锁定 1 分钟、5 分钟、15 分钟、1 小时(记在 D1 的 `auth_attempts`),外加 WAF 的限速
- 所有 `/api/*` 和 `/media/*`(原图、缩略图、视频)都要登录。照片一律由 Worker 读 R2 后从同源的 `/media/` 返回，不需要配 CORS
- `UPLOAD_TOKEN` 只能调上传接口;`WIDGET_TOKEN` 只能随机取一张精选照片;`ADMIN_TOKEN` 只能调 `/api/admin/*`
- 改 `SESSION_SECRET` 会让所有设备都要重新输口令

**如果你的桶以前绑过公开域名**(R2 → 桶 → Settings → Public access / Custom Domains),开了口令后记得关掉，否则知道地址的人可以绕过口令直接打开原图。

不设 `PASSCODE` 就是普通的公开相册，没有锁屏页。

---

## 架构

```
              ┌──────────── 浏览器 / 主屏幕 App(React)────────────┐
              │  图库、Collections、查看器、上传                      │
              │  照片分析(Web Worker + onnxruntime-web,WebGPU / WASM)│
              │  MobileCLIP2 向量 · 美学分 · YuNet 人脸 · mbf 人脸特征    │
              │  本地照片库:Worker 里的 SQLite(OPFS),断网也能用      │
              └───────────────┬─────────────────────────────────────┘
                              │ /api/*  /media/*(同源)
┌─────────────────────────────▼──────────────────────────────────────────────┐
│ Cloudflare Worker(Hono)  静态前端 + API + 鉴权                              │
│   ├─ D1   照片元数据、分析结果、人物、旅行、回忆、每天摘要                         │
│   ├─ R2   Photos/ 原文件(只读) · Photos/_app/ 缩略图、预览图、视频            │
│   ├─ Queue  入库、打标签、地理编码、每天的派生流程(每条消息一份独立的 CPU 预算)   │
│   ├─ Images / Media / Workers AI   缩略图 · 视频转码截帧 · 打标签               │
│   └─ Cron  每天 UTC 0:30                                                     │
└────────────────────────────────────────────────────────────────────────────┘
      ▲ R2 事件通知(新文件、删文件 → 队列)
```

### 本地照片库

所有照片列表(图库、相册、搜索、人物、旅行、地图……)都在浏览器里查，不走服务器。照片资料存在 OPFS 上的 SQLite 里(`web/src/lib/db/`),筛选字段建了索引，相册、人物、标签、搜索词拆成小表。Worker 只负责增量同步(`/api/sync`:上次之后变了什么)。改动先进发件箱(存在同一个库里，所有标签页共用)、马上显示，在服务器确认之前叠在同步来的数据上。开了多个标签页时，拿到 Web Lock 的那个标签页开数据库线程(发件箱也由它发),其他标签页通过 BroadcastChannel 问它;它关掉后由另一个接手。

### 每天的流程

cron 触发后，每一步是一条队列消息，做完投下一步;一步一次做不完就隔 20 秒再投自己，接着做(免费计划每次调用的 CPU 和子请求数有限，所以每次只做一小批，可以断点续跑):

```
扫描补漏入库 → (等半小时，让新照片打完标签)
派生计算 → 人物 → 精选 → 旅行 → 回忆
```

### 目录

```
api/          Worker(TypeScript、Hono)
  src/index.ts      路由、队列、每天的流程
  src/media.ts      入库、EXIF、缩略图、视频、地理编码
  src/derive.ts     派生计算(连拍组、瞬间、照片分)
  src/stats.ts      每天摘要、全库分布
  src/people.ts     人脸分配、聚类
  src/featured.ts   精选照片
  src/trips.ts      旅行
  src/memories.ts   回忆
  src/auth.ts       口令、会话、token
  migrations/       D1 迁移(0001 起)
web/          前端(React 19、Vite、Tailwind 4、Konsta UI)
  src/analysis/     浏览器里的照片分析
  src/lib/db/       本地照片库(SQLite 表结构、查询、同步线程)
scripts/setup.mjs   一键部署
tools/analysis/     离线脚本：美学头蒸馏、文本原型
```

---

## 算法

### 照片分析(浏览器)

浏览器读预览图，算这几样再传回服务器：

| 用途 | 模型 | 体积 | 输出 |
|---|---|---|---|
| 图片向量 | Apple MobileCLIP2-S0 视觉塔(fp32) | 45.6MB | 512 维 |
| 美学分 | 从 CLIP ViT-L/14 + LAION 美学头蒸馏到 MobileCLIP2 上的线性头 | 2KB | 约 1~10 分 |
| 人脸检测 | YuNet 2023mar | 233KB | 框 + 5 个关键点 |
| 人脸特征 | InsightFace w600k_mbf | 13.6MB | 512 维 |

- 合计约 60MB,第一次下载后缓存，手机上也能跑。能用 WebGPU 就用，不行退回 WASM
- 量化版不用：同一张图的向量差太多，近重复的阈值撑不住
- MobileCLIP2 的预处理是短边缩到 256、中心裁、像素 /255,**不做**均值方差归一化
- LAION 美学头本身是线性的(层间没有激活函数),所以蒸馏就是在 MobileCLIP2 向量上做岭回归拟合 L/14 的分：全库 5 折留出的排序相关 0.84
- 同时算：清晰度、最大人脸清晰度、实用图分(截图、文档、票据、二维码……和照片原型的相似度)
- 文本塔只在离线工具里用(把提示词变成实用图、主题的原型向量,见下文「离线工具」);前端不加载它。搜索框按日期、或标签 / 大类 / 地点的前缀匹配,不做语义搜索

### 派生计算(每天，按"脏日期"增量)

照片增删、改时间 / 地点 / 大类、写入分析结果、人物变化时，数据库触发器把那天记进 `derive_dirty`;每天只重算这些天。

1. **参与的照片**:截图、文档、录屏、实用图分高的、归档的不参与精选和回忆
2. **近重复组(连拍)**:同一天内和前面 10 分钟内的每一张比，间隔 ≤ 60 秒且余弦 ≥ 0.87,或 ≤ 10 分钟且 ≥ 0.91,就并进同一组(还要求和组里第一张 ≥ 0.84,防止越连越远)。每组选一张代表：`0.6 × 技术分 + 0.4 × 美学百分位`
3. **逻辑日和瞬间**:凌晨 4 点前拍的算前一天。一天内按 PhotoTOC 的自适应时间间隔切成"瞬间"(间隔 ≥ 17 × 前后 10 个间隔的几何均值就切),地点跳开 > 2km、画面变化大也切，太小的段并给邻居
4. **地点补全**:没有 GPS 的照片继承同一天前后 3 小时内最近的有地点照片(只在派生里用，不上地图)
5. **照片分**(各项都是全库百分位):

   ```
   照片分 = (0.35 美学 + 0.20 人物 + 0.10 事件 + 0.15 独特性
            + 0.12 偏好 + 0.05 大类先验 + 0.03 自己拍的) × (0.6 + 0.4 × 技术分)
   ```

   - 人物：每张够大的脸算"是谁 × 占画面多大 × 清不清楚"(已命名 / 收藏的人 1、"我" 0.8、没起名的 0.6、路人 0.3)
   - 事件：所在瞬间的显著性(重复组数、时长、新鲜度)
   - 独特性：离最近 10 个瞬间中心的平均距离(按瞬间算，不逐张两两比)
   - 偏好：收藏、进相册、分享过、看过
   - 技术分(清晰度)乘在最后：拍糊的照片美学分再高也排不到前面

**规模化**:全库分布(美学、清晰度等 9 项)不重新扫全库，而是每天一行摘要(`day_stats`:向量和 + 200 格直方图),全库 = 各天相加。重算一批天 = 总和减旧行、加新行。平时读多少行只和变化量有关，和库多大无关。写回时只写真正变了的行。

### 人物

- 截图、文档里的脸不参与。新建一个人要求脸够清楚、够大、不太侧(`det ≥ 0.8`、`≥ 40px`、`|yaw| ≤ 45°`);不满足的只能并进已有的人
- 每人最多 20 张范例脸(优先你确认过的，尽量分散在不同日子)。和某人的相似度 = 和范例余弦前 3 个的平均
- 每天：新脸 ≥ 0.40 且比第二名高 ≥ 0.06 自动归入;0.30~0.40 进 Review Photos 问你。没归属的脸用平均链接聚类，成簇的建成未命名的人。每天的聚类池是最近 500 张没归属的脸，加上更早的 500 张(每天往前挪一段，几天轮完两年);人多了池子跟着变小，一次调用不超免费版的 CPU
- 你可以起名、合并、收藏(多出现)、隐藏(不出现在任何地方)、Not This Person、设为"我"

### 精选照片

- 全库轮换，不按月冻结。候选池：参与的照片、每组一张、每个瞬间最多 2 张、每月最多占 15%,30 天内进过的和你移除的不要
- 每天按照片分平方加权抽一批(已分析照片数 ÷ 700,限 5~20 张),和最近 30 天已抽到的去均值余弦 ≥ 0.5 的跳过

### 最近几天

最近 30 个逻辑日，每天一张卡片：标题 Today / Yesterday / 星期几 / 日期，小字是当天最多的地点(没有就用标签)。不等分析：刚传的照片按大类过滤后直接出。

### 旅行

按天判定，用最少的规则：

1. **每天一行摘要**:照片数、风景 + 城市张数、到过的城市、最后到的城市、有没有外国时区、有没有机票 / 火车票 / 酒店
2. **常驻地**:以这天为中心 ±90 天里出现过 ≥ 6 天的城市(可以有好几个：家和工作的城市);前 182 天里去过 ≥ 4 次的地方算"常去的",不再记成旅行
3. **每天的证据**:离所有常驻地 > 80km、外国时区、没坐标但有票据 → 在外;30km 内 → 在家;照片突然变多、风景占一半以上 → 像在旅行
4. **连成一段**:在外 / 像在旅行的天之间隔着 ≤ 2 个不确定的天(出国 ≤ 5 天)就连起来，在家就断开。过夜 ≥ 8 张、当天往返(≥ 150km)≥ 15 张才算。没有坐标证据的作为"可能的旅行"问你
5. **标题**:每天给最后到的城市投一票，从城市 → 省 → 国家逐级看，≤ 2 个地方拿到 ≥ 75% 的票就用这一级("大理 · 丽江"、"云南"、"日本");跨了三个省以上用"第一站 · 最远的一站"

### 回忆

| 类型 | 条件(大致) |
|---|---|
| 旅行 | 已结束的旅行;满一年再出一次 |
| 往年今日 | 过去某一年的这一天，不够就退到那一年的这一周 / 这个月 |
| 人物、你和 TA、常一起出现的人 | 已命名或收藏的人，跨足够多的日子 |
| 大事件 | 单个瞬间重复组多、时间长、显著性高 |
| 主题 | 美食、海边、雪、日落、花、夜景……(文本原型百分位高的照片分布在 ≥ 6 天) |
| 季节、节日、周末、常去的地方、打破日常 | 见 `api/src/memories.ts` |
| 年度回顾、Recent Highlights、上个月 | 补位 |

- **打分**:`0.35 前 10 张照片分 + 0.25 瞬间显著性 + 0.20 跨度 + 0.20 时令(周年、同季节、节日)`,减去和近期回忆的重合
- **选片**:张数 `clamp(4√可用张数, 8, 40)`;按瞬间分名额(正比于 √重复组数),瞬间内按照片分 + MMR(λ = 0.7)挑，两张至少隔 10 分钟，最后按时间排
- **节奏**:至少隔 2 天上架一条，每条在架 30 天;同类型、同一个人有冷却;和近 60 天的回忆照片重合 > 30% 就跳过
- **增量**:每天一行回忆摘要(`memory_days`,带指纹);每条候选的签名由它用到的那些天的指纹算出，签名没变的不重新选片
- 你可以收藏(一直留着)、换封面、Show Fewer Like This(同一个人 / 主题以后少出)、Delete Memory、从回忆里移除照片

---

## 免费计划的预算

整个项目按 Workers 免费计划设计。免费计划每次调用的 CPU 很少(允许短时间超出，持续用会被掐掉),每次最多 50 个子请求,D1 每天读 500 万行 / 写 10 万行,Images 每月 5000 次转换。

- 每条队列消息只做一小批(控制在约 300ms CPU 以内:派生计算、回忆摘要每批约 1500 张，选片 2500 张),做不完存好进度，过 20 秒投给自己接着做
- 每天入库 ≤ 300 个新文件、打标签和地理编码也有每天的上限(`CONFIG` 里的 `*_DAILY_LIMIT`)
- 派生计算每天有写入预算，用完了等明天
- 平时的读量只和变化量有关(每天摘要、增量回忆)
- 照片分析在浏览器里做，不占 Worker 的 CPU
- 照片列表在本地查，打开 App 只取变了的部分
- 队列消费并发 2,重试 10 次，失败的进死信队列

实际规模：作者的库约 7000 张，日常每天几十张新照片，读写都只用到免费额度的一小部分。

---

## 管理接口

开了口令时要带 `Authorization: Bearer <ADMIN_TOKEN>`(或登录 cookie)。

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://你的域名/api/admin/daily
```

| 接口 | 作用 |
|---|---|
| `GET /api/admin/status` | 入库、分析、队列、每天流程的状态 |
| `POST /api/admin/daily` | 马上跑一遍每天的流程 |
| `POST /api/admin/derive` / `people` / `featured` / `trips` / `memories` | 单独跑某一步(`memories?dry=1` 只看候选;`?rebuild=1` 重建主题分布) |
| `POST /api/admin/stats/rebuild` | 重建每天摘要和全库分布(换了图片模型后用);分几段做，由每天的派生那一步接着跑完 |
| `POST /api/admin/analysis/rescore` | 换了美学头 / 原型后重算美学分、实用图分(分批，带 `after`) |
| `POST /api/admin/retag` / `regeo` / `still` | 重新打标签 / 地理编码 / 补 Live Photo 的封面时间 |
| `POST /api/admin/retry` | 重试失败的任务(`ids`、`type + target` 或全部) |
| `POST /api/admin/clean` | 清理原文件已删除的记录、杂文件和孤儿记录。不带 `force=1` 只预览 |

---

## 本地开发

```bash
npm ci --prefix api && npm ci --prefix web
```

```bash
npm --prefix api run dev
```

```bash
npm --prefix web run dev
```

`wrangler dev` 在 `localhost:8787`,Vite 在 `localhost:5173`,`/api`、`/media` 代理过去。想让前端直接连线上，在 `web/.env.local` 里写 `VITE_API_TARGET=https://你的域名`(开了口令的话要先在线上登录，或者本地 Worker 不设口令)。

本地 Worker 需要 `api/wrangler.jsonc`:跑一次 `node scripts/setup.mjs`(会连 Cloudflare 建资源),或者把 `wrangler.template.jsonc` 复制一份自己填。本地 secrets 写在 `api/.dev.vars`。

类型检查:

```bash
web/node_modules/.bin/tsc --noEmit -p api
```

数据库改动：在 `api/migrations/` 加一个新的编号文件，部署时自动应用。

前端约定(复用已有组件、统一的加载样式、危险操作红色等)见 [CLAUDE.md](CLAUDE.md)。

---

## 离线工具：美学头和文本原型

`tools/analysis/` 里的脚本只在换图片模型、改提示词时跑，产出写进 D1 的 `prototypes` 表。仓库里已经带了当前模型的结果(迁移 `0053_prototypes_seed.sql`),一般不用跑。

依赖装在临时目录(不进项目):`npm i @huggingface/transformers@4 sharp onnxruntime-node`。模型放在工作目录下:

- `models/Xenova/clip-vit-large-patch14/`(老师，fp16)
- `models/Xenova/clip-vit-base-patch32/` 的分词文件(MobileCLIP2 文本塔用 OpenAI CLIP 的分词)
- `mc2/vision_model.onnx`、`mc2/text_model.onnx`(来自 `felixhrdyn/mobileclip2-s0-onnx`,fp32)

步骤:

1. 下载 LAION 美学头 `sac+logos+ava1-l14-linearMSE.pth`,`python3 -I pth2bin.py <pth> laion.json`(受限解析，不执行 pickle 里的代码),`node collapse_laion.mjs` 合并成线性头
2. 导出 `all.json`(`SELECT id, category FROM assets WHERE archived = 0`),`THUMB_BASE=https://你的域名/media THUMB_COOKIE='__Host-pg_session=…' python3 distill_dl.py` 下载缩略图
3. `node distill.mjs`:每张算 L/14 的 LAION 分(老师)和 MobileCLIP2 向量(学生)
4. `node fit_aes.mjs`:岭回归，输出 `aes_head.json` 和 5 折留出的相关度
5. `node prototypes.mjs`:文本原型
6. 写进 `prototypes`(小端 float32,`model` = 当前的分析模型名),再分批调 `POST /api/admin/analysis/rescore`

---

## 模型和许可

模型不在仓库里，构建时从 HuggingFace 下载(`web/vite.config.ts`),下载后打包进前端静态文件。各模型有自己的许可：

- **MobileCLIP2**:Apple 的 apple-amlr 许可(研究用途)
- **YuNet**:MIT
- **InsightFace w600k_mbf**:仅限非商业研究用途

自用没问题;如果要商用或公开提供服务，请先看清这些许可，必要时换成许可更宽的模型。

---

## 许可

代码使用 [MIT](LICENSE) 许可。模型不在 MIT 范围内，各自按上面列出的许可。
