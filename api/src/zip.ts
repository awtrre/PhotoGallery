/// <reference types="@cloudflare/workers-types" />

// 流式读取 ZIP(请求体边收边读,一次请求做完),逐文件解压、写入暂存区。
// - 自己读本地文件头、找每个文件的边界(不用 fflate):
//   文件头写了压缩后大小的,按大小切;边打包边写的(大小写在文件后面的 data descriptor 里,iOS 快捷指令打的包就是),
//   用原生 indexOf 跳着找 "PK" 再核对标记和大小。fflate 在这种文件上逐字节比对,8MB 的包要几百毫秒 CPU
// - Deflate 交给运行时自带的 DecompressionStream(原生代码);Store 原样拿出来
// - 一个文件解压完、交给 put 存好以后才往下读:内存里同一时刻只有一个完整文件(受 ZIP_MAX_FILE_BYTES 限制)
// - 非媒体条目只找边界、跳过内容,不解压也不保留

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

// 限制非媒体目录项/文件项的数量，防止大量无用条目消耗过多 CPU。
const ZIP_MAX_ENTRIES = 10_000
// EOCD 固定 22 字节，ZIP 注释最多 65535 字节。
const EOCD_MIN_BYTES = 22
const EOCD_MAX_BYTES = EOCD_MIN_BYTES + 0xffff
const EOCD_SIGNATURE = [0x50, 0x4b, 0x05, 0x06] as const

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_DESCRIPTOR = 0x08074b50
const SIG_EOCD = 0x06054b50
const SIG_EOCD64 = 0x06064b50
const LOCAL_HEADER_BYTES = 30
/** 边打包边写的文件:末尾最多这么多字节可能是 data descriptor(ZIP64、带签名 = 4 + 4 + 8 + 8),先不交出去 */
const HOLD_BACK = 24
/** 请求体的块攒到这么大再处理:网络给的块可能很碎,一小块一小块地写进解压流很慢 */
const BATCH_BYTES = 64 * 1024

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8)
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0
const u64 = (b: Uint8Array, i: number) => u32(b, i) + u32(b, i + 4) * 2 ** 32

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  // 常见情况下整个文件只有一个块，直接复用，避免再复制一份完整文件。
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

/** 一个本地文件头 */
type Entry = {
  name: string
  method: number
  /** 文件头里的压缩后 / 原始大小;边打包边写的(data descriptor)为 null */
  csize: number | null
  usize: number | null
  zip64: boolean
}

/** 读一个本地文件头(b[i] 起);字节不够返回 null */
function readLocalHeader(b: Uint8Array, i: number): { entry: Entry; end: number } | null {
  if (b.length - i < LOCAL_HEADER_BYTES) return null
  const flags = u16(b, i + 6)
  const nameLen = u16(b, i + 26)
  const extraLen = u16(b, i + 28)
  const end = i + LOCAL_HEADER_BYTES + nameLen + extraLen
  if (b.length < end) return null
  const nameBytes = b.subarray(i + LOCAL_HEADER_BYTES, i + LOCAL_HEADER_BYTES + nameLen)
  // 第 11 位 = 文件名是 UTF-8;否则按单字节解(和 fflate 一样)
  const name = flags & 0x800 ? new TextDecoder().decode(nameBytes) : String.fromCharCode(...nameBytes)
  let csize: number | null = u32(b, i + 18)
  let usize: number | null = u32(b, i + 22)
  // ZIP64:大小是 0xffffffff 时,真正的值在扩展字段 0x0001 里(先原始大小、后压缩后大小,只放占位了的那几个)
  let zip64 = false
  for (let e = i + LOCAL_HEADER_BYTES + nameLen; e + 4 <= end; ) {
    const id = u16(b, e)
    const len = u16(b, e + 2)
    if (id === 0x0001) {
      zip64 = true
      let p = e + 4
      if (usize === 0xffffffff && p + 8 <= e + 4 + len) (usize = u64(b, p)), (p += 8)
      if (csize === 0xffffffff && p + 8 <= e + 4 + len) csize = u64(b, p)
    }
    e += 4 + len
  }
  if (flags & 0x8) csize = usize = null // 大小在后面的 data descriptor 里
  return { entry: { name, method: u16(b, i + 8), csize, usize, zip64 }, end }
}

