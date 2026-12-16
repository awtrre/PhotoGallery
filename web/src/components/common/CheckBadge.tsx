/** 选中的照片右下角的蓝色对勾圆圈(白边),和苹果相册一样;格子上和长按放大的照片上都用这个。
 *  big = 放大的照片上:勾大一些,离边远一些(不然被大圆角切掉一块);照片缩回格子时跟着变回小的 */
export function CheckBadge({ big = false }: { big?: boolean }) {
  return (
    <span
      className={`absolute grid place-items-center rounded-full bg-[#007aff] text-white shadow-[0_0_0_1.5px_#fff,0_1px_4px_rgba(0,0,0,0.3)] transition-all duration-[260ms] ${big ? 'right-3 bottom-3 h-[30px] w-[30px]' : 'right-1.5 bottom-1.5 h-[21px] w-[21px]'}`}
    >
      <svg className="h-[52%] w-[52%]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </span>
  )
}
