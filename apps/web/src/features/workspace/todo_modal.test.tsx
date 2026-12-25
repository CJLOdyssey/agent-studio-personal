// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../auth_store'
import { ToastProvider } from '../../components/ui/toast'
import { TodoModal } from './todo_modal'

const api = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }))

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>()
  return {
    ...actual,
    todosApi: { ...actual.todosApi, create: api.create, update: api.update },
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderModal() {
  return render(
    <ToastProvider>
      <TodoModal
        state={{ key: 1, mode: 'create', todo: null }}
        projects={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />
    </ToastProvider>,
  )
}

function toastNodes(): number {
  return document.querySelectorAll('[aria-label="通知提示"] > *').length
}

describe('TodoModal feedback', () => {
  it('keeps client validation inline and moves focus to the invalid field', async () => {
    const user = userEvent.setup()
    renderModal()
    const title = screen.getByLabelText('待办任务标题')
    await user.click(screen.getByRole('button', { name: '创建待办任务' }))

    const error = await screen.findByText('请输入待办任务标题')
    expect(error).toHaveAttribute('role', 'alert')
    expect(title).toHaveAttribute('aria-invalid', 'true')
    expect(title.getAttribute('aria-describedby')).toBe(error.id)
    await waitFor(() => expect(document.activeElement).toBe(title))
    expect(toastNodes()).toBe(0)
    expect(api.create).not.toHaveBeenCalled()
  })

  it('uses only the form alert for server failures, without a duplicate toast', async () => {
    const user = userEvent.setup()
    api.create.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', '服务异常，请稍后重试'))
    renderModal()

    const title = screen.getByLabelText('待办任务标题')
    await user.type(title, '复盘本周数据')
    await user.click(screen.getByRole('button', { name: '创建待办任务' }))

    const formError = await screen.findByText('服务异常，请稍后重试')
    expect(formError).toHaveAttribute('role', 'alert')
    expect(formError).toHaveAttribute('tabindex', '-1')
    await waitFor(() => expect(document.activeElement).toBe(formError))
    expect(toastNodes()).toBe(0)
  })
})
