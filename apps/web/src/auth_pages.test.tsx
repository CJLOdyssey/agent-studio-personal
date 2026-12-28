// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { LoginPage } from './pages/login_page'
import { CodeLoginPage } from './pages/code_login_page'
import { RegisterPage } from './pages/register_page'
import { ResetPasswordPage } from './pages/reset_password_page'
import { LegalPage } from './pages/legal_page'
import { BRAND_WORDMARK } from './lib/brand'
import { testUser } from './test/test_fixtures'
import { endpointsMock } from './test/endpoints_double'
import { authDouble } from './test/auth_context_double'
import { resetEndpointsMock } from './test/endpoints_double'
import { resetAuthDouble } from './test/auth_context_double'

vi.mock('./auth_context', async () => {
  const { authDouble } = await import('./test/auth_context_double')
  return { useAuth: () => authDouble, LoadingScreen: () => null }
})

vi.mock('./api/endpoints', async () => {
  const { endpointsMock } = await import('./test/endpoints_double')
  return endpointsMock
})

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{location.pathname + location.search}</div>
}

function renderApp(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login/code" element={<CodeLoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/legal/:document" element={<LegalPage />} />
        <Route path="/chat" element={<div>对话首页</div>} />
        <Route path="/workspace" element={<div>工作台目标页</div>} />
        <Route path="/account/pending-deletion" element={<div>冷静期页</div>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
  vi.clearAllMocks()
  authDouble.status = 'anonymous'
  authDouble.user = null
  endpointsMock.authApi.sendCode.mockResolvedValue({ expires_in: 300, retry_after: 60 })
  endpointsMock.authApi.loginWithPassword.mockResolvedValue({
    access_token: 'access-token',
    token_type: 'bearer',
    expires_in: 900,
    user: testUser,
  })
  endpointsMock.authApi.codeLogin.mockResolvedValue({
    access_token: 'access-token',
    token_type: 'bearer',
    expires_in: 900,
    user: testUser,
  })
  endpointsMock.authApi.register.mockResolvedValue({ user: testUser })
  endpointsMock.authApi.verifyPasswordResetCode.mockResolvedValue({
    reset_token: 'reset-token',
    expires_in: 600,
  })
  endpointsMock.authApi.confirmPasswordReset.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
})

describe('password login page', () => {
  it('validates fields and consent, shows all three legal links, and submits password login', async () => {
    const user = userEvent.setup()
    renderApp('/login?next=%2Fworkspace%3Ftab%3Dmine')

    // 品牌是验收位图字标：可访问名由链接 aria-label 与页面 h1 承担，位图本身
    // 是装饰（alt=""），因此这里断言两张资产都挂上，而不是断言文本节点。
    expect(screen.getByRole('link', { name: 'AgentStudio 登录' })).toBeInTheDocument()
    const assets = document.querySelectorAll('[data-brand-lockup] img[data-brand-asset]')
    expect(assets).toHaveLength(2)
    expect(assets[0]).toHaveAttribute('src', BRAND_WORDMARK.light.src)
    expect(assets[1]).toHaveAttribute('src', BRAND_WORDMARK.dark.src)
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

    await user.click(screen.getByRole('button', { name: '登录' }))
    expect(screen.getByText('请输入邮箱地址')).toBeInTheDocument()
    expect(screen.getByText('请输入密码')).toBeInTheDocument()
    expect(screen.getByText('请先阅读并同意相关协议')).toBeInTheDocument()
    expect(endpointsMock.authApi.loginWithPassword).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('邮箱地址'), 'User@Example.com ')
    await user.type(screen.getByLabelText('密码'), 'Passw0rd!')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() =>
      expect(endpointsMock.authApi.loginWithPassword).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'Passw0rd!',
        agree_terms: true,
        terms_version: '2026-12-01',
        privacy_version: '2026-12-01',
        ai_notice_version: '2026-12-01',
      }),
    )
    expect(authDouble.completeLogin).toHaveBeenCalledWith(testUser)
    expect(await screen.findByText('工作台目标页')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/workspace?tab=mine')
  })

  it('routes pending-deletion users to the pending page after login', async () => {
    const pendingUser = {
      ...testUser,
      status: 'pending_deletion' as const,
      deletion_due_at: '2027-01-08T00:00:00.000Z',
    }
    endpointsMock.authApi.loginWithPassword.mockResolvedValue({
      access_token: 'access-token',
      token_type: 'bearer',
      expires_in: 900,
      user: pendingUser,
    })
    const user = userEvent.setup()
    renderApp('/login?next=%2Fworkspace')

    await user.type(screen.getByLabelText('邮箱地址'), 'user@example.com')
    await user.type(screen.getByLabelText('密码'), 'Passw0rd!')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: '登录' }))

    expect(await screen.findByText('冷静期页')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/account/pending-deletion')
  })
})

