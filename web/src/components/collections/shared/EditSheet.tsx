import { useRef, type ReactNode } from 'react'
import { Glass } from 'konsta/react'
import { CheckIcon, PhotoIcon, XMark } from '../../icons'
import { softShadow } from '../../glassStyle'
import ScrollBar from '../../common/ScrollBar'
import { SheetPanel, ViewportLayer } from '../../common/KeyboardSafe'
import { useSheetDrag } from '../../common/useSheetDrag'
import { useEntered } from './useEntered'

// 底部升起的 sheet 和新建 / 编辑面板共用的外壳和零件(照苹果的新建相册)。
// 新的同类面板直接用这些,不要再自己写一遍顶栏、叉、勾、封面、按钮、输入框

/** 右上角的蓝色勾(enabled 为 false 时灰掉、点了没反应) */
export function DoneButton({ enabled = true, onClick, label = 'Done', className = '' }: { enabled?: boolean; onClick: () => void; label?: string; className?: string }) {
  return (
    <button
      type="button"
      aria-disabled={!enabled}
      aria-label={label}
      onClick={() => enabled && onClick()}
      className={`grid h-11 w-11 place-items-center rounded-full transition-colors ${enabled ? 'bg-primary text-white' : 'bg-black/10 text-black/25 dark:bg-white/15 dark:text-white/30'} ${className}`}
    >
      <CheckIcon size={20} />
    </button>
  )
}

type Slot = ReactNode | ((dismiss: () => void) => ReactNode)
const fill = (x: Slot, dismiss: () => void) => (typeof x === 'function' ? x(dismiss) : x)

/**
 * 从底部升起、顶部圆角的页:左上玻璃叉,标题居中,右上 action(勾、+ 之类,可以是拿到 dismiss 的函数)。内容区可以滚动,带滚动条。
 * 关闭(叉、点暗罩、往下拉)都是先滑下去再通知父组件。
 * - level:第几层(在另一个 sheet 上面再开的是 2,顶边低一点);layer:z-index
 * - busy:上面又开了一层时不能往下拉关;locked:保存中,叉、暗罩、下拉都不响应
 * - contained:在查看器这类带动画的容器里用 absolute 定位
 */