/** 一个文件的内容往哪里放:媒体收起来(Deflate 先解压),其余的丢掉 */
type Sink = { push: (data: Uint8Array) => void; end: () => Promise<void> }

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
  let mediaCount = 0
  let entryCount = 0
  let totalBytes = 0 // 解压后的媒体累计
  let totalInputBytes = 0
  let tail: Uint8Array = new Uint8Array(0)

  /** 开始一个条目:决定它的内容放到哪 */
  const open = (entry: Entry): Sink | null => {
    if (++entryCount > ZIP_MAX_ENTRIES) throw new ZipLimitError(`压缩包里的文件/目录条目超过 ${ZIP_MAX_ENTRIES} 个上限，请拆成多个压缩包上传`)
    if (entry.name.endsWith('/')) return null // 目录
    const segs = cleanRelPath(entry.name)
    const type = segs && stagedType(segs)
    if (!segs || !type) return null // 路径不合法、不是媒体:跳过
    if (++mediaCount > CONFIG.ZIP_MAX_MEDIA_FILES) throw new ZipLimitError(`压缩包里的媒体文件超过 ${CONFIG.ZIP_MAX_MEDIA_FILES} 个上限，请拆成多个压缩包上传`)
    // 媒体只支持 ZIP Store(0) 和 Deflate(8)。不要让“未知算法”伪装成损坏文件。
    if (entry.method !== 0 && entry.method !== 8) {
      throw new ZipUnsupportedError(`媒体文件“${entry.name}”使用了不支持的 ZIP 压缩算法（${entry.method}），请使用 Deflate 或无压缩方式重新打包`)
    }
    // 头部声明的大小只作为提前拦截提示；真正的限制在每个解压输出块上执行。
    if (entry.usize !== null && entry.usize > CONFIG.ZIP_MAX_FILE_BYTES) {
      throw new ZipLimitError(`压缩包里有单个文件超过 ${mb(CONFIG.ZIP_MAX_FILE_BYTES)} 上限，请单独上传或用 r2-drive 同步`)
    }

    const chunks: Uint8Array[] = []
    let size = 0
    let failure: Error | null = null
    const take = (data: Uint8Array) => {
      if (failure || !data.length) return
      size += data.length
      totalBytes += data.length
      if (size > CONFIG.ZIP_MAX_FILE_BYTES) failure = new ZipLimitError(`压缩包里有单个文件超过 ${mb(CONFIG.ZIP_MAX_FILE_BYTES)} 上限，请单独上传或用 r2-drive 同步`)
      else if (totalBytes > CONFIG.ZIP_MAX_UNCOMPRESSED_BYTES) failure = new ZipLimitError(`压缩包解压后的媒体总量超过 ${mb(CONFIG.ZIP_MAX_UNCOMPRESSED_BYTES)} 上限，请拆成多个压缩包上传`)
      else chunks.push(data)
    }
    const finish = async () => {
      if (failure) throw failure
      // 对确实提供了原始大小的条目做校验；data descriptor 条目的大小在后面,这里没有。
      if (entry.usize !== null && size !== entry.usize) throw new ZipCorruptError(`文件“${entry.name}”的实际解压大小与 ZIP 声明不一致`)
      if (size > 0) await put(segs, concat(chunks, size), type.contentType)
      chunks.length = 0
    }

    if (entry.method === 0) return { push: take, end: finish }

    // Deflate:压缩数据写进原生解压流,解压出来的边读边收
    const ds = new DecompressionStream('deflate-raw')
    const writer = ds.writable.getWriter()
    const reader = ds.readable.getReader()
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        take(value)
        if (failure) {
          await reader.cancel().catch(() => {})
          return
        }
      }
    })()
    reading.catch(() => {}) // 出错在 end() 里报
    return {
      // 交进来的是请求体那一块的一段,不会被改写,不用复制
      push: (data) => void writer.write(data).catch(() => {}),
      end: async () => {
        await writer.close().catch(() => {})
        try {
          await reading
        } catch {
          throw new ZipCorruptError(`文件“${entry.name}”无法解压，压缩包可能已损坏`)
        }
        await finish()
      },
    }
  }

  // ---- 按顺序切出每个条目 ----
  // 状态:header = 等下一个文件头;data = 按已知大小读内容;scan = 边打包边写的,找 data descriptor;done = 到中央目录了,后面的不管
  let mode: 'header' | 'data' | 'scan' | 'done' = 'header'
  let pending: Uint8Array = new Uint8Array(0) // 上一块没处理完的尾巴(文件头没收齐、可能是 data descriptor 的最后几个字节)
  let entry: Entry | null = null
  let sink: Sink | null = null
  let remaining = 0 // data:还差多少字节
  let consumed = 0 // scan:这个文件已经读过的压缩数据字节数(和 data descriptor 里的大小核对)

  const feed = (data: Uint8Array) => {
    if (data.length) sink?.push(data)
  }
  const close = async () => {
    const s = sink
    sink = null
    entry = null
    mode = 'header'
    await s?.end()
  }

  /** 处理收到的一段;最后一段 final = true */
  const step = async (chunk: Uint8Array, final: boolean) => {
    const b = pending.length ? concatTwo(pending, chunk) : chunk
    let i = 0
    pending = new Uint8Array(0)
    for (;;) {
      if (mode === 'done') return
      if (mode === 'header') {
        if (b.length - i < 4) break
        const sig = u32(b, i)
        if (sig === SIG_CENTRAL || sig === SIG_EOCD || sig === SIG_EOCD64) {
          mode = 'done'
          return
        }
        if (sig !== SIG_LOCAL) throw new ZipCorruptError('压缩包无法解压，可能已损坏或不完整')
        const h = readLocalHeader(b, i)
        if (!h) break
        i = h.end
        entry = h.entry
        sink = open(entry)
        if (entry.csize === null) {
          mode = 'scan'
          consumed = 0
        } else if (entry.csize === 0) {
          await close()
        } else {
          mode = 'data'
          remaining = entry.csize
        }
        continue
      }
      if (mode === 'data') {
        const n = Math.min(remaining, b.length - i)
        feed(b.subarray(i, i + n))
        i += n
        remaining -= n
        if (remaining > 0) break
        await close()
        continue
      }
      // scan:找这个文件的结尾。用 indexOf 跳到每个 0x50('P'),只在这些位置看是不是标记
      const wide = entry!.zip64
      let found = -1 // 内容到哪结束
      let next = -1 // 下一个文件头从哪开始
      let need = -1 // 有个候选位置但字节还没收齐:从这里开始留着等下一块
      for (let j = b.indexOf(0x50, i); j >= 0 && j + 4 <= b.length; j = b.indexOf(0x50, j + 1)) {
        if (b[j + 1] !== 0x4b) continue
        const sig = u32(b, j)
        if (sig === SIG_DESCRIPTOR) {
          // 带签名的 data descriptor:签名、CRC、压缩后大小、原始大小。压缩后大小要正好等于读过的字节数,不然是照片数据里碰巧有这几个字节
          const len = wide ? 24 : 16
          if (j + len > b.length) {
            need = j
            break
          }
          if ((wide ? u64(b, j + 8) : u32(b, j + 8)) === consumed + (j - i)) {
            found = j
            next = j + len
            break
          }
        } else if (sig === SIG_LOCAL || sig === SIG_CENTRAL) {
          // 不带签名的 data descriptor(CRC、压缩后大小、原始大小)紧挨着下一个文件头 / 中央目录
          const len = wide ? 20 : 12
          const d = j - len
          if (d >= i && (wide ? u64(b, d + 4) : u32(b, d + 4)) === consumed + (d - i)) {
            found = d
            next = j
            break
          }
        }
      }
      if (found >= 0) {
        feed(b.subarray(i, found))
        i = next
        await close()
        continue
      }
      // 没找到:能确定不是结尾的部分先交出去,最后 HOLD_BACK 个字节(可能是 data descriptor 的开头)留到下一块
      const safe = Math.max(i, Math.min(need >= 0 ? need : b.length, b.length - HOLD_BACK))
      feed(b.subarray(i, safe))
      consumed += safe - i
      i = safe
      break
    }
    if (final) {
      // 到中央目录(done)的已经在上面返回了;剩下的必须正好停在两个文件之间
      if (mode !== 'header' || i < b.length) throw new ZipCorruptError('压缩包不完整，可能上传中断或已损坏')
      return
    }
    // 没处理完的留到下一块(复制出来,不拖住整块请求体)
    if (i < b.length) pending = b.slice(i)
  }

  const reader = body.getReader()
  let checked = false
  let batch: Uint8Array[] = []
  let batchBytes = 0
  const flush = async (final: boolean) => {
    const data = batch.length === 1 ? batch[0] : concat(batch, batchBytes)
    batch = []
    batchBytes = 0
    tail = appendTail(tail, data) // 每批更新一次(每块都更新的话,块很碎时要反复复制最后 64KB)
    await step(data, final)
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.length === 0) continue
      totalInputBytes += value.length
      if (totalInputBytes > CONFIG.ZIP_MAX_BYTES) throw new ZipLimitError(`压缩包超过 ${mb(CONFIG.ZIP_MAX_BYTES)} 上限，请拆成多个压缩包上传`)
      if (!checked && totalInputBytes >= 2) {
        // ReadableStream 的一个 chunk 不保证至少有两个字节:收齐开头两个字节再校验
        const head = batch.length ? concat([...batch, value], batchBytes + value.length) : value
        if (head[0] !== 0x50 || head[1] !== 0x4b) throw new ZipFormatError('不是 ZIP 格式，请先把文件夹压缩成 ZIP')
        checked = true
      }
      batch.push(value)
      batchBytes += value.length
      if (batchBytes >= BATCH_BYTES) await flush(false)
    }
    if (!checked) throw new ZipFormatError('不是 ZIP 格式，请先把文件夹压缩成 ZIP')
    await flush(true)
    if (!hasTerminalEocd(tail, totalInputBytes, entryCount)) {
      throw new ZipCorruptError('ZIP 缺少有效的中央目录结束记录，压缩包可能不完整或已损坏')
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    if (error instanceof ZipLimitError || error instanceof ZipFormatError || error instanceof ZipCorruptError) throw error
    throw new ZipCorruptError('压缩包无法解压，可能已损坏或不完整')
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
}

function concatTwo(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}
