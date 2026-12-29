import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../../auth_context'
import { chatApi, kbApi, settingsApi, todosApi } from '../../api/endpoints'
import { SidebarConversations } from '../../features/chat/sidebar_conversations'
import { applyTheme } from '../../lib/theme'
import { useLogoutFlow } from '../../lib/logout'
import { BRAND_NAME, BRAND_MARK_SIZES } from '../../lib/brand'
import { BrandMark } from '../ui/brand_mark'
import { cn } from '../../lib/cn'
import { FloatingPanel } from '../ui/floating_panel'
import { Icon, type IconName } from '../ui/icon'
import styles from './app_shell.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
import { useMediaQuery } from '../../lib/use_media_query'

interface NavItem {
  to: string
  label: string
  icon: IconName
}

const NAV_ITEMS: NavItem[] = [
  { to: '/workspace', label: '我的工作', icon: 'workspace' },
  { to: '/agents', label: '我的智能体', icon: 'agents' },
  { to: '/knowledge', label: '知识库', icon: 'knowledge' },
  { to: '/resources', label: '资源库', icon: 'resources' },
  { to: '/models', label: '模型服务', icon: 'models' },
]

interface RouteTitle {
  title: string
  parent?: string
}

export function routeTitle(pathname: string): RouteTitle {
  if (pathname === '/chat' || pathname.startsWith('/chat/')) return { title: '对话' }
  if (pathname.startsWith('/workspace/projects/')) return { title: '项目详情', parent: '我的工作' }
  if (pathname.startsWith('/workspace')) return { title: '我的工作' }
  if (pathname.startsWith('/agents/')) return { title: '智能体详情', parent: '我的智能体' }
  if (pathname.startsWith('/agents')) return { title: '我的智能体' }
  if (pathname.startsWith('/knowledge/')) return { title: '知识库' }
  if (pathname.startsWith('/knowledge')) return { title: '知识库' }
  if (pathname.startsWith('/resources')) return { title: '资源库' }
  if (pathname.startsWith('/models')) return { title: '模型服务' }
  if (pathname.startsWith('/usage')) return { title: '用量统计' }
  if (pathname.startsWith('/notifications')) return { title: '消息中心' }
  if (pathname.startsWith('/settings/audit')) return { title: '操作记录', parent: '系统设置' }
  if (pathname.startsWith('/settings')) return { title: '系统设置' }
  return { title: '我的工作' }
}

