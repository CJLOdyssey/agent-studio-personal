// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ToastProvider } from '../ui/toast'
import { AppShell } from './app_shell'
import { settingsApi, todosApi } from '../../api/endpoints'
import { defaultSettings, testUser } from '../../test/test_fixtures'

const authMock = vi.hoisted(() => ({
  logout: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../auth_context', () => ({
  useAuth: () => ({
    status: 'authenticated',
    user: testUser,
    completeLogin: vi.fn(),
    logout: authMock.logout,
  }),
}))

vi.mock('../../api/endpoints', () => ({
  chatApi: {
    listConversations: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
    getConversation: vi.fn(),
    renameConversation: vi.fn(),
    deleteConversation: vi.fn(),
  },
  todosApi: {
    list: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
  },
  settingsApi: {
    get: vi.fn(),
    patch: vi.fn(),
    reset: vi.fn(),
    usageSummary: vi.fn(),
    unreadCount: vi.fn(),
  },
}))

const getSettings = vi.mocked(settingsApi.get)
const unreadCount = vi.mocked(settingsApi.unreadCount)
const listTodos = vi.mocked(todosApi.list)

function renderShell() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/models?tab=providers']}>
          <Routes>
            <Route path="/login" element={<div>登录页路由</div>} />
            <Route element={<AppShell />}>
              <Route path="/chat" element={<div>对话子页</div>} />
              <Route path="/workspace" element={<div>工作子页</div>} />
              <Route path="/agents" element={<div>智能体子页</div>} />
              <Route path="/knowledge" element={<div>知识库子页</div>} />
              <Route path="/resources" element={<div>资源库子页</div>} />
              <Route path="/models" element={<h1>模型服务子页</h1>} />
            </Route>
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
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.themePreference
  getSettings.mockResolvedValue({ ...defaultSettings, theme: 'dark' })
  unreadCount.mockResolvedValue({ count: 2 })
  listTodos.mockResolvedValue({ items: [], next_cursor: null })
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.themePreference
})

describe('AppShell', () => {
  it('renders the fixed navigation, skip link, focusable main landmark and route title', async () => {
    renderShell()

    expect(await screen.findByRole('heading', { name: '模型服务子页' })).toBeInTheDocument()
    const skipLink = screen.getByRole('link', { name: '跳至主内容' })
    expect(skipLink).toHaveAttribute('href', '#main-content')

    const main = document.getElementById('main-content')
    expect(main).not.toBeNull()
    expect(main).toHaveAttribute('tabindex', '-1')
    await waitFor(() => expect(main).toHaveFocus())
    expect(document.title).toBe('模型服务 · AgentStudio')

    const nav = screen.getByRole('navigation', { name: '主导航' })
    const links = within(nav).getAllByRole('link')
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      '我的工作',
      '我的智能体',
      '知识库',
      '资源库',
      '模型服务',
    ])
    expect(within(nav).getByRole('link', { name: '模型服务' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(within(nav).getByRole('link', { name: '我的工作' })).not.toHaveAttribute('aria-current')

    const notifications = screen.getByRole('link', { name: /消息中心2条未读消息/ })
    expect(within(notifications).getByText('2')).toBeInTheDocument()
  })

  it('shows the unfinished todo badge on workspace navigation and caps it at 99+', async () => {
    const openTodo = (index: number) => ({
      id: `todo-${index}`,
      title: `待办 ${index}`,
      priority: 'medium' as const,
      repeat: 'none' as const,
      status: 'todo' as const,
      version: 1,
    })
    listTodos.mockResolvedValue({
      items: Array.from({ length: 105 }, (_, i) => openTodo(i)),
      next_cursor: null,
    })
    renderShell()

    const nav = await screen.findByRole('navigation', { name: '主导航' })
    const workspace = await within(nav).findByRole('link', {
      name: /我的工作99\+未完成待办 105 项/,
    })
    expect(workspace).toHaveTextContent('我的工作')
    expect(within(workspace).getByText('99+')).toBeInTheDocument()
  })

  it('syncs the theme preference from account settings and allows collapse/drawer toggles', async () => {
    const user = userEvent.setup()
    renderShell()

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('dark')
      expect(document.documentElement.dataset.themePreference).toBe('dark')
    })
    expect(window.localStorage.getItem('agentstudio.theme')).toBe('dark')

    const collapseButton = screen.getByRole('button', { name: '收起侧栏' })
    expect(collapseButton).toHaveAttribute('aria-expanded', 'true')
    await user.click(collapseButton)
    const expandButton = screen.getByRole('button', { name: '展开侧栏' })
    expect(expandButton).toHaveAttribute('aria-pressed', 'true')
    expect(expandButton).toHaveAttribute('aria-controls', 'app-sidebar')
    expect(window.localStorage.getItem('agentstudio.sidebar_collapsed')).toBe('1')
    await user.click(expandButton)
    expect(screen.getByRole('button', { name: '收起侧栏' })).toBeInTheDocument()
    expect(window.localStorage.getItem('agentstudio.sidebar_collapsed')).toBe('0')
  })

  it('keeps one sidebar toggle on compact widths and drops the hamburger', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('max-width: 1023px'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
    renderShell()

    const toggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: '展开侧栏' })).not.toBeInTheDocument()
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: '关闭导航菜单' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '关闭导航菜单' }))
    expect(screen.queryByRole('button', { name: '关闭导航菜单' })).not.toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    vi.unstubAllGlobals()
  })

  it('opens the user menu and logs out back to the login route', async () => {
    const user = userEvent.setup()
    renderShell()

    const userButton = await screen.findByRole('button', {
      name: /t\*\*\*@example\.com已登录，打开用户菜单/,
    })
    expect(userButton).toHaveAttribute('aria-expanded', 'false')
    await user.click(userButton)
    expect(userButton).toHaveAttribute('aria-expanded', 'true')

    const menu = screen.getByRole('menu', { name: '用户菜单' })
    expect(within(menu).getByRole('menuitem', { name: '用量统计' })).toHaveAttribute(
      'href',
      '/usage',
    )
    expect(within(menu).getByRole('menuitem', { name: '系统设置' })).toHaveAttribute(
      'href',
      '/settings',
    )
    expect(within(menu).getByRole('menuitem', { name: '账号与帮助' })).toHaveAttribute(
      'href',
      '/settings#settings-account',
    )

    await user.click(within(menu).getByRole('menuitem', { name: '退出登录' }))
    await waitFor(() => expect(authMock.logout).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('登录页路由')).toBeInTheDocument()
    // One-off success confirmation travels as a short toast, not a persistent banner.
    expect(await screen.findByText('已退出登录')).toBeInTheDocument()
  })

  it('keeps the current page and shows an error toast when logout fails', async () => {
    authMock.logout.mockRejectedValueOnce(new Error('network down'))
    const user = userEvent.setup()
    renderShell()

    const userButton = await screen.findByRole('button', {
      name: /t\*\*\*@example\.com已登录，打开用户菜单/,
    })
    await user.click(userButton)
    await user.click(screen.getByRole('menuitem', { name: '退出登录' }))

    await waitFor(() => expect(authMock.logout).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('退出登录失败：请检查网络后重试')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '模型服务子页' })).toBeInTheDocument()
    expect(screen.queryByText('登录页路由')).not.toBeInTheDocument()
  })
})
