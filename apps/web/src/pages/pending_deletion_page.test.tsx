// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ToastProvider } from '../components/ui/toast'
import { PendingDeletionPage } from './pending_deletion_page'

const authMock = vi.hoisted(() => ({
  status: 'authenticated' as const,
  user: {
    id: 'user-1',
    email_masked: 't***@example.com',
    status: 'pending_deletion' as const,
    created_at: '2026-12-01T00:00:00.000Z',
    deletion_due_at: '2027-01-08T00:00:00.000Z',
  },
  completeLogin: vi.fn(),
  clearSession: vi.fn(),
  logout: vi.fn().mockResolvedValue(undefined),
}))

const activeUser = vi.hoisted(() => ({
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active' as const,
  created_at: '2026-12-01T00:00:00.000Z',
}))

const apiMock = vi.hoisted(() => ({
  authApi: {
    cancelAccountDeletion: vi.fn(),
  },
  dataRightsApi: {
    createExport: vi.fn(),
  },
  newIdempotencyKey: vi.fn(() => 'idem-key'),
  waitForDataJob: vi.fn(),
}))

vi.mock('../auth_context', () => ({
  useAuth: () => authMock,
}))

vi.mock('../api/endpoints', () => apiMock)

function renderPending() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/account/pending-deletion']}>
          <Routes>
            <Route path="/account/pending-deletion" element={<PendingDeletionPage />} />
            <Route path="/chat" element={<div>对话首页</div>} />
            <Route path="/login" element={<div>登录页</div>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  authMock.logout.mockImplementation(async (options?: { beforeClear?: () => void }) => {
    options?.beforeClear?.()
  })
  apiMock.authApi.cancelAccountDeletion.mockResolvedValue(activeUser)
  apiMock.dataRightsApi.createExport.mockResolvedValue({
    id: 'job-export',
    type: 'export',
    status: 'queued',
    progress: 0,
  })
  apiMock.waitForDataJob.mockResolvedValue({
    id: 'job-export',
    type: 'export',
    status: 'succeeded',
    result: { download_url: 'https://example.com/export.zip' },
  })
})

afterEach(() => {
  cleanup()
})

describe('PendingDeletionPage', () => {
  it('exports data during the grace period and can cancel account deletion', async () => {
    const user = userEvent.setup()
    renderPending()

    expect(screen.getByRole('heading', { name: '账号正在等待注销' })).toBeInTheDocument()
    expect(screen.getByText('t***@example.com')).toBeInTheDocument()
    expect(screen.getByText(/冷静期自注销申请提交起共 15 天/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '创建导出任务' }))
    await waitFor(() =>
      expect(apiMock.dataRightsApi.createExport).toHaveBeenCalledWith(
        { types: ['user_data'], include_original_files: false },
        'idem-key',
      ),
    )
    const download = await screen.findByRole('link', { name: '下载导出包（ZIP）' })
    expect(download).toHaveAttribute('href', 'https://example.com/export.zip')

    await user.click(screen.getByRole('button', { name: '撤销注销申请' }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: '确认撤销' }))

    await waitFor(() => expect(apiMock.authApi.cancelAccountDeletion).toHaveBeenCalledTimes(1))
    expect(authMock.completeLogin).toHaveBeenCalledWith(activeUser)
    expect(await screen.findByText('对话首页')).toBeInTheDocument()
  })

  it('can log out from the pending page', async () => {
    const user = userEvent.setup()
    renderPending()

    await user.click(screen.getByRole('button', { name: '退出登录' }))
    await waitFor(() => expect(authMock.logout).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('登录页')).toBeInTheDocument()
  })
})
