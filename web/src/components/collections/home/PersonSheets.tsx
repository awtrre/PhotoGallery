import { personFace } from '../faces'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import { api } from '../../../api/client'
import type { FaceCrop, Item, Person, PersonCandidate, PersonFace } from '../../../api/types'
import { CheckIcon, PlusIcon } from '../../icons'
import PhotoPicker from '../shared/PhotoPicker'
import type { Lock } from '../pinned/pins'
import { softShadow } from '../../glassStyle'
import { EditCover, EditError, EditPill, EditSheet, NameField } from '../shared/EditSheet'
import { LoadingCenter } from '../../common/Loading'
import { FaceThumb } from './PeoplePage'
import { PickTile } from '../albums/AlbumTile'
import AlbumContextMenu, { type CtxTarget } from '../albums/AlbumContextMenu'

const NAME_MAX = 40


/**
 * 人物信息面板(和相册的 Edit Title and Photos 一样):中间封面,右下角的图片按钮换封面(从他的照片里选);
 * 封面和名字中间是 Review Photos(相册这里是 Add Photos),打开第二层面板看可能是他的照片;下面起名 / 改名(清空 = 去掉名字)。
 * 名字和封面点右上角的勾才保存;Review Photos 在它自己的面板里保存
 */
export function PersonEditSheet({
  person,
  onClose,
  onSave,
  onReviewed,
}: {
  person: { id: number; name: string | null; cover: FaceCrop | null }
  onClose: () => void
  onSave: (patch: { name?: string | null; coverAsset?: string }) => void
  onReviewed: (yes: number[]) => Promise<unknown>
}) {
  const [name, setName] = useState(person.name ?? '')
  const [cover, setCover] = useState<Item | null>(null)
  const [layer, setLayer] = useState<null | 'cover' | 'review'>(null)
  const trimmed = name.trim()
  const renamed = trimmed !== (person.name ?? '')
  const changed = renamed || cover !== null
  const save = () => onSave({ ...(renamed ? { name: trimmed || null } : {}), ...(cover ? { coverAsset: cover.id } : {}) })
  const lock = useMemo<Lock>(() => ({ query: { person: person.id } }), [person.id])
  return (
    <>
      <EditSheet canSave={changed} onSave={save} onClose={onClose} busy={() => layer !== null}>
        {(dismiss) => (
          <div className="flex flex-col items-center">
            <EditCover onChange={() => setLayer('cover')}>
              {cover ? <img src={cover.thumb} alt="" className="h-full w-full object-cover" draggable={false} /> : <FaceThumb crop={person.cover} radius={0} />}
            </EditCover>
            <EditPill onClick={() => setLayer('review')}>Review Photos</EditPill>
            <NameField
              value={name}
              onChange={setName}
              max={NAME_MAX}
              placeholder="Name This Person"
              onEnter={() => {
                if (!changed) return
                save()
                dismiss()
              }}
            />
          </div>
        )}
      </EditSheet>
      {layer === 'cover' && (
        <PhotoPicker
          single
          level={2}
          lock={lock}
          initialSelected={cover ? [cover] : []}
          onClose={() => setLayer(null)}
          onConfirm={(items) => {
            setCover(items[0] ?? null)
            setLayer(null)
          }}
        />
      )}
      {layer === 'review' && <PersonReviewSheet personId={person.id} name={trimmed || person.name} onClose={() => setLayer(null)} onSave={onReviewed} />}
    </>
  )
}

/** 撑满格子的脸;放在长列表(Review Photos、Add People)里,所以预览图按需加载 */
function FaceThumbFill({ crop }: { crop: FaceCrop | null }) {
  return <FaceThumb crop={crop} radius={0} lazy />
}

/** 一格脸:勾上的右下角蓝勾(照苹果的 Review Photos);没勾的不变暗(默认都不勾) */
function FaceCell({ face, on, onToggle }: { face: PersonFace; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} className="relative aspect-square">
      <span className="block h-full w-full overflow-hidden rounded-xl">
        <FaceThumbFill crop={face} />
      </span>
      {on && (
        <span className="bg-primary absolute right-1.5 bottom-1.5 grid h-6 w-6 place-items-center rounded-full text-white ring-2 ring-white">
          <CheckIcon size={13} />
        </span>
      )}
    </button>
  )
}

/**
 * Review Photos(6.5,照苹果):只列存疑的照片 = 可能是他、还没归他的脸(按和他的相似度从高到低),默认不勾;
 * 勾上的归他,没勾的不动(下次还会出现),不用把他已有的照片全看一遍
 */
