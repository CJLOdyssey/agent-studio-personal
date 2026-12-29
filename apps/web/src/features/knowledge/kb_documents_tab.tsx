import { useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  filesApi,
  kbApi,
  type KbDocFolder,
  type KbDocument,
  type KnowledgeBase,
} from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { SkeletonList } from '../../components/ui/skeleton'
import { formatLocale } from '../../i18n'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { useToast } from '../../components/ui/toast'
import {
  DOC_STATUS_META,
  docModeText,
  docUiStatus,
  fmtDate,
  kbErrorText,
  validateKbFile,
} from './knowledge_utils'
import styles from './knowledge.module.css'
import { KbCheck, KbMenu, KbSwitch, type KbMenuItem } from './kb_controls'
import {
  BlankDocDialog,
  CustomTextDialog,
  DocFolderCreateDialog,
  DocMoveDialog,
  KbConfirmDialog,
  KbRenameDialog,
  QueueDialog,
  RetrainDialog,
  SourceDialog,
  TemplateImportDialog,
  TrainingErrorsDialog,
  TrainingStateDialog,
  WebsiteConfigDialog,
  WebsiteSyncDialog,
} from './kb_dialogs'
import { ImageDatasetDialog } from './kb_dataset_export_dialogs'

type Row =
  | { kind: 'folder'; key: string; folder: KbDocFolder }
  | { kind: 'doc'; key: string; doc: KbDocument }

interface Props {
  kb: KnowledgeBase
  docs: KbDocument[]
  folders: KbDocFolder[]
  loading: boolean
  error: string | null
  onReload: () => void
}

