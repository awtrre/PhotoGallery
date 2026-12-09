import type { AlbumSummary } from '../../../api/types'
import { useSwipeBack } from '../../common/useSwipeBack'
import { useAlbumTransition } from '../albums/useAlbumTransition'
import type { OpenFrom } from '../albums/AlbumTile'

/** 从 Pinned 里的封面点进来(所有相册集、Media Types、Utilities):从封面放大出来,返回时缩回去 */
export type PageZoom = { from: OpenFrom; tile: string; face: AlbumSummary; returnTo: () => OpenFrom | null }

/**
 * 所有相册集页、Media Types / Utilities 列表页的进出场。规则:点的东西有封面图就从封面放大弹出来,没有就从右边滑进来。
 * - 有 zoom(从 Pinned 里的封面点进来):和打开相册一样(useAlbumTransition),页面要配上 <ZoomParts>(后面的模糊底、盖着的封面)
 * - 没有(点栏目标题进来):从右边滑进来,右滑 / 返回往右滑出去(useSwipeBack)
 * zoom 在打开时就定了(页面按 key 挂载),两个 hook 都调用,只把用到的那个的 root 挂到页面上
 */
export function usePageShell(zoom: PageZoom | undefined, onBack: () => void, blocked: () => boolean) {
  const swipe = useSwipeBack(onBack, blocked)
  const tr = useAlbumTransition({ albumId: zoom?.tile ?? '', from: zoom?.from ?? null, returnTo: zoom?.returnTo, onBack, blocked })
  return zoom ? { root: tr.root, exit: tr.exit, cover: tr.cover, veil: tr.veil } : { root: swipe.root, exit: swipe.exit, cover: null, veil: null }
}
