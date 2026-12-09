import { Glass } from 'konsta/react'
import type { UploadTask } from '../hooks/useUploader'
import { softShadow } from './glassStyle'
import { ProgressRing } from './icons'
import { TOP_X } from './common/KeyboardSafe'

const isActive = (t: UploadTask) => t.status === 'queued' || t.status === 'converting' || t.status === 'uploading'
const overall = (tasks: UploadTask[]) => (tasks.length ? tasks.reduce((n, t) => n + (t.status === 'done' ? 1 : t.progress), 0) / tasks.length : 0)

/**
 * 上传按钮的四种样子:只要还有失败的记录 = 叉(哪怕还有文件在传);没有失败、还在进行 = 总进度圈;
 * 没有失败也没有进行、至少有一个成功(列表里的,或者被清掉记录但还没放进照片列表的 pending)= 勾;一个都没成功(比如都取消了)= 加号
 */
export type UploadMode = 'idle' | 'active' | 'failed' | 'done'
function modeOf(tasks: UploadTask[], pending: boolean): UploadMode {
  if (tasks.some((t) => t.status === 'failed')) return 'failed'
  if (tasks.some(isActive)) return 'active'
  return pending || tasks.some((t) => t.status === 'done') ? 'done' : 'idle'
}

const ACCEPT = 'image/*,video/*,.heic,.heif,.zip,application/zip'
const BUTTON = `relative grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`

const Svg = ({ children, size = 20, width = 2.3 }: { children: React.ReactNode; size?: number; width?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
)

/**
 * 标题栏右上角的上传按钮:
 * 没有任务时是加号,点一下选文件;开始上传后变成正中间的白色总进度圈,点一下展开列表;
 * 有失败的变成叉,点一下看失败的文件(重试或取消);全部成功变成勾,点一下把新照片放进照片列表,按钮变回加号。
 * 加号状态下,真正的文件输入框透明地叠在按钮正上方(而不是藏起来再用代码点击):iOS 的系统菜单(照片图库 / 拍照 / 选取文件)
 * 以输入框的位置为准弹出,这样它从按钮自己的位置出来
 */
export function UploadButton({ tasks, pending, onFiles, onPanel, onApply }: { tasks: UploadTask[]; pending: boolean; onFiles: (files: File[]) => void; onPanel: () => void; onApply: () => void }) {
  const mode = modeOf(tasks, pending)
  if (mode === 'idle') {
    return (
      <Glass component="label" highlight={false} className={BUTTON} aria-label="Upload">
        <Svg width={2.4}>
          <path d="M12 5v14M5 12h14" />
        </Svg>
        <input
          type="file"
          multiple
          accept={ACCEPT}
          className="absolute inset-0 h-full w-full cursor-pointer rounded-full opacity-0"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = '' // 清掉,下次选同一个文件也会触发
            if (files.length) onFiles(files)
          }}
        />
      </Glass>
    )
  }
  const p = overall(tasks)
  const label = { active: 'Uploading', failed: 'Upload failed', done: 'Upload complete' }[mode]
  return (
    <Glass component="button" highlight={false} className={BUTTON} aria-label={label} onClick={mode === 'done' ? onApply : onPanel}>
      {mode === 'active' && <ProgressRing progress={p} />}
      {mode === 'failed' && (
        <Svg width={2.6}>
          <path d="M6 6l12 12M18 6 6 18" />
        </Svg>
      )}
      {mode === 'done' && (
        <Svg width={2.6}>
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </Svg>
      )}
    </Glass>
  )
}

const statusText = (t: UploadTask): string => {
  switch (t.status) {
    case 'queued':
      return 'Waiting'
    case 'converting':
      return 'Converting'
    case 'uploading':
      return 'Uploading'
    case 'done':
      return t.kind === 'zip' ? 'Processing on server' : (t.warnings[0] ?? 'Done')
    case 'failed':
      return t.error ?? 'Upload failed'
  }
}