export function Sheet({
  title,
  onClose,
  action,
  children,
  level = 1,
  bg = 'bg-[#f2f2f7] dark:bg-black',
  layer = 'z-50',
  busy = () => false,
  locked = false,
  contained = true,
}: {
  title?: string
  onClose: () => void
  action?: Slot
  children: Slot
  level?: number
  /** 底色(默认浅灰;改地点页和苹果一样是白的) */
  bg?: string
  layer?: string
  busy?: () => boolean
  locked?: boolean
  contained?: boolean
}) {
  const body = useRef<HTMLDivElement>(null)
  const on = useEntered()
  const { panel, backdrop, dismiss } = useSheetDrag(onClose, { disabled: () => locked || busy() })
  const close = () => !locked && dismiss()
  return (
    // 键盘弹出时整块不动,键盘盖在上面,列表底部留出键盘的高度(见 KeyboardSafe)
    <ViewportLayer contained={contained} className={layer} backdrop={<div ref={backdrop} className={`absolute inset-0 bg-black/30 transition-opacity duration-300 ${on ? 'opacity-100' : 'opacity-0'}`} onClick={close} />}>
      <SheetPanel panelRef={panel} level={level} on={on} bg={bg} className="flex flex-col text-black shadow-2xl dark:text-white">
        <div className="relative flex shrink-0 items-center justify-between px-5 pt-4 pb-4">
          <Glass component="button" highlight={false} className={`grid h-11 w-11 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Close" aria-disabled={locked} onClick={close}>
            <XMark size={22} />
          </Glass>
          {title && <div className="pointer-events-none absolute inset-x-20 truncate text-center text-[17px] font-semibold">{title}</div>}
          <div className="flex min-w-11 justify-end">{fill(action, dismiss)}</div>
        </div>
        <div className="relative min-h-0 flex-1">
          <div ref={body} className="absolute inset-0 overflow-y-auto overscroll-contain" style={{ paddingBottom: 'var(--kb-pad, 0px)' }}>
            {fill(children, dismiss)}
          </div>
          <ScrollBar scroller={body} />
        </div>
      </SheetPanel>
    </ViewportLayer>
  )
}

/**
 * 新建 / 编辑面板(新建相册、人物信息、新建人物、确认旅行……):Sheet 加右上角的保存勾(canSave 才亮),内容左右留边。
 * onSave 返回 Promise(要等请求、失败时留在面板上)或 false 时不自动滑下去,其余情况点勾后滑下去
 */
export function EditSheet({
  canSave = false,
  onSave,
  onClose,
  children,
  title,
  action,
  level = 1,
  busy,
  locked,
  contained = false,
}: {
  canSave?: boolean
  onSave?: () => unknown
  onClose: () => void
  children: (dismiss: () => void) => ReactNode
  title?: string
  action?: ReactNode
  level?: number
  busy?: () => boolean
  locked?: boolean
  contained?: boolean
}) {
  return (
    <Sheet
      title={title}
      onClose={onClose}
      level={level}
      layer={level > 1 ? 'z-[60]' : 'z-[55]'}
      busy={busy}
      locked={locked}
      contained={contained}
      action={(dismiss) =>
        onSave ? (
          <DoneButton
            label="Save"
            enabled={canSave}
            onClick={() => {
              const r = onSave()
              if (r !== false && !(r instanceof Promise)) dismiss()
            }}
          />
        ) : (
          action
        )
      }
    >
      {(dismiss) => <div className="px-6 pb-7">{children(dismiss)}</div>}
    </Sheet>
  )
}

/** 中间 150 的封面方块;onChange 给了就在右下角放蓝色的图片按钮(点方块本身也一样) */
export function EditCover({ children, onChange, className = 'bg-black/[0.06] dark:bg-white/10' }: { children?: ReactNode; onChange?: () => void; /** 方块的底色(没有封面时传 EMPTY_COVER) */ className?: string }) {
  return (
    <div className="relative h-[150px] w-[150px] shrink-0">
      <button type="button" onClick={onChange} aria-label="Change cover" className={`relative block h-full w-full overflow-hidden sq-20 ${className}`}>
        {children}
      </button>
      {onChange && (
        <button type="button" onClick={onChange} aria-label="Change cover" className="absolute right-2 bottom-2 grid h-8 w-8 place-items-center rounded-full bg-primary text-white shadow-md">
          <PhotoIcon size={16} />
        </button>
      )}
    </div>
  )
}

/** 封面和名字中间的灰底蓝字按钮(Select Photos / Review Photos),按下没有效果 */
export function EditPill({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="text-primary mt-3 rounded-full bg-black/[0.07] px-5 py-2 text-[16px] font-semibold dark:bg-white/15">
      {children}
    </button>
  )
}

/** 下面的名字输入框(白色胶囊,右边清空按钮)。onEnter:按回车 */
export function NameField({ value, onChange, placeholder, max, onEnter, autoFocus = false }: { value: string; onChange: (v: string) => void; placeholder: string; max: number; onEnter?: () => void; autoFocus?: boolean }) {
  return (
    <div className="mt-5 flex h-[52px] w-full shrink-0 items-center rounded-full bg-white pr-4 pl-6 dark:bg-neutral-900">
      <input
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value.slice(0, max))}
        onKeyDown={(e) => e.key === 'Enter' && onEnter?.()}
        placeholder={placeholder}
        maxLength={max}
        enterKeyHint="done"
        className="min-w-0 flex-1 select-text bg-transparent text-[22px] font-semibold outline-none placeholder:font-normal placeholder:text-black/30 dark:placeholder:text-white/30"
      />
      {value && (
        <button type="button" aria-label="Clear" onClick={() => onChange('')} className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-black/25 text-white dark:bg-white/30">
          <XMark size={14} />
        </button>
      )}
    </div>
  )
}

/** 面板里的一行红字错误 */
export const EditError = ({ text }: { text: string }) => (text ? <p className="mt-3 w-full px-2 text-[15px] text-[#ff3b30]">{text}</p> : null)
