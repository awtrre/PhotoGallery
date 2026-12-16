export type TileSize = 'small' | 'medium' | 'large' | 'fill'

/** 页面宽度的百分之几,但最大 max 像素:平板、电脑上页面很宽,封面不再跟着变大,一排多放几个 */
export const pageW = (pct: number, max: number) => `min(${pct}cqw, ${max}px)`
// 电脑上(页宽 1710 左右)小的一排 7 个;中的一排 5 个,和点进去的列表页(index.css 的 cover-grid)一样大;大的和 Mac 上的苹果相册一样
const w = (pct: number, max: number) => `round(${pageW(pct, max)}, 1px)`

/** 三档大小按页面宽度的比例(量自苹果相册截图:小 27%、中 42%、大 57%);fill = 撑满所在格子(相册集页,见 index.css 的 cover-grid)。
 *  圆角是连续圆角(见 index.css 的 sq):小封面量自苹果录屏是 15,其余按同样比例。
 *  边长取整到整像素:带小数时,真机上横滑那一排(overflow 会连上下一起裁)按物理像素取整,封面底边会被切掉一截 */
export const SIZE: Record<TileSize, { w?: string; radius: number; font: number }> = {
  small: { w: w(27, 228), radius: 15, font: 15 },
  medium: { w: w(42, 322), radius: 20, font: 17 },
  large: { w: w(57, 372), radius: 27, font: 22 },
  fill: { radius: 22, font: 19 },
}