export function KbDocumentsTab({ kb, docs, folders, loading, error, onReload }: Props) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [folderId, setFolderId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<'name' | 'createdAt' | 'updatedAt'>('updatedAt')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [modal, setModal] = useState<
    | { type: 'newFolder' }
    | { type: 'blank' }
    | { type: 'custom' }
    | { type: 'images' }
    | { type: 'template'; mode: 'template' | 'backup' }
    | { type: 'rename'; row: Row }
    | { type: 'delete'; row: Row }
    | { type: 'deleteFolder'; folder: KbDocFolder }
    | { type: 'move'; rows: Row[] }
    | { type: 'batchDelete'; docs: KbDocument[] }
    | { type: 'source' }
    | { type: 'website' }
    | { type: 'websiteSync'; url: string; selector: string | null }
    | { type: 'errors' }
    | { type: 'queue' }
    | { type: 'state'; doc: KbDocument }
    | { type: 'retrain'; doc: KbDocument }
    | null
  >(null)

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['kb', kb.id] })
    onReload()
  }

  const currentFolder = folderId ? (folders.find((f) => f.id === folderId) ?? null) : null

  const rows: Row[] = useMemo(() => {
    const q = query.trim().toLowerCase()
    const folderRows: Row[] = !folderId
      ? folders
          .filter((f) => !q || f.name.toLowerCase().includes(q))
          .map((folder) => ({ kind: 'folder' as const, key: `f:${folder.id}`, folder }))
      : []
    const docRows: Row[] = docs
      .filter((doc) => (folderId ? doc.folder_id === folderId : !doc.folder_id))
      .filter((doc) => !q || doc.name.toLowerCase().includes(q))
      .map((doc) => ({ kind: 'doc' as const, key: `d:${doc.id}`, doc }))
    docRows.sort((a, b) => {
      if (a.kind !== 'doc' || b.kind !== 'doc') return 0
      let cmp = 0
      if (sortKey === 'name') cmp = a.doc.name.localeCompare(b.doc.name, formatLocale())
      else if (sortKey === 'createdAt')
        cmp = (a.doc.created_at ?? '').localeCompare(b.doc.created_at ?? '')
      else cmp = (a.doc.updated_at ?? '').localeCompare(b.doc.updated_at ?? '')
      return sortDir === 'asc' ? cmp : -cmp
    })
    return [...folderRows, ...docRows]
  }, [docs, folders, folderId, query, sortKey, sortDir])

  const docKeys = rows.filter((r) => r.kind === 'doc').map((r) => r.key)
  const selectedKeys = docKeys.filter((k) => selected[k])
  const selectedDocs = docs.filter((d) => selected[`d:${d.id}`])
  const allSelected = docKeys.length > 0 && selectedKeys.length === docKeys.length
  const errorCount = docs.filter((d) => docUiStatus(d.status) === 'error').length
  const queueCount = docs.filter((d) =>
    ['waiting', 'running'].includes(docUiStatus(d.status)),
  ).length

  const toggleDocEnabled = useMutation({
    mutationFn: (doc: KbDocument) =>
      kbApi.updateDocument(doc.id, { enabled: !(doc.enabled ?? true) }),
    onSuccess: () => {
      toast('已更新启用状态')
      invalidate()
    },
    onError: (err) => toast(kbErrorText(err, '更新启用状态失败')),
  })

  const uploadLocal = async (file: File) => {
    const fileErr = validateKbFile({ name: file.name, size: file.size })
    if (fileErr) {
      toast(fileErr, 'error')
      return
    }
    try {
      const uploaded = await filesApi.uploadKbDocument(file)
      await kbApi.createDocument(
        kb.id,
        { file_id: uploaded.id, name: file.name, ...(folderId ? { folder_id: folderId } : {}) },
        `kb-doc-${Date.now()}`,
      )
      toast('已上传，开始解析与索引')
      invalidate()
    } catch (err) {
      toast(kbErrorText(err, '上传失败，请稍后重试'), 'error')
    }
  }

  const exportDoc = async (doc: KbDocument) => {
    try {
      const res = await kbApi.listChunks(doc.id, { limit: 100 })
      const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${doc.name}_chunks.json`
      a.click()
      URL.revokeObjectURL(url)
      toast('已导出分块')
    } catch (err) {
      toast(kbErrorText(err, '导出失败，请稍后重试'), 'error')
    }
  }

  const importItems: KbMenuItem[] = [
    {
      key: 'local',
      label: '本地文件',
      icon: <Icon name="upload" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'source' }),
    },
    {
      key: 'folder',
      label: '文件夹',
      icon: <Icon name="folder-plus" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'newFolder' }),
    },
    {
      key: 'text',
      label: '文本数据集',
      icon: <Icon name="file-text" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'custom' }),
    },
    {
      key: 'images',
      label: '图片数据集',
      icon: <Icon name="file-image" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'images' }),
    },
    {
      key: 'blank',
      label: '空白数据集',
      icon: <Icon name="file-text" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'blank' }),
    },
    { key: 'div1', label: '', onSelect: () => undefined },
    {
      key: 'template',
      label: '模版导入',
      icon: <Icon name="upload" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'template', mode: 'template' }),
    },
    {
      key: 'backup',
      label: '备份导入',
      icon: <Icon name="archive" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'template', mode: 'backup' }),
    },
  ]

  const sortMenu = (kind: 'name' | 'time'): KbMenuItem[] =>
    kind === 'name'
      ? [
          {
            key: 'name-asc',
            label: '按首字母升序',
            onSelect: () => {
              setSortKey('name')
              setSortDir('asc')
            },
          },
          {
            key: 'name-desc',
            label: '按首字母降序',
            onSelect: () => {
              setSortKey('name')
              setSortDir('desc')
            },
          },
        ]
      : [
          {
            key: 'created-asc',
            label: '创建时间正序',
            onSelect: () => {
              setSortKey('createdAt')
              setSortDir('asc')
            },
          },
          {
            key: 'created-desc',
            label: '创建时间倒序',
            onSelect: () => {
              setSortKey('createdAt')
              setSortDir('desc')
            },
          },
          {
            key: 'updated-asc',
            label: '更新时间正序',
            onSelect: () => {
              setSortKey('updatedAt')
              setSortDir('asc')
            },
          },
          {
            key: 'updated-desc',
            label: '更新时间倒序',
            onSelect: () => {
              setSortKey('updatedAt')
              setSortDir('desc')
            },
          },
        ]

  const rowMenu = (row: Row): KbMenuItem[] => {
    const items: KbMenuItem[] = [
      {
        key: 'rename',
        label: '重命名',
        icon: <Icon name="pencil" size={ICON_SIZE.sm} />,
        onSelect: () => setModal({ type: 'rename', row }),
      },
    ]
    if (row.kind === 'doc') {
      items.push({
        key: 'export',
        label: '导出分块',
        icon: <Icon name="download" size={ICON_SIZE.sm} />,
        onSelect: () => void exportDoc(row.doc),
      })
      items.push({
        key: 'move',
        label: '移动',
        icon: <Icon name="folder" size={ICON_SIZE.sm} />,
        onSelect: () => setModal({ type: 'move', rows: [row] }),
      })
    }
    items.push({ key: 'div', label: '', onSelect: () => undefined })
    items.push({
      key: 'delete',
      label: '删除',
      danger: true,
      icon: <Icon name="trash" size={ICON_SIZE.sm} />,
      onSelect: () =>
        row.kind === 'folder'
          ? setModal({ type: 'deleteFolder', folder: row.folder })
          : setModal({ type: 'delete', row }),
    })
    return items
  }

  return (
    <div className={styles.collPane}>
      <div className={styles.collHead}>
        <div className={styles.collHeadLeft}>
          <div className={styles.collTitle}>
            <Icon name={currentFolder ? 'folder' : 'file-text'} size={ICON_SIZE.md} />
            <span>
              {currentFolder ? currentFolder.name : '全部文件'}({rows.length})
            </span>
            {currentFolder && (
              <button
                type="button"
                className={styles.link}
                onClick={() => {
                  setFolderId(null)
                  setSelected({})
                }}
              >
                返回全部
              </button>
            )}
          </div>
        </div>
        <div className={styles.collHeadRight}>
          <div className={cn(styles.search, styles.collSearch)}>
            <Icon name="search" size={ICON_SIZE.md} />
            <input
              value={query}
              placeholder="搜索"
              aria-label="搜索资料"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <KbMenu
            label="新建/导入"
            items={importItems}
            wide
            align="end"
            triggerClassName={styles.btnPrimary}
            trigger={
              <>
                <span>新建/导入</span>
                <Icon name="chevron-down" size={ICON_SIZE.sm} />
              </>
            }
          />
        </div>
      </div>

      <div
        className={styles.tableScroll}
        tabIndex={0}
        role="region"
        aria-label="知识库文件列表，可横向滚动"
      >
        {loading ? (
          <SkeletonList rows={6} variant="table" label="正在加载资料…" />
        ) : error ? (
          <div className={cn(styles.stateBox, styles.errorBox)} role="alert">
            <Icon name="warning" size={ICON_SIZE.xl} />
            <b>资料加载失败</b>
            <span>{error}</span>
            <button type="button" className={styles.btnDefault} onClick={onReload}>
              重新加载
            </button>
          </div>
        ) : (
          <table className={styles.table} aria-label="知识库资料列表">
            <colgroup>
              <col className={styles.colCheck} />
              <col />
              <col className={styles.colMode} />
              <col className={styles.colAmount} />
              <col className={styles.colTime} />
              <col className={styles.colStatus} />
              <col className={styles.colEnable} />
              <col className={styles.colMore} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={styles.colCheck}>
                  <KbCheck
                    checked={allSelected}
                    label="全选当前资料"
                    onChange={(next) => {
                      const map: Record<string, boolean> = {}
                      if (next) docKeys.forEach((k) => (map[k] = true))
                      setSelected(map)
                    }}
                  />
                </th>
                <th scope="col">
                  <KbMenu
                    label="按名称排序"
                    align="start"
                    items={sortMenu('name')}
                    triggerClassName={cn(styles.sortBtn, sortKey === 'name' && styles.active)}
                    trigger={
                      <>
                        <span>名称</span>
                        <Icon name="chevron-down" size={ICON_SIZE.xs} />
                      </>
                    }
                  />
                </th>
                <th scope="col">处理模式</th>
                <th scope="col">数据量</th>
                <th scope="col">
                  <KbMenu
                    label="按时间排序"
                    align="start"
                    items={sortMenu('time')}
                    triggerClassName={cn(
                      styles.sortBtn,
                      (sortKey === 'createdAt' || sortKey === 'updatedAt') && styles.active,
                    )}
                    trigger={
                      <>
                        <span>创建/更新时间</span>
                        <Icon name="chevron-down" size={ICON_SIZE.xs} />
                      </>
                    }
                  />
                </th>
                <th scope="col">状态</th>
                <th scope="col">启用</th>
                <th scope="col" className={styles.colMore}>
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <div className={styles.collEmpty}>
                      <Icon name="inbox" size={ICON_SIZE.xl} />
                      <b>{query ? '没有匹配的资料' : '暂无资料'}</b>
                      <span>{query ? '换个关键词试试' : '点击右上角「新建/导入」添加资料'}</span>
                    </div>
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const isSel = row.kind === 'doc' && Boolean(selected[row.key])
                  if (row.kind === 'folder') {
                    return (
                      <tr
                        key={row.key}
                        className={styles.clickable}
                        onClick={() => {
                          setFolderId(row.folder.id)
                          setSelected({})
                          setQuery('')
                        }}
                      >
                        <td className={styles.colCheck}>
                          <KbCheck
                            checked={false}
                            label={`选择 ${row.folder.name}`}
                            onChange={() => toast('文件夹不支持勾选，请进入文件夹选择资料')}
                          />
                        </td>
                        <td>
                          <div className={styles.collName}>
                            <span className={cn(styles.fileIco, styles.folderIco)}>
                              <Icon name="folder" size={ICON_SIZE.md} />
                            </span>
                            <span className={styles.docName} title={row.folder.name}>
                              {row.folder.name}
                            </span>
                          </div>
                        </td>
                        <td>—</td>
                        <td>—</td>
                        <td>
                          <div className={styles.collTime}>{fmtDate(row.folder.created_at)}</div>
                        </td>
                        <td>
                          <span className={cn(styles.status, styles.waiting)}>
                            <span className={styles.statusDot} />
                            <span>文件夹</span>
                          </span>
                        </td>
                        <td />
                        <td className={styles.colMore}>
                          <KbMenu
                            label={`更多操作 ${row.folder.name}`}
                            items={rowMenu(row)}
                            className={styles.rowMore}
                            stopPropagation
                          />
                        </td>
                      </tr>
                    )
                  }
                  const doc = row.doc
                  const st = DOC_STATUS_META[docUiStatus(doc.status)]
                  return (
                    <tr key={row.key} className={styles.clickable}>
                      <td className={styles.colCheck}>
                        <KbCheck
                          checked={isSel}
                          label={`选择 ${doc.name}`}
                          onChange={(next) => setSelected((prev) => ({ ...prev, [row.key]: next }))}
                        />
                      </td>
                      <td>
                        <div className={styles.collName}>
                          <span className={styles.fileIco}>
                            <Icon name="file-text" size={ICON_SIZE.md} />
                          </span>
                          <span className={styles.docName} title={doc.name}>
                            {doc.name}
                          </span>
                        </div>
                      </td>
                      <td>{docModeText(doc)}</td>
                      <td>{doc.chunk_count == null ? '—' : doc.chunk_count}</td>
                      <td>
                        <div className={styles.collTime}>
                          {fmtDate(doc.created_at)}
                          <br />
                          {fmtDate(doc.updated_at ?? doc.created_at)}
                        </div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={cn(
                            styles.status,
                            styles[st.cls],
                            st.cls !== 'ready' && styles.expandable,
                          )}
                          onClick={(event) => {
                            event.stopPropagation()
                            if (st.cls === 'error') setModal({ type: 'errors' })
                            else if (st.cls !== 'ready') setModal({ type: 'state', doc })
                          }}
                        >
                          <span className={styles.statusDot} />
                          <span>{st.label}</span>
                        </button>
                      </td>
                      <td>
                        <KbSwitch
                          checked={doc.enabled ?? true}
                          label={doc.enabled === false ? `启用 ${doc.name}` : `禁用 ${doc.name}`}
                          disabled={toggleDocEnabled.isPending}
                          onChange={() => toggleDocEnabled.mutate(doc)}
                        />
                      </td>
                      <td className={styles.colMore}>
                        <KbMenu
                          label={`更多操作 ${doc.name}`}
                          items={rowMenu(row)}
                          className={styles.rowMore}
                          stopPropagation
                        />
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        )}
      </div>

      {(errorCount > 0 || queueCount > 0) && (
        <div className={styles.collFoot}>
          {errorCount > 0 && (
            <button
              type="button"
              className={styles.collErrBtn}
              onClick={() => setModal({ type: 'errors' })}
            >
              训练异常（{errorCount}）
            </button>
          )}
          {queueCount > 0 && (
            <button
              type="button"
              className={styles.btnDefault}
              onClick={() => setModal({ type: 'queue' })}
            >
              排队情况（{queueCount}）
            </button>
          )}
        </div>
      )}

      {selectedKeys.length > 0 && (
        <div className={styles.floatBar}>
          <span>
            已选择 <span className={styles.selectedN}>{selectedKeys.length}</span> 项
          </span>
          <span className={styles.sep} />
          <button type="button" className={styles.link} onClick={() => setSelected({})}>
            取消选择
          </button>
          <button
            type="button"
            className={styles.link}
            onClick={() =>
              setModal({
                type: 'move',
                rows: docs
                  .filter((d) => selected[`d:${d.id}`])
                  .map((d) => ({ kind: 'doc', key: `d:${d.id}`, doc: d })),
              })
            }
          >
            <Icon name="folder" size={ICON_SIZE.sm} />
            <span>批量移动</span>
          </button>
          <button
            type="button"
            className={cn(styles.link, styles.linkDanger)}
            onClick={() => setModal({ type: 'batchDelete', docs: selectedDocs })}
          >
            <Icon name="trash" size={ICON_SIZE.sm} />
            <span>批量删除</span>
          </button>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void uploadLocal(file)
        }}
      />

      {modal?.type === 'source' && (
        <SourceDialog
          onClose={() => setModal(null)}
          onPick={(source) => {
            setModal(null)
            if (source === 'fileLocal') fileInputRef.current?.click()
            else if (source === 'fileLink') setModal({ type: 'website' })
            else setModal({ type: 'custom' })
          }}
        />
      )}
      {modal?.type === 'newFolder' && (
        <DocFolderCreateDialog kbId={kb.id} onClose={() => setModal(null)} onDone={invalidate} />
      )}
      {modal?.type === 'blank' && (
        <BlankDocDialog kbId={kb.id} onClose={() => setModal(null)} onDone={invalidate} />
      )}
      {modal?.type === 'custom' && (
        <CustomTextDialog kbId={kb.id} onClose={() => setModal(null)} onDone={invalidate} />
      )}
      {modal?.type === 'images' && (
        <ImageDatasetDialog
          kb={kb}
          folderId={folderId}
          onClose={() => {
            setModal(null)
            invalidate()
          }}
          onDone={invalidate}
        />
      )}
      {modal?.type === 'template' && (
        <TemplateImportDialog
          kbId={kb.id}
          mode={modal.mode}
          onClose={() => setModal(null)}
          onDone={invalidate}
        />
      )}
      {modal?.type === 'rename' && modal.row.kind === 'doc' && (
        <KbRenameDialog
          title="重命名"
          label="名称"
          initial={modal.row.doc.name}
          confirmLabel="保存"
          onClose={() => setModal(null)}
          onSubmit={async (name) => {
            await kbApi.updateDocument(modal.row.kind === 'doc' ? modal.row.doc.id : '', { name })
            invalidate()
          }}
        />
      )}
      {modal?.type === 'rename' && modal.row.kind === 'folder' && (
        <KbRenameDialog
          title="重命名"
          label="名称"
          initial={modal.row.folder.name}
          confirmLabel="保存"
          onClose={() => setModal(null)}
          onSubmit={async (name) => {
            if (modal.row.kind !== 'folder') return
            await kbApi.updateDocFolder(modal.row.folder.id, { name })
            invalidate()
          }}
        />
      )}
      {modal?.type === 'delete' && modal.row.kind === 'doc' && (
        <KbConfirmDialog
          title="删除资料"
          danger
          confirmLabel="删除"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            if (modal.row.kind !== 'doc') return
            await kbApi.deleteDocument(modal.row.doc.id)
            toast('已删除资料')
            invalidate()
          }}
        >
          <p className={styles.confirmText}>{`确定要删除「${modal.row.doc.name}」吗？`}</p>
          <p className={styles.delWarn}>该资料及其分块、向量索引将一并删除，且无法恢复。</p>
        </KbConfirmDialog>
      )}
      {modal?.type === 'deleteFolder' && (
        <KbConfirmDialog
          title="删除文件夹"
          danger
          confirmLabel="删除"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            await kbApi.deleteDocFolder(modal.folder.id)
            if (folderId === modal.folder.id) setFolderId(null)
            toast('已删除文件夹')
            invalidate()
          }}
        >
          <p className={styles.confirmText}>{`确定要删除文件夹「${modal.folder.name}」吗？`}</p>
          <p className={styles.delWarn}>文件夹内的资料将移动到根目录，且不会删除资料本身。</p>
        </KbConfirmDialog>
      )}
      {modal?.type === 'move' &&
        (() => {
          const rowsToMove = modal.rows
          const targets =
            rowsToMove.length === 1 && rowsToMove[0]?.kind === 'doc'
              ? [rowsToMove[0].doc]
              : docs.filter((d) => rowsToMove.some((r) => r.kind === 'doc' && r.doc.id === d.id))
          return (
            <DocMoveDialog
              kbId={kb.id}
              targets={targets}
              folders={folders}
              currentFolderId={folderId}
              onClose={() => setModal(null)}
              onMoved={() => {
                setSelected({})
                invalidate()
              }}
            />
          )
        })()}
      {modal?.type === 'batchDelete' && (
        <KbConfirmDialog
          title="批量删除"
          danger
          confirmLabel="删除"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            for (const doc of modal.docs) await kbApi.deleteDocument(doc.id)
            setSelected({})
            toast('已批量删除')
            invalidate()
          }}
        >
          <p className={styles.confirmText}>{`确定要删除选中的 ${modal.docs.length} 份资料吗？`}</p>
          <p className={styles.delWarn}>其中的资料与索引将一并删除，且无法恢复。</p>
        </KbConfirmDialog>
      )}
      {modal?.type === 'website' && (
        <WebsiteConfigDialog
          kb={kb}
          onClose={() => setModal(null)}
          onSyncRequest={(url, selector) => setModal({ type: 'websiteSync', url, selector })}
        />
      )}
      {modal?.type === 'websiteSync' && (
        <WebsiteSyncDialog
          kb={kb}
          url={modal.url}
          selector={modal.selector}
          onClose={() => setModal(null)}
          onSynced={invalidate}
        />
      )}
      {modal?.type === 'errors' && (
        <TrainingErrorsDialog
          docs={docs}
          onClose={() => setModal(null)}
          onView={(doc) => setModal({ type: 'state', doc })}
          onRetry={(doc) => setModal({ type: 'retrain', doc })}
        />
      )}
      {modal?.type === 'queue' && (
        <QueueDialog kbName={kb.name} docs={docs} onClose={() => setModal(null)} />
      )}
      {modal?.type === 'state' && (
        <TrainingStateDialog
          doc={modal.doc}
          onClose={() => setModal(null)}
          onRetrain={() => setModal({ type: 'retrain', doc: modal.doc })}
        />
      )}
      {modal?.type === 'retrain' && (
        <div>
          <RetrainDialog
            doc={modal.doc}
            onClose={() => setModal(null)}
            onRetried={() => {
              toast('已重新提交训练')
              invalidate()
            }}
          />
        </div>
      )}
    </div>
  )
}
