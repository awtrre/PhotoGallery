import { useState, type ReactNode } from 'react'
import { api } from '../../api/client'
import type { FaceCrop, Item, PersonCandidate, PhotoFace } from '../../api/types'
import { AllItemsIcon, NotPersonIcon, EditSquareIcon, PhotoIcon, PlusIcon } from '../icons'
import { notifyPeopleChanged } from '../../lib/peopleEvents'
import { FaceThumb } from '../collections/home/PeoplePage'
import { NewPersonSheet, PersonEditSheet, PersonPickSheet } from '../collections/home/PersonSheets'
import { ConfirmSheet, GlassMenu, MenuDivider, MenuRow } from '../collections/shared/Overlays'

const SIZE = 34


/**
 * 详情栏打开后照片左下角的人物头像(照苹果,但菜单理顺了):
 * - 已命名:All Photos of 某某 / Make Key Photo / Rename / Favorite ── This Is Not 某某
 * - 没命名、在 People 里的人:All Photos / Make Key Photo / Add Name(和 Rename 同一个位置)── This Is Not This Person
 * - 还没归属的脸:头像右下角一个 +,菜单是 Add to New Person(新建人物面板,和 People 页 + 一样)/ Add to Existing Person(归给已有的人)
 * 头像和 People 里一样是圆角方块
 * 改完调 onChanged 重新取详情;人物统计、照片分照常早上算。
 * 返回 row(头像那一排,放进查看器里跟着详情栏移动的那一层)和 overlays(菜单、起名面板、确认框,放在不带 transform 的地方)
 */
