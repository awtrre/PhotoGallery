import { useLayoutEffect, useRef } from 'react'

/**
 * 一直指向最新值的 ref:给手势、动画、异步回调读最新的 props / 函数,又不用把它们放进 effect 的依赖。
 * 在 layout effect 里赋值(提交之后、浏览器画出来之前),比任何手势事件、rAF 都早,不会读到旧值;渲染期间不写 ref
 */
export function useLatest<T>(value: T) {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}
