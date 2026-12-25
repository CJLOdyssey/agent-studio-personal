import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  artifactsApi,
  type Artifact,
  type ArtifactCreateBody,
  type ArtifactUpdateBody,
  type ArtifactVersion,
  type Project,
} from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { FloatingPanel } from '../../components/ui/floating_panel'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { isApiError } from '../../lib/errors'
import { revealFormFeedbackOnNextFrame } from '../../lib/form_feedback'
import { formatDateTime } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './workspace.module.css'
import { ICON_SIZE } from '../../lib/icon_size'

interface ArtifactsTabProps {
  projects: Project[]
  createSignal: number
  focusArtifactId?: string | null
  focusProjectId?: string | null
}

interface EditorState {
  key: number
  artifact: Artifact | null
}

interface RestoreTarget {
  artifact: Artifact
  revision: number
}

const DEFAULT_ARTIFACT_CONTENT = '# 未命名成果\n\n## 目标\n\n## 要点\n- \n\n## 下一步\n- '
const ARTIFACT_CONTENT_MAX = 200_000

const VERSION_SOURCE_LABEL: Record<ArtifactVersion['source'], string> = {
  create: '创建',
  edit: '编辑',
  restore: '恢复',
  import: '导入',
}

function artifactErrorText(error: unknown, fallback: string): string {
  if (!isApiError(error)) return fallback
  if (error.status === 404) return '成果不存在或已删除'
  return error.message || fallback
}

function artifactFieldMessage(error: unknown, field: string): string | undefined {
  if (!isApiError(error) || !Array.isArray(error.details)) return undefined
  for (const item of error.details) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'field' in item &&
      (item as { field?: unknown }).field === field
    ) {
      const message = (item as { message?: unknown }).message
      if (typeof message === 'string' && message.trim()) return message.trim()
      const reason = (item as { reason?: unknown }).reason
      if (typeof reason === 'string' && reason.trim()) return reason.trim()
    }
  }
  return undefined
}

function artifactSourceLabel(artifact: Artifact): string {
  if (artifact.source_task_id) return '来自定时任务'
  if (artifact.source_todo_id) return '来自待办任务'
  if (artifact.source_conversation_id) return '来自对话'
  return '手动创建'
}

function artifactSourceLine(artifact: Artifact, projectById: Map<string, Project>): string {
  const projectName = artifact.project_id
    ? (projectById.get(artifact.project_id)?.name ?? artifact.project_name ?? '未归属项目')
    : '未归属项目'
  return `${projectName} · ${artifactSourceLabel(artifact)} · 更新于 ${formatDateTime(artifact.updated_at ?? artifact.created_at ?? '')}`
}

function versionSourceLabel(source: string): string {
  return VERSION_SOURCE_LABEL[source as ArtifactVersion['source']] ?? source
}

