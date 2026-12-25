import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { agentsApi, modelsApi, type Agent } from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { errorMessage } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './agents.module.css'
import { CreateAgentModal } from './create_agent_modal'
import { ICON_SIZE } from '../../lib/icon_size'

function agentIcon(agent: Agent): string {
  return agent.icon?.trim() || Array.from(agent.name.trim())[0] || '智'
}

export function AgentsListPage() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null)

  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: async () => (await agentsApi.list()).items,
  })
  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: async () => (await modelsApi.listModels()).items,
  })
  const agents = useMemo(() => agentsQuery.data ?? [], [agentsQuery.data])
  const chatModels = useMemo(
    () => (modelsQuery.data ?? []).filter((model) => model.type === 'chat'),
    [modelsQuery.data],
  )
  const query = search.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!query) return agents
    return agents.filter(
      (agent) =>
        agent.name.toLowerCase().includes(query) ||
        (agent.description ?? '').toLowerCase().includes(query),
    )
  }, [agents, query])

  const modelLabel = (modelId: string | null | undefined): string => {
    if (!modelId) return '跟随默认模型'
    const model = chatModels.find((item) => item.id === modelId)
    if (!model) return '模型不可用'
    return model.status === 'enabled' ? model.name : `${model.name}（不可用）`
  }

  const handleDelete = async (agent: Agent) => {
    try {
      await agentsApi.remove(agent.id)
      void queryClient.invalidateQueries({ queryKey: ['agents'] })
      toast(`智能体「${agent.name}」已删除`, 'success')
    } catch (error) {
      toast(errorMessage(error, '删除失败，请稍后重试'), 'error')
      throw error
    }
  }

  return (
    <ShellPlaceholder
      title="我的智能体"
      description="创建并配置个人智能体，绑定模型、提示词与知识库"
      actions={
        <button
          type="button"
          className={cn(ui.btn, ui.btnPrimary)}
          onClick={() => setCreateOpen(true)}
        >
          <Icon name="plus" size={ICON_SIZE.md} />
          新建智能体
        </button>
      }
    >
      <div className={styles.page}>
        <div className={styles.listToolbar}>
          <label className={styles.searchBox}>
            <span className={styles.srOnly}>搜索智能体</span>
            <Icon name="search" size={ICON_SIZE.md} className={styles.searchIcon} />
            <input
              type="search"
              className={cn(ui.input, styles.searchInput)}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索智能体"
              aria-label="搜索智能体"
            />
            {search.length > 0 && (
              <button
                type="button"
                className={styles.searchClear}
                aria-label="清除搜索关键词"
                onClick={() => setSearch('')}
              >
                <Icon name="x" size={ICON_SIZE.sm} />
              </button>
            )}
          </label>
          <span className={styles.listCount} aria-live="polite">
            {agentsQuery.isSuccess
              ? query
                ? `找到 ${filtered.length} 个 · 共 ${agents.length} 个`
                : `共 ${agents.length} 个智能体`
              : '正在加载…'}
          </span>
        </div>

        {agentsQuery.isError ? (
          <div className={styles.bannerError} role="alert">
            <span className={styles.bannerBody}>
              智能体加载失败：{errorMessage(agentsQuery.error, '请检查网络后重试')}
            </span>
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
              onClick={() => void agentsQuery.refetch()}
            >
              重试
            </button>
          </div>
        ) : agentsQuery.isPending ? (
          <div className={styles.stateCard} role="status">
            <span className={ui.spinner} aria-hidden="true" />
            正在加载智能体…
          </div>
        ) : agents.length === 0 ? (
          <div className={styles.stateCard}>
            <div className={styles.stateIcon} aria-hidden="true">
              <Icon name="agents" size={ICON_SIZE.xl} />
            </div>
            <h2 className={styles.stateTitle}>还没有智能体</h2>
            <p className={styles.stateText}>
              新建智能体后，可以为它选择模型、设定系统提示词并绑定知识库。
            </p>
            <button
              type="button"
              className={cn(ui.btn, ui.btnPrimary)}
              onClick={() => setCreateOpen(true)}
            >
              <Icon name="plus" size={ICON_SIZE.md} />
              新建智能体
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className={styles.stateCard}>
            <div className={styles.stateIcon} aria-hidden="true">
              <Icon name="search" size={ICON_SIZE.xl} />
            </div>
            <h2 className={styles.stateTitle}>没有找到匹配的智能体</h2>
            <p className={styles.stateText}>尝试换一个关键词，或清空搜索条件。</p>
            <button
              type="button"
              className={cn(ui.btn, ui.btnOutline)}
              onClick={() => setSearch('')}
            >
              清空搜索
            </button>
          </div>
        ) : (
          <div className={styles.agentGrid}>
            {filtered.map((agent) => (
              <article key={agent.id} className={styles.agentCard}>
                <Link to={`/agents/${agent.id}`} className={styles.agentCardMain}>
                  <div className={styles.agentCardHead}>
                    <span className={styles.agentAvatar} aria-hidden="true">
                      {agentIcon(agent)}
                    </span>
                    <div className={styles.agentCardTitleGroup}>
                      <h2 className={styles.agentCardTitle}>{agent.name}</h2>
                      <span className={styles.agentCardMeta}>
                        更新于 {formatDateTime(agent.updated_at)}
                      </span>
                    </div>
                  </div>
                  <p className={styles.agentDescription}>
                    {agent.description?.trim() || '暂无说明'}
                  </p>
                  <div className={styles.agentTags}>
                    <span className={styles.agentTag}>
                      <Icon name="models" size={ICON_SIZE.sm} />
                      {modelLabel(agent.model_id)}
                    </span>
                    <span className={styles.agentTag}>
                      <Icon name="knowledge" size={ICON_SIZE.sm} />
                      知识库 {agent.kb_ids?.length ?? 0}
                    </span>
                  </div>
                </Link>
                <div className={styles.agentCardFooter}>
                  <Link to={`/agents/${agent.id}`} className={cn(ui.btn, ui.btnSm, ui.btnOutline)}>
                    <Icon name="edit" size={ICON_SIZE.sm} />
                    配置
                  </Link>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnDangerLink)}
                    onClick={() => setDeleteTarget(agent)}
                  >
                    <Icon name="trash" size={ICON_SIZE.sm} />
                    删除
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      <CreateAgentModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(agent) => {
          setCreateOpen(false)
          void queryClient.invalidateQueries({ queryKey: ['agents'] })
          toast(`智能体「${agent.name}」已创建`, 'success')
          navigate(`/agents/${agent.id}`)
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除智能体"
        danger
        confirmLabel="删除"
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (deleteTarget) await handleDelete(deleteTarget)
        }}
      >
        <p>
          确认删除智能体「{deleteTarget?.name}
          」吗？删除后不可恢复；历史对话与成果会保留原智能体名称快照。
        </p>
      </ConfirmDialog>
    </ShellPlaceholder>
  )
}
