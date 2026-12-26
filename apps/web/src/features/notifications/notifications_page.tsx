import { useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { notificationsApi, type NotificationItem } from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { Icon, type IconName } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { isApiError } from '../../lib/errors'
import styles from './notifications_page.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'

type NotificationFilter = 'all' | 'unread' | 'success' | 'info' | 'warning' | 'danger'

const FILTERS: Array<{ value: NotificationFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unread', label: '未读' },
  { value: 'success', label: '成功' },
  { value: 'info', label: '信息' },
  { value: 'warning', label: '提醒' },
  { value: 'danger', label: '危险' },
]

const EMPTY_COPY: Record<NotificationFilter, { title: string; description: string }> = {
  all: {
    title: '暂无消息',
    description: '预算提醒、定时任务运行结果与系统通知会显示在这里。',
  },
  unread: { title: '没有未读消息', description: '所有消息都已处理完毕。' },
  success: { title: '暂无成功消息', description: '成功完成的通知会显示在这里。' },
  info: { title: '暂无信息消息', description: '一般信息通知会显示在这里。' },
  warning: { title: '暂无提醒消息', description: '预算达到 80% 等提醒会显示在这里。' },
  danger: { title: '暂无危险消息', description: '任务失败或预算硬限等严重通知会显示在这里。' },
}

const TYPE_META: Record<
  NotificationItem['type'],
  { label: string; icon: IconName; className?: string }
> = {
  success: { label: '成功', icon: 'check', className: styles.toneSuccess },
  info: { label: '信息', icon: 'info', className: styles.toneInfo },
  warning: { label: '提醒', icon: 'alert', className: styles.toneWarning },
  danger: { label: '危险', icon: 'alert', className: styles.toneDanger },
}

function linkString(link: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = link?.[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function notificationRoute(link: Record<string, unknown> | null | undefined): string | null {
  if (!link) return null
  const view = linkString(link, 'view')
  if (view === 'chat') {
    const id = linkString(link, 'conversation_id')
    return id ? `/chat/${encodeURIComponent(id)}` : null
  }
  if (view === 'usage') return '/usage'
  if (view === 'settings') return '/settings'
  if (view === 'workspace') {
    const tab = linkString(link, 'tab')
    const params = new URLSearchParams()
    if (tab === 'scheduled') {
      params.set('tab', 'scheduled')
      const taskId = linkString(link, 'task_id')
      if (taskId) params.set('task', taskId)
    } else if (tab === 'artifacts') {
      params.set('tab', 'artifacts')
      const artifactId = linkString(link, 'artifact_id')
      if (artifactId) params.set('artifact', artifactId)
    } else if (tab === 'projects') {
      params.set('tab', 'projects')
      const projectId = linkString(link, 'project_id')
      if (projectId) params.set('project', projectId)
    } else if (tab === 'tasks' || tab === 'todos') {
      params.set('tab', 'tasks')
      const todoId = linkString(link, 'todo_id')
      if (todoId) params.set('todo', todoId)
    }
    const query = params.toString()
    return `/workspace${query ? `?${query}` : ''}`
  }
  if (view === 'project') {
    const projectId = linkString(link, 'project_id')
    return projectId
      ? `/workspace?tab=projects&project=${encodeURIComponent(projectId)}`
      : '/workspace?tab=projects'
  }
  if (view === 'knowledge' || view === 'kb') {
    const kbId = linkString(link, 'kb_id')
    return kbId ? `/knowledge/${encodeURIComponent(kbId)}` : '/knowledge'
  }
  return null
}

function errorText(error: unknown): string {
  if (isApiError(error)) return error.message
  return '消息加载失败，请稍后重试'
}

export function NotificationsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [filter, setFilter] = useState<NotificationFilter>('all')
  const [pendingAction, setPendingAction] = useState<string | null>(null)

  const notificationsQuery = useInfiniteQuery({
    queryKey: ['notifications', 'list', filter],
    queryFn: ({ pageParam }) => notificationsApi.list(filter, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 60_000,
  })

  const items = notificationsQuery.data?.pages.flatMap((page) => page.items) ?? []
  const unreadCount = items.filter((item) => item.read_at === null).length

  async function refreshNotifications() {
    await queryClient.invalidateQueries({ queryKey: ['notifications'] })
  }

  async function handleMarkAllRead() {
    if (pendingAction !== null) return
    setPendingAction('all')
    try {
      await notificationsApi.markAllRead()
      await refreshNotifications()
      toast('已将全部消息标为已读', 'success')
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      setPendingAction(null)
    }
  }

  async function handleItemClick(item: NotificationItem) {
    if (pendingAction !== null) return
    setPendingAction(item.id)
    try {
      if (item.read_at === null) {
        await notificationsApi.markRead(item.id).catch(() => undefined)
        await refreshNotifications()
      }
      if (item.target_status === 'deleted') {
        toast('目标已删除', 'info')
        return
      }
      const route = notificationRoute(item.link)
      if (!route) {
        if (item.link?.view) {
          toast('目标已删除', 'info')
        }
        return
      }
      navigate(route)
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <ShellPlaceholder
      title="消息中心"
      description="查看预算提醒、定时任务运行结果与系统通知，点击消息可跳转到对应对象。"
      actions={
        <button
          type="button"
          className={styles.readAllBtn}
          onClick={() => void handleMarkAllRead()}
          disabled={pendingAction !== null || unreadCount === 0}
        >
          <Icon name="check" size={ICON_SIZE.md} />
          {pendingAction === 'all' ? '处理中…' : '全部标为已读'}
        </button>
      }
    >
      <section className={styles.panel} aria-label="消息列表">
        <div className={styles.toolbar}>
          <div className={styles.filters} role="tablist" aria-label="消息筛选">
            {FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={filter === option.value}
                className={cn(styles.filterBtn, filter === option.value && styles.filterActive)}
                onClick={() => setFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className={styles.summary}>
            {notificationsQuery.isLoading
              ? '正在加载…'
              : `当前 ${items.length} 条 · 未读 ${unreadCount} 条`}
          </span>
        </div>

        {notificationsQuery.isLoading && <SkeletonList rows={6} label="正在加载消息…" />}

        {notificationsQuery.isError && (
          <div className={styles.state} role="alert">
            <p>{errorText(notificationsQuery.error)}</p>
            <button
              type="button"
              className={styles.retryBtn}
              onClick={() => void notificationsQuery.refetch()}
            >
              <Icon name="refresh" size={ICON_SIZE.sm} />
              重试
            </button>
          </div>
        )}

        {!notificationsQuery.isLoading && !notificationsQuery.isError && items.length === 0 && (
          <div className={styles.empty} role="status">
            <span className={styles.emptyIcon} aria-hidden="true">
              <Icon name="bell" size={ICON_SIZE.xl} />
            </span>
            <h2>{EMPTY_COPY[filter].title}</h2>
            <p>{EMPTY_COPY[filter].description}</p>
          </div>
        )}

        {items.length > 0 && (
          <ul className={styles.list} data-long-list="row">
            {items.map((item) => {
              const meta = TYPE_META[item.type]
              const unread = item.read_at === null
              const deleted = item.target_status === 'deleted'
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={cn(
                      styles.item,
                      unread && styles.itemUnread,
                      deleted && styles.itemDeleted,
                    )}
                    onClick={() => void handleItemClick(item)}
                    disabled={pendingAction !== null}
                    data-notification-id={item.id}
                    data-target-status={item.target_status}
                  >
                    <span className="sr-only">{unread ? '未读消息：' : ''}</span>
                    <span className={cn(styles.typeIcon, meta.className)} aria-hidden="true">
                      <Icon name={meta.icon} size={ICON_SIZE.md} />
                    </span>
                    <span className={styles.itemMain}>
                      <span className={styles.itemHead}>
                        <span className={styles.itemTitle}>{item.title}</span>
                        {unread && <span className={styles.unreadDot} aria-hidden="true" />}
                        <span className={styles.typeLabel}>{meta.label}</span>
                      </span>
                      {item.body && <span className={styles.itemBody}>{item.body}</span>}
                      <span className={styles.itemMeta}>
                        <time dateTime={item.created_at}>{formatDateTime(item.created_at)}</time>
                        {deleted && <span className={styles.deletedChip}>目标已删除</span>}
                        {unread && pendingAction === item.id && <span>处理中…</span>}
                      </span>
                    </span>
                    <span
                      className={styles.chevron}
                      aria-hidden="true"
                      data-deleted={deleted ? 'true' : undefined}
                    />
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {notificationsQuery.hasNextPage && (
          <div className={styles.loadMoreWrap}>
            <button
              type="button"
              className={styles.loadMoreBtn}
              onClick={() => void notificationsQuery.fetchNextPage()}
              disabled={notificationsQuery.isFetchingNextPage}
            >
              {notificationsQuery.isFetchingNextPage ? '加载中…' : '加载更多'}
            </button>
          </div>
        )}
      </section>
    </ShellPlaceholder>
  )
}
