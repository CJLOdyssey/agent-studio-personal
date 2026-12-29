import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { kbApi, type KBFolder, type KnowledgeBase } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { SkeletonList } from '../../components/ui/skeleton'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { useToast } from '../../components/ui/toast'
import { kbErrorText } from './knowledge_utils'
import styles from './knowledge.module.css'
import { FolderCard, KbCard } from './kb_card'
import { KbMenu, type KbMenuItem } from './kb_controls'
import { CreateKbModal } from './create_kb_modal'
import { KbEditDialog } from './kb_edit_dialog'
import { FolderDialog } from './folder_dialog'
import { KbMoveDialog } from './kb_move_dialog'
import { BatchDeleteKbDialog, DeleteFolderDialog, DeleteKbDialog } from './kb_dialogs'
import { KbExportDialog } from './kb_dataset_export_dialogs'

type SortKey =
  'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc' | 'name_asc' | 'name_desc'

const SORT_LABELS: Record<SortKey, string> = {
  updated_desc: '最近修改',
  updated_asc: '最早修改',
  created_desc: '最新创建',
  created_asc: '最早创建',
  name_asc: '名称 A→Z',
  name_desc: '名称 Z→A',
}

type Card =
  { kind: 'folder'; folder: KBFolder; kbCount: number } | { kind: 'kb'; kb: KnowledgeBase }

