/// <reference types="@cloudflare/workers-types" />

// 流式读取 ZIP，并逐文件解压、写入暂存区。
// 非媒体条目使用丢弃解码器消费压缩数据，避免 fflate 把它们全部留在内存中。
// 输入分片后逐片排空待写队列，避免一次 push 处理过多文件。
// 注意：单个媒体文件仍会完整缓冲在内存中，受 ZIP_MAX_FILE_BYTES 限制；put 接口本身接收完整 Uint8Array。

import { Unzip, UnzipInflate, UnzipPassThrough, type UnzipFile } from 'fflate'
import { CONFIG, cleanRelPath, stagedType } from './media'

/** 文件数或体积超过上限 */
export class ZipLimitError extends Error {}
/** 上传的不是 ZIP，或 ZIP 使用了本接口不支持的媒体压缩方式 */
export class ZipFormatError extends Error {}
/** ZIP 损坏、读不完整或结构不合法 */
export class ZipCorruptError extends Error {}
/** ZIP 结构本身可识别，但其中媒体使用了不支持的压缩算法 */
export class ZipUnsupportedError extends ZipFormatError {}

const mb = (bytes: number) => `${bytes / 1024 / 1024}MB`

// fflate 建议小文件较多时限制单次 push 的输入长度，否则可能触发深层递归。
const INPUT_CHUNK_BYTES = 16 * 1024
// 限制非媒体目录项/文件项的数量，防止大量无用条目消耗过多 CPU。
const ZIP_MAX_ENTRIES = 10_000
// EOCD 固定 22 字节，ZIP 注释最多 65535 字节。
const EOCD_MIN_BYTES = 22
const EOCD_MAX_BYTES = EOCD_MIN_BYTES + 0xffff
const EOCD_SIGNATURE = [0x50, 0x4b, 0x05, 0x06] as const

type ReadyEntry = { segs: string[]; data: Uint8Array; contentType: string }
type DataHandler = (err: Error | null, data: Uint8Array | null, final: boolean) => void

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  // 常见情况下整个文件只有一个输出块，直接复用，避免再复制一份完整文件。
  if (chunks.length === 1 && chunks[0].length === size) return chunks[0]

  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  if (offset !== size) throw new ZipCorruptError('解压数据长度不一致')
  return out
}

/**
 * 用于跳过非媒体条目的解码器。
 * 它只消费压缩输入，不做解压、不缓存压缩块，也不向调用方输出文件内容。
 * compression 值由 ZIP 条目决定，因此在每个被跳过的条目启动前动态注册。
 */
class DiscardDecoder {
  static compression: number = 0
  ondata: DataHandler = () => {}

  constructor(_filename?: string, _compressedSize?: number, _originalSize?: number) {}

  push(_chunk: Uint8Array, final: boolean): void {
    if (final) this.ondata(null, new Uint8Array(0), true)
  }
}

function registerDiscardDecoder(unzip: Unzip, compression: number): void {
  const Decoder = class extends DiscardDecoder {
    static override compression = compression
  }
  // fflate 的注册表按运行时的 compression 数字索引；TS 无法表达这个动态静态字段。
  unzip.register(Decoder as Parameters<Unzip['register']>[0])
}

function drainIgnoredFile(file: UnzipFile, unzip: Unzip): void {
  file.ondata = () => {}
  registerDiscardDecoder(unzip, file.compression)
  try {
    file.start()
  } catch {
    throw new ZipCorruptError('ZIP 中存在无法跳过的条目，压缩包结构可能已损坏')
  }
}

/** 维护 ZIP 尾部最多 65557 字节，避免为检查 EOCD 而缓存整个压缩包。 */
function appendTail(tail: Uint8Array, chunk: Uint8Array): Uint8Array {
  if (chunk.length >= EOCD_MAX_BYTES) return chunk.slice(chunk.length - EOCD_MAX_BYTES)

  const keep = Math.min(tail.length, EOCD_MAX_BYTES - chunk.length)
  const out = new Uint8Array(keep + chunk.length)
  if (keep > 0) out.set(tail.subarray(tail.length - keep), 0)
  out.set(chunk, keep)
  return out
}

