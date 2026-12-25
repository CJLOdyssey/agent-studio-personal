// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it } from 'vitest'
import { revealFormFeedback } from './form_feedback'

function buildForm(markup: string): void {
  document.body.innerHTML = `<form id="test-form">${markup}</form>`
}

describe('revealFormFeedback', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('focuses the first control marked aria-invalid', () => {
    buildForm(`
      <input id="first" aria-invalid="false" />
      <textarea id="second" aria-invalid="true"></textarea>
      <input id="third" aria-invalid="true" />
    `)
    revealFormFeedback('test-form')
    expect(document.activeElement?.id).toBe('second')
  })

  it('falls back to the form-level alert when no field is invalid', () => {
    buildForm('<input id="first" aria-invalid="false" /><p id="form-error" tabindex="-1"></p>')
    const fallback = document.getElementById('form-error') as HTMLElement
    revealFormFeedback('test-form', fallback)
    expect(document.activeElement?.id).toBe('form-error')
  })

  it('does nothing when the form is missing', () => {
    expect(() => revealFormFeedback('missing-form')).not.toThrow()
    expect(document.activeElement).toBe(document.body)
  })
})