export function ArtifactsTab({
  projects,
  createSignal,
  focusArtifactId,
  focusProjectId,
}: ArtifactsTabProps) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [projectFilter, setProjectFilter] = useState(focusProjectId ?? 'all')

  useEffect(() => {
    if (focusProjectId) setProjectFilter(focusProjectId)
  }, [focusProjectId])
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [historyArtifact, setHistoryArtifact] = useState<Artifact | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Artifact | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null)
  const lastSignal = useRef(createSignal)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 220)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    if (!focusArtifactId) return
    setPreviewId(focusArtifactId)
  }, [focusArtifactId])

  useEffect(() => {
    if (createSignal === lastSignal.current) return
    lastSignal.current = createSignal
    setEditor({ key: Date.now(), artifact: null })
  }, [createSignal])

  const projectById = useMemo(() => new Map(projects.map((item) => [item.id, item])), [projects])

  const listQuery = useQuery({
    queryKey: ['artifacts', 'list', { project: projectFilter, q: debouncedSearch, limit: 100 }],
    queryFn: () =>
      artifactsApi.list({
        project_id: projectFilter !== 'all' && projectFilter !== 'none' ? projectFilter : undefined,
        q: debouncedSearch || undefined,
        limit: 100,
      }),
  })

  const listItems = useMemo(() => listQuery.data?.items ?? [], [listQuery.data?.items])
  const visibleArtifacts = useMemo(
    () =>
      projectFilter === 'none' ? listItems.filter((artifact) => !artifact.project_id) : listItems,
    [listItems, projectFilter],
  )
  const hasActiveFilters = Boolean(debouncedSearch) || projectFilter !== 'all'

  const invalidateArtifacts = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['artifacts'] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
    ])
  }

  const clearFilters = () => {
    setSearch('')
    setDebouncedSearch('')
    setProjectFilter('all')
  }

  const handleSaved = async (saved: Artifact, mode: 'create' | 'edit') => {
    const previousRevision = editor?.artifact?.revision ?? 0
    setEditor(null)
    await invalidateArtifacts()
    setPreviewId(saved.id)
    if (mode === 'create') {
      toast(`成果已创建，当前为 v${saved.revision}`, 'success')
    } else if (saved.revision > previousRevision) {
      toast(`成果已保存为 v${saved.revision}，旧内容可在版本历史中恢复`, 'success')
    } else {
      toast('成果已保存', 'success')
    }
  }

  const handleConflictReload = async (artifactId: string) => {
    setEditor(null)
    await queryClient.invalidateQueries({ queryKey: ['artifacts'] })
    setPreviewId(artifactId)
    toast('已加载最新版本，请确认内容后再编辑', 'info')
  }

  const deleteArtifact = async () => {
    if (!deleteTarget) return
    const deletedId = deleteTarget.id
    try {
      await artifactsApi.remove(deletedId)
      if (previewId === deletedId) setPreviewId(null)
      if (historyArtifact?.id === deletedId) setHistoryArtifact(null)
      await Promise.resolve()
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['artifacts', 'list'] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['notifications'] }),
        queryClient.invalidateQueries({ queryKey: ['scheduled-runs'] }),
      ])
      queryClient.removeQueries({ queryKey: ['artifacts', 'detail', deletedId] })
      queryClient.removeQueries({ queryKey: ['artifacts', 'versions', deletedId] })
      toast('成果已删除，历史版本与指向它的通知已一并清理', 'success')
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        setPreviewId(null)
        setHistoryArtifact(null)
        await Promise.resolve()
        await queryClient.invalidateQueries({ queryKey: ['artifacts', 'list'] })
        queryClient.removeQueries({ queryKey: ['artifacts', 'detail', deletedId] })
        queryClient.removeQueries({ queryKey: ['artifacts', 'versions', deletedId] })
      }
      throw error
    }
  }

  const restoreArtifactVersion = async () => {
    if (!restoreTarget) return
    const { artifact, revision } = restoreTarget
    try {
      const restored = await artifactsApi.restore(artifact.id, revision)
      await invalidateArtifacts()
      setRestoreTarget(null)
      setHistoryArtifact(null)
      setPreviewId(artifact.id)
      toast(`已恢复 v${revision} 的内容，当前为 v${restored.revision}`, 'success')
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        await invalidateArtifacts()
        setHistoryArtifact(null)
        setPreviewId(null)
      }
      throw error
    }
  }

  return (
    <>
      {listQuery.isLoading ? (
        <div className={styles.loadingCard} role="status">
          成果加载中…
        </div>
      ) : listQuery.isError ? (
        <div className={styles.errorCard} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{artifactErrorText(listQuery.error, '成果加载失败，请稍后重试')}</span>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm)}
            onClick={() => void listQuery.refetch()}
          >
            重试
          </button>
        </div>
      ) : listItems.length === 0 && !hasActiveFilters ? (
        <div className={styles.emptyState}>
          <b>还没有成果</b>
          <span>
            手动新建一份 Markdown
            成果，或在对话与定时任务中保存内容；成果库只展示当前账号的真实数据。
          </span>
          <div className={styles.artifactEmptyActions}>
            <button
              type="button"
              className={cn(ui.btn, ui.btnPrimary)}
              onClick={() => setEditor({ key: Date.now(), artifact: null })}
            >
              <Icon name="plus" size={ICON_SIZE.md} />
              <span>新建成果</span>
            </button>
            <button type="button" className={cn(ui.btn)} onClick={() => navigate('/chat')}>
              去对话生成
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.toolbar}>
            <label className={styles.search}>
              <Icon name="search" size={ICON_SIZE.sm} />
              <input
                type="search"
                value={search}
                placeholder="搜索成果名称或正文"
                aria-label="搜索成果"
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <span className={styles.toolbarSpacer} />
            <select
              className={styles.select}
              aria-label="按项目筛选成果"
              value={projectFilter}
              onChange={(event) => setProjectFilter(event.target.value)}
            >
              <option value="all">全部项目</option>
              <option value="none">未归属项目</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                  {project.status === 'archived' ? '（已归档）' : ''}
                </option>
              ))}
            </select>
          </div>

          {visibleArtifacts.length === 0 ? (
            <div className={styles.emptyState}>
              <b>没有匹配的成果</b>
              <span>调整搜索关键词或项目筛选后再试。</span>
              <button type="button" className={cn(ui.btn)} onClick={clearFilters}>
                清除筛选
              </button>
            </div>
          ) : (
            <div className={styles.artifactGrid} aria-label="成果列表">
              {visibleArtifacts.map((artifact) => (
                <button
                  key={artifact.id}
                  type="button"
                  className={styles.artifactCard}
                  data-artifact-id={artifact.id}
                  onClick={() => setPreviewId(artifact.id)}
                >
                  <span className="sr-only">预览成果 </span>
                  <span className={styles.artifactCardTop}>
                    <span className={styles.artifactIcon}>
                      <Icon name="file" size={ICON_SIZE.md} />
                    </span>
                    <span className={styles.artifactCardHeading}>
                      <span className={styles.artifactName}>{artifact.name}</span>
                      <span className={styles.artifactSub}>
                        {artifactSourceLine(artifact, projectById)}
                      </span>
                    </span>
                  </span>
                  <span className={styles.artifactSummary}>
                    {artifact.summary?.trim() || '暂无摘要'}
                  </span>
                  <span className={styles.artifactCardFoot}>
                    <span>
                      v{artifact.revision} · {artifact.version_count} 个版本
                    </span>
                    <span className={styles.artifactOpenLink}>预览 →</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {listQuery.data?.next_cursor && (
            <p className={styles.artifactPagingNote}>
              当前显示最近更新的 100 份成果，请通过搜索或项目筛选定位更早的成果。
            </p>
          )}
        </>
      )}

      {editor && (
        <ArtifactEditorModal
          key={editor.key}
          state={editor}
          projects={projects}
          onClose={() => setEditor(null)}
          onSaved={(saved, mode) => void handleSaved(saved, mode)}
          onConflictReload={(id) => void handleConflictReload(id)}
        />
      )}

      {previewId && (
        <ArtifactPreviewModal
          previewId={previewId}
          onClose={() => setPreviewId(null)}
          onEdit={(artifact) => {
            setPreviewId(null)
            setEditor({ key: Date.now(), artifact })
          }}
          onHistory={(artifact) => {
            setPreviewId(null)
            setHistoryArtifact(artifact)
          }}
          onDelete={(artifact) => setDeleteTarget(artifact)}
        />
      )}

      {historyArtifact && (
        <ArtifactHistoryModal
          artifact={historyArtifact}
          onClose={() => setHistoryArtifact(null)}
          onBack={() => {
            const id = historyArtifact.id
            setHistoryArtifact(null)
            setPreviewId(id)
          }}
          onRestore={(artifact, revision) => setRestoreTarget({ artifact, revision })}
        />
      )}

      <ConfirmDialog
        open={Boolean(restoreTarget)}
        title={restoreTarget ? `恢复 v${restoreTarget.revision} 为当前版本？` : '恢复历史版本？'}
        confirmLabel="恢复此版本"
        onClose={() => setRestoreTarget(null)}
        onConfirm={restoreArtifactVersion}
      >
        恢复旧版本时，会先把当前内容保存为一个新版本，再应用所选内容；最多保留 20
        个版本。来源对话、待办任务、定时任务与项目不会受到影响。
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={deleteTarget ? `删除成果「${deleteTarget.name}」？` : '删除成果？'}
        confirmLabel="删除成果"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={deleteArtifact}
      >
        删除后不可恢复，历史版本也会一并删除；来源对话、待办任务、定时任务和所属项目不会被删除。指向此成果的通知会一并清理，定时任务运行记录中的成果关联会置空。
      </ConfirmDialog>
    </>
  )
}

function ArtifactEditorModal({
  state,
  projects,
  onClose,
  onSaved,
  onConflictReload,
}: {
  state: EditorState
  projects: Project[]
  onClose: () => void
  onSaved: (artifact: Artifact, mode: 'create' | 'edit') => void
  onConflictReload: (artifactId: string) => void
}) {
  const artifact = state.artifact
  const formId = 'artifact-editor-form'
  const formErrorRef = useRef<HTMLDivElement | null>(null)
  const nameId = useId()
  const projectInputId = useId()
  const contentId = useId()
  const [name, setName] = useState(artifact?.name ?? '')
  const [projectId, setProjectId] = useState(artifact?.project_id ?? '')
  const [content, setContent] = useState(artifact?.content ?? DEFAULT_ARTIFACT_CONTENT)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)

  const selectableProjects = projects.filter(
    (project) => project.status === 'active' || project.id === artifact?.project_id,
  )
  const contentChars = Array.from(content).length

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const nextErrors: Record<string, string> = {}
    if (!name.trim()) nextErrors.name = '请输入成果名称'
    if (!content.trim()) nextErrors.content = '请输入成果内容'
    else if (contentChars > ARTIFACT_CONTENT_MAX) {
      nextErrors.content = `成果正文不能超过 ${ARTIFACT_CONTENT_MAX.toLocaleString('zh-CN')} 个字符`
    }
    setErrors(nextErrors)
    setFormError(null)
    setConflict(false)
    if (Object.keys(nextErrors).length > 0) {
      revealFormFeedbackOnNextFrame(formId)
      return
    }

    setBusy(true)
    try {
      let saved: Artifact
      if (artifact) {
        const body: ArtifactUpdateBody = {
          name: name.trim(),
          content,
          project_id: projectId || null,
        }
        saved = await artifactsApi.update(artifact.id, body, artifact.version)
      } else {
        const body: ArtifactCreateBody = {
          name: name.trim(),
          content,
          project_id: projectId || null,
        }
        saved = await artifactsApi.create(body)
      }
      onSaved(saved, artifact ? 'edit' : 'create')
    } catch (error) {
      const nextFieldErrors: Record<string, string> = {}
      for (const field of ['name', 'content', 'project_id']) {
        const message = artifactFieldMessage(error, field)
        if (message) nextFieldErrors[field] = message
      }
      // Single carrier: inline field errors for field-level failures, the form alert with a
      // recovery action for version conflicts and other failures. No duplicate toast.
      if (isApiError(error) && error.status === 409) {
        setErrors({})
        setConflict(true)
        setFormError('成果已在其他页面或窗口更新，当前编辑内容尚未保存。请加载最新版本后再编辑。')
      } else if (Object.keys(nextFieldErrors).length > 0) {
        setErrors(nextFieldErrors)
        setConflict(false)
        setFormError(null)
      } else {
        setErrors({})
        setConflict(false)
        setFormError(
          artifactErrorText(error, artifact ? '保存失败，请稍后重试' : '创建失败，请稍后重试'),
        )
      }
      revealFormFeedbackOnNextFrame(formId, () => formErrorRef.current)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title={artifact ? '编辑成果' : '新建成果'}
      description={
        artifact
          ? '保存后会记录当前版本，可随时在版本历史中查看或恢复。成果仅支持 Markdown（.md），其他后缀会自动替换为 .md。'
          : '手动创建一份 Markdown 成果；也可回到对话中将内容保存为成果。名称仅支持 .md。'
      }
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost)}
            onClick={onClose}
            disabled={busy}
          >
            取消
          </button>
          <button type="submit" form={formId} className={cn(ui.btn, ui.btnPrimary)} disabled={busy}>
            {busy && <span className={ui.spinner} aria-hidden="true" />}
            {busy ? '保存中…' : artifact ? '保存为新版本' : '创建成果'}
          </button>
        </>
      }
    >
      <form id={formId} className={styles.artifactForm} onSubmit={(event) => void submit(event)}>
        {formError && (
          <div
            ref={formErrorRef}
            id={`${formId}-error`}
            className={styles.formError}
            role="alert"
            tabIndex={-1}
          >
            <span>{formError}</span>
            {conflict && artifact && (
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm)}
                onClick={() => onConflictReload(artifact.id)}
              >
                加载最新内容
              </button>
            )}
          </div>
        )}
        <div className={styles.formGrid}>
          <div className={ui.field}>
            <label className={ui.label} htmlFor={nameId}>
              成果名称（.md）
              <span className={ui.required}>必填</span>
            </label>
            <input
              id={nameId}
              className={ui.input}
              type="text"
              maxLength={60}
              placeholder="例如：周会要点.md"
              value={name}
              data-autofocus
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? `${formId}-name-error` : `${formId}-name-hint`}
              onChange={(event) => {
                setName(event.target.value)
                if (errors.name) setErrors((current) => ({ ...current, name: '' }))
              }}
            />
            {errors.name ? (
              <span id={`${formId}-name-error`} className={ui.error} role="alert">
                {errors.name}
              </span>
            ) : (
              <span id={`${formId}-name-hint`} className={ui.hint}>
                最多 60 个字符；不写后缀或使用其他后缀时会自动规范为 .md。
              </span>
            )}
          </div>
          <div className={ui.field}>
            <label className={ui.label} htmlFor={projectInputId}>
              所属项目
            </label>
            <select
              id={projectInputId}
              className={ui.select}
              value={projectId}
              aria-invalid={Boolean(errors.project_id)}
              aria-describedby={errors.project_id ? `${formId}-project-error` : undefined}
              onChange={(event) => {
                setProjectId(event.target.value)
                if (errors.project_id) setErrors((current) => ({ ...current, project_id: '' }))
              }}
            >
              <option value="">未归属项目</option>
              {selectableProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                  {project.status === 'archived' ? '（已归档）' : ''}
                </option>
              ))}
            </select>
            {errors.project_id && (
              <span id={`${formId}-project-error`} className={ui.error} role="alert">
                {errors.project_id}
              </span>
            )}
          </div>
        </div>

        <div className={ui.field}>
          <div className={styles.artifactEditorLabelRow}>
            <label className={ui.label} htmlFor={contentId}>
              成果内容（Markdown）
              <span className={ui.required}>必填</span>
            </label>
            <span className={styles.artifactCharCount} aria-live="polite">
              {contentChars.toLocaleString('zh-CN')} /{' '}
              {ARTIFACT_CONTENT_MAX.toLocaleString('zh-CN')} 字符
            </span>
          </div>
          <textarea
            id={contentId}
            className={cn(ui.textarea, styles.artifactEditArea)}
            spellCheck={false}
            placeholder="使用 Markdown 编写成果正文..."
            value={content}
            aria-invalid={Boolean(errors.content)}
            aria-describedby={errors.content ? `${formId}-content-error` : `${formId}-content-hint`}
            onChange={(event) => {
              setContent(event.target.value)
              if (errors.content) setErrors((current) => ({ ...current, content: '' }))
            }}
          />
          {errors.content ? (
            <span id={`${formId}-content-error`} className={ui.error} role="alert">
              {errors.content}
            </span>
          ) : (
            <span id={`${formId}-content-hint`} className={ui.hint}>
              保存后由服务端更新摘要；编辑或恢复历史时，旧内容会保留为可恢复版本（最多保留 20
              个版本）。
            </span>
          )}
        </div>
      </form>
    </Modal>
  )
}