export function PersonReviewSheet({ personId, name, onClose, onSave }: { personId: number; name: string | null; onClose: () => void; onSave: (yes: number[]) => Promise<unknown> }) {
  const [faces, setFaces] = useState<PersonFace[] | null>(null)
  const [err, setErr] = useState('')
  const [on, setOn] = useState<Set<number>>(() => new Set())
  useEffect(() => {
    let live = true
    api
      .personFaces(personId, true)
      .then((r) => live && setFaces(r.faces))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [personId])
  const flip = (id: number) => setOn((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)))
  return (
    <EditSheet title="Review Photos" level={2} canSave={on.size > 0} onSave={() => void onSave([...on])} onClose={onClose}>
      {() => (
        <>
          {err && <p className="mt-3 text-[15px] text-[#ff3b30]">{err}</p>}
          {!faces && !err && <LoadingCenter />}
          {faces && (
            <p className="mt-3 mb-3 text-[20px] font-bold">{faces.length ? (name ? `Is This ${name}?` : 'Is This the Same Person?') : 'No Photos to Review'}</p>
          )}
          {faces && faces.length > 0 && <p className="-mt-1 mb-3 text-[15px] text-black/50 dark:text-white/50">Select the photos of {name ?? 'this person'}.</p>}
          <div className="grid grid-cols-4 gap-2">
            {faces?.map((f) => <FaceCell key={f.id} face={f} on={on.has(f.id)} onToggle={() => flip(f.id)} />)}
          </div>
        </>
      )}
    </EditSheet>
  )
}



/**
 * 新建人物(People 页 + 里点一个候选,和新建相册一样):中间封面(右下角按钮从勾着的照片里换),
 * 封面和名字中间 Select Photos:只列和他有关的照片,前面是他的(预先勾上),后面是可能是他的(没勾),取消 / 勾选;名字可以不写。
 * 点右上角的勾才保存(onSave 交出勾着的照片、封面和名字)
 */