export function usePhotoFaces({ item, faces: given, onChanged, onOpenPerson, say }: { item: Item | undefined; faces: PhotoFace[]; onChanged: () => void; onOpenPerson?: (personId: number) => void; say: (msg: string) => void }): { row: ReactNode; overlays: ReactNode } {
  // 菜单关掉时只收 open,位置和内容留着:淡出时还在头像下面,不会跳到屏幕左上角闪一下
  const [menu, setMenu] = useState<{ face: PhotoFace; left: number; top: number } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Rename / Add Name:和人物页的信息面板同一个(封面、Review Photos、名字);封面先用这张脸,取到他的封面再换
  const [editing, setEditing] = useState<{ id: number; name: string | null; cover: FaceCrop | null } | null>(null)
  const [creating, setCreating] = useState<PersonCandidate | null>(null) // 新建人物面板(这张脸当候选)
  const [picking, setPicking] = useState<PhotoFace | null>(null)
  const [denying, setDenying] = useState<PhotoFace | null>(null)
  // 先在本地改好的脸(This Is Not、归给某人):不等请求。记着是在哪一份详情上改的,详情重新取回来(given 换了)就用后端的
  const [local, setLocal] = useState<{ src: PhotoFace[] | null; map: Record<number, PhotoFace> }>({ src: null, map: {} })
  const overrides = local.src === given ? local.map : {}
  const faces = given.map((f) => overrides[f.id] ?? f)
  /** 先改本地这张脸,再请求;失败就改回去并提示 */
  const runLocal = (f: PhotoFace, next: PhotoFace, p: Promise<unknown>) => {
    const src = given
    setLocal((l) => ({ src, map: { ...(l.src === src ? l.map : {}), [f.id]: next } }))
    void p.then(
      () => {
        onChanged()
        notifyPeopleChanged()
      },
      (e) => {
        setLocal((l) => (l.src === src ? { src, map: Object.fromEntries(Object.entries(l.map).filter(([k]) => Number(k) !== f.id)) } : l))
        fail(e)
      },
    )
  }
  const crop = (f: PhotoFace): FaceCrop => ({ assetId: item?.id ?? '', preview: item?.preview ?? '', thumb: item?.thumb ?? '', box: f.box, width: f.width, height: f.height })
  const nameOf = (f: PhotoFace) => f.person?.name ?? (f.person?.isMe ? 'Me' : null)
  const fail = (e: unknown) => say(e instanceof Error ? e.message : String(e))
  const run = (p: Promise<unknown>) =>
    void p.then(() => {
      onChanged()
      notifyPeopleChanged()
    }, fail)
  const pick = (fn: () => void) => () => {
    setMenuOpen(false)
    fn()
  }

  const edit = (f: PhotoFace) => {
    if (!f.person) return
    const id = f.person.id
    setEditing({ id, name: f.person.name, cover: null }) // 他的封面取到前是占位底,不先放这张脸再跳成别的
    api
      .people()
      .then((r) => {
        const cover = r.people.find((x) => x.id === id)?.cover
        if (cover) setEditing((e) => (e && e.id === id ? { ...e, cover } : e))
      })
      .catch(() => {})
  }
  const toNew = (f: PhotoFace) => setCreating({ key: `f${f.id}`, person: null, faces: [f.id], photos: 1, cover: crop(f) })

  const open = (f: PhotoFace, el: HTMLElement) => {
    // 还没归属的脸:直接打开 Add to Person(和 Add to Album 一样,右上角 + 新建人物)
    if (f.kind === 'new') return setPicking(f)
    const r = el.getBoundingClientRect()
    // 菜单直接盖在头像上(和右上角 ••• 的菜单一样):左上角对齐头像,从头像中心弹出;太靠下时往上挪,不出屏幕
    setMenu({ face: f, left: Math.max(8, Math.min(window.innerWidth - 258, r.left)), top: Math.max(8, Math.min(window.innerHeight - 340, r.top)) })
    setMenuOpen(true)
  }

  const m = menu?.face
  const p = m?.person
  const row = (
      <div className="pointer-events-auto flex items-center gap-2">
        {faces.map((f) => (
          <button key={f.id} type="button" aria-label={nameOf(f) ?? 'Add Name'} onClick={(e) => open(f, e.currentTarget)} className="relative shrink-0 drop-shadow-[0_1px_4px_rgba(0,0,0,0.35)]">
            <span className="block overflow-hidden sq-8" style={{ width: SIZE, height: SIZE }}>
              <FaceThumb crop={crop(f)} size={SIZE} radius={0} />
            </span>
            {f.kind === 'new' && (
              <span className="absolute -right-1 -bottom-1 grid h-4 w-4 place-items-center rounded-full bg-primary text-white ring-2 ring-white">
                <PlusIcon size={10} />
              </span>
            )}
          </button>
        ))}
      </div>
  )
  const overlays = (
    <>
      <GlassMenu open={menuOpen} onClose={() => setMenuOpen(false)} style={{ left: menu?.left ?? 0, top: menu?.top ?? 0, visibility: menu ? undefined : 'hidden' }} origin={`${SIZE / 2}px ${SIZE / 2}px`}>
        {m && p && (
          <>
            {onOpenPerson && <MenuRow label={nameOf(m) ? `All Photos of ${nameOf(m)}` : 'All Photos'} icon={<AllItemsIcon size={24} />} onClick={pick(() => onOpenPerson(p.id))} />}
            <MenuRow label="Make Key Photo" icon={<PhotoIcon size={24} />} onClick={pick(() => item && run(api.personUpdate(p.id, { coverAsset: item.id })))} />
            <MenuRow label="Edit Name and Photos" icon={<EditSquareIcon />} onClick={pick(() => edit(m))} />
            <MenuDivider />
            <MenuRow label={`This Is Not ${nameOf(m) ?? 'This Person'}`} icon={<NotPersonIcon size={24} />} danger onClick={pick(() => setDenying(m))} />
          </>
        )}
      </GlassMenu>

      {/* 还没归属的脸:Add to Person(点人 = 归给他;右上角 + = 新建人物面板) */}
      {picking && (
        <PersonPickSheet
          crop={crop(picking)}
          exclude={picking.person?.id}
          blocked={!!creating}
          onNew={() => toNew(picking)}
          onClose={() => setPicking(null)}
          onPick={(to) => runLocal(picking, { ...picking, kind: to.name || to.isMe ? 'named' : 'unnamed', person: { id: to.id, name: to.name, isMe: !!to.isMe, visibility: to.visibility } }, api.personNameFace([picking.id], { person: to.id }, picking.kind === 'unnamed'))}
        />
      )}
      {/* 和 People 页 + 里同一个面板:Select Photos 里只预先勾上这张,和他像的照片排在后面没勾。保存后两层一起关 */}
      {creating && (
        <NewPersonSheet
          level={picking ? 2 : 1}
          autoFocus
          candidate={creating}
          onClose={() => setCreating(null)}
          onSave={(v) => {
            setPicking(null)
            run(api.personCreate({ faces: creating.faces, assets: v.assets, ...(v.cover ? { cover: v.cover } : {}), ...(v.name ? { name: v.name } : {}) }))
          }}
        />
      )}
      {/* Rename / Add Name:人物页的信息面板 */}
      {editing && (
        <PersonEditSheet
          person={editing}
          onClose={() => setEditing(null)}
          onSave={(patch) => run(api.personUpdate(editing.id, patch))}
          onReviewed={(yes) => api.personReview(editing.id, yes, []).then(() => {
            onChanged()
            notifyPeopleChanged()
          }, fail)}
        />
      )}

      <ConfirmSheet
        open={!!denying}
        title={`This Is Not ${denying ? (nameOf(denying) ?? 'This Person') : ''}?`}
        message="This face will be removed from this person."
        confirmLabel="Remove"
        onConfirm={() => {
          const f = denying
          setDenying(null)
          if (f?.person) runLocal(f, { ...f, kind: 'new', person: null }, api.personRemove(f.person.id, { faces: [f.id] }))
        }}
        onCancel={() => setDenying(null)}
      />
    </>
  )
  return { row: faces.length ? row : null, overlays }
}
