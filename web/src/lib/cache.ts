// 本地缓存:相册集列表(含封面)存在 localStorage 里,下次进来先显示缓存,再在后台静默更新。
// 存不下(超出浏览器限额)或被禁用时静默忽略,只是少了缓存

export function readJSON<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

export function writeJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {}
}