export function KnowledgeListPage() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const qc = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const [folderId, setFolderId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>('updated_desc')
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [modal, setModal] = useState<
    | { type: 'create' }
    | { type: 'folderCreate' }
    | { type: 'folderEdit'; folder: KBFolder }
    | { type: 'editKb'; kb: KnowledgeBase }
    | { type: 'moveKb'; targets: KnowledgeBase[] }
    | { type: 'deleteKb'; kb: KnowledgeBase }
    | { type: 'deleteFolder'; folder: KBFolder }
    | { type: 'batchDelete'; targets: KnowledgeBase[] }
    | { type: 'exportKb'; kb: KnowledgeBase }
    | null
  >(searchParams.get('create') === '1' ? { type: 'create' } : null)

  const foldersQuery = useQuery({ queryKey: ['kb', 'folders'], queryFn: () => kbApi.listFolders() })
  const listQuery = useQuery({
    queryKey: ['kb', 'list'],
    queryFn: () => kbApi.list({ limit: 100 }),
  })
  const allKbs = useMemo(() => listQuery.data?.items ?? [], [listQuery.data])
  const folders = useMemo(() => foldersQuery.data?.items ?? [], [foldersQuery.data])
  const activeFolder = folderId ? (folders.find((f) => f.id === folderId) ?? null) : null

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['kb', 'folders'] })
    void qc.invalidateQueries({ queryKey: ['kb', 'list'] })
  }

  const cards: Card[] = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list: Card[] = []
    if (!folderId) {
      for (const folder of folders) {
        if (q && !`${folder.name} ${folder.description ?? ''}`.toLowerCase().includes(q)) continue
        const kbCount = allKbs.filter((kb) => kb.folder_id === folder.id).length
        list.push({ kind: 'folder', folder, kbCount })
      }
    }
    for (const kb of allKbs) {
      if (folderId ? kb.folder_id !== folderId : Boolean(kb.folder_id)) continue
      if (q && !`${kb.name} ${kb.description ?? ''}`.toLowerCase().includes(q)) continue
      list.push({ kind: 'kb', kb })
    }
    const dir = sort.endsWith('_asc') ? 1 : -1
    list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      if (sort.startsWith('name')) {
        const an = a.kind === 'folder' ? a.folder.name : a.kb.name
        const bn = b.kind === 'folder' ? b.folder.name : b.kb.name
        return an.localeCompare(bn, 'zh') * dir
      }
      const created = sort.startsWith('created')
      const at =
        a.kind === 'folder'
          ? created
            ? (a.folder.created_at ?? '')
            : (a.folder.created_at ?? '')
          : created
            ? (a.kb.created_at ?? '')
            : (a.kb.updated_at ?? '')
      const bt =
        b.kind === 'folder'
          ? created
            ? (b.folder.created_at ?? '')
            : (b.folder.created_at ?? '')
          : created
            ? (b.kb.created_at ?? '')
            : (b.kb.updated_at ?? '')
      return at.localeCompare(bt) * dir
    })
    return list
  }, [allKbs, folders, folderId, query, sort])

  const selectedKbs = allKbs.filter((kb) => selected[kb.id])
  const selectedCount = selectedKbs.length

  const sortItems: KbMenuItem[] = (Object.keys(SORT_LABELS) as SortKey[]).map((key) => ({
    key,
    label: SORT_LABELS[key],
    onSelect: () => setSort(key),
  }))

  const newItems: KbMenuItem[] = [
    {
      key: 'kb',
      label: '新建知识库',
      icon: <Icon name="book-open" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'create' }),
    },
    {
      key: 'folder',
      label: '新建文件夹',
      icon: <Icon name="folder-plus" size={ICON_SIZE.md} />,
      onSelect: () => setModal({ type: 'folderCreate' }),
    },
  ]

  const kbMenu = (kb: KnowledgeBase): KbMenuItem[] => [
    {
      key: 'edit',
      label: '编辑信息',
      icon: <Icon name="pencil" size={ICON_SIZE.sm} />,
      onSelect: () => setModal({ type: 'editKb', kb }),
    },
    {
      key: 'move',
      label: '移动',
      icon: <Icon name="folder" size={ICON_SIZE.sm} />,
      onSelect: () => setModal({ type: 'moveKb', targets: [kb] }),
    },
    {
      key: 'export',
      label: '导出',
      icon: <Icon name="download" size={ICON_SIZE.sm} />,
      onSelect: () => setModal({ type: 'exportKb', kb }),
    },
    { key: 'div', label: '', onSelect: () => undefined },
    {
      key: 'delete',
      label: '删除',
      danger: true,
      icon: <Icon name="trash" size={ICON_SIZE.sm} />,
      onSelect: () => setModal({ type: 'deleteKb', kb }),
    },
  ]

  const folderMenu = (folder: KBFolder): KbMenuItem[] => [
    {
      key: 'rename',
      label: '重命名',
      icon: <Icon name="pencil" size={ICON_SIZE.sm} />,
      onSelect: () => setModal({ type: 'folderEdit', folder }),
    },
    { key: 'div', label: '', onSelect: () => undefined },
    {
      key: 'delete',
      label: '删除文件夹',
      danger: true,
      icon: <Icon name="trash" size={ICON_SIZE.sm} />,
      onSelect: () => setModal({ type: 'deleteFolder', folder }),
    },
  ]

  const loading = foldersQuery.isLoading || listQuery.isLoading
  const loadError = foldersQuery.isError
    ? kbErrorText(foldersQuery.error, '文件夹加载失败，请稍后重试')
    : listQuery.isError
      ? kbErrorText(listQuery.error, '知识库加载失败，请稍后重试')
      : null

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        {folderId ? (
          <>
            <button
              type="button"
              className={styles.crumbBtn}
              onClick={() => {
                setFolderId(null)
                setSelected({})
              }}
            >
              <Icon name="chevron-left" size={ICON_SIZE.md} />
              <span>知识库</span>
            </button>
            <span className={styles.crumbSep}>
              <Icon name="chevron-right" size={ICON_SIZE.sm} />
            </span>
            <h1 className={styles.title}>{activeFolder?.name ?? '文件夹'}</h1>
          </>
        ) : (
          <h1 className={styles.title}>我的知识库</h1>
        )}
        <div className={cn(styles.search, styles.kbSearch)}>
          <Icon name="search" size={ICON_SIZE.md} />
          <input
            value={query}
            placeholder="知识库名称"
            aria-label="搜索知识库"
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className={styles.searchClear}
              aria-label="清空搜索"
              onClick={() => setQuery('')}
            >
              <Icon name="close" size={ICON_SIZE.xs} />
            </button>
          )}
        </div>
        <KbMenu
          label="排序方式"
          items={sortItems}
          align="start"
          triggerClassName={styles.filterBtn}
          trigger={
            <>
              <span>
                <span className={styles.filterLabel}>排序：</span>
                {SORT_LABELS[sort]}
              </span>
              <Icon name="chevron-down" size={ICON_SIZE.xs} />
            </>
          }
        />
        <div className={styles.headActions}>
          <button
            type="button"
            className={cn(styles.btnOutline, selecting && styles.active)}
            onClick={() => {
              setSelecting((v) => !v)
              setSelected({})
            }}
          >
            批量管理
          </button>
          <KbMenu
            label="新建"
            items={newItems}
            triggerClassName={styles.btnPrimary}
            trigger={
              <>
                <span>新建</span>
                <Icon name="chevron-down" size={ICON_SIZE.sm} />
              </>
            }
          />
        </div>
      </div>

      <div className={styles.content}>
        {loading ? (
          <SkeletonList rows={6} variant="grid" label="正在加载知识库…" />
        ) : loadError ? (
          <div className={cn(styles.stateBox, styles.errorBox)} role="alert">
            <Icon name="warning" size={ICON_SIZE.xl} />
            <b>知识库加载失败</b>
            <span>{loadError}</span>
            <button
              type="button"
              className={styles.btnDefault}
              onClick={() => {
                void foldersQuery.refetch()
                void listQuery.refetch()
              }}
            >
              重新加载
            </button>
          </div>
        ) : (
          <div className={styles.grid}>
            {cards.length === 0 ? (
              <div className={styles.kbEmpty}>
                <Icon name="inbox" size={ICON_SIZE.xl} />
                <b>{query ? '没有找到匹配的知识库' : '还没有知识库'}</b>
                <span>{query ? '换个关键词试试' : '点击右上角「新建」创建第一个知识库'}</span>
              </div>
            ) : (
              cards.map((card) =>
                card.kind === 'folder' ? (
                  <div key={`f-${card.folder.id}`}>
                    <FolderCard
                      folder={card.folder}
                      kbCount={card.kbCount}
                      selecting={selecting}
                      menuItems={folderMenu(card.folder)}
                      onOpen={() => {
                        setFolderId(card.folder.id)
                        setSelected({})
                        setQuery('')
                      }}
                    />
                  </div>
                ) : (
                  <KbCard
                    key={`kb-${card.kb.id}`}
                    kb={card.kb}
                    selecting={selecting}
                    selected={Boolean(selected[card.kb.id])}
                    menuItems={kbMenu(card.kb)}
                    onOpen={() => {
                      if (selecting) {
                        setSelected((prev) => ({ ...prev, [card.kb.id]: !prev[card.kb.id] }))
                      } else {
                        navigate(`/knowledge/${card.kb.id}`)
                      }
                    }}
                    onToggleSelect={() =>
                      setSelected((prev) => ({ ...prev, [card.kb.id]: !prev[card.kb.id] }))
                    }
                  />
                ),
              )
            )}
          </div>
        )}
      </div>

      {selecting && (
        <div className={styles.floatBar}>
          <span>
            已选择 <span className={styles.selectedN}>{selectedCount}</span> 项
          </span>
          <span className={styles.sep} />
          <button
            type="button"
            className={styles.link}
            onClick={() => {
              setSelecting(false)
              setSelected({})
            }}
          >
            取消选择
          </button>
          <button
            type="button"
            className={styles.link}
            disabled={selectedCount === 0}
            onClick={() => setModal({ type: 'moveKb', targets: selectedKbs })}
          >
            <Icon name="folder" size={ICON_SIZE.sm} />
            <span>批量移动</span>
          </button>
          <button
            type="button"
            className={cn(styles.link, styles.linkDanger)}
            disabled={selectedCount === 0}
            onClick={() => setModal({ type: 'batchDelete', targets: selectedKbs })}
          >
            <Icon name="trash" size={ICON_SIZE.sm} />
            <span>批量删除</span>
          </button>
        </div>
      )}

      {modal?.type === 'create' && (
        <CreateKbModal
          open
          defaultFolderId={folderId}
          onClose={() => {
            setModal(null)
            if (searchParams.get('create') === '1') {
              const next = new URLSearchParams(searchParams)
              next.delete('create')
              setSearchParams(next, { replace: true })
            }
          }}
          onCreated={(kb) => {
            toast('知识库已创建')
            setModal(null)
            refresh()
            navigate(`/knowledge/${kb.id}`)
          }}
        />
      )}
      {modal?.type === 'folderCreate' && (
        <FolderDialog
          key="new-folder"
          folder={null}
          open
          onClose={() => setModal(null)}
          onSaved={() => {
            toast('文件夹已创建')
            setModal(null)
            refresh()
          }}
        />
      )}
      {modal?.type === 'folderEdit' && (
        <FolderDialog
          key={`edit-${modal.folder.id}`}
          folder={modal.folder}
          open
          onClose={() => setModal(null)}
          onSaved={() => {
            toast('文件夹已保存')
            setModal(null)
            refresh()
          }}
        />
      )}
      {modal?.type === 'editKb' && (
        <KbEditDialog
          kb={modal.kb}
          onClose={() => setModal(null)}
          onSaved={() => {
            toast('已保存知识库信息')
            setModal(null)
            refresh()
          }}
        />
      )}
      {modal?.type === 'moveKb' && (
        <KbMoveDialog
          targets={modal.targets}
          folders={folders}
          onClose={() => setModal(null)}
          onMoved={() => {
            toast('已移动')
            setSelected({})
            setModal(null)
            refresh()
          }}
        />
      )}
      {modal?.type === 'deleteKb' && (
        <DeleteKbDialog
          kb={modal.kb}
          onClose={() => setModal(null)}
          onDeleted={() => {
            toast('已删除知识库')
            setModal(null)
            refresh()
          }}
        />
      )}
      {modal?.type === 'exportKb' && (
        <KbExportDialog kb={modal.kb} onClose={() => setModal(null)} />
      )}
      {modal?.type === 'deleteFolder' && (
        <DeleteFolderDialog
          folder={modal.folder}
          kbCount={allKbs.filter((kb) => kb.folder_id === modal.folder.id).length}
          onClose={() => setModal(null)}
          onDeleted={() => {
            toast('已删除文件夹')
            if (folderId === modal.folder.id) setFolderId(null)
            setModal(null)
            refresh()
          }}
        />
      )}
      {modal?.type === 'batchDelete' && (
        <BatchDeleteKbDialog
          targets={modal.targets}
          onClose={() => setModal(null)}
          onDeleted={() => {
            toast('已批量删除')
            setSelecting(false)
            setSelected({})
            setModal(null)
            refresh()
          }}
        />
      )}
    </div>
  )
}
