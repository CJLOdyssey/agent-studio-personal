// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TOAST_DURATION_MS, TOAST_LIMIT, ToastProvider, useToast } from './toast'

function Harness() {
  const { toast } = useToast()
  return (
    <div>
      <button type="button" onClick={() => toast('保存成功', 'success')}>
        成功
      </button>
      <button type="button" onClick={() => toast('保存失败，请稍后重试', 'error')}>
        失败
      </button>
      <button type="button" onClick={() => toast('已复制', 'info')}>
        信息
      </button>
    </div>
  )
}

function renderToasts() {
  return render(
    <ToastProvider>
      <Harness />
    </ToastProvider>,
  )
}

describe('ToastProvider', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('uses 2.5s for success/info and 5s for errors', () => {
    expect(TOAST_DURATION_MS.success).toBe(2500)
    expect(TOAST_DURATION_MS.info).toBe(2500)
    expect(TOAST_DURATION_MS.error).toBe(5000)
  })

  it('keeps at most three toasts and drops the oldest first', () => {
    renderToasts()
    fireEvent.click(screen.getByRole('button', { name: '成功' }))
    fireEvent.click(screen.getByRole('button', { name: '失败' }))
    fireEvent.click(screen.getByRole('button', { name: '信息' }))
    fireEvent.click(screen.getByRole('button', { name: '成功' }))

    const viewport = document.querySelector('[aria-label="通知提示"]')
    expect(viewport?.children).toHaveLength(TOAST_LIMIT)
    const texts = Array.from(viewport?.children ?? []).map((node) => node.textContent)
    expect(texts[0]).toContain('保存失败，请稍后重试')
    expect(texts[1]).toContain('已复制')
    expect(texts[2]).toContain('保存成功')
  })

  it('announces errors as alert and other tones as status', () => {
    renderToasts()
    fireEvent.click(screen.getByText('失败'))
    expect(screen.getByRole('alert')).toHaveTextContent('保存失败，请稍后重试')
    fireEvent.click(screen.getByText('成功'))
    expect(screen.getByRole('status')).toHaveTextContent('保存成功')
  })

  it('auto-dismisses success after 2.5s and errors after 5s', () => {
    renderToasts()
    fireEvent.click(screen.getByText('成功'))
    fireEvent.click(screen.getByText('失败'))
    act(() => {
      vi.advanceTimersByTime(2600)
    })
    expect(screen.queryByText('保存成功')).not.toBeInTheDocument()
    expect(screen.getByText('保存失败，请稍后重试')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(2500)
    })
    expect(screen.queryByText('保存失败，请稍后重试')).not.toBeInTheDocument()
  })

  it('closes on the close button and on Escape', () => {
    renderToasts()
    fireEvent.click(screen.getByText('成功'))
    fireEvent.click(screen.getByText('失败'))
    const closeButtons = screen.getAllByRole('button', { name: '关闭提示' })
    fireEvent.click(closeButtons[0]!)
    expect(screen.queryByText('保存成功')).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText('保存失败，请稍后重试')).not.toBeInTheDocument()
  })

  it('caps the stack at three items', () => {
    expect(TOAST_LIMIT).toBe(3)
  })
})
