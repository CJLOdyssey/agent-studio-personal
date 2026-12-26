import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../../components/ui/icon'
import { FloatingPanel } from '../../components/ui/floating_panel'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import type { Agent, Model } from '../../api/endpoints'
import { KB_SELECTION_LIMIT, kbStatusLabel } from './composer_utils'
import styles from './chat_page.module.css'

const LISTBOX_ROLE = 'listbox' as const

export interface KnowledgeOption {
  id: string
  name: string
  status?: string | null
  document_count?: number | null
  description?: string | null
}

export interface KnowledgePickerData {
  items: KnowledgeOption[]
  isLoading: boolean
  isError: boolean
  hasMore: boolean
  isLoadingMore: boolean
  onLoadMore: () => void
  onRetry: () => void
}

/** 点击触发器/面板外部或按 Esc 关闭弹层；返回触发器与面板的 ref。 */
function useFloatingDismiss(open: boolean, onClose: () => void) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (anchorRef.current?.contains(target)) return
      if (panelRef.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])
  return { anchorRef, panelRef }
}

function PickerShell({
  open,
  onToggle,
  onClose,
  label,
  triggerContent,
  align = 'end',
  children,
  disabled,
  testId,
}: {
  open: boolean
  onToggle: () => void
  onClose: () => void
  label: string
  triggerContent: ReactNode
  align?: 'start' | 'end'
  children: ReactNode
  disabled?: boolean
  testId?: string
}) {
  const { anchorRef, panelRef } = useFloatingDismiss(open, onClose)
  const listId = useId()
  return (
    <div className={styles.pickerWrap}>
      <button
        type="button"
        ref={anchorRef}
        role="combobox"
        className={styles.pickerTrigger}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={label}
        disabled={disabled}
        data-testid={testId}
        onClick={onToggle}
      >
        {triggerContent}
        <Icon
          name="chevron-down"
          size={ICON_SIZE.xs}
          className={cn(styles.pickerChevron, open && styles.pickerChevronOpen)}
        />
      </button>
      <FloatingPanel
        open={open}
        anchorRef={anchorRef}
        panelRef={panelRef}
        className={styles.pickerPanel}
        side="top"
        align={align}
        gap={8}
        role={LISTBOX_ROLE}
        label={label}
        id={listId}
        onClose={onClose}
      >
        {children}
      </FloatingPanel>
    </div>
  )
}

function PickerEmpty({
  icon,
  title,
  description,
  actionLabel,
  onAction,
}: {
  icon: 'knowledge' | 'models'
  title: string
  description: string
  actionLabel: string
  onAction: () => void
}) {
  return (
    <div className={styles.pickerEmpty}>
      <span className={styles.pickerEmptyIcon}>
        <Icon name={icon} size={ICON_SIZE.lg} />
      </span>
      <p className={styles.pickerEmptyTitle}>{title}</p>
      <p className={styles.pickerEmptyDesc}>{description}</p>
      <button type="button" className={styles.pickerEmptyAction} onClick={onAction}>
        {actionLabel}
      </button>
    </div>
  )
}

export interface ModelPickerProps {
  models: Model[]
  value: string
  onChange: (id: string) => void
  onConfigure: () => void
  defaultModelId?: string
  isLoading?: boolean
  disabled?: boolean
}