describe('email code login page', () => {
  it('sends a login-purpose code and logs in with the code', async () => {
    const user = userEvent.setup()
    renderApp('/login/code?next=%2Fworkspace')

    await user.type(screen.getByLabelText('邮箱地址'), 'code@example.com')
    await user.click(screen.getByRole('button', { name: '发送验证码' }))
    await waitFor(() =>
      expect(endpointsMock.authApi.sendCode).toHaveBeenCalledWith({
        email: 'code@example.com',
        purpose: 'login',
      }),
    )
    expect(
      await screen.findByText(/验证码已发送至 c\*\*\*@example\.com，5 分钟内有效/),
    ).toBeInTheDocument()

    await user.type(screen.getByLabelText('验证码'), '123456')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() =>
      expect(endpointsMock.authApi.codeLogin).toHaveBeenCalledWith({
        email: 'code@example.com',
        code: '123456',
        agree_terms: true,
        terms_version: '2026-12-01',
        privacy_version: '2026-12-01',
        ai_notice_version: '2026-12-01',
      }),
    )
    expect(await screen.findByText('工作台目标页')).toBeInTheDocument()
  })
})

describe('register page', () => {
  it('validates local password before calling the API and returns to login with the email in state', async () => {
    const user = userEvent.setup()
    renderApp('/register?next=%2Fchat')

    await user.type(screen.getByLabelText('邮箱地址'), 'new@example.com')
    await user.type(screen.getByLabelText('密码'), 'short')
    await user.type(screen.getByLabelText('确认密码'), 'short')
    await user.type(screen.getByLabelText('验证码'), '123456')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: '注册' }))
    expect(screen.getByText('密码长度在 8 到 50 位之间')).toBeInTheDocument()
    expect(endpointsMock.authApi.register).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText('密码'))
    await user.type(screen.getByLabelText('密码'), 'Passw0rd!')
    await user.clear(screen.getByLabelText('确认密码'))
    await user.type(screen.getByLabelText('确认密码'), 'Passw0rd!')
    await user.click(screen.getByRole('button', { name: '发送验证码' }))
    await waitFor(() =>
      expect(endpointsMock.authApi.sendCode).toHaveBeenCalledWith({
        email: 'new@example.com',
        purpose: 'register',
      }),
    )
    await user.click(screen.getByRole('button', { name: '注册' }))

    await waitFor(() =>
      expect(endpointsMock.authApi.register).toHaveBeenCalledWith({
        email: 'new@example.com',
        password: 'Passw0rd!',
        code: '123456',
        agree_terms: true,
        terms_version: '2026-12-01',
        privacy_version: '2026-12-01',
        ai_notice_version: '2026-12-01',
      }),
    )
    expect(await screen.findByText(/注册成功，请输入密码登录/)).toBeInTheDocument()
    expect(screen.getByLabelText('邮箱地址')).toHaveValue('new@example.com')
    expect(screen.getByTestId('location')).toHaveTextContent('/login')
  })
})

describe('reset password page', () => {
  it('sends a password_reset code, keeps the reset token in memory, and confirms the new password', async () => {
    const user = userEvent.setup()
    renderApp('/reset-password?next=%2Fworkspace')

    await user.type(screen.getByLabelText('注册邮箱'), 'user@example.com')
    await user.click(screen.getByRole('button', { name: '发送验证码' }))
    await waitFor(() =>
      expect(endpointsMock.authApi.sendCode).toHaveBeenCalledWith({
        email: 'user@example.com',
        purpose: 'password_reset',
      }),
    )
    expect(
      await screen.findByText(/如果 u\*\*\*@example\.com 已注册，验证码已发送，5 分钟内有效/),
    ).toBeInTheDocument()

    await user.type(screen.getByLabelText('验证码'), '654321')
    await user.click(screen.getByRole('button', { name: '下一步' }))
    await waitFor(() =>
      expect(endpointsMock.authApi.verifyPasswordResetCode).toHaveBeenCalledWith({
        email: 'user@example.com',
        code: '654321',
      }),
    )
    expect(await screen.findByRole('heading', { name: '设置新密码' })).toBeInTheDocument()

    await user.type(screen.getByLabelText('新密码'), 'short')
    await user.type(screen.getByLabelText('确认新密码'), 'short')
    await user.click(screen.getByRole('button', { name: '完成重置' }))
    expect(screen.getByText('密码长度在 8 到 50 位之间')).toBeInTheDocument()
    expect(endpointsMock.authApi.confirmPasswordReset).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText('新密码'))
    await user.type(screen.getByLabelText('新密码'), 'NewPassw0rd!')
    await user.clear(screen.getByLabelText('确认新密码'))
    await user.type(screen.getByLabelText('确认新密码'), 'NewPassw0rd!')
    await user.click(screen.getByRole('button', { name: '完成重置' }))

    await waitFor(() =>
      expect(endpointsMock.authApi.confirmPasswordReset).toHaveBeenCalledWith({
        reset_token: 'reset-token',
        new_password: 'NewPassw0rd!',
      }),
    )
    expect(await screen.findByText(/密码已重置，请使用新密码登录/)).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/login')
    expect(screen.getByTestId('location')).not.toHaveTextContent('reset-token')
  })
})

describe('legal pages', () => {
  it('renders the AI notice document from a public link', () => {
    renderApp('/legal/ai-notice')
    expect(screen.getByRole('heading', { name: 'AI 生成内容说明' })).toBeInTheDocument()
    expect(screen.getByText(/工具调用与人工确认/)).toBeInTheDocument()
  })
})