const GRAY = 'text-black/45 dark:text-white/50'

function Thumb({ task }: { task: UploadTask }) {
  return (
    <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-black/10 dark:bg-white/15">
      {task.preview && <img src={task.preview} alt="" className="h-full w-full object-cover" />}
      {task.kind === 'zip' && (
        <div className={`absolute inset-0 grid place-items-center ${GRAY}`}>
          <Svg size={22} width={1.7}>
            <path d="M4 8.5 12 4l8 4.5v7L12 20l-8-4.5v-7ZM4 8.5 12 13l8-4.5M12 13v7" />
          </Svg>
        </div>
      )}
    </div>
  )
}

function Row({ task, onRetry, onCancel }: { task: UploadTask; onRetry: (key: number) => void; onCancel: (key: number) => void }) {
  const failed = task.status === 'failed'
  const done = task.status === 'done'
  const working = task.status === 'converting' || task.status === 'uploading'
  return (
    <li className="flex items-center gap-3 px-4 py-2">
      <Thumb task={task} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] leading-tight text-black dark:text-white">{task.name}</p>
        <p className="mt-0.5 truncate text-[12px] leading-tight text-black/50 dark:text-white/50">{statusText(task)}</p>
        {!failed && (
          <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
            <div className="h-full rounded-full bg-black/70 transition-[width] duration-300 dark:bg-white" style={{ width: `${Math.round((done ? 1 : working ? Math.max(task.progress, 0.03) : 0) * 100)}%` }} />
          </div>
        )}
      </div>
      {/* 重试和取消(或清掉)挨在一起 */}
      <div className="flex shrink-0 items-center">
        {failed && (
          <button className={`grid h-8 w-7 place-items-center ${GRAY}`} aria-label="Retry" onClick={() => onRetry(task.key)}>
            <Svg size={18}>
              <path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5" />
            </Svg>
          </button>
        )}
        {/* 完成的一行,叉的位置是灰色的勾(进度条长度不变);点它清掉这条记录,新照片仍会在点按钮上的勾时放进列表 */}
        <button className={`grid h-8 w-7 place-items-center ${GRAY}`} aria-label={done ? 'Clear' : 'Cancel'} onClick={() => onCancel(task.key)}>
          <Svg size={18} width={done ? 2.4 : 2.3}>
            <path d={done ? 'm5 12.5 4.5 4.5L19 7.5' : 'M6 6l12 12M18 6 6 18'} />
          </Svg>
        </button>
      </div>
    </li>
  )
}

type PanelProps = { open: boolean; tasks: UploadTask[]; onClose: () => void; onRetry: (key: number) => void; onCancel: (key: number) => void }

/**
 * 点上传按钮后展开的列表:从按钮的位置长出来,右上角的圆角(22)和按钮的圆一样,正好把上传按钮和筛选按钮都盖住。
 * 每个文件一行:缩略图、文件名、状态、一根进度条。进行中的可以取消,失败的可以重试或取消,完成的可以清掉这条记录。这里不能再添加文件。
 * 点列表外的空白处收起(全部成功时也只是收起,之后按钮是勾,点勾才把新照片放进照片列表)
 */
export function UploadPanel({ open, tasks, onClose, onRetry, onCancel }: PanelProps) {
  if (!open || tasks.length === 0) return null
  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <Glass
        highlight={false}
        className={`fixed z-50 w-[min(calc(100vw-32px),340px)] overflow-hidden rounded-[22px] bg-white/60 dark:bg-black/50 ${softShadow}`}
        style={{ top: 'calc(var(--k-safe-area-top) + 8px)', right: TOP_X }}
      >
        <ul className="max-h-[60vh] overflow-x-hidden overflow-y-auto overscroll-contain py-2">
          {tasks.map((t) => (
            <Row key={t.key} task={t} onRetry={onRetry} onCancel={onCancel} />
          ))}
        </ul>
      </Glass>
    </>
  )
}
