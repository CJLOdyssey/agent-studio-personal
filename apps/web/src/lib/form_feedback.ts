/**
 * Shared form feedback helpers.
 *
 * Enterprise forms put one persistent carrier for each failure: field errors live inline
 * under the control, form-level errors live in the form's own alert block. After a failed
 * submit the user must be moved to that carrier so keyboard and screen-reader users are
 * not left guessing where the message appeared.
 */

/** Focus the first control marked `aria-invalid` inside the form, else the form-level alert. */
export function revealFormFeedback(formId: string, formError?: HTMLElement | null): void {
  if (typeof document === 'undefined') return
  const root = document.getElementById(formId)
  const invalid = root?.querySelector<HTMLElement>('[aria-invalid="true"]')
  const target = invalid ?? formError ?? null
  target?.focus()
}

/** Same movement, deferred one frame so the freshly rendered error node exists. */
export function revealFormFeedbackOnNextFrame(
  formId: string,
  formError?: () => HTMLElement | null,
): void {
  if (typeof window === 'undefined') return
  window.requestAnimationFrame(() => revealFormFeedback(formId, formError?.() ?? null))
}
