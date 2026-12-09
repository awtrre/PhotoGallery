import { useEffect, useState } from 'react'

/** 挂载后下一帧变 true,用来做"进场"过渡 */
export function useEntered() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setOn(true))
    return () => cancelAnimationFrame(id)
  }, [])
  return on
}
