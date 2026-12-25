import { Suspense, lazy, type ComponentType } from 'react'

/**
 * Route-level code splitting.
 *
 * Pages are declared as named exports, so `React.lazy` cannot consume them directly. This
 * helper keeps the named-export style of the codebase while still emitting one async chunk
 * per page, which is what lets the first paint stay inside the enterprise JS budget
 * (docs/performance_budget.md).
 */
export function lazyRoute<Module extends Record<string, ComponentType<object>>>(
  loader: () => Promise<Module>,
  name: keyof Module,
) {
  return lazy(async () => {
    const module = await loader()
    // The module type narrows to the named export, but `React.lazy` only accepts a
    // parameterless component type, so the cast restates what the call already guarantees.
    return { default: module[name] as ComponentType }
  })
}

/**
 * Suspense boundary for route chunks. It reserves height so switching pages never shifts
 * layout, and announces itself once to assistive technology instead of on every repaint.
 */
export function RouteFallback() {
  return (
    <div className="route-fallback" role="status" aria-live="polite">
      <span className="route-fallback-mark" aria-hidden="true" />
      <span className="sr-only">页面加载中</span>
    </div>
  )
}

export { Suspense }
