// @vitest-environment jsdom
/**
 * 审计页导出失败 / 下载链接过期时，横幅内必须给出「重新导出」，
 * 否则用户只能靠刷新页面重来；这条是本次反馈体系整改的行为差异点。
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../components/ui/toast'
import { AuditPage } from './audit_page'
import { endpointsMock } from '../test/endpoints_double'
import { resetEndpointsMock } from '../test/endpoints_double'
import { resetAuthDouble } from '../test/auth_context_double'

vi.mock('../api/endpoints', async () => {
  const { endpointsMock } = await import('../test/endpoints_double')
  return endpointsMock
})

function renderAudit() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/settings/audit']}>
          <AuditPage />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetAuthDouble()
  resetEndpointsMock()
  vi.clearAllMocks()
  endpointsMock.settingsApi.get.mockResolvedValue({ audit_retention_days: 180 })
  endpointsMock.auditApi.list.mockResolvedValue({ items: [], next_cursor: null })
  endpointsMock.auditApi.exportCsv.mockResolvedValue({
    id: 'job-1',
    type: 'export',
    status: 'queued',
  })
  endpointsMock.waitForDataJob.mockResolvedValue({
    id: 'job-1',
    type: 'export',
    status: 'failed',
    error_code: 'export_failed',
    error_message: '审计日志归档服务不可用',
  })
})

afterEach(() => {
  cleanup()
})

describe('AuditPage 导出失败', () => {
  it('失败横幅里给出「重新导出」，点击后重新创建导出任务', async () => {
    const user = userEvent.setup()
    renderAudit()

    await user.click(screen.getByRole('button', { name: '导出 CSV' }))
    expect(await screen.findByText(/审计日志归档服务不可用/)).toBeInTheDocument()

    endpointsMock.waitForDataJob.mockResolvedValue({
      id: 'job-2',
      type: 'export',
      status: 'succeeded',
      result: { download_url: 'https://example.com/audit.zip' },
    })
    await user.click(screen.getByRole('button', { name: '重新导出' }))

    await waitFor(() => expect(endpointsMock.auditApi.exportCsv).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('link', { name: '下载 CSV' })).toHaveAttribute(
      'href',
      'https://example.com/audit.zip',
    )
  })

  it('任务被取消同样按失败处理并可重试，且不额外冒出第二个错误载体', async () => {
    const user = userEvent.setup()
    endpointsMock.waitForDataJob.mockResolvedValue({
      id: 'job-1',
      type: 'export',
      status: 'canceled',
    })
    renderAudit()

    await user.click(screen.getByRole('button', { name: '导出 CSV' }))
    expect(await screen.findByRole('button', { name: '重新导出' })).toBeInTheDocument()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })
})
