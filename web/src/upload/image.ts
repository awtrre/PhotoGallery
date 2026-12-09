// 照片:原文件原样上传(是什么格式就什么格式),浏览器只生成预览图和缩略图(WebP)

import { makeCovers } from './encode'

export type ConvertedImage = { thumb: Blob; preview: Blob }

const isHeic = (f: File) => /\.(heic|heif)$/i.test(f.name) || /image\/(heic|heif)/i.test(f.type)

type Decoded = { img: HTMLImageElement; release: () => void }

/** 用浏览器的 <img> 解码:自动按 EXIF 方向转正,Safari 能直接读 HEIC */
async function decodeNative(blob: Blob): Promise<Decoded> {
  const url = URL.createObjectURL(blob)
  const img = new Image()
  img.src = url
  try {
    await img.decode()
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('Empty image')
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
  return { img, release: () => URL.revokeObjectURL(url) }
}

async function decode(file: File): Promise<Decoded> {
  try {
    return await decodeNative(file)
  } catch {
    if (!isHeic(file)) throw new Error("This browser can't read this image format, so no preview could be made. Upload it as a ZIP instead.")
    // Chrome、Firefox 不认 HEIC:只在这时才下载转换库(体积大,按需加载)。只用来生成预览,原文件不动
    const { heicTo } = await import('heic-to')
    return decodeNative(await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 }))
  }
}

export async function convertImage(file: File): Promise<ConvertedImage> {
  const dec = await decode(file)
  try {
    return await makeCovers(dec.img, dec.img.naturalWidth, dec.img.naturalHeight)
  } finally {
    dec.release()
  }
}
