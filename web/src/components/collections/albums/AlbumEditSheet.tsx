import { useState } from 'react'
import { api } from '../../../api/client'
import type { AlbumSummary, Item } from '../../../api/types'
import PhotoPicker from '../shared/PhotoPicker'
import { EditCover, EditError, EditPill, EditSheet, NameField } from '../shared/EditSheet'
import { EMPTY_COVER, UNTITLED } from '../shared/sheet'

export type EditMode = { type: 'create' } | { type: 'edit'; album: AlbumSummary }

const NAME_MAX = 30 // 和后端 ALBUM_NAME_MAX_LENGTH 一致
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * 新建相册 / Edit Title and Photos(同一个面板,照苹果的样子:左上叉、右上蓝勾,中间封面,下面 Add Photos 和名字)。
 * - 名字和照片都不是必填:不写名字就叫 Untitled,没有照片封面就是一块渐灰的底
 * - 点封面或封面右下角的图片按钮:有照片就选封面(只能从相册里的照片选,方形排布),还没有照片就先去选照片
 * - Select Photos:从照片库选照片加进来(点右上角的勾保存时才真正加入)
 * - initialPhotos:新建时预先放进去的照片(查看器里 Add to Album → + 用它放当前这张)
 * - contained:在查看器这类带动画的容器里用 absolute 定位
 * 选照片 / 选封面的页是第 2 层 sheet,顶边比这一层再低一点
 */
export default function AlbumEditSheet({
  mode,
  initialPhotos,
  contained = false,
  level = 1,
  onClose,
  onSaved,
}: {
  mode: EditMode
  initialPhotos?: Item[]
  contained?: boolean
  /** 第几层 sheet(在另一个 sheet 上面打开的是 2,顶边再低一点);里面再打开的选照片页比它再低一层 */
  level?: number
  onClose: () => void
  /** cover:这次换的封面;added:这次加了几张(已有的相册是先显示、后台存的) */
  onSaved: (album: { id: string; name: string; cover?: { id: string; thumb: string }; added?: number }) => void
}) {
  const edit = mode.type === 'edit' ? mode.album : null
  const [name, setName] = useState(edit?.name ?? '')
  const [added, setAdded] = useState<Item[]>(initialPhotos ?? []) // 这次要加进相册的照片
  const [cover, setCover] = useState<Item | null>(null) // 这次选的新封面(null = 没动)
  const [picker, setPicker] = useState<null | 'add' | 'cover'>(null)
  const [pool, setPool] = useState<Item[] | null>(null) // null = 直接在相册里选(有筛选、搜索、时间条)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const finalName = name.trim() || UNTITLED
  const changed = edit ? finalName !== edit.name || added.length > 0 || cover !== null : true
  const canSave = changed && !busy
  // 封面预览:新选的 > 原来的封面 > 新加照片的第一张(后端也是用最早加入的)
  const shown = cover?.thumb ?? edit?.cover?.thumb ?? added[0]?.thumb ?? null

  const openCover = async () => {
    setErr('')
    if (!edit) {
      if (!added.length) return setPicker('add') // 还没有照片:先去选照片
      setPool(added)
      return setPicker('cover')
    }
    // 这次没有新加照片:直接在相册里选(和相册页一样按位置加载,不用先把整个相册取下来)
    if (!added.length) {
      if (edit.count === 0) return setPicker('add') // 空相册:先去选照片
      setPool(null)
      return setPicker('cover')
    }
    setBusy(true)
    try {
      const all: Item[] = []
      let cursor: string | null = null
      do {
        const page: Awaited<ReturnType<typeof api.albumPhotos>> = await api.albumPhotos(edit.id, {}, cursor)
        all.push(...page.items)
        cursor = page.nextCursor
      } while (cursor)
      if (!all.length && !added.length) {
        setPicker('add') // 空相册:先去选照片
        return
      }
      const have = new Set(all.map((i) => i.id))
      setPool([...all, ...added.filter((i) => !have.has(i.id))]) // 这次刚选、还没保存的照片也能当封面
      setPicker('cover')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!canSave) return
    setBusy(true)
    setErr('')
    try {
      let id: string
      if (!edit) {
        const res = await api.createAlbum(finalName, added.map((i) => i.id))
        id = res.album.id
        if (cover) await api.albumCover(id, cover.id)
      } else {
        // 已有的相册:改动进发件箱,马上关掉(界面先按新的显示,断网也会在恢复后存上)
        id = edit.id
        if (finalName !== edit.name) void api.renameAlbum(id, finalName).catch(() => {})
        if (added.length) void api.albumAdd(id, added.map((i) => i.id)).catch(() => {})
        if (cover) void api.albumCover(id, cover.id).catch(() => {})
      }
      onSaved({ id, name: finalName, cover: cover ? { id: cover.id, thumb: cover.thumb } : undefined, added: added.length })
    } catch (e) {
      setErr(errText(e))
      setBusy(false)
    }
  }

  return (
    <>
    {/* 键盘弹出时:sheet 不动,键盘盖在上面(见 KeyboardSafe) */}
    <EditSheet canSave={canSave} onSave={save} onClose={onClose} level={level} contained={contained} locked={busy} busy={() => picker !== null}>
      {() => (
        <div className="flex flex-col items-center">
          <EditCover onChange={() => !busy && openCover()} className={shown ? 'bg-black/[0.06] dark:bg-white/10' : EMPTY_COVER}>
            {shown && <img src={shown} alt="" className="h-full w-full object-cover" draggable={false} />}
          </EditCover>
          <EditPill onClick={() => !busy && setPicker('add')}>Select Photos</EditPill>
          {/* 名字:可以不写,不写就叫 Untitled */}
          <NameField value={name} onChange={setName} max={NAME_MAX} placeholder="Title This Album" autoFocus={!edit && !initialPhotos?.length} onEnter={() => void save()} />
          <EditError text={err} />
        </div>
      )}
    </EditSheet>

      {picker === 'add' && (
        <PhotoPicker
          level={level + 1}
          contained={contained}
          onClose={() => setPicker(null)}
          initialSelected={added}
          onConfirm={(items) => {
            setAdded(items)
            setPicker(null)
          }}
        />
      )}
      {picker === 'cover' && (
        <PhotoPicker
          single
          level={level + 1}
          contained={contained}
          pool={pool ?? undefined}
          albumId={pool ? undefined : edit?.id}
          initialSelected={cover ? [cover] : []}
          onClose={() => setPicker(null)}
          onConfirm={(items) => {
            setCover(items[0] ?? null)
            setPicker(null)
          }}
        />
      )}
    </>
  )
}
