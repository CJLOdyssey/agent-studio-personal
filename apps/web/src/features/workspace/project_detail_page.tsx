import { useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  artifactsApi,
  filesApi,
  kbApi,
  projectsApi,
  todosApi,
  type Project,
} from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { isApiError } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './workspace.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'
import { TODO_STATUS_LABEL } from './workspace_utils'

// 状态词表不再本页自建：与工作台看板共用同一份，避免同一状态两套措辞。
const PROJECT_TODO_STATUS: Record<string, string> = TODO_STATUS_LABEL

function projectErrorText(error: unknown, fallback: string): string {
  if (isApiError(error)) {
    if (error.code === 'PROJECT_ARCHIVED') return '项目已归档，请先恢复项目后再操作'
    if (error.code === 'NOT_FOUND') return '项目不存在或已删除'
    return error.message
  }
  return fallback
}

function projectDescription(project: Project, archived: boolean): string {
  if (archived) return '项目已归档，仅支持查看与编辑基本信息，恢复后可继续处理任务与上下文。'
  return project.description?.trim() || '暂无项目说明，可继续补充项目指令、资料、记忆与关联知识库。'
}

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const editFormId = useId()

  const [editOpen, setEditOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editInstructions, setEditInstructions] = useState('')
  const [editError, setEditError] = useState<string | null>(null)
  const [editBusy, setEditBusy] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [archiveBusy, setArchiveBusy] = useState(false)

  const [memoryDraft, setMemoryDraft] = useState('')
  const [memoryError, setMemoryError] = useState<string | null>(null)
  const [memoryBusy, setMemoryBusy] = useState(false)
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>([])
  const [kbBusy, setKbBusy] = useState(false)
  const [kbError, setKbError] = useState<string | null>(null)
  const [fileBusy, setFileBusy] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)

  const projectQuery = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsApi.get(projectId!),
    enabled: Boolean(projectId),
  })
  const project = projectQuery.data
  const archived = project?.status === 'archived'

  const filesQuery = useQuery({
    queryKey: ['project-files', projectId],
    queryFn: () => projectsApi.files(projectId!),
    enabled: Boolean(projectId),
  })
  const memoriesQuery = useQuery({
    queryKey: ['project-memories', projectId],
    queryFn: () => projectsApi.memories(projectId!),
    enabled: Boolean(projectId),
  })
  const conversationsQuery = useQuery({
    queryKey: ['project-conversations', projectId],
    queryFn: () => projectsApi.conversations(projectId!, { limit: 12 }),
    enabled: Boolean(projectId),
  })
  const todosQuery = useQuery({
    queryKey: ['project-todos', projectId],
    queryFn: () => todosApi.list({ project_id: projectId!, scope: 'all', limit: 100 }),
    enabled: Boolean(projectId),
  })
  const artifactsQuery = useQuery({
    queryKey: ['project-artifacts', projectId],
    queryFn: () => artifactsApi.list({ project_id: projectId!, limit: 20 }),
    enabled: Boolean(projectId),
  })
  const kbQuery = useQuery({
    queryKey: ['project-kb-options'],
    queryFn: () => kbApi.list({ limit: 100 }),
  })

  useEffect(() => {
    setSelectedKbIds(project?.kb_ids ?? [])
  }, [project?.id, project?.kb_ids])

  const files = filesQuery.data?.items ?? []
  const memories = memoriesQuery.data?.items ?? []
  const conversations = conversationsQuery.data?.items ?? []
  const todos = todosQuery.data?.items ?? []
  const artifacts = artifactsQuery.data?.items ?? []
  const knowledgeBases = kbQuery.data?.items ?? []

  const counts = useMemo(() => {
    const open = todos.filter((todo) => todo.status !== 'done').length
    const doing = todos.filter((todo) => todo.status === 'doing').length
    return {
      open,
      doing,
      total: todos.length,
      conversations: conversations.length,
      artifacts: artifacts.length,
      files: files.length,
    }
  }, [todos, conversations, artifacts, files])

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['project', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['project-files', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['project-memories', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['project-conversations', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['project-todos', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['project-artifacts', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
    ])
  }

  const openEdit = () => {
    if (!project) return
    setEditName(project.name)
    setEditDescription(project.description ?? '')
    setEditInstructions(project.instructions ?? '')
    setEditError(null)
    setEditOpen(true)
  }

  const saveEdit = async (event: FormEvent) => {
    event.preventDefault()
    if (!project || editBusy) return
    setEditBusy(true)
    setEditError(null)
    try {
      await projectsApi.update(project.id, {
        name: editName.trim(),
        description: editDescription.trim() || null,
        instructions: editInstructions.trim() || null,
      })
      await refreshAll()
      setEditOpen(false)
      toast('项目基本信息已保存', 'success')
    } catch (error) {
      setEditError(projectErrorText(error, '保存项目失败，请稍后重试'))
    } finally {
      setEditBusy(false)
    }
  }

  const toggleArchive = async () => {
    if (!project || archiveBusy) return
    setArchiveBusy(true)
    try {
      const result = archived
        ? await projectsApi.restore(project.id)
        : await projectsApi.archive(project.id)
      await refreshAll()
      toast(
        archived
          ? `项目已恢复，${result.affected_task_count} 个定时任务已恢复启用`
          : `项目已归档，${result.affected_task_count} 个关联定时任务已暂停`,
        'success',
      )
    } catch (error) {
      toast(projectErrorText(error, '项目状态更新失败，请稍后重试'), 'error')
    } finally {
      setArchiveBusy(false)
    }
  }

  const deleteProject = async () => {
    if (!project) return
    try {
      await projectsApi.remove(project.id)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] }),
        queryClient.invalidateQueries({ queryKey: ['scheduled-tasks'] }),
        queryClient.invalidateQueries({ queryKey: ['artifacts'] }),
      ])
      navigate('/workspace?tab=projects', { replace: true })
      toast('项目已删除，关联资源已保留并解绑', 'success')
    } catch (error) {
      toast(projectErrorText(error, '删除项目失败，请稍后重试'), 'error')
    }
  }

  const addMemory = async (event: FormEvent) => {
    event.preventDefault()
    if (!project || archived || memoryBusy) return
    const content = memoryDraft.trim()
    if (content.length < 3 || content.length > 160) {
      setMemoryError('项目记忆需为 3–160 个字符')
      return
    }
    setMemoryBusy(true)
    setMemoryError(null)
    try {
      await projectsApi.addMemory(project.id, content)
      setMemoryDraft('')
      await refreshAll()
      toast('项目记忆已添加', 'success')
    } catch (error) {
      setMemoryError(projectErrorText(error, '保存项目记忆失败，请稍后重试'))
    } finally {
      setMemoryBusy(false)
    }
  }

  const removeMemory = async (memoryId: string) => {
    if (!project || archived) return
    try {
      await projectsApi.removeMemory(project.id, memoryId)
      await refreshAll()
      toast('项目记忆已删除', 'success')
    } catch (error) {
      toast(projectErrorText(error, '删除项目记忆失败，请稍后重试'), 'error')
    }
  }

  const uploadProjectFile = async (file: File | null) => {
    if (!project || archived || !file || fileBusy) return
    setFileBusy(true)
    setFileError(null)
    try {
      const uploaded = await filesApi.uploadProjectFile(file)
      await projectsApi.addFile(project.id, { file_id: uploaded.id })
      await refreshAll()
      toast('项目资料已上传并生成摘录', 'success')
    } catch (error) {
      setFileError(projectErrorText(error, '上传项目资料失败，请稍后重试'))
    } finally {
      setFileBusy(false)
    }
  }

  const removeProjectFile = async (fileId: string) => {
    if (!project || archived) return
    try {
      await projectsApi.removeFile(project.id, fileId)
      await refreshAll()
      toast('项目资料已移除', 'success')
    } catch (error) {
      toast(projectErrorText(error, '移除项目资料失败，请稍后重试'), 'error')
    }
  }

  const toggleKb = (kbId: string) => {
    if (archived) return
    setSelectedKbIds((current) =>
      current.includes(kbId) ? current.filter((id) => id !== kbId) : [...current, kbId],
    )
  }

  const saveKbs = async () => {
    if (!project || archived || kbBusy) return
    setKbBusy(true)
    setKbError(null)
    try {
      await projectsApi.setKbs(project.id, selectedKbIds)
      await refreshAll()
      toast('项目关联知识库已保存', 'success')
    } catch (error) {
      setKbError(projectErrorText(error, '保存知识库关联失败，请稍后重试'))
    } finally {
      setKbBusy(false)
    }
  }

  if (projectQuery.isLoading) {
    return (
      <div className={styles.page}>
        <ShellPlaceholder title="项目详情" description="正在加载项目上下文…">
          <SkeletonList rows={3} variant="detail" label="项目加载中…" />
        </ShellPlaceholder>
      </div>
    )
  }

  if (projectQuery.isError || !project) {
    return (
      <div className={styles.page}>
        <ShellPlaceholder title="项目详情" description="无法打开该项目。">
          <div className={styles.errorCard} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{projectErrorText(projectQuery.error, '项目不存在或已删除')}</span>
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm)}
              onClick={() => navigate('/workspace?tab=projects')}
            >
              返回项目列表
            </button>
          </div>
        </ShellPlaceholder>
      </div>
    )
  }

  const actionDisabled = Boolean(archived)
  const disabledHint = actionDisabled ? '项目已归档，请先恢复项目后再操作' : undefined
  const openInChat = () => {
    if (actionDisabled) return
    navigate(`/chat?project=${encodeURIComponent(project.id)}`)
  }

  return (
    <div className={styles.page}>
      <ShellPlaceholder
        title={project.name}
        description={projectDescription(project, Boolean(archived))}
        actions={
          <>
            <button
              type="button"
              className={cn(ui.btn)}
              onClick={() => navigate('/workspace?tab=projects')}
            >
              <Icon name="arrow-left" size={ICON_SIZE.md} />
              返回项目
            </button>
            <button type="button" className={cn(ui.btn)} onClick={openEdit}>
              编辑项目
            </button>
            <button
              type="button"
              className={cn(ui.btn, ui.btnPrimary)}
              disabled={actionDisabled}
              title={disabledHint}
              onClick={openInChat}
            >
              <Icon name="chat" size={ICON_SIZE.md} />
              在此项目中对话
            </button>
          </>
        }
      >
        {archived && (
          <div className={styles.archiveNotice} role="status">
            <Icon name="info" size={ICON_SIZE.md} />
            <div>
              <b>项目已归档</b>
              <p>
                开始对话、新建待办任务、新建定时任务、上传资料、新增记忆与关联知识库均已禁用；编辑基本信息仍可用。恢复项目后重新启用。
              </p>
            </div>
          </div>
        )}

        <div className={styles.summaryGrid}>
          <section className={styles.summaryCard} aria-label="项目未完成待办摘要">
            <div className={styles.summaryLabel}>
              <Icon name="list" size={ICON_SIZE.sm} />
              未完成待办任务
            </div>
            <div className={styles.summaryValue}>
              {counts.open}
              <small>项</small>
            </div>
            <div className={styles.summaryHint}>
              进行中 {counts.doing} 项 · 全部 {counts.total} 项
            </div>
          </section>
          <section className={styles.summaryCard} aria-label="项目上下文摘要">
            <div className={styles.summaryLabel}>
              <Icon name="folder" size={ICON_SIZE.sm} />
              项目上下文
            </div>
            <div className={styles.summaryValue}>
              {counts.conversations + counts.artifacts + counts.files}
              <small>项</small>
            </div>
            <div className={styles.summaryHint}>
              对话 {counts.conversations} · 成果 {counts.artifacts} · 资料 {counts.files}
            </div>
          </section>
        </div>

        <div className={styles.toolbar}>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm)}
            disabled={actionDisabled}
            title={disabledHint}
            onClick={() =>
              !actionDisabled &&
              navigate(`/workspace?tab=tasks&create=todo&project=${encodeURIComponent(project.id)}`)
            }
          >
            <Icon name="plus" size={ICON_SIZE.sm} />
            新建待办任务
          </button>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm)}
            disabled={actionDisabled}
            title={disabledHint}
            onClick={() =>
              !actionDisabled &&
              navigate(
                `/workspace?tab=scheduled&create=scheduled&project=${encodeURIComponent(project.id)}`,
              )
            }
          >
            <Icon name="plus" size={ICON_SIZE.sm} />
            新建定时任务
          </button>
          <span className={styles.toolbarSpacer} />
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm)}
            disabled={archiveBusy}
            onClick={() => void toggleArchive()}
          >
            {archiveBusy ? '处理中…' : archived ? '恢复项目' : '归档项目'}
          </button>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm, ui.btnDangerLink)}
            onClick={() => setDeleteOpen(true)}
          >
            <Icon name="trash" size={ICON_SIZE.sm} />
            删除项目
          </button>
        </div>

        {project.instructions?.trim() && (
          <section className={styles.detailPanel} aria-label="项目指令">
            <div className={styles.detailPanelHead}>
              <div>
                <h2>项目指令</h2>
                <p>在项目内开始的新对话会应用这些要求。</p>
              </div>
            </div>
            <p className={styles.detailNote}>{project.instructions}</p>
          </section>
        )}

        <div className={styles.detailGrid}>
          <section className={styles.detailPanel} aria-label="项目待办任务">
            <div className={styles.detailPanelHead}>
              <div>
                <h2>项目待办任务</h2>
                <p>与项目绑定的待办会同步到工作台。</p>
              </div>
              <button
                type="button"
                className={styles.panelLink}
                onClick={() =>
                  navigate(`/workspace?tab=tasks&project=${encodeURIComponent(project.id)}`)
                }
              >
                查看全部待办 →
              </button>
            </div>
            {todosQuery.isLoading ? (
              <SkeletonList rows={3} label="正在加载待办…" />
            ) : todos.length === 0 ? (
              <p className={styles.detailEmpty}>还没有关联待办任务。</p>
            ) : (
              <ul className={styles.detailList}>
                {todos.slice(0, 5).map((todo) => (
                  <li key={todo.id} className={styles.detailRow}>
                    <span className={styles.detailRowMain}>
                      <b>{todo.title}</b>
                      <span>
                        {PROJECT_TODO_STATUS[todo.status] ?? todo.status}
                        {todo.due_date ? ` · 截止 ${todo.due_date}` : ''}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.detailPanel} aria-label="项目最近对话">
            <div className={styles.detailPanelHead}>
              <div>
                <h2>最近对话</h2>
                <p>在项目中产生的对话都收在这里。</p>
              </div>
              <button
                type="button"
                className={styles.panelLink}
                disabled={actionDisabled}
                title={disabledHint}
                onClick={openInChat}
              >
                在此项目中对话 →
              </button>
            </div>
            {conversationsQuery.isLoading ? (
              <SkeletonList rows={3} label="正在加载对话…" />
            ) : conversations.length === 0 ? (
              <p className={styles.detailEmpty}>
                还没有关联对话，点击「在此项目中对话」开始第一条。
              </p>
            ) : (
              <ul className={styles.detailList}>
                {conversations.slice(0, 6).map((conversation) => (
                  <li key={conversation.id} className={styles.detailRow}>
                    <Link
                      to={`/chat/${encodeURIComponent(conversation.id)}`}
                      className={styles.detailRowLink}
                    >
                      <b>{conversation.title || '未命名对话'}</b>
                      <span>
                        更新于{' '}
                        {formatDateTime(conversation.last_message_at ?? conversation.updated_at)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.detailPanel} aria-label="项目资料">
            <div className={styles.detailPanelHead}>
              <div>
                <h2>项目资料</h2>
                <p>最多 10 份文本或代码资料，可读内容会作为项目上下文。</p>
              </div>
              <label
                className={cn(
                  ui.btn,
                  ui.btnSm,
                  (actionDisabled || fileBusy) && styles.disabledLabel,
                )}
                title={disabledHint}
              >
                {fileBusy ? '上传中…' : '上传资料'}
                <input
                  type="file"
                  className={styles.srOnlyInput}
                  disabled={actionDisabled || fileBusy}
                  aria-label="上传项目资料"
                  onChange={(event) => {
                    const selected = event.target.files?.[0] ?? null
                    event.target.value = ''
                    void uploadProjectFile(selected)
                  }}
                />
              </label>
            </div>
            {fileError && (
              <p className={styles.formError} role="alert">
                {fileError}
              </p>
            )}
            {filesQuery.isLoading ? (
              <SkeletonList rows={3} label="正在加载资料…" />
            ) : files.length === 0 ? (
              <p className={styles.detailEmpty}>还没有上传项目资料。</p>
            ) : (
              <ul className={styles.detailList}>
                {files.map((file) => (
                  <li key={file.id} className={styles.detailRow}>
                    <span className={styles.detailRowMain}>
                      <b>{file.name}</b>
                      <span>
                        {file.ext || '文本'} · {(file.size / 1024).toFixed(1)} KB ·{' '}
                        {file.readable ? '已生成摘录' : '不可读，仅保留文件'}
                      </span>
                      {file.excerpt && <em>{file.excerpt.slice(0, 120)}</em>}
                    </span>
                    <button
                      type="button"
                      className={styles.panelDanger}
                      disabled={actionDisabled}
                      title={disabledHint}
                      onClick={() => void removeProjectFile(file.file_id)}
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.detailPanel} aria-label="项目记忆">
            <div className={styles.detailPanelHead}>
              <div>
                <h2>项目记忆</h2>
                <p>最多 20 条，每条 3–160 字。</p>
              </div>
            </div>
            <form className={styles.inlineForm} onSubmit={(event) => void addMemory(event)}>
              <textarea
                className={ui.textarea}
                rows={2}
                maxLength={160}
                aria-label="项目记忆内容"
                placeholder="补充项目内需要长期记住的事实或偏好"
                value={memoryDraft}
                disabled={actionDisabled || memoryBusy}
                onChange={(event) => setMemoryDraft(event.target.value)}
              />
              <button
                type="submit"
                className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                disabled={actionDisabled || memoryBusy || memoryDraft.trim().length < 3}
                title={disabledHint}
              >
                {memoryBusy ? '保存中…' : '添加记忆'}
              </button>
            </form>
            {memoryError && (
              <p className={styles.formError} role="alert">
                {memoryError}
              </p>
            )}
            {memoriesQuery.isLoading ? (
              <SkeletonList rows={3} label="正在加载记忆…" />
            ) : memories.length === 0 ? (
              <p className={styles.detailEmpty}>还没有项目记忆。</p>
            ) : (
              <ul className={styles.detailList}>
                {memories.map((memory) => (
                  <li key={memory.id} className={styles.detailRow}>
                    <span className={styles.detailRowMain}>
                      <b>{memory.content}</b>
                      <span>添加于 {formatDateTime(memory.created_at)}</span>
                    </span>
                    <button
                      type="button"
                      className={styles.panelDanger}
                      disabled={actionDisabled}
                      title={disabledHint}
                      onClick={() => void removeMemory(memory.id)}
                    >
                      删除
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.detailPanel} aria-label="项目关联知识库">
            <div className={styles.detailPanelHead}>
              <div>
                <h2>关联知识库</h2>
                <p>最多 10 个；项目内对话会自动检索这些知识库。</p>
              </div>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                disabled={actionDisabled || kbBusy}
                title={disabledHint}
                onClick={() => void saveKbs()}
              >
                {kbBusy ? '保存中…' : '保存关联'}
              </button>
            </div>
            {kbError && (
              <p className={styles.formError} role="alert">
                {kbError}
              </p>
            )}
            {kbQuery.isLoading ? (
              <SkeletonList rows={3} label="正在加载知识库…" />
            ) : knowledgeBases.length === 0 ? (
              <p className={styles.detailEmpty}>还没有可关联的知识库。</p>
            ) : (
              <ul className={styles.detailList}>
                {knowledgeBases.map((kb) => {
                  const checked = selectedKbIds.includes(kb.id)
                  return (
                    <li key={kb.id} className={styles.detailRow}>
                      <label className={styles.kbOption}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={actionDisabled || (!checked && selectedKbIds.length >= 10)}
                          onChange={() => toggleKb(kb.id)}
                        />
                        <span>
                          <b>{kb.name}</b>
                          <em>
                            {kb.document_count ?? 0} 份文档 ·{' '}
                            {kb.status === 'ready' ? '可检索' : '重建中'}
                          </em>
                        </span>
                      </label>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className={styles.detailPanel} aria-label="项目成果">
            <div className={styles.detailPanelHead}>
              <div>
                <h2>项目成果</h2>
                <p>对话和定时任务产生的成果会沉淀在这里。</p>
              </div>
              <button
                type="button"
                className={styles.panelLink}
                onClick={() =>
                  navigate(`/workspace?tab=artifacts&project=${encodeURIComponent(project.id)}`)
                }
              >
                在成果页查看 →
              </button>
            </div>
            {artifactsQuery.isLoading ? (
              <SkeletonList rows={3} label="正在加载成果…" />
            ) : artifacts.length === 0 ? (
              <p className={styles.detailEmpty}>还没有项目成果。</p>
            ) : (
              <ul className={styles.detailList}>
                {artifacts.slice(0, 5).map((artifact) => (
                  <li key={artifact.id} className={styles.detailRow}>
                    <button
                      type="button"
                      className={styles.detailRowLink}
                      onClick={() =>
                        navigate(
                          `/workspace?tab=artifacts&artifact=${encodeURIComponent(artifact.id)}`,
                        )
                      }
                    >
                      <b>{artifact.name}</b>
                      <span>
                        v{artifact.revision} · 更新于 {formatDateTime(artifact.updated_at)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </ShellPlaceholder>

      <Modal
        open={editOpen}
        title="编辑项目"
        description="归档状态下仍可编辑项目基本信息。"
        onClose={() => !editBusy && setEditOpen(false)}
        busy={editBusy}
        footer={
          <>
            <button
              type="button"
              className={cn(ui.btn, ui.btnGhost)}
              disabled={editBusy}
              onClick={() => setEditOpen(false)}
            >
              取消
            </button>
            <button
              type="submit"
              form={editFormId}
              className={cn(ui.btn, ui.btnPrimary)}
              disabled={editBusy}
            >
              {editBusy && <span className={ui.spinner} aria-hidden="true" />}
              {editBusy ? '保存中…' : '保存项目'}
            </button>
          </>
        }
      >
        <form id={editFormId} className={styles.form} onSubmit={(event) => void saveEdit(event)}>
          <label className={ui.field} htmlFor={`${editFormId}-name`}>
            <span className={ui.label}>项目名称</span>
            <input
              id={`${editFormId}-name`}
              className={ui.input}
              maxLength={30}
              required
              data-autofocus
              value={editName}
              onChange={(event) => setEditName(event.target.value)}
            />
          </label>
          <label className={ui.field} htmlFor={`${editFormId}-desc`}>
            <span className={ui.label}>项目说明</span>
            <input
              id={`${editFormId}-desc`}
              className={ui.input}
              maxLength={80}
              value={editDescription}
              onChange={(event) => setEditDescription(event.target.value)}
            />
          </label>
          <label className={ui.field} htmlFor={`${editFormId}-instructions`}>
            <span className={ui.label}>项目指令</span>
            <textarea
              id={`${editFormId}-instructions`}
              className={ui.textarea}
              rows={4}
              maxLength={1000}
              value={editInstructions}
              onChange={(event) => setEditInstructions(event.target.value)}
            />
            <span className={ui.hint}>在项目内开始的新对话会应用这些要求。</span>
          </label>
          {editError && (
            <p className={ui.formError} role="alert">
              {editError}
            </p>
          )}
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title={`删除项目「${project.name}」？`}
        confirmLabel="删除项目"
        danger
        onClose={() => setDeleteOpen(false)}
        onConfirm={deleteProject}
      >
        删除后对话、待办、定时任务与成果会保留并解除项目归属；项目资料、记忆与知识库关联会一并清理。
      </ConfirmDialog>
    </div>
  )
}