export function NewPersonSheet({ candidate, onSave, onClose, level = 2, autoFocus = false }: { candidate: PersonCandidate; onSave: (v: { assets: string[]; cover?: string; name: string }) => void; onClose: () => void; level?: number; /** 一打开就弹键盘(Add to Person 的 +,和 Add to Album 的 + 一样) */ autoFocus?: boolean }) {
  const [pool, setPool] = useState<Item[]>([]) // Select Photos 里列出来的(他的 + 可能是他的)
  const [items, setItems] = useState<Item[] | null>(null) // 勾着的
  const [err, setErr] = useState('')
  const [name, setName] = useState('')
  const [cover, setCover] = useState<Item | null>(null)
  const [layer, setLayer] = useState<null | 'cover' | 'photos'>(null)
  // 照片还没取到时按钮也是蓝的(不要从灰变蓝):这时点 Select Photos / 封面,取到后再打开;点保存,取到后用预先勾上的那些
  const want = useRef<null | 'cover' | 'photos'>(null)
  const loading = useRef<Promise<string[]> | null>(null)
  useEffect(() => {
    let live = true
    const p = api.candidatePhotos(candidate.person !== null ? { person: candidate.person } : { faces: candidate.faces }).then((r) => {
      if (live) {
        const on = new Set(r.checked)
        setPool(r.items)
        setItems(r.items.filter((i) => on.has(i.id)))
        if (want.current && r.checked.length) setLayer(want.current)
        want.current = null
      }
      return r.checked
    })
    loading.current = p
    p.catch((e) => live && setErr(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [candidate])
  const open = (l: 'cover' | 'photos') => {
    if (!items) want.current = l
    else if (l === 'photos' || items.length) setLayer(l)
  }
  const trimmed = name.trim()
  const canSave = items ? items.length > 0 : !err
  const save = () => {
    if (items) return items.length > 0 && onSave({ assets: items.map((i) => i.id), cover: cover?.id, name: trimmed })
    void loading.current?.then((ids) => ids.length && onSave({ assets: ids, name: trimmed }), () => {})
  }
  return (
    <>
      <EditSheet canSave={canSave} onSave={save} onClose={onClose} level={level} busy={() => layer !== null}>
        {(dismiss) => (
          <div className="flex flex-col items-center">
            <EditCover onChange={() => open('cover')}>
              {cover ? <img src={cover.thumb} alt="" className="h-full w-full object-cover" draggable={false} /> : <FaceThumb crop={candidate.cover} radius={0} />}
            </EditCover>
            <EditPill onClick={() => open('photos')}>Select Photos</EditPill>
            <NameField
              autoFocus={autoFocus}
              value={name}
              onChange={setName}
              max={NAME_MAX}
              placeholder="Name This Person"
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
      {layer === 'photos' && items && (
        <PhotoPicker
          level={level + 1}
          pool={pool}
          initialSelected={items}
          onClose={() => setLayer(null)}
          onConfirm={(picked) => {
            setItems(picked)
            if (cover && !picked.some((i) => i.id === cover.id)) setCover(null)
            setLayer(null)
          }}
        />
      )}
      {layer === 'cover' && items && (
        <PhotoPicker
          single
          level={level + 1}
          pool={items}
          initialSelected={cover ? [cover] : []}
          onClose={() => setLayer(null)}
          onConfirm={(picked) => {
            setCover(picked[0] ?? null)
            setLayer(null)
          }}
        />
      )}
    </>
  )
}

/** Add to Person(和 Add to Album 一样):三列 People 里的人,名字写在封面上,点一个就归给他;右上角 +(onNew)新建人物。crop 是这张脸(现在不显示) */
export function PersonPickSheet({ exclude, onPick, onNew, onClose, level = 1, blocked = false }: { crop?: FaceCrop; exclude?: number; onPick: (person: Person) => void; onNew?: () => void; onClose: () => void; level?: number; /** 上面又打开了一层(新建人物)时不能往下拉关 */ blocked?: boolean }) {
  const [people, setPeople] = useState<Person[] | null>(null)
  useEffect(() => {
    let live = true
    api
      .people()
      .then((r) => live && setPeople(r.people.filter((p) => p.id !== exclude)))
      .catch(() => live && setPeople([]))
    return () => {
      live = false
    }
  }, [exclude])
  // 长按封面浮起来放大(和 Add to Album 一样),点浮起来的封面 = 归给他;要用 PersonSheet 给的 dismiss 滑下去
  const [peek, setPeek] = useState<CtxTarget | null>(null)
  const closeRef = useRef<() => void>(() => {})
  const face = personFace
  return (
    <>
    <EditSheet
      canSave={false}
      onClose={onClose}
      level={level}
      busy={() => blocked || peek !== null}
      title={onNew ? 'Add to Person' : 'Add to Existing Person'}
      action={
        onNew && (
          <Glass component="button" highlight={false} aria-label="New Person" onClick={onNew} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`}>
            <PlusIcon size={22} />
          </Glass>
        )
      }
    >
      {(dismiss) => (
        <div className="pt-2">
          <div className="grid grid-cols-3 gap-3">
            {people?.map((p) => (
              <PickTile
                key={p.id}
                album={face(p)}
                onTap={() => {
                  onPick(p)
                  dismiss()
                }}
                onLongPress={(info) => {
                  closeRef.current = dismiss
                  setPeek({ ...info, album: face(p) })
                }}
              />
            ))}
          </div>
          {!people && <LoadingCenter />}
          {people && !people.length && <p className="mt-8 text-center text-[15px] text-neutral-500">No people yet.</p>}
        </div>
      )}
    </EditSheet>
    {/* 比 sheet(z-55 / 60)高 */}
    <AlbumContextMenu
      target={peek}
      onClose={() => setPeek(null)}
      onOpen={(a) => {
        const p = people?.find((x) => `person:${x.id}` === a.id)
        if (!p) return
        onPick(p)
        closeRef.current()
      }}
      origin={(a) => `[data-pick-tile="${CSS.escape(a.id)}"]`}
      z={[65, 66]}
    />
    </>
  )
}


/**
 * People 页右上角的 +:还没出现在 People 里的人(出现得少,没过自动显示的门槛),三列方块。
 * 点一个:新建人物面板(可选封面、可以不起名、勾选照片)
 */
export function AddPeopleSheet({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [list, setList] = useState<PersonCandidate[] | null>(null)
  const [layer, setLayer] = useState<PersonCandidate | null>(null) // 点了哪个:直接打开起名面板
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api
      .personCandidates()
      .then((r) => setList(r.candidates))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  /** 新建人物:勾着的照片各取一张脸归给他(名字可以不写)。先从列表里拿掉 */
  const apply = (c: PersonCandidate, v: { assets: string[]; cover?: string; name: string }) => {
    setList((l) => l && l.filter((x) => x.key !== c.key))
    api
      .personCreate({ ...(c.person !== null ? { person: c.person } : { faces: c.faces }), assets: v.assets, ...(v.cover ? { cover: v.cover } : {}), ...(v.name ? { name: v.name } : {}) })
      .then(onChanged, (e) => setError(e instanceof Error ? e.message : String(e)))
  }
  return (
    <>
      <EditSheet canSave={false} onClose={onClose} title="Add People" busy={() => layer !== null}>
        {() => (
          <>
            {error && <p className="mb-3 text-center text-[15px] text-[#ff3b30]">{error}</p>}
            {!list && !error && <LoadingCenter />}
            {list && !list.length && <p className="mt-10 text-center text-[15px] text-neutral-500">Everyone is already in People.</p>}
            <div className="grid grid-cols-3 gap-x-3 gap-y-4">
              {list?.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setLayer(c)}
                  className="flex min-w-0 flex-col items-center gap-1.5 active:opacity-60"
                >
                  <span className="block aspect-square w-full overflow-hidden sq-14">
                    <FaceThumbFill crop={c.cover} />
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </EditSheet>
      {/* 起的名字和已有的人重名时,后端直接并进那个人 */}
      {layer && <NewPersonSheet candidate={layer} onClose={() => setLayer(null)} onSave={(v) => apply(layer, v)} />}
    </>
  )
}