/** 检查最后是否存在长度与注释长度相符的 EOCD 记录。ZIP64 也应有标准 EOCD 作为结尾。 */
function hasTerminalEocd(tail: Uint8Array, totalInputBytes: number, localEntryCount: number): boolean {
  if (tail.length < EOCD_MIN_BYTES) return false

  const read16 = (at: number) => tail[at] | (tail[at + 1] << 8)
  const read32 = (at: number) =>
    (tail[at] | (tail[at + 1] << 8) | (tail[at + 2] << 16) | (tail[at + 3] << 24)) >>> 0

  for (let i = tail.length - EOCD_MIN_BYTES; i >= 0; i--) {
    if (
      tail[i] !== EOCD_SIGNATURE[0] ||
      tail[i + 1] !== EOCD_SIGNATURE[1] ||
      tail[i + 2] !== EOCD_SIGNATURE[2] ||
      tail[i + 3] !== EOCD_SIGNATURE[3]
    ) continue

    const commentLength = read16(i + 20)
    if (i + EOCD_MIN_BYTES + commentLength !== tail.length) continue

    const diskNumber = read16(i + 4)
    const centralDirectoryDisk = read16(i + 6)
    const entriesOnDisk = read16(i + 8)
    const totalEntries = read16(i + 10)
    const centralDirectorySize = read32(i + 12)
    const centralDirectoryOffset = read32(i + 16)
    const zip64Sentinel16 = 0xffff
    const zip64Sentinel32 = 0xffffffff

    // 多卷 ZIP 不在此实现的支持范围内。普通 ZIP 的本地条目数也必须与 EOCD 一致。
    if (diskNumber !== 0 || centralDirectoryDisk !== 0) continue
    if (entriesOnDisk !== zip64Sentinel16 && totalEntries !== zip64Sentinel16 && entriesOnDisk !== totalEntries) continue
    if (totalEntries !== zip64Sentinel16 && totalEntries !== localEntryCount) continue

    // 对普通 ZIP 检查中央目录的范围；ZIP64 的 0xffffffff 占位值另由 ZIP64 记录描述。
    const eocdAbsoluteOffset = totalInputBytes - tail.length + i
    if (centralDirectorySize !== zip64Sentinel32 && centralDirectoryOffset !== zip64Sentinel32) {
      if (centralDirectoryOffset + centralDirectorySize > eocdAbsoluteOffset) continue
    }
    return true
  }
  return false
}

