/** 底部升起的页(sheet)的顶边位置:第 1 层离屏幕顶端留一点空,第 2 层(在另一个 sheet 上面再开的,比如新建相册时的选照片 / 选封面)
 *  比第 1 层再低一点,这样能看出下面还有一层,不会和下面那层的顶边对齐 */
export const sheetTop = (level = 1) => `calc(max(12px, calc(var(--k-safe-area-top) - 8px)) + ${(level - 1) * 14}px)`

/** 空相册 / 没有封面时的封面:一块从上到下渐灰的底(和苹果相册里的 Favorites 一样),不画图案 */
export const EMPTY_COVER = 'bg-gradient-to-b from-[#ececf0] to-[#9a9aa1] dark:from-[#3b3b3f] dark:to-[#1c1c1e]'

/** 新建相册没写名字时用的名字 */
export const UNTITLED = 'Untitled'
