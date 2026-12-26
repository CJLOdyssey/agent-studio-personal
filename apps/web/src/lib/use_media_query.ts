import { useEffect, useState } from 'react'

/**
 * 订阅一条媒体查询。
 *
 * 只用于「同一个控件在不同指针/宽度下承担不同职责」这种无法交给 CSS 的分支
 * （例：外壳顶栏的侧栏开关，桌面上切换折叠、窄屏上打开覆盖抽屉）。
 * 纯视觉差异继续交给 CSS 媒体查询，不要为此引入状态。
 */
export function useMediaQuery(query: string, initial = false): boolean {
  const read = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : initial

  const [matches, setMatches] = useState(read)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const list = window.matchMedia(query)
    const update = () => setMatches(list.matches)
    update()
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])

  return matches
}
