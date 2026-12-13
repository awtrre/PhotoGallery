import { useEffect, useState } from 'react'
import { Glass } from 'konsta/react'
import { ackComplete, backgroundOn, retryFailed, setManual, type AnalysisState, type Row } from '../analysis/analyzer'
import { useAnalysis } from '../analysis/useAnalysis'
import { softShadow } from './glassStyle'
import { ProgressRing, StatusMark } from './icons'
import { TOP_X } from './common/KeyboardSafe'

const BUTTON = `relative grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`

/** 这一批:共几张、做完几张(这个页面里已分析的 + 还剩的,不是全库) */
const batch = (s: AnalysisState) => {
  const all = Math.max(0, (s.total ?? 0) - (s.base ?? 0))
  // 算好还没上报的也算做完了:进度一张一张走,不是十张一跳
  return { all, done: Math.min(all, Math.max(0, all - (s.pending ?? all) + s.unposted)) }
}
const doneShare = (s: AnalysisState) => {
  const b = batch(s)
  return b.all ? b.done / b.all : 0
}

/**
 * Collections 右上角、三个点左边的分析按钮(样子同首页的上传按钮):
 * 有失败的(或需要你处理的问题)= 叉,和上传失败一样,点一下看是哪几张、点 Retry 重来;
 * 还有没分析的照片时是总进度圈(已分析 / 全部),点一下展开列表;在这个页面里跑完了变成勾,
 * 点勾不弹面板,勾直接缩小淡出(面板开着时关掉面板勾就消失)。打开页面时已经全部分析完的话按钮不显示
 */
export function AnalysisButton({ onPanel, open = false }: { onPanel: () => void; /** 面板开着:看完关掉之前勾一直留着 */ open?: boolean }) {
  const s = useAnalysis()
  const [leaving, setLeaving] = useState(false)
  if (s.total === null) return null // 还没拿到进度
  if (s.pending === 0 && s.acked && !open) return null
  const complete = s.pending === 0 && !s.unposted
  const bad = s.failures > 0 || s.halted || !!s.error
  const dismiss = () => {
    setLeaving(true)
    setTimeout(() => {
      ackComplete()
      setLeaving(false)
    }, 220)
  }
  return (
    <Glass
      component="button"
      highlight={false}
      className={`${BUTTON} transition-[opacity,transform] duration-200 ease-out ${leaving ? 'scale-50 opacity-0' : ''}`}
      aria-label={bad ? 'Photo analysis failed' : complete ? 'Photo analysis complete' : 'Photo analysis'}
      onClick={complete && !bad && !open ? dismiss : onPanel}
    >
      {bad ? <StatusMark kind="failed" /> : complete ? <StatusMark kind="done" /> : <ProgressRing progress={doneShare(s)} />}
    </Glass>
  )
}

const rowText = (r: Row) => {
  if (r.status === 'running') return 'Analyzing'
  if (r.status === 'failed') return r.error ?? 'Failed'
  return r.faces ? `Done · ${r.faces} face${r.faces > 1 ? 's' : ''}` : 'Done'
}

function AnalysisRow({ row }: { row: Row }) {
  return (
    <li className="flex items-center gap-3 px-4 py-2">
      <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-black/10 dark:bg-white/15">
        <img decoding="async" src={row.thumb} alt="" className="h-full w-full object-cover" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] leading-tight text-black dark:text-white">{row.id.split('/').pop()}</p>
        <p className={`mt-0.5 truncate text-[12px] leading-tight ${row.status === 'failed' ? 'text-red-500' : 'text-black/50 dark:text-white/50'}`}>{rowText(row)}</p>
      </div>
    </li>
  )
}

/**
 * 点分析按钮后展开的面板(做法同上传列表):右上角和分析按钮(圆圈 / 勾)的右上角对齐、圆角一样,从它那里长出来。
 * 顶上是这一批的进度(这个页面里已分析的 + 还剩的,不是全库;出错时下面一行红字);旧照片要点过 Start 才补(记在本地,刷新后接着跑),Pause 了就停;下面是最近分析的照片。
 * 全部分析完(面板一直开着时)去掉进度条和 Start / Pause,最近分析的照片留着;关掉后右上角的勾就不再显示
 */
export function AnalysisPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useAnalysis()
  // 面板关掉(点空白、再点一下勾、点三个点都算)时:已经全部分析完的话,右上角的勾不再显示
  useEffect(() => (open ? () => ackComplete() : undefined), [open])
  if (!open || s.total === null) return null
  const left = s.pending ?? 0
  const b = batch(s)
  const on = backgroundOn(s)
  const complete = left === 0 && !s.running && !s.unposted
  const canRetry = s.failures > 0 || s.halted
  const canToggle = !s.error && !complete && !canRetry

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <Glass
        highlight={false}
        // 右边 = 三个点按钮(44)+ 两个按钮之间的 8:贴着分析按钮的右边,不是三个点的
        className={`fixed z-50 w-[min(calc(100vw-88px),340px)] overflow-hidden rounded-[22px] bg-white/60 dark:bg-black/50 ${softShadow}`}
        style={{ top: 'calc(var(--k-safe-area-top) + 8px)', right: TOP_X + 44 + 8 }}
      >
        <div className={complete && !s.rows.length ? 'px-4 py-3' : 'px-4 pt-3.5 pb-2'}>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[15px] leading-tight font-semibold text-black dark:text-white">
                {b.done.toLocaleString('en-US')} of {b.all.toLocaleString('en-US')} analyzed
              </p>
              {s.error && <p className="mt-0.5 text-[12px] leading-tight text-red-500">{s.error}</p>}
            </div>
            {canRetry && (
              <button type="button" className="bg-primary shrink-0 rounded-full px-3.5 py-1.5 text-[14px] font-semibold text-white" onClick={retryFailed}>
                Retry
              </button>
            )}
            {canToggle && (
              <button type="button" className="bg-primary shrink-0 rounded-full px-3.5 py-1.5 text-[14px] font-semibold text-white" onClick={() => setManual(!on)}>
                {on ? 'Pause' : 'Start'}
              </button>
            )}
          </div>
          {!complete && <div className="mt-2.5 h-[3px] overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
            <div className="h-full rounded-full bg-black/70 transition-[width] duration-300 dark:bg-white" style={{ width: `${Math.round(doneShare(s) * 100)}%` }} />
          </div>}
        </div>
        {s.rows.length > 0 && (
          <ul className="max-h-[50vh] overflow-x-hidden overflow-y-auto overscroll-contain pb-2">
            {s.rows.map((r) => (
              <AnalysisRow key={r.id} row={r} />
            ))}
          </ul>
        )}
      </Glass>
    </>
  )
}

