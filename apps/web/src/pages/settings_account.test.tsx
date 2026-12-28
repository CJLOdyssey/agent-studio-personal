// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { ToastProvider } from '../components/ui/toast'
import { SettingsPage } from './settings_page'
import { defaultSettings } from '../test/test_fixtures'
import { endpointsMock } from '../test/endpoints_double'
import { authDouble } from '../test/auth_context_double'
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

function LoginProbe() {
  const location = useLocation()
  return (
    <div>
      <div>登录页</div>
      <pre data-testid="login-state">{JSON.stringify(location.state)}</pre>
    </div>
  )
}

function renderSettings() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/login" element={<LoginProbe />} />
            <Route path="/settings/audit" element={<div>操作记录页</div>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
  vi.clearAllMocks()
  authDouble.clearSession.mockImplementation((options?: { beforeClear?: () => void }) => {
    options?.beforeClear?.()
  })
  endpointsMock.settingsApi.get.mockResolvedValue(defaultSettings)
  endpointsMock.dataRightsApi.listMemories.mockResolvedValue({ items: [] })
  endpointsMock.settingsApi.cleanupPreview.mockResolvedValue({ eligible_count: 0 })
  endpointsMock.authApi.sendMeCode.mockResolvedValue({ expires_in: 300, retry_after: 60 })
  endpointsMock.authApi.requestAccountDeletion.mockResolvedValue({
    deletion_due_at: '2027-01-08T00:00:00.000Z',
  })
})

afterEach(() => {
  cleanup()
})

describe('Settings account and help section', () => {
  it('shows masked email and legal links, and requests a clear_business code without asking for email', async () => {
    const user = userEvent.setup()
    renderSettings()

    expect(await screen.findByRole('heading', { name: '账号与帮助' })).toBeInTheDocument()
    expect(screen.getByText('t***@example.com')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '《用户协议》' })).toHaveAttribute(
      'href',
      '/legal/terms',
    )
    expect(screen.getByRole('link', { name: '《隐私政策》' })).toHaveAttribute(
      'href',
      '/legal/privacy',
    )
    expect(screen.getByRole('link', { name: '《AI 生成内容说明》' })).toHaveAttribute(
      'href',
      '/legal/ai-notice',
    )

    await user.click(screen.getByRole('button', { name: '清空业务数据…' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByPlaceholderText('name@example.com')).not.toBeInTheDocument()
    expect(within(dialog).getByText('t***@example.com')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '发送验证码' }))

    await waitFor(() =>
      expect(endpointsMock.authApi.sendMeCode).toHaveBeenCalledWith('clear_business'),
    )
    expect(
      await within(dialog).findByText(/验证码已发送至 t\*\*\*@example\.com，5 分钟内有效/),
    ).toBeInTheDocument()
    expect(endpointsMock.authApi.sendMeCode).toHaveBeenCalledTimes(1)
  })

  it('submits account deletion with an account_delete code, clears local state, and shows the login notice state', async () => {
    const user = userEvent.setup()
    renderSettings()

    await screen.findByRole('heading', { name: '账号与帮助' })
    await user.click(screen.getByRole('button', { name: '注销账号…' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/15 天冷静期/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '发送验证码' }))
    await waitFor(() =>
      expect(endpointsMock.authApi.sendMeCode).toHaveBeenCalledWith('account_delete'),
    )
    expect(
      await within(dialog).findByText(/注销验证码已发送至 t\*\*\*@example\.com，5 分钟内有效/),
    ).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText('注销验证码'), '123456')
    await user.click(within(dialog).getByRole('button', { name: '确认注销账号' }))
    expect(
      within(dialog).getByText('请先勾选确认已了解注销冷静期及数据删除范围'),
    ).toBeInTheDocument()
    expect(endpointsMock.authApi.requestAccountDeletion).not.toHaveBeenCalled()

    await user.click(within(dialog).getByLabelText(/我已了解注销冷静期及数据删除范围/))
    await user.click(within(dialog).getByRole('button', { name: '确认注销账号' }))

    await waitFor(() =>
      expect(endpointsMock.authApi.requestAccountDeletion).toHaveBeenCalledWith('123456'),
    )
    expect(authDouble.clearSession).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('登录页')).toBeInTheDocument()
    expect(screen.getByTestId('login-state')).toHaveTextContent('deletionSubmittedDueAt')
    expect(screen.getByTestId('login-state')).toHaveTextContent('2027-01-08T00:00:00.000Z')
  })
})
