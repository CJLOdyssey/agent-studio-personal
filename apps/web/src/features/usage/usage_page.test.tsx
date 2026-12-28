// @vitest-environment jsdom
/**
 * 用量页导出失败必须给出可执行的恢复入口，且同一次失败只能有一个载体。
 * 失败态从「一段死文案」变成「文案 + 重新导出」，是这次改动的可区分行为。
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui/toast'
import { UsagePage } from './usage_page'
import { endpointsMock } from '../../test/endpoints_double'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../auth_context', async () => {
  const { authDouble } = await import('../../test/auth_context_double')
  return { useAuth: () => authDouble }
})
vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

function renderUsage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/settings/usage']}>
          <UsagePage />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetAuthDouble()
  resetEndpointsMock()
  vi.clearAllMocks()
  endpointsMock.settingsApi.usageSummary.mockResolvedValue({
    totals: { calls: 3, input_tokens: 100, output_tokens: 50, cost_estimate: 0.01 },
    by_model: [],
    by_source: [],
    series: [],
  })
  endpointsMock.modelsApi.listModels.mockResolvedValue([])
  endpointsMock.usageApi.events.mockResolvedValue({ items: [], next_cursor: null })
  endpointsMock.usageApi.exportCsv.mockResolvedValue({
    id: 'job-1',
    type: 'export',
    status: 'queued',
  })
  endpointsMock.waitForDataJob.mockResolvedValue({
    id: 'job-1',
    type: 'export',
    status: 'failed',
    error_code: 'export_failed',
    error_message: '导出队列繁忙',
  })
})

afterEach(() => {
  cleanup()
})

describe('UsagePage 导出失败', () => {
  it('失败横幅内直接给「重新导出」，点击后重新创建任务且换新的幂等键', async () => {
    const user = userEvent.setup()
    renderUsage()

    await user.click(screen.getByRole('button', { name: '导出 CSV' }))
    expect(await screen.findByText(/导出队列繁忙/)).toBeInTheDocument()

    // 错误通道：失败横幅本身是 alert（立即播报），且全页只有这一个错误载体。
    const failedBanner = screen.getByRole('alert')
    expect(failedBanner).toHaveTextContent('导出失败：导出队列繁忙')
    expect(screen.getAllByRole('alert')).toHaveLength(1)

    const retry = screen.getByRole('button', { name: '重新导出' })
    endpointsMock.waitForDataJob.mockResolvedValue({
      id: 'job-2',
      type: 'export',
      status: 'succeeded',
      result: { download_url: 'https://example.com/usage.zip' },
    })
    await user.click(retry)

    await waitFor(() => expect(endpointsMock.usageApi.exportCsv).toHaveBeenCalledTimes(2))
    expect(endpointsMock.newIdempotencyKey).toHaveBeenCalledTimes(2)
    expect(await screen.findByRole('link', { name: '下载 CSV' })).toHaveAttribute(
      'href',
      'https://example.com/usage.zip',
    )
  })

  it('刷新导出状态失败时只更新横幅，不再额外冒出一条行内错误', async () => {
    const user = userEvent.setup()
    renderUsage()

    endpointsMock.waitForDataJob.mockResolvedValueOnce({
      id: 'job-1',
      type: 'export',
      status: 'running',
      progress: 10,
    })
    await user.click(screen.getByRole('button', { name: '导出 CSV' }))
    expect(await screen.findByText(/正在生成用量 CSV/)).toBeInTheDocument()

    endpointsMock.waitForDataJob.mockRejectedValueOnce(new Error('网络中断'))
    await user.click(screen.getByRole('button', { name: '刷新导出状态' }))

    // 非 ApiError 一律落到统一兜底文案，不把原始异常信息直接展示给用户
    expect(await screen.findByText(/操作失败，请稍后重试/)).toBeInTheDocument()
    // 失败态横幅本身就是唯一载体（alert），不能同时再冒出一条行内错误
    const banners = screen.getAllByRole('alert')
    expect(banners).toHaveLength(1)
    expect(banners[0]).toHaveTextContent('导出失败：操作失败，请稍后重试')
  })
})
