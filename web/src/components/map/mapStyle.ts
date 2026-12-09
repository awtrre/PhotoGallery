import type { StyleSpecification } from 'maplibre-gl'

// 底图用 OpenFreeMap(OpenStreetMap 的矢量瓦片,免费、不用 key)。坐标和照片的 GPS 一样是 WGS-84,国内也不会偏。
// 浅色用 Positron:浅灰白、配色克制,照片缩略图在上面最显眼;深色模式用 Dark
const STYLE_URL = { light: 'https://tiles.openfreemap.org/styles/positron', dark: 'https://tiles.openfreemap.org/styles/dark' }

// 地名优先用中文,没有中文名的用当地的名字(原样式是"拉丁名 + 换行 + 本地名",两行字太挤)。
// 简体优先;OSM 里很多国家的中文名写成"简体 / 繁体"(韩国 / 南韓、菲律宾;菲律賓),只取分隔符前面的第一个
type Expr = unknown[]
const cut = (sep: string, e: Expr): Expr => ['let', 's', e, ['case', ['>', ['index-of', sep, ['var', 's']], 0], ['slice', ['var', 's'], 0, ['index-of', sep, ['var', 's']]], ['var', 's']]]
const zh = cut(';', cut('/', cut(' /', ['to-string', ['get', 'name:zh']])))
const LABEL = ['case', ['has', 'name:zh-Hans'], ['get', 'name:zh-Hans'], ['has', 'name:zh'], zh, ['coalesce', ['get', 'name:nonlatin'], ['get', 'name']]]

const cache: Partial<Record<'light' | 'dark', Promise<StyleSpecification>>> = {}

export function mapStyle(dark: boolean): Promise<StyleSpecification> {
  const key = dark ? 'dark' : 'light'
  return (cache[key] ??= fetch(STYLE_URL[key])
    .then((r) => {
      if (!r.ok) throw new Error(`Map style failed (${r.status})`)
      return r.json() as Promise<StyleSpecification>
    })
    .then((style) => {
      for (const layer of style.layers) {
        const layout = (layer as { layout?: Record<string, unknown> }).layout
        const field = layout?.['text-field']
        if (field && JSON.stringify(field).includes('name')) layout['text-field'] = LABEL
      }
      return style
    })
    .catch((e) => {
      delete cache[key]
      throw e
    }))
}

export const prefersDark = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
