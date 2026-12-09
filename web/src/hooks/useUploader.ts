import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/client'
import type { Item } from '../api/types'
import { groupFiles, type Unit } from '../upload/config'
import { newSession, prepare, send, sendZip, type Prepared, type Session } from '../upload/pipeline'
import { analyzeUploaded } from '../analysis/analyzer'
import { useLatest } from './useLatest'

export type UploadStatus = 'queued' | 'converting' | 'uploading' | 'done' | 'failed'

export type UploadTask = {
  key: number
  name: string
  kind: Unit['kind']
  status: UploadStatus
  progress: number // 0 到 1,转换和上传合在一起
  error?: string
  warnings: string[]
  preview?: string // 转换后缩略图的 blob 地址,列表里当小图用
  item?: Item | null // 入库后服务端返回的条目(zip 在后端后台处理,没有)
}

type Entry = { unit: Unit; prep?: Prepared; session: Session; abort?: AbortController }

const ZIP_MAX_BYTES = 100 * 1024 * 1024 // 同后端 CONFIG.ZIP_MAX_BYTES

// 转换和上传各占进度条的多少:照片转换很快,视频转换是大头;zip 没有转换
const CONVERT_WEIGHT: { [K in NonNullable<Unit['kind']>]: number } = { photo: 0.3, video: 0.7, live: 0.7, zip: 0 }

/** 错误提示统一英文:后端上传接口本来就是英文;其他接口(比如 zip)的中文提示按状态码换成英文 */
function messageOf(e: unknown): string {
  if (!(e instanceof Error) || !e.message) return 'Upload failed'
  if (!/[\u3400-\u9fff]/.test(e.message)) return e.message
  const status = e instanceof ApiError ? e.status : 0
  if (status === 413) return 'The file is too large'
  if (status === 415) return 'Unsupported file type'
  if (status >= 500) return 'Server error. Please try again.'
  if (status >= 400) return 'The upload was rejected'
  return 'Upload failed'
}
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

/**
 * 网页上传队列:一次只处理一个单位(一张照片、一个视频、一对 Live 或一个 zip;转换很吃 CPU 和内存),按顺序转换、上传、入库。
 * 完成的任务带着服务端返回的条目(item)留在列表里,由调用方决定什么时候把它们放进照片列表(用户点了勾勾),用 take 取走。
 * 失败的留在列表里,可以重试;重试沿用转换结果和已经传上去的部分。
 */
