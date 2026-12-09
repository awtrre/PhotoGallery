/**
 * 跨域读 R2 图片(画进 canvas、fetch 成 Blob)用的地址:后面加 cors=1。
 * R2 的回应带 Vary: Origin、没有缓存期限,跨域读和页面上普通 <img> 读同一个地址会互相顶掉缓存,
 * 之后普通 <img>(查看器的大图)又要整张重下。地址分开,两边各缓存各的
 */
export const corsUrl = (url: string) => `${url}${url.includes('?') ? '&' : '?'}cors=1`
