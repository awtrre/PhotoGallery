import { useEffect, useRef, useState } from 'react'
import type { AlbumSummary, Item, PhotoQuery } from '../../../api/types'
import { fetchPhotoItems } from '../../../hooks/useAlbums'
import PhotoPicker from '../shared/PhotoPicker'
import { EditCover, EditError, EditPill, EditSheet, NameField } from '../shared/EditSheet'
import { EMPTY_COVER } from '../shared/sheet'

const NAME_MAX = 30

/**
 * 确认"可能的旅行"(It's a Trip)和改旅行(Edit Name and Photos,给了 initialName):样子同新建相册的面板。
 * 左上叉、右上蓝勾,中间封面,下面 Select Photos(这次旅行的照片全部勾着,取消勾的移出这次旅行)和名字。
 * 确认时起了名字才能保存;改的时候名字或照片动过才能保存,onSave 的 name 没改就是空的
 */
export default function TripConfirmSheet({
  face,
  query,
  onClose,
  onSave,
  initialName,
}: {
  face: AlbumSummary
  /** 改已有的旅行:原来的名字(没起过名字就是空的) */
  initialName?: string
  /** 这几天的照片(和点进去看到的一样) */
  query: PhotoQuery
  onClose: () => void
  /** cover:这次自己选的封面(没换就是 undefined) */
  onSave: (name: string, exclude: string[], cover?: Item) => void
}) {
  const [all, setAll] = useState<Item[] | null>(null)
  const [kept, setKept] = useState<Item[] | null>(null) // null = 全部(还没动过)
  const [picker, setPicker] = useState<false | 'photos' | 'cover'>(false)
  const [cover, setCover] = useState<Item | null>(null) // 这次选的封面(null = 没动)
  const want = useRef<false | 'photos' | 'cover'>(false) // 照片还没取到时点了选照片:取到后再打开(按钮一直是蓝的,不从灰变蓝)
  const editing = initialName !== undefined
  const [name, setName] = useState(initialName ?? '')
  const [err, setErr] = useState('')

  useEffect(() => {
    let live = true
    fetchPhotoItems(query)
      .then((items) => {
        if (!live) return
        setAll(items)
        if (want.current) setPicker(want.current)
      })
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [query])

  const keptIds = kept && new Set(kept.map((i) => i.id))
  const out = all && keptIds ? all.filter((i) => !keptIds.has(i.id)).map((i) => i.id) : []
  const finalName = name.trim()
  const renamed = !!finalName && finalName !== (initialName ?? '')
  // 选的封面后来又被取消勾了:不算
  const myCover = cover && (!keptIds || keptIds.has(cover.id)) ? cover : null
  const canSave = (!kept || kept.length > 0) && (editing ? renamed || out.length > 0 || !!myCover : !!finalName)
  // 封面:自己选的 > 原来的封面还在就用它 > 移出了就用留下的第一张
  const shown = myCover ? myCover.thumb : !keptIds || (face.cover && keptIds.has(face.cover.id)) ? face.cover?.thumb : kept?.[0]?.thumb
  const open = (which: 'photos' | 'cover') => (all ? setPicker(which) : (want.current = which))

  const save = () => onSave(editing && !renamed ? '' : finalName, out, myCover ?? undefined)

  return (
    <>
      <EditSheet canSave={canSave} onSave={save} onClose={onClose} busy={() => !!picker}>
        {(dismiss) => (
          <div className="flex flex-col items-center">
            <EditCover onChange={() => open('cover')} className={shown ? 'bg-black/[0.06] dark:bg-white/10' : EMPTY_COVER}>
              {shown && <img decoding="async" src={shown} alt="" className="h-full w-full object-cover" draggable={false} />}
            </EditCover>
            {/* 和新建相册一样:Select Photos(在这次旅行的照片里取消勾选不要的) */}
            <EditPill onClick={() => open('photos')}>Select Photos</EditPill>
            <NameField
              value={name}
              onChange={setName}
              max={NAME_MAX}
              placeholder="Name This Trip"
              onEnter={() => {
                if (!canSave) return
                save()
                dismiss()
              }}
            />
            <EditError text={err} />
          </div>
        )}
      </EditSheet>

      {picker === 'cover' && all && (
        // 换封面:单选,只在这次旅行(留下的)照片里选,和相册的选封面一样
        <PhotoPicker
          level={2}
          single
          pool={kept ?? all}
          initialSelected={myCover ? [myCover] : []}
          onClose={() => setPicker(false)}
          onConfirm={(items) => {
            setCover(items[0] ?? null)
            setPicker(false)
          }}
        />
      )}
      {picker === 'photos' && all && (
        <PhotoPicker
          level={2}
          pool={all}
          initialSelected={kept ?? all}
          onClose={() => setPicker(false)}
          onConfirm={(items) => {
            setKept(items.length === all.length ? null : items)
            setPicker(false)
          }}
        />
      )}
    </>
  )
}
