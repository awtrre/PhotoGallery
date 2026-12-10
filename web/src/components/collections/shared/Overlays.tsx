import { type CSSProperties, type ReactNode } from 'react'
import { Glass } from 'konsta/react'
import { softShadow } from '../../glassStyle'
import { useEntered } from './useEntered'
import { tapProps } from '../../common/tap'

/** 玻璃菜单的外壳(和 FilterMenu 同一块玻璃):点外面收起,弹出时从 origin 长出来 */
export function GlassMenu({ open, onClose, width = 250, style, origin, children, z = 40 }: { open: boolean; onClose: () => void; width?: number; style: CSSProperties; origin: string; children: ReactNode; /** 层级(盖在面板上面时调高) */ z?: number }) {
  return (
    <div className={`fixed inset-0 ${open ? '' : 'pointer-events-none'}`} style={{ zIndex: z }} onClick={onClose}>
      <Glass
        highlight={false}
        className={`absolute rounded-[26px] p-1.5 text-black transition duration-150 dark:text-white ${softShadow} ${open ? 'scale-100 opacity-100' : 'scale-95 opacity-0'}`}
        style={{ width, ...style, transformOrigin: origin }}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        {children}
      </Glass>
    </div>
  )
}

/** 菜单行:左边图标、右边文字(没有勾选位);danger = 红色 */
export function MenuRow({ label, icon, danger, onClick }: { label: string; icon?: ReactNode; danger?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      {...tapProps(onClick)} // 手指抬起就执行(iOS 有时不补 click,见 tap.ts)
      className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-[17px] active:bg-black/5 dark:active:bg-white/10 ${danger ? 'text-[#ff3b30]' : ''}`}
    >
      {icon && <span className="grid w-6 shrink-0 place-items-center">{icon}</span>}
      <span className="min-w-0 flex-1">{label}</span>
    </button>
  )
}

export const MenuDivider = () => <div className="mx-3 my-1 h-px bg-black/10 dark:bg-white/15" />

/** 底部的确认面板(照苹果的 action sheet):一个主按钮(可以是红色)加一个取消 */
export function ConfirmSheet({
  open,
  title,
  message,
  confirmLabel,
  destructive = true,
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  message?: string
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  if (!open) return null
  return <ConfirmBody title={title} message={message} confirmLabel={confirmLabel} destructive={destructive} onConfirm={onConfirm} onCancel={onCancel} />
}

function ConfirmBody({ title, message, confirmLabel, destructive, onConfirm, onCancel }: { title: string; message?: string; confirmLabel: string; destructive: boolean; onConfirm: () => void; onCancel: () => void }) {
  const on = useEntered()
  return (
    <div className="fixed inset-0 z-[70]" onClick={onCancel}>
      <div className={`absolute inset-0 bg-black/30 transition-opacity duration-200 ${on ? 'opacity-100' : 'opacity-0'}`} />
      {/* 外层只做位移,淡入放在两块玻璃自己身上:祖先透明度不是 1 时,玻璃的背景模糊只能取到这一层里的东西(什么都没有),
          后面的页面会清清楚楚地透出来,淡入过程中看到一层残影 */}
      <div
        className={`absolute inset-x-3 flex flex-col gap-2 transition-transform duration-250 ${on ? 'translate-y-0' : 'translate-y-8'}`}
        style={{ bottom: 'calc(var(--k-safe-area-bottom) + 12px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <Glass highlight={false} className={`overflow-hidden rounded-[28px] text-black transition-opacity duration-250 dark:text-white ${softShadow} ${on ? 'opacity-100' : 'opacity-0'}`}>
          <div className="px-6 pt-5 pb-3 text-center">
            <p className="text-[15px] leading-snug font-semibold text-black/50 dark:text-white/50">{title}</p>
            {message && <p className="mt-1 text-[13px] leading-snug text-black/45 dark:text-white/45">{message}</p>}
          </div>
          <div className="mx-4 h-px bg-black/10 dark:bg-white/15" />
          <button type="button" onClick={onConfirm} className={`h-14 w-full text-[20px] active:bg-black/5 dark:active:bg-white/10 ${destructive ? 'text-[#ff3b30]' : 'text-primary font-semibold'}`}>
            {confirmLabel}
          </button>
        </Glass>
        <Glass component="button" highlight={false} className={`h-14 w-full rounded-full text-[20px] font-semibold text-black transition-opacity duration-250 dark:text-white ${softShadow} ${on ? 'opacity-100' : 'opacity-0'}`} onClick={onCancel}>
          Cancel
        </Glass>
      </div>
    </div>
  )
}

/** 顶部的一条小提示(几秒后由父组件清掉) */
export function Toast({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 z-[80] flex justify-center px-6" style={{ top: 'calc(var(--k-safe-area-top) + 12px)' }}>
      <Glass highlight={false} className={`rounded-full px-5 py-3 text-center text-[15px] font-medium text-black dark:text-white ${softShadow}`}>
        {text}
      </Glass>
    </div>
  )
}
