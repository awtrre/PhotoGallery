import type { Location } from './types'

// 地名搜索用 Photon(基于 OpenStreetMap,边输入边提示),经自己的 Worker 转发(/api/places/*,国内手机网络直连 Photon 可能不通)。
// 选中后服务端会按坐标重新解析省 / 市 / 区,所以这里的行政区只用来在列表里显示
const BASE = import.meta.env.VITE_API_BASE ?? ''

export type PlaceHit = { key: string; name: string; sub: string; location: Location }

type LatLon = { lat: number; lon: number }

const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

// 附近地点提示里不要的:路、邮编、门牌,还有 ATM、长椅这类小东西
const SKIP_KEY = new Set(['highway', 'railway', 'boundary'])
const SKIP_VALUE = new Set(['postcode', 'house', 'atm', 'bench', 'vending_machine', 'waste_basket', 'toilets', 'parking', 'parking_entrance', 'bicycle_parking', 'entrance', 'bus_stop', 'stop', 'platform', 'pitch', 'yes'])

type Feature = { properties?: Record<string, unknown>; geometry?: { coordinates?: number[] } }

async function get(path: string, signal?: AbortSignal): Promise<Feature[]> {
  const res = await fetch(BASE + path, { signal })
  if (!res.ok) throw new Error(`Place search failed (${res.status})`)
  return (await res.json())?.features ?? []
}

function toHits(features: Feature[], filter = false): PlaceHit[] {
  const seen = new Set<string>()
  const out: PlaceHit[] = []
  for (const f of features) {
    const pr = f?.properties ?? {}
    const [lon, lat] = f?.geometry?.coordinates ?? []
    const name = s(pr.name)
    if (!name || typeof lat !== 'number' || typeof lon !== 'number') continue
    if (filter && (SKIP_KEY.has(String(pr.osm_key)) || SKIP_VALUE.has(String(pr.osm_value)) || /^\d+$|\d+号$/.test(name))) continue
    const district = s(pr.district) ?? s(pr.county)
    const city = s(pr.city)
    const state = s(pr.state)
    const country = s(pr.country)
    const sub = [...new Set([district, city, state, country].filter((x): x is string => !!x && x !== name))].join(', ')
    const key = `${name}|${sub}`
    if (seen.has(key)) continue // 同一个地方常有几条(区域、入口、车站),名字和所在地都一样的只留一条
    seen.add(key)
    out.push({ key, name, sub, location: { name, district, place: city, province: state, country, lat, lon } })
  }
  return out
}

/** 搜地名。near:参考点,同名的地方先列离这里近的(但别处的也会列出来) */
export async function searchPlaces(q: string, near: LatLon | null, signal?: AbortSignal): Promise<PlaceHit[]> {
  const p = new URLSearchParams({ q })
  if (near) {
    p.set('lat', String(near.lat))
    p.set('lon', String(near.lon))
  }
  const out = toHits(await get(`/api/places/search?${p}`, signal))
  // 参考点附近(约 80 公里内)的排前面,其余的照 Photon 原来的次序跟在后面:同名的先看到附近的,别处的也还在
  if (!near) return out.slice(0, 10)
  const close = (h: PlaceHit) => km(near, { lat: h.location.lat!, lon: h.location.lon! }) < NEAR_KM
  return [...out.filter(close), ...out.filter((h) => !close(h))].slice(0, 10)
}

/** 参考点附近(1 公里内)有名字的地方,还没输入时当提示 */
export async function nearbyPlaces(near: LatLon, signal?: AbortSignal): Promise<PlaceHit[]> {
  const features = await get(`/api/places/nearby?lat=${near.lat}&lon=${near.lon}`, signal)
  // 学校、公园、商场这类"大地方"排前面(Photon 按距离排,点落在校园里时最近的常是一栋楼),其余保持原来的次序
  const rank = (f: Feature) => (AREA.has(String(f.properties?.osm_value)) ? 0 : 1)
  return toHits([...features].sort((a, b) => rank(a) - rank(b)), true).slice(0, 8)
}

const AREA = new Set(['university', 'college', 'school', 'hospital', 'park', 'garden', 'zoo', 'theme_park', 'attraction', 'museum', 'stadium', 'mall', 'department_store', 'station', 'aerodrome', 'residential', 'commercial', 'square', 'viewpoint', 'temple', 'place_of_worship'])

const NEAR_KM = 80

/** 两点之间的距离(公里,球面近似) */
function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const r = Math.PI / 180
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r)
  const y = (b.lat - a.lat) * r
  return Math.sqrt(x * x + y * y) * 6371
}

/** 地点的标题(最具体的一级)和副标题(其余各级,去重),详情页和列表里显示用 */
export function locationLines(loc: Location | null | undefined): { title: string; sub: string } {
  if (!loc) return { title: '', sub: '' }
  // 小字带上所在区域(三号楼 → 某某大学…);名字里已经有区域(某某大学图书馆)就不重复
  const area = loc.area && !loc.name?.includes(loc.area) ? loc.area : undefined
  const parts = [...new Set([loc.name, area, loc.district, loc.place, loc.province, loc.country].filter((x): x is string => !!x))]
  return { title: parts[0] ?? '', sub: parts.slice(1).join(', ') }
}

// 路、街、高速这类名字当不了「在哪儿」(元通路、银百高速)
const ROAD = /(路|街|大道|大街|公路|高速|巷|胡同|弄|立交|隧道|大桥)$|高速/
const meaningful = (name: string | undefined) => (name && !ROAD.test(name) ? name : undefined)

/** 查看器顶部的地名(照苹果,但更细):手动选的地点就用选的名字;否则
 *  具体地名本身就带着所在区域(某某大学图书馆)→ 用它;否则所在区域(某某大学,不用楼名「三号楼」)→ 具体地名(不是路)→ 「市 - 区」 */
export function placeTitle(loc: Location | null | undefined): string {
  if (!loc) return ''
  // 用户自己选的地点(带坐标):直接用选的那个名字
  if (loc.lat != null && loc.name) return loc.name
  const name = meaningful(loc.name)
  if (name && loc.area && name.includes(loc.area)) return name
  if (loc.area) return loc.area
  if (name) return name
  if (loc.place && loc.district && loc.place !== loc.district) return `${loc.place} - ${loc.district}`
  return loc.district ?? loc.place ?? loc.province ?? loc.country ?? ''
}

/** 一组照片(地图上的一堆)的地名,照顾多数:一半以上在同一个区域(校园、公园……)就用它;否则一半以上同一个地名(不是路)就用它;
 *  再不行就用 70% 以上的照片共有的最细一级行政区(区 → 市 → 省 → 国)。没有地点的照片不算 */
export function groupPlace(locs: (Location | null | undefined)[]): string {
  const have = locs.filter((l): l is Location => !!l)
  if (!have.length) return ''
  const top = (pick: (l: Location) => string | undefined): [string, number] | undefined => {
    const n = new Map<string, number>()
    for (const l of have) {
      const v = pick(l)
      if (v) n.set(v, (n.get(v) ?? 0) + 1)
    }
    return [...n].sort((a, b) => b[1] - a[1])[0]
  }
  const area = top((l) => l.area)
  if (area && area[1] * 2 >= have.length) return area[0]
  const name = top((l) => meaningful(l.name))
  if (name && name[1] * 2 >= have.length) return name[0]
  for (const f of ['district', 'place', 'province', 'country'] as const) {
    const t = top((l) => l[f])
    if (t && t[1] >= have.length * 0.7) return t[0]
  }
  return top((l) => l.place)?.[0] ?? ''
}