export function useUploader() {
  const [tasks, setTasks] = useState<UploadTask[]>([])
  const tasksRef = useLatest(tasks)
  // 用户在列表里清掉的已完成记录:行没了,但它们入库的新照片还要留着,等点勾时一起放进照片列表
  const [kept, setKept] = useState<{ items: Item[]; reload: boolean }>({ items: [], reload: false })
  const keptRef = useLatest(kept)
  const entries = useRef(new Map<number, Entry>())
  const queue = useRef<number[]>([])
  const running = useRef(false)
  const nextKey = useRef(1)

  const patch = useCallback((key: number, p: Partial<UploadTask>) => setTasks((ts) => ts.map((t) => (t.key === key ? { ...t, ...p } : t))), [])

  const drop = useCallback((key: number) => {
    entries.current.delete(key)
    queue.current = queue.current.filter((k) => k !== key)
    setTasks((ts) => {
      const t = ts.find((x) => x.key === key)
      if (t?.preview) URL.revokeObjectURL(t.preview)
      return ts.filter((x) => x.key !== key)
    })
  }, [])

  const runOne = useCallback(
    async (key: number, entry: Entry) => {
      const ac = new AbortController()
      entry.abort = ac
      const { unit } = entry
      const weight = CONVERT_WEIGHT[unit.kind!]
      const progress = (base: number, span: number) => {
        let last = -1
        return (p: number) => {
          const v = base + p * span
          if (v - last >= 0.01 || p >= 1) {
            last = v
            patch(key, { progress: v })
          }
        }
      }
      try {
        if (unit.kind === 'zip') {
          const zip = unit.zip!
          if (zip.size > ZIP_MAX_BYTES) throw new Error(`ZIP files over ${ZIP_MAX_BYTES / 1024 / 1024} MB can't be uploaded. Split it into smaller ZIPs.`)
          patch(key, { status: 'uploading', progress: 0, error: undefined })
          await sendZip(zip, progress(0, 1), ac.signal)
          patch(key, { status: 'done', progress: 1, item: null })
        } else {
          if (!entry.prep) {
            patch(key, { status: 'converting', progress: 0, error: undefined })
            entry.prep = await prepare(unit, progress(0, weight), ac.signal)
            patch(key, { preview: URL.createObjectURL(entry.prep.thumb), warnings: entry.prep.warnings })
          }
          if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError')
          patch(key, { status: 'uploading', progress: weight, error: undefined })
          const item = await send(unit, entry.prep, entry.session, progress(weight, 1 - weight), ac.signal)
          // 传完顺手分析(图片向量、人脸等),用上传时生成的缩略图和预览图,不再下载
          if (item) analyzeUploaded(item, entry.prep.thumb, entry.prep.preview)
          entry.prep = undefined // 传完了,释放转换结果占的内存
          patch(key, { status: 'done', progress: 1, item })
        }
      } catch (e) {
        if (isAbort(e)) drop(key)
        else patch(key, { status: 'failed', error: messageOf(e) })
      } finally {
        entry.abort = undefined
      }
    },
    [patch, drop],
  )

  const pump = useCallback(async () => {
    if (running.current) return
    running.current = true
    try {
      for (let key = queue.current.shift(); key !== undefined; key = queue.current.shift()) {
        const entry = entries.current.get(key)
        if (entry) await runOne(key, entry)
      }
    } finally {
      running.current = false
    }
  }, [runOne])

  const add = useCallback(
    (files: File[]) => {
      const fresh: UploadTask[] = groupFiles(files).map((unit) => {
        const key = nextKey.current++
        entries.current.set(key, { unit, session: newSession() })
        if (unit.kind) queue.current.push(key)
        return { key, name: unit.name, kind: unit.kind, status: unit.kind ? 'queued' : 'failed', progress: 0, warnings: [], error: unit.kind ? undefined : 'Unsupported file type' }
      })
      setTasks((ts) => [...ts, ...fresh])
      void pump()
    },
    [pump],
  )

  const retry = useCallback(
    (key: number) => {
      const entry = entries.current.get(key)
      if (!entry?.unit.kind || queue.current.includes(key)) return
      patch(key, { status: 'queued', error: undefined, progress: 0 })
      queue.current.push(key)
      void pump()
    },
    [patch, pump],
  )

  /** 排队中的直接移除;正在处理的中止后移除;失败的从列表里去掉;已完成的清掉这一行(它的新照片留着,点勾时仍会放进照片列表) */
  const cancel = useCallback(
    (key: number) => {
      const entry = entries.current.get(key)
      if (entry?.abort) {
        entry.abort.abort()
        return
      }
      const t = tasksRef.current.find((x) => x.key === key)
      if (t?.status === 'done') setKept((k) => ({ items: t.item ? [...k.items, t.item] : k.items, reload: k.reload || t.kind === 'zip' || !t.item }))
      drop(key)
    },
    [drop, tasksRef],
  )

  /**
   * 点勾时取走所有已完成的结果(列表里还在的和已经被清掉的):新入库的条目,以及是否需要重新加载列表(zip 在后端后台处理,没有条目)。
   * 同时清掉已完成的记录
   */
  const take = useCallback(() => {
    const done = tasksRef.current.filter((t) => t.status === 'done')
    const k = keptRef.current
    const items = [...k.items, ...done.flatMap((t) => (t.item ? [t.item] : []))]
    const reload = k.reload || done.some((t) => t.kind === 'zip' || !t.item)
    for (const t of done) {
      entries.current.delete(t.key)
      if (t.preview) URL.revokeObjectURL(t.preview)
    }
    setTasks((ts) => ts.filter((t) => t.status !== 'done'))
    setKept({ items: [], reload: false })
    return { items, reload }
  }, [keptRef, tasksRef])

  const active = tasks.some((t) => t.status === 'queued' || t.status === 'converting' || t.status === 'uploading')

  // 还在处理时关页面或刷新,正在转换的文件会丢,先提醒一下
  useEffect(() => {
    if (!active) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active])

  /** 有已经成功、还没放进照片列表的(包括被清掉记录的),按钮显示勾 */
  const pending = kept.items.length > 0 || kept.reload
  return { tasks, active, pending, add, retry, cancel, take }
}
