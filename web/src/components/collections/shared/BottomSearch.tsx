import { useEffect, useRef, useState } from 'react'
import { Glass } from 'konsta/react'
import { useTagSuggestions } from '../../../lib/tagSuggest'
import { Magnifier, XMark } from '../../icons'
import { softShadow } from '../../glassStyle'
import { BAR_PX, BAR_X, KB_DOCK } from '../../common/KeyboardSafe'


/**
 * 底部的搜索栏(和搜索页同一个样子和行为):放大镜 + 输入框 + 清除,右边一个叉关闭搜索;
 * 输入停下 500ms 后,在搜索栏上方弹出匹配的标签和数量;只有回车(或点联想)才真正搜索。
 * 放在一个定位容器(relative / absolute / fixed)里;bottom 是搜索栏平时离容器底部的距离,键盘弹出时整排跟着键盘抬起来(KB_DOCK)。
 * 打字时点了别处(或键盘上的完成)= 点叉:收起搜索
 */
export default function BottomSearch({ value, bottom, showCounts = true, onCommit, onClose }: { value: string; bottom: string; /** 联想里是否显示标签的照片数。有筛选条件、或在相册里搜索时数量对不上,传 false 只提示标签名 */ showCounts?: boolean; onCommit: (q: string) => void; onClose: () => void }) {
  const [input, setInput] = useState(value)
  const [focused, setFocused] = useState(false)
  const [settled, setSettled] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  // 回车 / 点联想搜索时让输入框失焦(收起键盘看结果),搜索栏留着;别的失焦(点了别处、键盘上的完成)= 点叉,收起搜索
  const keepOnBlur = useRef(false)

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const t = window.setTimeout(() => setSettled(input.trim()), 500)
    return () => window.clearTimeout(t)
  }, [input])

  // 前缀匹配的排前面,其次是包含匹配,各自按数量从多到少,最多 4 条(前 200 个标签 + 按前缀问一次服务器)
  const suggestions = useTagSuggestions(settled)

  const typing = settled !== input.trim()
  const pick = (name: string) => {
    setInput(name)
    onCommit(name)
    keepOnBlur.current = true
    inputRef.current?.blur()
  }
  const commit = () => {
    const text = input.trim()
    if (!text) return
    onCommit(text)
    keepOnBlur.current = true
    inputRef.current?.blur()
  }

  // 联想栏显示时,在整个窗口上(捕获阶段)按"按下的位置"找联想项:输入框失焦后联想栏会先收起,不能依赖 click(同搜索页)
  const open = focused && !typing && suggestions.length > 0
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const hit = document.elementsFromPoint(e.clientX, e.clientY).find((el) => (el as HTMLElement).dataset?.suggest)
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      pick((hit as HTMLElement).dataset.suggest!)
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [open, suggestions]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {open && (
        <Glass
          highlight={false}
          className={`pointer-events-auto absolute z-30 w-max max-w-[min(70%,280px)] min-w-[150px] rounded-[26px] p-1.5 text-black dark:text-white ${softShadow} ${KB_DOCK}`}
          style={{ left: BAR_X, bottom: `calc(${bottom} + 48px + 10px)` }}
          onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
        >
          {suggestions.map((t) => (
            <button
              key={t.name}
              type="button"
              data-suggest={t.name}
              className="flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-left text-[17px] active:bg-black/5 dark:active:bg-white/10"
              onMouseDown={(e) => {
                e.preventDefault()
                pick(t.name)
              }}
              onClick={() => pick(t.name)}
            >
              <Magnifier size={20} />
              <span className="min-w-0 flex-1 truncate">{t.name}</span>
              {/* 不显示数量时位置照样占着(invisible),联想栏宽度和显示数量时一样 */}
              <span className={`ml-3 shrink-0 text-black/40 dark:text-white/40 ${showCounts ? '' : 'invisible'}`}>{t.count}</span>
            </button>
          ))}
        </Glass>
      )}
      <div data-chrome className={`pointer-events-none absolute inset-x-0 z-30 flex items-center gap-2 ${BAR_PX} ${KB_DOCK}`} style={{ bottom }}>
        <Glass
          component="form"
          highlight={false}
          className={`pointer-events-auto flex h-12 min-w-0 flex-1 items-center gap-2 rounded-full px-4 text-black dark:text-white ${softShadow}`}
          onSubmit={(e: React.FormEvent) => {
            e.preventDefault()
            commit()
          }}
        >
          <button type="submit" aria-label="Search" className="grid shrink-0 place-items-center" onPointerDown={(e) => e.preventDefault()}>
            <Magnifier size={21} />
          </button>
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              if (!e.target.value.trim()) onCommit('') // 清空后回到完整列表
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false)
              if (keepOnBlur.current) keepOnBlur.current = false
              else if (!document.hidden) onClose() // 切到后台时键盘被收起(见 viewport.ts):搜索栏留着
            }}
            enterKeyHint="search"
            placeholder="Search"
            className="min-w-0 flex-1 select-text bg-transparent text-[17px] outline-none placeholder:text-black/35 dark:placeholder:text-white/35"
          />
          {input && (
            <button
              type="button"
              aria-label="Clear"
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                setInput('')
                onCommit('')
                inputRef.current?.focus({ preventScroll: true })
              }}
              className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-black/30 text-white dark:bg-white/30"
            >
              <XMark size={11} />
            </button>
          )}
        </Glass>
        <Glass component="button" highlight={false} className={`pointer-events-auto grid h-12 w-12 shrink-0 place-items-center rounded-full text-black dark:text-white ${softShadow}`} aria-label="Close search" onClick={onClose}>
          <XMark size={22} />
        </Glass>
      </div>
    </>
  )
}
