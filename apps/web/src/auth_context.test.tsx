// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { AuthProvider, RequireAuth, RequirePendingDeletion, useAuth } from './auth_context'
import { testUser } from './test/test_fixtures'

const pendingUser = {
  ...testUser,
  status: 'pending_deletion' as const,
  deletion_due_at: '2027-01-08T00:00:00.000Z',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installFetch(options: {
  refreshStatus?: number
  me?: typeof testUser | typeof pendingUser
  logout?: () => Response
}) {
  let refreshCount = 0
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    if (url.endsWith('/v1/auth/refresh')) {
      refreshCount += 1
      if (options.refreshStatus && options.refreshStatus !== 200) {
        return json(
          { error: { code: 'UNAUTHENTICATED', message: '请先登录', request_id: 'r1' } },
          options.refreshStatus,
        )
      }
      if (refreshCount > 1 && options.refreshStatus === 200) {
        return json({ access_token: 'access-token' }, 200)
      }
      return json({ access_token: 'access-token' }, 200)
    }
    if (url.endsWith('/v1/me')) {
      if (options.me) return json(options.me, 200)
      return json(
        { error: { code: 'UNAUTHENTICATED', message: '请先登录', request_id: 'r2' } },
        401,
      )
    }
    if (url.endsWith('/v1/auth/logout')) {
      return options.logout ? options.logout() : new Response(null, { status: 204 })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function LogoutProbe() {
  const { status, user, logout } = useAuth()
  const [result, setResult] = useState('')
  return (
    <div>
      <span data-testid="auth-status">{status}</span>
      <span data-testid="auth-user">{user?.email_masked ?? 'none'}</span>
      <span data-testid="logout-result">{result}</span>
      <button
        type="button"
        onClick={() => {
          void logout().then(
            () => setResult('ok'),
            () => setResult('failed'),
          )
        }}
      >
        退出登录
      </button>
    </div>
  )
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{location.pathname + location.search}</div>
}

function DeletionProbe() {
  const { clearSession } = useAuth()
  const navigate = useNavigate()
  return (
    <div>
      <div>设置页</div>
      <button
        type="button"
        onClick={() =>
          clearSession({
            beforeClear: () =>
              navigate('/login', {
                replace: true,
                state: { deletionSubmittedDueAt: '2027-01-08T00:00:00.000Z' },
              }),
          })
        }
      >
        提交注销
      </button>
    </div>
  )
}

function LoginStateProbe() {
  const location = useLocation()
  return (
    <div>
      <div>登录页</div>
      <div data-testid="login-location">{location.pathname + location.search}</div>
      <div data-testid="login-state">{JSON.stringify(location.state)}</div>
    </div>
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('AuthProvider and route guards', () => {
  it('keeps the session on logout failure and clears only after 401 session expiry', async () => {
    let logoutResponse: () => Response = () => new Response(null, { status: 500 })
    installFetch({
      me: testUser,
      logout: () => logoutResponse(),
    })
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <LogoutProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    await waitFor(() =>
      expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated'),
    )
    expect(screen.getByTestId('auth-user')).toHaveTextContent('t***@example.com')

    await user.click(screen.getByRole('button', { name: '退出登录' }))
    await waitFor(() => expect(screen.getByTestId('logout-result')).toHaveTextContent('failed'))
    expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated')
    expect(screen.getByTestId('auth-user')).toHaveTextContent('t***@example.com')

    logoutResponse = () =>
      json({ error: { code: 'UNAUTHENTICATED', message: '请先登录', request_id: 'r3' } }, 401)
    await user.click(screen.getByRole('button', { name: '退出登录' }))
    await waitFor(() => expect(screen.getByTestId('logout-result')).toHaveTextContent('ok'))
    expect(screen.getByTestId('auth-status')).toHaveTextContent('anonymous')
    expect(screen.getByTestId('auth-user')).toHaveTextContent('none')
  })

  it('routes pending-deletion users from business pages to the dedicated pending page', async () => {
    installFetch({ me: pendingUser })
    render(
      <MemoryRouter initialEntries={['/workspace']}>
        <AuthProvider>
          <Routes>
            <Route
              path="/workspace"
              element={
                <RequireAuth>
                  <div>业务页</div>
                </RequireAuth>
              }
            />
            <Route
              path="/account/pending-deletion"
              element={
                <RequirePendingDeletion>
                  <div>冷静期页</div>
                </RequirePendingDeletion>
              }
            />
          </Routes>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByText('冷静期页')).toBeInTheDocument()
    expect(screen.queryByText('业务页')).not.toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/account/pending-deletion')
  })

  it('redirects active users away from the pending page and anonymous users to login with next', async () => {
    installFetch({ me: testUser })
    render(
      <MemoryRouter initialEntries={['/account/pending-deletion']}>
        <AuthProvider>
          <Routes>
            <Route path="/chat" element={<div>对话首页</div>} />
            <Route
              path="/account/pending-deletion"
              element={
                <RequirePendingDeletion>
                  <div>冷静期页</div>
                </RequirePendingDeletion>
              }
            />
          </Routes>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByText('对话首页')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/chat')
    cleanup()

    installFetch({ refreshStatus: 401 })
    render(
      <MemoryRouter initialEntries={['/settings?tab=account']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<div>登录页</div>} />
            <Route
              path="/settings"
              element={
                <RequireAuth>
                  <div>设置页</div>
                </RequireAuth>
              }
            />
          </Routes>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByText('登录页')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/login?next=%2Fsettings%3Ftab%3Daccount',
    )
  })

  it('navigates to the intentional login destination when clearing a session from a protected route', async () => {
    installFetch({ me: testUser })
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AuthProvider>
          <Routes>
            <Route
              path="/settings"
              element={
                <RequireAuth>
                  <DeletionProbe />
                </RequireAuth>
              }
            />
            <Route path="/login" element={<LoginStateProbe />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByText('设置页')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '提交注销' }))
    expect(await screen.findByText('登录页')).toBeInTheDocument()
    expect(screen.getByTestId('login-location')).toHaveTextContent(/^\/login$/)
    expect(screen.getByTestId('login-state')).toHaveTextContent('deletionSubmittedDueAt')
  })
})
