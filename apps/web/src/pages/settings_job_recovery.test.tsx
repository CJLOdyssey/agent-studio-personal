// @vitest-environment jsdom
/**
 * 设置页三个数据任务（导出 / 导入 / 清空）失败后必须就地给恢复入口，
 * 且同一次失败只能由 JobFeedback 一处播报——这是本次整改的可区分行为。
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../components/ui/toast'
import { defaultSettings } from '../test/test_fixtures'
import { SettingsPage } from './settings_page'
import { endpointsMock } from '../test/endpoints_double'
import { resetEndpointsMock } from '../test/endpoints_double'
import { resetAuthDouble } from '../test/auth_context_double'

vi.mock('../auth_context', async () => {
  const { authDouble } = await import('../test/auth_context_double')
  return { useAuth: () => authDouble }
})
vi.mock('../api/endpoints', async () => {
  const { endpointsMock } = await import('../test/endpoints_double')
  return endpointsMock
})

function renderSettings() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/settings/data']}>
          <SettingsPage />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetAuthDouble()
  resetEndpointsMock()
  vi.clearAllMocks()
  endpointsMock.settingsApi.get.mockResolvedValue(defaultSettings)
  endpointsMock.settingsApi.cleanupPreview.mockResolvedValue({ eligible_count: 0 })
  endpointsMock.dataRightsApi.listMemories.mockResolvedValue({ items: [] })
  endpointsMock.dataRightsApi.createExport.mockResolvedValue({
    id: 'job-export',
    type: 'export',
    status: 'queued',
  })
})

afterEach(() => {
  cleanup()
})

describe('SettingsPage 数据任务失败恢复', () => {
  it('导出失败时在任务反馈区给出「重新导出」，点击后重新创建任务', async () => {
    const user = userEvent.setup()
    endpointsMock.waitForDataJob.mockResolvedValue({
      id: 'job-export',
      type: 'export',
      status: 'failed',
      error_code: 'export_failed',
      error_message: '导出包打包失败',
    })
    renderSettings()

    const exportButton = await screen.findByRole('button', { name: '创建导出任务' })
    await user.click(exportButton)

    expect(await screen.findByText(/导出包打包失败/)).toBeInTheDocument()
    // 同一次失败只有一个错误载体
    expect(screen.getAllByRole('alert')).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: '重新导出' }))
    await waitFor(() => expect(endpointsMock.dataRightsApi.createExport).toHaveBeenCalledTimes(2))
  })

  it('下载链接过期后同样给「重新导出」，提示不再写进行内错误', async () => {
    const user = userEvent.setup()
    endpointsMock.waitForDataJob.mockResolvedValue({
      id: 'job-export',
      type: 'export',
      status: 'succeeded',
      result: {},
      download_expired: true,
    })
    renderSettings()

    await user.click(await screen.findByRole('button', { name: '创建导出任务' }))
    expect(await screen.findByText(/下载链接.*过期|已过期/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重新导出' })).toBeInTheDocument()
    expect(screen.queryAllByRole('alert')).toHaveLength(0)
  })
})
