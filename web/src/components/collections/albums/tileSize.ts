export type TileSize = 'small' | 'medium' | 'large' | 'fill'

/** 三档大小按页面宽度的比例(量自苹果相册截图:小 27%、中 42%、大 57%);fill = 撑满所在格子(相册集页的两列)。
 *  圆角是连续圆角(见 index.css 的 sq):小封面量自苹果录屏是 15,其余按同样比例。
 *  边长取整到整像素:带小数时,真机上横滑那一排(overflow 会连上下一起裁)按物理像素取整,封面底边会被切掉一截 */
export const SIZE: Record<TileSize, { w?: string; radius: number; font: number }> = {
  small: { w: 'round(27cqw, 1px)', radius: 15, font: 15 },
  medium: { w: 'round(42cqw, 1px)', radius: 20, font: 17 },
  large: { w: 'round(57cqw, 1px)', radius: 27, font: 22 },
  fill: { radius: 22, font: 19 },
}
