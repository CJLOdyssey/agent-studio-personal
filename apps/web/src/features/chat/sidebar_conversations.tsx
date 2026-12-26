import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { chatApi, type Conversation } from '../../api/endpoints'
import { errorMessage } from '../../lib/errors'
import { cn } from '../../lib/cn'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { FloatingPanel } from '../../components/ui/floating_panel'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import uiStyles from '../../components/ui/ui.module.css'
import styles from './sidebar_conversations.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'
import { formatExactDateTime, formatRelativeTime } from '../../lib/format'

/**
 * 会话时间：显示相对时间，`title` 给出精确到秒的绝对时间，`<time>` 带机器可读的
 * dateTime。相对时间单独出现时无法定位具体时刻（「3 天前」跨月就说不清），
 * 企业后台的常规做法是相对 + 绝对两种精度并存。
 */
function ConversationTime({ conversation }: { conversation: Conversation }) {
  const iso = conversation.last_message_at ?? conversation.updated_at ?? null
  return (
    <time dateTime={iso ?? undefined} title={formatExactDateTime(iso)}>
      {formatRelativeTime(iso)}
    </time>
  )
}

export function SidebarConversations({
  collapsed,
  onRequestCloseMobile,
}: {
  collapsed: boolean
  onRequestCloseMobile?: () => void
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<Conversation | null>(null)
  const [renameTitle, setRenameTitle] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null)
  const [allOpen, setAllOpen] = useState(false)
  const [allSearch, setAllSearch] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)
  const menuAnchorRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const conversationsQuery = useQuery({
    queryKey: ['chat-conversations', debouncedSearch],
    queryFn: () =>
      chatApi.listConversations({
        limit: 30,
        ...(debouncedSearch ? { q: debouncedSearch } : {}),
      }),
    staleTime: 5_000,
  })

  const allConversationsQuery = useQuery({
    queryKey: ['chat-conversations', 'all', allSearch.trim()],
    queryFn: () =>
      chatApi.listConversations({
        limit: 100,
        ...(allSearch.trim() ? { q: allSearch.trim() } : {}),
      }),
    enabled: allOpen,
    staleTime: 5_000,
  })

  useEffect(() => {
    if (!menuId) return
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuId(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuId(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuId])

  if (collapsed) return null

  const items = conversationsQuery.data?.items ?? []
  const activeId = location.pathname.startsWith('/chat/')
    ? decodeURIComponent(location.pathname.slice('/chat/'.length))
    : null

  const openRename = (conversation: Conversation) => {
    setMenuId(null)
    onRequestCloseMobile?.()
    setRenameTarget(conversation)
    setRenameTitle(conversation.title)
  }

  const submitRename = async () => {
    if (!renameTarget) return
    const title = renameTitle.trim()
    if (!title) return
    setRenaming(true)
    try {
      const updated = await chatApi.renameConversation(renameTarget.id, title)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['chat-conversations'] }),
        queryClient.invalidateQueries({ queryKey: ['chat-conversation', updated.id] }),
      ])
      toast('对话已重命名', 'success')
      setRenameTarget(null)
    } catch (err) {
      toast(errorMessage(err), 'error')
    } finally {
      setRenaming(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    await chatApi.deleteConversation(deleteTarget.id)
    await queryClient.invalidateQueries({ queryKey: ['chat-conversations'] })
    if (activeId === deleteTarget.id) navigate('/chat', { replace: true })
    toast('对话已删除', 'success')
  }

  return (
    <section className={styles.section} aria-label="最近对话">
      <div className={styles.searchWrap}>
        <span className={styles.searchIcon} aria-hidden="true">
          <Icon name="search" size={ICON_SIZE.sm} />
        </span>
        <input
          type="search"
          className={styles.searchInput}
          placeholder="搜索对话"
          aria-label="搜索对话"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className={styles.groupHead}>
        <span className={styles.groupLabel}>最近对话</span>
        <button
          type="button"
          className={styles.viewAllBtn}
          onClick={() => {
            setAllSearch('')
            setAllOpen(true)
            onRequestCloseMobile?.()
          }}
        >
          查看全部
        </button>
      </div>
      {conversationsQuery.isLoading && (
        <SkeletonList rows={5} label="正在加载对话…" className={styles.skeletonList} />
      )}
      {conversationsQuery.isError && (
        <p className={styles.error} role="alert">
          {errorMessage(conversationsQuery.error)}
          <button
            type="button"
            className={styles.textBtn}
            onClick={() => void conversationsQuery.refetch()}
          >
            重试
          </button>
        </p>
      )}
      {!conversationsQuery.isLoading && !conversationsQuery.isError && items.length === 0 && (
        <p className={styles.hint}>{debouncedSearch ? '没有匹配的对话' : '还没有对话'}</p>
      )}
      <ul className={styles.list} data-long-list="row">
        {items.map((conversation) => {
          const active = conversation.id === activeId
          return (
            <li key={conversation.id} className={styles.itemWrap}>
              <div className={cn(styles.item, active && styles.itemActive)}>
                <Link
                  to={`/chat/${conversation.id}`}
                  className={styles.itemLink}
                  aria-current={active ? 'page' : undefined}
                  title={conversation.title}
                >
                  <span className={styles.titleRow}>
                    <Icon name="chat" size={ICON_SIZE.sm} />
                    <span className={styles.title}>{conversation.title || '未命名对话'}</span>
                  </span>
                  <span className={styles.sub}>
                    <ConversationTime conversation={conversation} />
                    {(conversation.message_count ?? 0) > 0
                      ? ` · ${conversation.message_count} 条消息`
                      : ''}
                  </span>
                </Link>
                <div className={styles.actions}>
                  <button
                    type="button"
                    ref={menuId === conversation.id ? menuAnchorRef : undefined}
                    className={styles.moreBtn}
                    aria-label={`对话操作：${conversation.title}`}
                    aria-haspopup="menu"
                    aria-expanded={menuId === conversation.id}
                    onClick={() => setMenuId(menuId === conversation.id ? null : conversation.id)}
                  >
                    <Icon name="more" size={ICON_SIZE.sm} />
                  </button>
                  <FloatingPanel
                    open={menuId === conversation.id}
                    anchorRef={menuAnchorRef}
                    panelRef={menuRef}
                    className={styles.menu}
                    side="bottom"
                    align="end"
                    gap={4}
                    label={`对话操作：${conversation.title}`}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className={styles.menuItem}
                      onClick={() => openRename(conversation)}
                    >
                      <Icon name="edit" size={ICON_SIZE.sm} />
                      重命名
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className={cn(styles.menuItem, styles.menuItemDanger)}
                      onClick={() => {
                        setMenuId(null)
                        onRequestCloseMobile?.()
                        setDeleteTarget(conversation)
                      }}
                    >
                      <Icon name="trash" size={ICON_SIZE.sm} />
                      删除
                    </button>
                  </FloatingPanel>
                </div>
              </div>
            </li>
          )
        })}
      </ul>

      <Modal
        open={allOpen}
        title="全部对话"
        description="查看并搜索你的全部对话"
        onClose={() => setAllOpen(false)}
        size="md"
        footer={
          <button
            type="button"
            className={cn(uiStyles.btn, uiStyles.btnGhost)}
            onClick={() => setAllOpen(false)}
          >
            关闭
          </button>
        }
      >
        <div className={styles.allSearchWrap}>
          <input
            type="search"
            className={styles.searchInput}
            placeholder="搜索对话标题"
            aria-label="搜索全部对话"
            data-autofocus
            value={allSearch}
            onChange={(event) => setAllSearch(event.target.value)}
          />
        </div>
        {allConversationsQuery.isLoading ? (
          <SkeletonList rows={6} label="正在加载对话…" className={styles.skeletonList} />
        ) : allConversationsQuery.isError ? (
          <p className={styles.error} role="alert">
            {errorMessage(allConversationsQuery.error)}
          </p>
        ) : (allConversationsQuery.data?.items.length ?? 0) === 0 ? (
          <p className={styles.hint}>{allSearch.trim() ? '没有匹配的对话' : '还没有对话'}</p>
        ) : (
          <ul className={styles.allList} data-long-list="row">
            {allConversationsQuery.data?.items.map((conversation) => (
              <li key={conversation.id}>
                <Link
                  to={`/chat/${encodeURIComponent(conversation.id)}`}
                  className={styles.allItem}
                  onClick={() => setAllOpen(false)}
                >
                  <span className={styles.titleRow}>
                    <Icon name="chat" size={ICON_SIZE.sm} />
                    <span className={styles.title}>{conversation.title || '未命名对话'}</span>
                  </span>
                  <span className={styles.sub}>
                    <ConversationTime conversation={conversation} />
                    {(conversation.message_count ?? 0) > 0
                      ? ` · ${conversation.message_count} 条消息`
                      : ''}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      <Modal
        open={Boolean(renameTarget)}
        title="重命名对话"
        onClose={() => {
          if (!renaming) setRenameTarget(null)
        }}
        size="sm"
        busy={renaming}
        footer={
          <>
            <button
              type="button"
              className={cn(uiStyles.btn, uiStyles.btnGhost)}
              onClick={() => setRenameTarget(null)}
              disabled={renaming}
            >
              取消
            </button>
            <button
              type="button"
              className={cn(uiStyles.btn, uiStyles.btnPrimary)}
              onClick={() => void submitRename()}
              disabled={renaming || renameTitle.trim().length === 0}
            >
              {renaming ? '保存中…' : '保存'}
            </button>
          </>
        }
      >
        <label className={uiStyles.field}>
          <span className={uiStyles.label}>
            对话标题
            <span className={uiStyles.required}>必填</span>
          </span>
          <input
            className={uiStyles.input}
            value={renameTitle}
            maxLength={60}
            data-autofocus
            onChange={(event) => setRenameTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void submitRename()
              }
            }}
          />
          <span className={uiStyles.hint}>最多 60 个字符</span>
        </label>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除对话"
        confirmLabel="删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      >
        确定删除「{deleteTarget?.title}」吗？此操作不可撤销，对话中的消息也会一并删除。
      </ConfirmDialog>
    </section>
  )
}