/** 解压 ZIP 里的图片和视频（其余文件直接跳过），每个完整媒体文件交给 put 存储。 */
export async function stageZip(
  body: ReadableStream<Uint8Array>,
  put: (segs: string[], data: Uint8Array, contentType: string) => Promise<void>,
): Promise<void> {
  const unzip = new Unzip()
  unzip.register(UnzipInflate)
  unzip.register(UnzipPassThrough)

  const state = {
    failure: null as Error | null,
    mediaCount: 0,
    entryCount: 0,
    totalBytes: 0,
    totalInputBytes: 0,
    unfinished: 0,
  }
  const ready: ReadyEntry[] = []
  let tail: Uint8Array = new Uint8Array(0)

  unzip.onfile = (file) => {
    if (state.failure) return

    if (++state.entryCount > ZIP_MAX_ENTRIES) {
      state.failure = new ZipLimitError(`压缩包里的文件/目录条目超过 ${ZIP_MAX_ENTRIES} 个上限，请拆成多个压缩包上传`)
      return
    }

    // 目录、路径不合法的条目、非媒体文件都必须被消费掉；只是不保留其内容。
    // 否则 fflate 可能缓存尚未 start() 的压缩块，导致大 ZIP 的内存随非媒体内容增长。
    if (file.name.endsWith('/')) {
      drainIgnoredFile(file, unzip)
      return
    }

    const segs = cleanRelPath(file.name)
    const type = segs && stagedType(segs)
    if (!segs || !type) {
      drainIgnoredFile(file, unzip)
      return
    }

    if (++state.mediaCount > CONFIG.ZIP_MAX_MEDIA_FILES) {
      state.failure = new ZipLimitError(`压缩包里的媒体文件超过 ${CONFIG.ZIP_MAX_MEDIA_FILES} 个上限，请拆成多个压缩包上传`)
      return
    }

    // 媒体只支持 ZIP Store(0) 和 Deflate(8)。不要让“未知算法”伪装成损坏文件。
    if (file.compression !== 0 && file.compression !== 8) {
      state.failure = new ZipUnsupportedError(
        `媒体文件“${file.name}”使用了不支持的 ZIP 压缩算法（${file.compression}），请使用 Deflate 或无压缩方式重新打包`,
      )
      return
    }

    // 头部声明的大小只作为提前拦截提示；真正的限制仍在每个解压输出块上执行。
    if (file.originalSize !== undefined && file.originalSize > CONFIG.ZIP_MAX_FILE_BYTES) {
      state.failure = new ZipLimitError(
        `压缩包里有单个文件超过 ${mb(CONFIG.ZIP_MAX_FILE_BYTES)} 上限，请单独上传或用 r2-drive 同步`,
      )
      return
    }

    // 前一个被跳过的条目可能改写了该压缩方法对应的 decoder，媒体启动前恢复真实 decoder。
    unzip.register(file.compression === 0 ? UnzipPassThrough : UnzipInflate)

    const chunks: Uint8Array[] = []
    let size = 0
    let finished = false
    state.unfinished++

    const finish = () => {
      if (finished) return
      finished = true
      state.unfinished--
    }

    file.ondata = (err, chunk, final) => {
      if (state.failure) return

      if (err) {
        state.failure = new ZipCorruptError(`文件“${file.name}”无法解压，压缩包可能已损坏`)
        file.terminate()
        return
      }

      const data = chunk ?? new Uint8Array(0)
      size += data.length
      state.totalBytes += data.length

      if (size > CONFIG.ZIP_MAX_FILE_BYTES) {
        state.failure = new ZipLimitError(
          `压缩包里有单个文件超过 ${mb(CONFIG.ZIP_MAX_FILE_BYTES)} 上限，请单独上传或用 r2-drive 同步`,
        )
      } else if (state.totalBytes > CONFIG.ZIP_MAX_UNCOMPRESSED_BYTES) {
        state.failure = new ZipLimitError(
          `压缩包解压后的媒体总量超过 ${mb(CONFIG.ZIP_MAX_UNCOMPRESSED_BYTES)} 上限，请拆成多个压缩包上传`,
        )
      }

      if (state.failure) {
        file.terminate()
        return
      }

      if (data.length > 0) chunks.push(data)

      if (final) {
        finish()

        // 对本地文件头中确实提供了原始大小的条目做校验；流式 data descriptor 条目可能没有此字段。
        if (file.originalSize !== undefined && size !== file.originalSize) {
          state.failure = new ZipCorruptError(`文件“${file.name}”的实际解压大小与 ZIP 声明不一致`)
          chunks.length = 0
          return
        }

        if (size > 0) ready.push({ segs, data: concat(chunks, size), contentType: type.contentType })
        chunks.length = 0
      }
    }

    try {
      file.start()
    } catch {
      if (!finished) finish()
      state.failure = new ZipCorruptError(`文件“${file.name}”无法启动解压，压缩包可能已损坏`)
    }
  }

  const drain = async () => {
    while (ready.length) {
      const entry = ready.shift()!
      await put(entry.segs, entry.data, entry.contentType)
    }
  }

  const push = (chunk: Uint8Array, final = false) => {
    try {
      unzip.push(chunk, final)
    } catch (error) {
      if (error instanceof ZipLimitError || error instanceof ZipFormatError || error instanceof ZipCorruptError) throw error
      throw new ZipCorruptError('压缩包无法解压，可能已损坏或不完整')
    }
    if (state.failure) throw state.failure
  }

  // 每个输入片段单独 push 并排空待写队列，防止单次 push 递归处理过多小文件。
  const processBytes = async (bytes: Uint8Array) => {
    for (let offset = 0; offset < bytes.length; offset += INPUT_CHUNK_BYTES) {
      // slice() 让 fflate 和文件块不必因 subarray 而一直引用底层整块上传缓冲区。
      const part = bytes.subarray(offset, Math.min(offset + INPUT_CHUNK_BYTES, bytes.length)).slice()
      push(part)
      await drain()
    }
  }

  const reader = body.getReader()
  let signatureBytes = new Uint8Array(2)
  let signatureLength = 0
  let signatureChecked = false

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.length === 0) continue

      state.totalInputBytes += value.length
      if (state.totalInputBytes > CONFIG.ZIP_MAX_BYTES) {
        throw new ZipLimitError(`压缩包超过 ${mb(CONFIG.ZIP_MAX_BYTES)} 上限，请拆成多个压缩包上传`)
      }
      tail = appendTail(tail, value)

      let offset = 0
      if (!signatureChecked) {
        while (offset < value.length && signatureLength < 2) {
          signatureBytes[signatureLength++] = value[offset++]
        }
        // ReadableStream 的一个 chunk 不保证至少有两个字节；跨 chunk 收齐签名后再校验。
        if (signatureLength < 2) continue
        if (signatureBytes[0] !== 0x50 || signatureBytes[1] !== 0x4b) {
          throw new ZipFormatError('不是 ZIP 格式，请先把文件夹压缩成 ZIP')
        }
        signatureChecked = true
        await processBytes(signatureBytes)
      }

      if (offset < value.length) await processBytes(value.subarray(offset))
    }

    if (!signatureChecked) throw new ZipFormatError('不是 ZIP 格式，请先把文件夹压缩成 ZIP')

    push(new Uint8Array(0), true)
    await drain()

    if (state.unfinished > 0) throw new ZipCorruptError('压缩包不完整，可能上传中断或已损坏')
    if (!hasTerminalEocd(tail, state.totalInputBytes, state.entryCount)) {
      throw new ZipCorruptError('ZIP 缺少有效的中央目录结束记录，压缩包可能不完整或已损坏')
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
}