export function ModelPicker({
  models,
  value,
  onChange,
  onConfigure,
  defaultModelId,
  isLoading,
  disabled,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false)
  const selected = models.find((model) => model.id === value)
  const triggerLabel = selected?.name ?? '选择模型'

  return (
    <PickerShell
      open={open}
      onToggle={() => setOpen((prev) => !prev)}
      onClose={() => setOpen(false)}
      label="选择模型"
      disabled={disabled}
      testId="chat-model-select"
      triggerContent={
        <span className={styles.pickerTriggerText} title={triggerLabel}>
          {triggerLabel}
        </span>
      }
    >
      <div className={styles.pickerHeader}>选择模型</div>
      {isLoading ? (
        <div className={styles.pickerLoading}>
          <span className={styles.spinner} aria-hidden="true" />
          正在加载模型…
        </div>
      ) : models.length === 0 ? (
        <PickerEmpty
          icon="models"
          title="还没有可用模型"
          description="请先在「模型服务」中添加供应商并启用对话模型。"
          actionLabel="去配置模型服务"
          onAction={onConfigure}
        />
      ) : (
        <ul className={styles.pickerList}>
          {models.map((model) => {
            const active = model.id === value
            return (
              <li key={model.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={styles.pickerOption}
                  data-model-id={model.id}
                  onClick={() => {
                    onChange(model.id)
                    setOpen(false)
                  }}
                >
                  <span className={styles.pickerOptionMain}>
                    <span className={styles.pickerOptionName} title={model.name}>
                      {model.name}
                    </span>
                    {model.model_key && (
                      <span className={styles.pickerOptionSub} title={model.model_key}>
                        {model.model_key}
                      </span>
                    )}
                  </span>
                  {defaultModelId === model.id && (
                    <span className={styles.pickerDefaultTag}>默认</span>
                  )}
                  {active && <Icon name="check" size={ICON_SIZE.sm} />}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {!isLoading && models.length > 0 && (
        <div className={styles.pickerFooter}>
          <button
            type="button"
            className={styles.pickerFooterAction}
            onClick={() => {
              setOpen(false)
              onConfigure()
            }}
          >
            <Icon name="plus" size={ICON_SIZE.sm} />
            添加模型
          </button>
        </div>
      )}
    </PickerShell>
  )
}

export interface AgentPickerProps {
  agents: Agent[]
  value: string
  onChange: (id: string) => void
  disabled?: boolean
}

export function AgentPicker({ agents, value, onChange, disabled }: AgentPickerProps) {
  const [open, setOpen] = useState(false)
  const selected = agents.find((agent) => agent.id === value)
  const triggerLabel = selected?.name ?? '通用助手'

  return (
    <PickerShell
      open={open}
      onToggle={() => setOpen((prev) => !prev)}
      onClose={() => setOpen(false)}
      label="选择智能体"
      disabled={disabled}
      testId="chat-agent-select"
      triggerContent={
        <span className={styles.pickerTriggerText} title={triggerLabel}>
          {triggerLabel}
        </span>
      }
    >
      <div className={styles.pickerHeader}>选择智能体</div>
      <ul className={styles.pickerList}>
        <li>
          <button
            type="button"
            role="option"
            aria-selected={!value}
            className={styles.pickerOption}
            data-agent-id=""
            onClick={() => {
              onChange('')
              setOpen(false)
            }}
          >
            <span className={styles.pickerOptionMain}>
              <span className={styles.pickerOptionName}>通用助手</span>
              <span className={styles.pickerOptionSub}>不绑定智能体</span>
            </span>
            {!value && <Icon name="check" size={ICON_SIZE.sm} />}
          </button>
        </li>
        {agents.map((agent) => {
          const active = agent.id === value
          return (
            <li key={agent.id}>
              <button
                type="button"
                role="option"
                aria-selected={active}
                className={styles.pickerOption}
                data-agent-id={agent.id}
                onClick={() => {
                  onChange(agent.id)
                  setOpen(false)
                }}
              >
                <span className={styles.pickerOptionMain}>
                  <span className={styles.pickerOptionName} title={agent.name}>
                    {agent.name}
                  </span>
                  {agent.description && (
                    <span className={styles.pickerOptionSub} title={agent.description}>
                      {agent.description}
                    </span>
                  )}
                </span>
                {active && <Icon name="check" size={ICON_SIZE.sm} />}
              </button>
            </li>
          )
        })}
      </ul>
    </PickerShell>
  )
}

export interface AttachMenuProps {
  disabled?: boolean
  knowledge: KnowledgePickerData
  selectedKbIds: string[]
  onToggleKb: (id: string) => void
  onUpload: () => void
  onCreateKnowledge: () => void
  /** 项目已绑定的知识库会由后端自动合并，这里仅作说明。 */
  projectKbNote?: string | null
}

type MenuView = 'main' | 'knowledge'

export function AttachMenu({
  disabled,
  knowledge,
  selectedKbIds,
  onToggleKb,
  onUpload,
  onCreateKnowledge,
  projectKbNote,
}: AttachMenuProps) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<MenuView>('main')
  const closeAndReset = () => {
    setOpen(false)
    setView('main')
  }
  const { anchorRef, panelRef } = useFloatingDismiss(open, closeAndReset)

  const selectedCount = selectedKbIds.length
  const limitReached = selectedCount >= KB_SELECTION_LIMIT
  const selectedName =
    selectedCount === 1
      ? knowledge.items.find((item) => item.id === selectedKbIds[0])?.name
      : undefined

  const openKnowledge = () => setView('knowledge')
  const closePanel = closeAndReset

  return (
    <div className={styles.attachMenuWrap}>
      <button
        type="button"
        ref={anchorRef}
        className={cn(styles.attachTrigger, open && styles.attachTriggerActive)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="添加附件或知识库"
        title="添加附件或知识库"
        disabled={disabled}
        data-testid="composer-attach-trigger"
        onClick={() => {
          setView('main')
          setOpen((prev) => !prev)
        }}
      >
        <Icon name="plus" size={ICON_SIZE.md} />
      </button>

      <FloatingPanel
        open={open}
        anchorRef={anchorRef}
        panelRef={panelRef}
        className={styles.attachPanel}
        side="top"
        align="start"
        gap={8}
        role="dialog"
        label={view === 'main' ? '添加内容' : '选择知识库'}
        onClose={closeAndReset}
      >
        {view === 'main' ? (
          <>
            <button
              type="button"
              className={styles.attachMenuItem}
              data-testid="composer-upload-action"
              onClick={() => {
                setOpen(false)
                setView('main')
                onUpload()
              }}
            >
              <Icon name="paperclip" size={ICON_SIZE.sm} />
              <span className={styles.attachMenuItemLabel}>上传文本/代码文件</span>
            </button>
            <button
              type="button"
              className={styles.attachMenuItem}
              aria-expanded={false}
              data-testid="composer-kb-entry"
              onClick={openKnowledge}
            >
              <Icon name="knowledge" size={ICON_SIZE.sm} />
              <span className={styles.attachMenuItemLabel}>选择知识库</span>
              <span className={styles.attachMenuItemTail}>
                {selectedCount === 0
                  ? '未选择'
                  : selectedCount === 1
                    ? (selectedName ?? '已选 1 个')
                    : `已选 ${selectedCount} 个`}
              </span>
              <Icon name="chevron-down" size={ICON_SIZE.xs} className={styles.attachMenuChevron} />
            </button>
          </>
        ) : (
          <>
            <div className={styles.kbHeader}>
              <button
                type="button"
                className={styles.kbBack}
                aria-label="返回添加菜单"
                data-testid="composer-kb-back"
                onClick={() => setView('main')}
              >
                <Icon name="arrow-left" size={ICON_SIZE.sm} />
              </button>
              <span className={styles.kbTitle}>选择知识库</span>
            </div>

            <div className={styles.kbBody}>
              {knowledge.isLoading ? (
                <div className={styles.pickerLoading}>
                  <span className={styles.spinner} aria-hidden="true" />
                  正在加载知识库…
                </div>
              ) : knowledge.isError ? (
                <div className={styles.kbError}>
                  <span>知识库加载失败，请稍后重试。</span>
                  <button
                    type="button"
                    className={styles.pickerEmptyAction}
                    onClick={knowledge.onRetry}
                  >
                    重新加载
                  </button>
                </div>
              ) : knowledge.items.length === 0 ? (
                <PickerEmpty
                  icon="knowledge"
                  title="还没有知识库"
                  description="创建知识库并上传资料后，可在提问时指定检索范围。"
                  actionLabel="去创建知识库"
                  onAction={onCreateKnowledge}
                />
              ) : (
                <ul className={styles.kbList}>
                  {knowledge.items.map((item) => {
                    const checked = selectedKbIds.includes(item.id)
                    const disabledItem = !checked && limitReached
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          disabled={disabledItem}
                          className={cn(styles.kbOption, disabledItem && styles.kbOptionDisabled)}
                          data-kb-id={item.id}
                          data-testid="composer-kb-option"
                          onClick={() => onToggleKb(item.id)}
                        >
                          <span
                            className={cn(styles.kbCheckbox, checked && styles.kbCheckboxChecked)}
                            aria-hidden="true"
                          >
                            {checked && <Icon name="check" size={ICON_SIZE.xs} />}
                          </span>
                          <span className={styles.kbOptionMain}>
                            <span className={styles.kbOptionName} title={item.name}>
                              {item.name}
                            </span>
                            <span className={styles.kbOptionMeta}>
                              {kbStatusLabel(item.status)}
                              {typeof item.document_count === 'number'
                                ? ` · ${item.document_count} 篇文档`
                                : ''}
                            </span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                  {knowledge.hasMore && (
                    <li>
                      <button
                        type="button"
                        className={styles.kbLoadMore}
                        disabled={knowledge.isLoadingMore}
                        onClick={knowledge.onLoadMore}
                      >
                        {knowledge.isLoadingMore ? '加载中…' : '加载更多'}
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>

            {projectKbNote && <p className={styles.kbProjectNote}>{projectKbNote}</p>}

            <div className={styles.kbFooter}>
              <span className={styles.kbFooterCount}>
                已选 {selectedCount} 个 · 最多 {KB_SELECTION_LIMIT} 个
              </span>
              <button
                type="button"
                className={styles.kbDone}
                data-testid="composer-kb-done"
                onClick={closePanel}
              >
                完成
              </button>
            </div>
          </>
        )}
      </FloatingPanel>
    </div>
  )
}
