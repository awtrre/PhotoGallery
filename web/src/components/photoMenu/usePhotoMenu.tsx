import { useCallback, useState, type ReactNode } from 'react'
import { api } from '../../api/client'
import { patchAlbumEverywhere } from '../../hooks/useAlbums'
import { broadcastItems } from '../../lib/itemEvents'
import { flagChanges } from '../../lib/flags'
import type { Item } from '../../api/types'
import { ConfirmSheet, Toast } from '../collections/shared/Overlays'
import { AddToAlbumSheet } from '../viewer/Dialogs'
import { copyImage, shareItem } from '../viewer/share'
import type { TileRect } from '../PhotoGrid'
import PhotoContextMenu, { type PhotoMenuActions, type PhotoMenuTarget, type PhotoMenuVariant } from './PhotoContextMenu'
import { useLatest } from '../../hooks/useLatest'

type Config = {
  variant: PhotoMenuVariant
  /** 收藏 / 归档成功后:页面要更新自己的列表(Library 里归档的照片还要从列表里拿掉) */
  onChanged?: (item: Item, changes: Partial<Item>) => void
  /** 在相册里面长按才传:这个相册、移出之后和换封面之后页面要做的事 */
  album?: { id: string; onRemoved: (item: Item) => void; /** 移出失败(界面已经先拿掉了):重新取一遍 */ onRemoveFailed?: () => void; onKeyChanged: () => void }
  /** 不是相册、也能"移出"的(精选):Remove from Album 那一行换成 label,点了做 run */
  remove?: { label: string; run: (item: Item) => Promise<unknown> }
  /** 智能集合(Pinned 里的 Favorites……)的 Make Key Photo:把这张设成封面(相册的走 album) */
  onMakeKey?: (item: Item) => Promise<unknown>
  /** 相册、搜索结果里的 Show in All Photos:去瀑布流里显示这张 */
  onShowInLibrary?: (item: Item) => void
  /** 从长按菜单把照片加进相册之后(相册列表的数量、封面变了) */
  onAlbumsChanged?: () => void
  /** 点放大浮起来的照片:打开查看器,从这个位置飞过去 */
  onOpen?: (item: Item, from: TileRect) => void
  /** 选照片页(preview):点放大的照片 = 选中它(打上蓝勾),照片缩回格子 */
  onPick?: (item: Item) => void
  /** 选照片页:已经勾上的照片(长按放大时照片上也显示蓝勾) */
  picked?: ReadonlySet<string>
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * 长按照片的菜单:返回 onLongPress(交给 PhotoGrid)和 menu(放在页面里的任意位置)。
 * 失败时在顶部提示一句;成功都是静默的。Add to Album 复用查看器里的那一页(三列相册封面,右上角 + 新建)
 */
export function usePhotoMenu(cfg: Config): { onLongPress: (item: Item, rect: DOMRect, radius?: number) => void; menu: ReactNode; /** 长按菜单或 Add to Album 正开着 */ open: boolean } {
  const [target, setTarget] = useState<PhotoMenuTarget | null>(null)
  const [adding, setAdding] = useState<Item | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  /** 归档 / 移出前的确认:菜单先收起,再弹这个(取消归档不用确认) */
  const [asking, setAsking] = useState<{ label: string; title: string; message: string; run: () => void } | null>(null)
  const cfgRef = useLatest(cfg) // 点菜单 / 请求回来时读最新的回调;菜单里有哪些项按这次渲染的 cfg 决定
  const onLongPress = useCallback((item: Item, rect: DOMRect, radius?: number) => setTarget({ item, rect, radius }), [])

  const fail = (e: unknown) => {
    const text = errText(e)
    setToast(text)
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 2600)
  }

  /** 收藏 / 归档:先改界面(和查看器一样,不等请求),失败了改回去再提示 */
  const setFlag = (item: Item, kind: 'favorite' | 'archived') => {
    const value = kind === 'favorite' ? !item.favorite : !item.archived
    const changes = flagChanges(kind, value)
    cfgRef.current.onChanged?.(item, changes)
    broadcastItems([item], changes)
    ;(kind === 'favorite' ? api.favorite : api.archive)([item.id], value).catch((e) => {
      cfgRef.current.onChanged?.({ ...item, ...changes }, { favorite: item.favorite, archived: item.archived })
      broadcastItems([{ ...item, ...changes }], { favorite: item.favorite, archived: item.archived })
      fail(e)
    })
  }

  let actions: PhotoMenuActions | null = null
  if (target) {
    const { item } = target
    const c = cfg
    const latest = () => cfgRef.current
    actions = {
      copy: item.kind === 'video' ? undefined : () => void copyImage(item).catch(fail),
      share: () => void shareItem(item),
      favorite: () => setFlag(item, 'favorite'),
      archive: () => {
        const run = () => setFlag(item, 'archived')
        if (!item.archived) setAsking({ label: 'Archive Photo', title: 'Archive This Photo?', message: 'You can still find it in Archive.', run })
        else run()
      },
      addToAlbum: () => setAdding(item),
      showInLibrary: c.onShowInLibrary && (() => latest().onShowInLibrary?.(item)),
      makeKey: c.album
        ? () => {
            patchAlbumEverywhere(c.album!.id, { cover: { id: item.id, thumb: item.thumb }, own: true }) // 先换上,后台存
            void api.albumCover(c.album!.id, item.id).then(() => latest().album?.onKeyChanged(), fail)
          }
        : c.onMakeKey && (() => void latest().onMakeKey?.(item).catch(fail)),
      removeFromAlbum: (c.album || c.remove) && (() => {
        const label = c.album ? 'Remove from Album' : c.remove!.label
        // 先在界面上拿掉,再请求;失败就提示,并让页面重新取一遍
        const run = c.album
          ? () => {
              latest().album?.onRemoved(item)
              api.albumRemove(c.album!.id, [item.id]).catch((e) => {
                fail(e)
                latest().album?.onRemoveFailed?.()
              })
            }
          : () => void latest().remove?.run(item).catch(fail)
        setAsking({ label, title: `${label}?`, message: 'The photo stays in your library.', run })
      }),
      removeLabel: c.album ? undefined : c.remove?.label,
    }
  }

  const menu = (
    <>
      <PhotoContextMenu target={target} variant={cfg.variant} actions={actions} onClose={() => setTarget(null)} onOpen={cfg.onOpen && ((item, from) => cfgRef.current.onOpen?.(item, from))} onPick={cfg.onPick && ((item) => cfgRef.current.onPick?.(item))} picked={!!target && !!cfg.picked?.has(target.item.id)} />
      {adding && (
        <div className="fixed inset-0 z-[65]">
          <AddToAlbumSheet photos={[adding]} onDone={() => cfgRef.current.onAlbumsChanged?.()} onError={fail} onClose={() => setAdding(null)} />
        </div>
      )}
      <ConfirmSheet
        open={!!asking}
        title={asking?.title ?? ''}
        message={asking?.message}
        confirmLabel={asking?.label ?? ''}
        onConfirm={() => {
          asking?.run()
          setAsking(null)
        }}
        onCancel={() => setAsking(null)}
      />
      <Toast text={toast} />
    </>
  )
  return { onLongPress, menu, open: target !== null || adding !== null || asking !== null }
}
