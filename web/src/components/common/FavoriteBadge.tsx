/** 格子左下角的小爱心(收藏的照片);长按菜单里照片缩回格子时也画这个 */
export function FavoriteBadge() {
  return (
    <svg className="absolute bottom-1 left-1.5 drop-shadow-[0_1px_3px_rgba(0,0,0,0.6)]" width="13" height="13" viewBox="0 0 24 24" fill="#fff">
      <path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 2.8 4.5 6.5 4.5c2 0 3.5 1.1 4.3 2.6l1.2 2 1.2-2c.8-1.5 2.3-2.6 4.3-2.6 3.7 0 5.6 3.9 4.1 7.3C19.5 16.4 12 21 12 21z" />
    </svg>
  )
}
