// iPhone 桌面小组件:随机显示一张 Featured Photos(免费 App Scriptable 的脚本)。
// 用法:在 Scriptable 里新建脚本,把全部内容贴进去,点一次运行,填网址和 WIDGET_TOKEN(只能取精选照片的密钥);
//      然后回桌面添加 Scriptable 小组件,长按它 → Edit Widget → Script 选这个脚本。
// 网址和密钥存在系统钥匙串里。密钥不对时再运行一次会重新问。

const REFRESH_MINUTES = 60 // 希望多久换一张(iOS 自己安排,不保证准时)

const KEY_SITE = 'photos_widget_site'
const KEY_TOKEN = 'photos_widget_token'
const get = (k) => (Keychain.contains(k) ? Keychain.get(k) : '')

/** 这个小组件多大(点)。各机型差一点点,按屏幕宽度的比例算;在 App 里预览时按中号 */
const family = config.widgetFamily || 'medium'
const size = (() => {
  const s = Device.screenSize()
  const W = Math.min(s.width, s.height)
  const [w, h] = { small: [0.4, 0.4], medium: [0.86, 0.4], large: [0.86, 0.9] }[family] || [0.86, 0.9]
  return new Size(Math.round(W * w), Math.round(W * h))
})()

// 每种大小各存一张(桌面上可以同时放几个)
const fm = FileManager.local()
const imageFile = fm.joinPath(fm.documentsDirectory(), `photos-widget-${family}.jpg`)
const infoFile = fm.joinPath(fm.documentsDirectory(), `photos-widget-${family}.json`)

async function tell(message) {
  const a = new Alert()
  a.title = 'Photos'
  a.message = message
  a.addAction('OK')
  await a.present()
}

/** 在 App 里运行时:问网址和密钥。取消返回 false */
async function setup() {
  const a = new Alert()
  a.title = 'Photos'
  a.message = 'Site address and widget token'
  a.addTextField('https://photos.example.com', get(KEY_SITE))
  a.addSecureTextField('WIDGET_TOKEN')
  a.addAction('Save')
  a.addCancelAction('Cancel')
  if ((await a.present()) !== 0) return false
  Keychain.set(KEY_SITE, a.textFieldValue(0).trim().replace(/\/+$/, ''))
  Keychain.set(KEY_TOKEN, a.textFieldValue(1).trim())
  return true
}

/** 取一张新的并存下来。返回 false = 还没填过,或者密钥不对 */
async function refresh() {
  if (!/^https:\/\//.test(get(KEY_SITE))) return false
  // 要一张正好这么多像素的,显示时不用再放大缩小
  const px = (v) => Math.round(v * Device.screenScale())
  const req = new Request(`${get(KEY_SITE)}/api/widget/featured?w=${px(size.width)}&h=${px(size.height)}`)
  req.headers = { Authorization: `Bearer ${get(KEY_TOKEN)}` }
  req.timeoutInterval = 20
  try {
    const data = await req.load()
    const status = req.response.statusCode
    if (status === 401) return false
    if (status !== 200) throw new Error(`Server returned ${status}`)
    const header = (name) => {
      const key = Object.keys(req.response.headers).find((k) => k.toLowerCase() === name)
      return key ? req.response.headers[key] : ''
    }
    fm.write(imageFile, data)
    fm.writeString(infoFile, JSON.stringify({ takenAt: Number(header('x-taken-at')), place: decodeURIComponent(header('x-place')) }))
  } catch (e) {
    if (!config.runsInWidget) await tell(String(e)) // 没网、服务器没回:接着显示上一张
  }
  return true
}

/** 照片铺满,下半截渐渐压暗,让字看得清 */
function background() {
  const photo = fm.readImage(imageFile)
  const k = Math.max(size.width / photo.size.width, size.height / photo.size.height)
  const w = photo.size.width * k
  const h = photo.size.height * k
  const ctx = new DrawContext()
  ctx.size = size
  ctx.respectScreenScale = true
  ctx.drawImageInRect(photo, new Rect((size.width - w) / 2, (size.height - h) / 2, w, h))
  const shade = Math.min(110, Math.round(size.height * 0.6))
  for (let y = 0; y < shade; y++) {
    ctx.setFillColor(new Color('#000000', 0.55 * ((y + 1) / shade) ** 1.6))
    ctx.fillRect(new Rect(0, size.height - shade + y, size.width, 1))
  }
  return ctx.getImage()
}

function build(ok) {
  const w = new ListWidget()
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60000)
  if (get(KEY_SITE)) w.url = get(KEY_SITE)
  if (!ok || !fm.fileExists(imageFile)) {
    const t = w.addText(ok ? 'No Featured Photos' : 'Run this script in Scriptable to set it up.')
    t.font = Font.systemFont(13)
    t.textColor = Color.gray()
    return w
  }
  w.backgroundImage = background()
  const small = family === 'small'
  w.setPadding(16, small ? 14 : 18, small ? 13 : 16, small ? 14 : 18)
  w.addSpacer()
  // 左下角:地点(没有就只写日期)、日期。takenAt 是拍摄地的钟面时间,按 UTC 读
  const { takenAt, place } = JSON.parse(fm.readString(infoFile))
  const date = new Date(takenAt).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: small ? 'short' : 'long', day: 'numeric' })
  const line = (text, font, opacity) => {
    const row = w.addStack()
    const t = row.addText(text)
    row.addSpacer()
    t.font = font
    t.textColor = new Color('#ffffff', opacity)
    t.lineLimit = 1
    t.minimumScaleFactor = 0.8
  }
  line(place || date, Font.semiboldSystemFont(small ? 18 : 22), 1)
  if (place) {
    w.addSpacer(3)
    line(date, Font.mediumSystemFont(small ? 13 : 15), 0.85)
  }
  return w
}

let ok = await refresh()
if (!ok && !config.runsInWidget && (await setup())) {
  ok = await refresh()
  if (!ok) await tell('The address or token is not correct.')
}
const widget = build(ok)
if (config.runsInWidget) Script.setWidget(widget)
else await widget.presentMedium()
Script.complete()