function ArtifactMoreMenu({
  artifact,
  onHistory,
}: {
  artifact: Artifact
  onHistory: (artifact: Artifact) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation()
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
    <div className={styles.artifactMore} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={cn(ui.btn)}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        更多
      </button>
      <FloatingPanel
        open={open}
        anchorRef={triggerRef}
        panelRef={popoverRef}
        className={styles.artifactMorePopover}
        side="top"
        align="end"
        gap={6}
        label="成果更多操作"
      >
        <button
          type="button"
          role="menuitem"
          autoFocus
          onClick={() => {
            setOpen(false)
            onHistory(artifact)
          }}
        >
          版本历史（{artifact.version_count}）
        </button>
      </FloatingPanel>
    </div>
  )
}

function ArtifactPreviewModal({
  previewId,
  onClose,
  onEdit,
  onHistory,
  onDelete,
}: {
  previewId: string
  onClose: () => void
  onEdit: (artifact: Artifact) => void
  onHistory: (artifact: Artifact) => void
  onDelete: (artifact: Artifact) => void
}) {
  const { toast } = useToast()
  const [downloading, setDownloading] = useState(false)
  const detailQuery = useQuery({
    queryKey: ['artifacts', 'detail', previewId],
    queryFn: () => artifactsApi.get(previewId),
  })
  const artifact = detailQuery.data

  const downloadArtifact = async () => {
    if (!artifact || downloading) return
    setDownloading(true)
    try {
      const result = await artifactsApi.download(artifact.id)
      const filename = result.filename?.trim() || artifact.name
      const blob = new Blob([result.text], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      toast(`已开始下载 ${filename}`, 'success')
    } catch (error) {
      toast(artifactErrorText(error, '下载成果失败，请稍后重试'), 'error')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <Modal
      open
      title={artifact?.name ?? '成果预览'}
      description={artifact ? '成果预览 · 支持在线编辑、版本历史与下载' : '正在读取成果内容…'}
      size="lg"
      onClose={onClose}
      footer={
        artifact ? (
          <>
            <button
              type="button"
              className={cn(ui.btn, ui.btnDangerLink, styles.artifactDelete)}
              onClick={() => onDelete(artifact)}
            >
              删除
            </button>
            <button type="button" className={cn(ui.btn)} onClick={() => onEdit(artifact)}>
              编辑
            </button>
            <ArtifactMoreMenu artifact={artifact} onHistory={onHistory} />
            <button
              type="button"
              className={cn(ui.btn, ui.btnPrimary)}
              disabled={downloading}
              onClick={() => void downloadArtifact()}
            >
              {downloading && <span className={ui.spinner} aria-hidden="true" />}
              {downloading ? '下载中…' : '下载 .md'}
            </button>
          </>
        ) : (
          <button type="button" className={cn(ui.btn)} onClick={onClose}>
            关闭
          </button>
        )
      }
    >
      {detailQuery.isLoading ? (
        <div className={styles.loadingCard} role="status">
          成果加载中…
        </div>
      ) : detailQuery.isError || !artifact ? (
        <div className={styles.errorCard} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{artifactErrorText(detailQuery.error, '成果加载失败，请稍后重试')}</span>
          {!(isApiError(detailQuery.error) && detailQuery.error.status === 404) && (
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm)}
              onClick={() => void detailQuery.refetch()}
            >
              重试
            </button>
          )}
        </div>
      ) : (
        <div className={styles.artifactPreviewWrap}>
          <div className={styles.artifactMetaRow}>
            <span className={cn(styles.artifactPill, styles.artifactPillAccent)}>
              {artifact.project_name || '未归属项目'}
            </span>
            {artifact.agent_name_snapshot && (
              <span className={styles.artifactPill}>{artifact.agent_name_snapshot}</span>
            )}
            <span className={styles.artifactPill}>v{artifact.revision}</span>
            <span className={styles.artifactPill}>
              更新于 {formatDateTime(artifact.updated_at ?? artifact.created_at ?? '')}
            </span>
            {artifact.source_task_id && (
              <Link
                className={styles.artifactSourceLink}
                to={`/workspace?tab=scheduled&task=${encodeURIComponent(artifact.source_task_id)}`}
                onClick={onClose}
              >
                来源定时任务{artifact.source_task_name ? ` · ${artifact.source_task_name}` : ''}
              </Link>
            )}
            {artifact.source_conversation_id && (
              <Link
                className={styles.artifactSourceLink}
                to={`/chat/${encodeURIComponent(artifact.source_conversation_id)}`}
                onClick={onClose}
              >
                来源对话
                {artifact.source_conversation_title
                  ? ` · ${artifact.source_conversation_title}`
                  : ''}
              </Link>
            )}
            {artifact.source_todo_id && (
              <Link
                className={styles.artifactSourceLink}
                to={`/workspace?tab=tasks&todo=${encodeURIComponent(artifact.source_todo_id)}`}
                onClick={onClose}
              >
                来源待办任务
                {artifact.source_todo_title ? ` · ${artifact.source_todo_title}` : ''}
              </Link>
            )}
          </div>
          <div className={styles.artifactNotice}>
            <Icon name="info" size={ICON_SIZE.md} />
            <span>
              此成果可能包含 AI 生成或辅助编辑的内容；下载文件会附带不可见的 AI
              生成内容隐式标识元数据。
            </span>
          </div>
          <pre className={styles.artifactPreview} tabIndex={0}>
            {artifact.content ?? ''}
          </pre>
        </div>
      )}
    </Modal>
  )
}