function isNavActive(pathname: string, to: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`)
}

/**
 * 容器化试点路由（P3）：只有这些页面的内容区成为 `@container page` 的查询容器，
 * 页面按「自己实际拿到的宽度」换档；其余页面继续按窗口三档，视觉零变化。
 * 与 `container_query_guard` 的试点清单必须保持一致。
 */
const PAGE_CONTAINER_ROUTES = ['/knowledge', '/usage']

export function usesPageContainer(pathname: string): boolean {
  return PAGE_CONTAINER_ROUTES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem('agentstudio.sidebar_collapsed') === '1'
  } catch {
    return false
  }
}

export function AppShell() {
  const { user } = useAuth()
  const location = useLocation()
  const mainRef = useRef<HTMLElement>(null)
  const userPopRef = useRef<HTMLDivElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null)
  const { loggingOut, handleLogout } = useLogoutFlow()
  const [collapsed, setCollapsed] = useState(readCollapsed)
  // 与 app_shell.module.css 的移动断点保持一致：窄屏下侧栏是覆盖抽屉，不是可折叠的常驻列。
  const isCompact = useMediaQuery('(max-width: 1023px)')
  const [mobileOpen, setMobileOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  const settingsQuery = useQuery({
    queryKey: ['settings', user?.id],
    queryFn: settingsApi.get,
    enabled: Boolean(user),
    staleTime: 30_000,
    retry: 1,
  })

  useEffect(() => {
    if (settingsQuery.data?.theme) applyTheme(settingsQuery.data.theme)
  }, [settingsQuery.data?.theme])

  const todosQuery = useQuery({
    queryKey: ['todos', 'list', { scope: 'all' }],
    queryFn: () => todosApi.list({ scope: 'all' }),
    enabled: Boolean(user),
    retry: false,
  })
  const openTodoCount = (todosQuery.data?.items ?? []).filter(
    (todo) => todo.status !== 'done',
  ).length

  const unreadQuery = useQuery({
    queryKey: ['notifications', 'unread', user?.id],
    queryFn: settingsApi.unreadCount,
    enabled: Boolean(user),
    retry: false,
    refetchInterval: 60_000,
  })
  const unread = unreadQuery.data?.count ?? 0

  const chatId = location.pathname.startsWith('/chat/')
    ? decodeURIComponent(location.pathname.slice('/chat/'.length))
    : null
  const conversationTitleQuery = useQuery({
    queryKey: ['chat-conversation', chatId],
    queryFn: () => chatApi.getConversation(chatId!),
    enabled: Boolean(user && chatId),
    retry: false,
    staleTime: 10_000,
  })
  const kbId = location.pathname.startsWith('/knowledge/')
    ? decodeURIComponent(location.pathname.slice('/knowledge/'.length).split('/')[0] || '')
    : null
  const kbTitleQuery = useQuery({
    queryKey: ['kb', 'detail', kbId],
    queryFn: () => kbApi.get(kbId!),
    enabled: Boolean(user && kbId),
    retry: false,
    staleTime: 10_000,
  })
  const meta = useMemo<RouteTitle>(() => {
    if (chatId) return { title: conversationTitleQuery.data?.title || '对话' }
    if (kbId) {
      const name = kbTitleQuery.data?.name
      return name ? { parent: '知识库', title: name } : { title: '知识库' }
    }
    return routeTitle(location.pathname)
  }, [chatId, conversationTitleQuery.data?.title, kbId, kbTitleQuery.data?.name, location.pathname])

  useEffect(() => {
    document.title = `${meta.title} · AgentStudio`
    const timer = window.setTimeout(() => mainRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [location.pathname, meta.title])

  useEffect(() => {
    setMobileOpen(false)
    setMenuOpen(false)
  }, [location.pathname, location.search])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (userPopRef.current?.contains(target)) return
      if (menuButtonRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false)
        mobileMenuButtonRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current
      try {
        window.localStorage.setItem('agentstudio.sidebar_collapsed', next ? '1' : '0')
      } catch {
        // storage may be unavailable
      }
      return next
    })
  }

  /**
   * 侧栏开关只有一颗逻辑，图标随状态镜像（口径与原型 2026-12-28 一致）：
   * 桌面在「收起 ↔ 展开」之间切 panel-left / panel-right；
   * 窄屏抽屉在「打开 ↔ 关闭」之间切 panel-right / panel-left-close。
   */
  const sidebarToggle = useMemo(() => {
    if (isCompact) {
      return mobileOpen
        ? { icon: 'panel-left-close' as IconName, label: '关闭导航', expanded: true }
        : { icon: 'panel-right' as IconName, label: '打开导航', expanded: false }
    }
    return collapsed
      ? { icon: 'panel-right' as IconName, label: '展开侧边栏', expanded: false }
      : { icon: 'panel-left' as IconName, label: '收起侧边栏', expanded: true }
  }, [isCompact, mobileOpen, collapsed])

  const toggleSidebar = () => {
    if (isCompact) {
      const closing = mobileOpen
      setMobileOpen(!mobileOpen)
      if (closing) mobileMenuButtonRef.current?.focus()
      return
    }
    toggleCollapsed()
  }

  return (
    <div className={styles.shell}>
      <a className="skip-link" href="#main-content">
        跳至主内容
      </a>
      {mobileOpen && (
        <button
          type="button"
          className={styles.scrim}
          aria-label="关闭导航菜单"
          onClick={() => {
            setMobileOpen(false)
            mobileMenuButtonRef.current?.focus()
          }}
        />
      )}
      <aside
        id="app-sidebar"
        aria-label="侧栏"
        className={cn(
          styles.sidebar,
          collapsed && styles.sidebarCollapsed,
          mobileOpen && styles.sidebarMobileOpen,
        )}
      >
        <div className={styles.sideHead}>
          <NavLink to="/chat" className={styles.brand} aria-label={`${BRAND_NAME} 对话首页`}>
            <BrandMark size={BRAND_MARK_SIZES.base} className={styles.brandWordmark} />
          </NavLink>
          {/* 侧栏头常驻开关：桌面展开态进「收起」、折叠态进「展开」；窄屏随抽屉开合镜像。 */}
          <button
            type="button"
            className={styles.collapseBtn}
            aria-label={sidebarToggle.label}
            title={sidebarToggle.label}
            aria-expanded={sidebarToggle.expanded}
            aria-controls="app-sidebar"
            onClick={toggleSidebar}
          >
            <Icon name={sidebarToggle.icon} size={ICON_SIZE.lg} />
          </button>
        </div>

        <div className={styles.newChatWrap}>
          <NavLink to="/chat" className={styles.newChatBtn} title="新建对话" aria-label="新建对话">
            <Icon name="chat" size={ICON_SIZE.md} />
            <span className={styles.newChatLabel}>新建对话</span>
          </NavLink>
        </div>

        <div className={styles.sideScroll}>
          <nav aria-label="主导航">
            <ul className={styles.navList}>
              {NAV_ITEMS.map((item) => {
                const active = isNavActive(location.pathname, item.to)
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      title={
                        item.to === '/workspace' && openTodoCount > 0
                          ? `${item.label} · 未完成待办 ${openTodoCount} 项`
                          : item.label
                      }
                      aria-current={active ? 'page' : undefined}
                      className={cn(styles.navItem, active && styles.navItemActive)}
                    >
                      <Icon name={item.icon} size={ICON_SIZE.md} />
                      <span className={styles.navLabel}>{item.label}</span>
                      {item.to === '/workspace' && openTodoCount > 0 && (
                        <>
                          <span className={styles.navCount}>
                            {openTodoCount > 99 ? '99+' : openTodoCount}
                          </span>
                          <span className="sr-only"> 未完成待办 {openTodoCount} 项</span>
                        </>
                      )}
                    </NavLink>
                  </li>
                )
              })}
            </ul>
          </nav>
          <SidebarConversations
            collapsed={collapsed}
            onRequestCloseMobile={() => setMobileOpen(false)}
          />
        </div>

        <div className={styles.sideBottom}>
          <NavLink
            to="/notifications"
            title="消息中心"
            aria-current={location.pathname.startsWith('/notifications') ? 'page' : undefined}
            className={cn(
              styles.navItem,
              location.pathname.startsWith('/notifications') && styles.navItemActive,
            )}
          >
            <Icon name="bell" size={ICON_SIZE.md} />
            <span className={styles.navLabel}>消息中心</span>
            {unread > 0 && (
              <>
                <span className={styles.navCount}>{unread > 99 ? '99+' : unread}</span>
                <span className="sr-only"> 条未读消息</span>
              </>
            )}
          </NavLink>

          <div className={styles.userArea}>
            <FloatingPanel
              open={menuOpen}
              anchorRef={menuButtonRef}
              panelRef={userPopRef}
              className={styles.userPop}
              side="top"
              align="start"
              gap={8}
              matchAnchorWidth
              label="用户菜单"
              onClose={() => setMenuOpen(false)}
            >
              <NavLink to="/usage" role="menuitem" className={styles.popItem}>
                <Icon name="chart" size={ICON_SIZE.md} />
                <span>用量统计</span>
              </NavLink>
              <NavLink to="/settings" role="menuitem" className={styles.popItem}>
                <Icon name="settings" size={ICON_SIZE.md} />
                <span>系统设置</span>
              </NavLink>
              <NavLink to="/settings#settings-account" role="menuitem" className={styles.popItem}>
                <Icon name="info" size={ICON_SIZE.md} />
                <span>账号与帮助</span>
              </NavLink>
              <div className={styles.popDivider} role="separator" />
              <button
                type="button"
                role="menuitem"
                className={styles.popItem}
                onClick={() => void handleLogout()}
                disabled={loggingOut}
              >
                <Icon name="logout" size={ICON_SIZE.md} />
                <span>{loggingOut ? '退出中…' : '退出登录'}</span>
              </button>
            </FloatingPanel>
            <button
              ref={menuButtonRef}
              type="button"
              className={styles.userBtn}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span className={styles.userLeft}>
                <span
                  className={styles.avatar}
                  aria-hidden="true"
                  data-initial={(user?.email_masked?.[0] ?? 'A').toUpperCase()}
                />
                <span className={styles.userMeta}>
                  <span className={styles.userName}>{user?.email_masked ?? '当前账号'}</span>
                  <span className={styles.userStatus}>
                    <span className={styles.statusDot} aria-hidden="true" />
                    已登录
                  </span>
                </span>
              </span>
              <Icon name="chevron-down" size={ICON_SIZE.md} />
              <span className="sr-only">，打开用户菜单</span>
            </button>
          </div>
        </div>
      </aside>

      <div className={styles.mainCol}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeft}>
            {/* 窄屏专用同一颗逻辑的第二实例：抽屉打开后侧栏被抽屉盖住时，顶栏这颗仍是出口。 */}
            {isCompact && (
              <button
                ref={mobileMenuButtonRef}
                type="button"
                className={styles.navToggle}
                aria-label={sidebarToggle.label}
                title={sidebarToggle.label}
                aria-controls="app-sidebar"
                aria-expanded={sidebarToggle.expanded}
                onClick={toggleSidebar}
              >
                <Icon name={sidebarToggle.icon} size={ICON_SIZE.lg} />
              </button>
            )}
            <div className={styles.headerTitle}>
              {meta.parent && (
                <>
                  <span className={styles.headerParent}>{meta.parent}</span>
                  <span className={styles.headerSlash} aria-hidden="true">
                    /
                  </span>
                </>
              )}
              <span>{meta.title}</span>
            </div>
          </div>
          <div className={styles.headerRight} />
        </header>
        <main
          id="main-content"
          tabIndex={-1}
          ref={mainRef}
          className={cn(
            styles.main,
            (location.pathname === '/chat' || location.pathname.startsWith('/chat/')) &&
              styles.mainChat,
          )}
        >
          <div
            className={styles.content}
            data-container={usesPageContainer(location.pathname) ? 'page' : undefined}
          >
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  )
}

export function ShellPlaceholder({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description: string
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className={styles.placeholder}>
      <div className={styles.pageHead}>
        <div>
          <h1 className={styles.pageTitle}>{title}</h1>
          <p className={styles.pageDesc}>{description}</p>
        </div>
        {actions && <div className={styles.pageHeadActions}>{actions}</div>}
      </div>
      {children}
    </div>
  )
}