function ArtifactHistoryModal({
  artifact,
  onClose,
  onBack,
  onRestore,
}: {
  artifact: Artifact
  onClose: () => void
  onBack: () => void
  onRestore: (artifact: Artifact, revision: number) => void
}) {
  const versionsQuery = useQuery({
    queryKey: ['artifacts', 'versions', artifact.id],
    queryFn: () => artifactsApi.versions(artifact.id),
  })
  const versions = versionsQuery.data?.items ?? []
  const currentRevision = versions[0]?.revision ?? artifact.revision

  return (
    <Modal
      open
      title={`历史版本 · ${artifact.name}`}
      description="恢复旧版本时，会先把当前内容保存为一个新版本，再应用所选内容；最多保留 20 个历史版本。"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={cn(ui.btn)} onClick={onBack}>
            返回预览
          </button>
          <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {versionsQuery.isLoading ? (
        <div className={styles.loadingCard} role="status">
          版本历史加载中…
        </div>
      ) : versionsQuery.isError ? (
        <div className={styles.errorCard} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{artifactErrorText(versionsQuery.error, '版本历史加载失败，请稍后重试')}</span>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm)}
            onClick={() => void versionsQuery.refetch()}
          >
            重试
          </button>
        </div>
      ) : versions.length === 0 ? (
        <div className={styles.emptyState}>
          <b>还没有版本记录</b>
          <span>创建成果后会自动保存首个版本。</span>
        </div>
      ) : (
        <div className={styles.artifactHistoryList} aria-label="成果版本历史">
          {versions.map((version) => {
            const isCurrent = version.revision === currentRevision
            return (
              <article
                key={version.id}
                className={cn(
                  styles.artifactHistoryRow,
                  isCurrent && styles.artifactHistoryCurrent,
                )}
                data-version-revision={version.revision}
              >
                <div className={styles.artifactHistoryMain}>
                  <div className={styles.artifactHistoryTitle}>
                    <span className={cn(styles.artifactPill, styles.artifactPillAccent)}>
                      v{version.revision}
                    </span>
                    <span className={styles.artifactPill}>
                      {versionSourceLabel(version.source)}
                    </span>
                    {isCurrent && (
                      <span className={cn(styles.artifactPill, styles.artifactPillCurrent)}>
                        当前版本
                      </span>
                    )}
                    <span className={styles.artifactPill}>
                      {formatDateTime(version.created_at)}
                    </span>
                    <span className={styles.artifactPill}>
                      {version.content_chars.toLocaleString('zh-CN')} 字符
                    </span>
                  </div>
                  <p className={styles.artifactHistorySnippet}>
                    {version.summary?.trim() || '（无摘要）'}
                  </p>
                </div>
                {isCurrent ? (
                  <span className={styles.artifactHistoryCurrentText}>正在使用</span>
                ) : (
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    onClick={() => onRestore(artifact, version.revision)}
                  >
                    恢复此版本
                  </button>
                )}
              </article>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
