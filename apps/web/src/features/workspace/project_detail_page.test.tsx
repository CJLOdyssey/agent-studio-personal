// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { ToastProvider } from '../../components/ui/toast'
import type { Project } from '../../api/endpoints'
import { ProjectDetailPage } from './project_detail_page'

const api = vi.hoisted(() => ({
  getProject: vi.fn(),
  updateProject: vi.fn(),
  archiveProject: vi.fn(),
  restoreProject: vi.fn(),
  removeProject: vi.fn(),
  conversations: vi.fn(),
  files: vi.fn(),
  addFile: vi.fn(),
  removeFile: vi.fn(),
  memories: vi.fn(),
  addMemory: vi.fn(),
  removeMemory: vi.fn(),
  setKbs: vi.fn(),
  listTodos: vi.fn(),
  listArtifacts: vi.fn(),
  listKbs: vi.fn(),
  uploadProjectFile: vi.fn(),
}))

vi.mock('../../api/endpoints', () => ({
  projectsApi: {
    get: api.getProject,
    update: api.updateProject,
    archive: api.archiveProject,
    restore: api.restoreProject,
    remove: api.removeProject,
    conversations: api.conversations,
    files: api.files,
    addFile: api.addFile,
    removeFile: api.removeFile,
    memories: api.memories,
    addMemory: api.addMemory,
    removeMemory: api.removeMemory,
    setKbs: api.setKbs,
  },
  filesApi: {
    uploadProjectFile: api.uploadProjectFile,
  },
  todosApi: {
    list: api.listTodos,
  },
  artifactsApi: {
    list: api.listArtifacts,
  },
  kbApi: {
    list: api.listKbs,
  },
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: '季度复盘',
    description: '汇总季度结果',
    instructions: '先给结论，再列证据',
    tone: 'blue',
    status: 'active',
    kb_ids: ['kb1'],
    counts: {
      total_todos: 1,
      todo: 1,
      doing: 0,
      done: 0,
      conversations: 1,
      artifacts: 1,
      files: 1,
    },
    version: 2,
    created_at: '2026-12-20T08:00:00.000Z',
    updated_at: '2026-12-22T08:00:00.000Z',
    ...overrides,
  }
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/workspace/projects/p1']}>
          <Routes>
            <Route
              path="/workspace/projects/:projectId"
              element={
                <>
                  <ProjectDetailPage />
                  <LocationProbe />
                </>
              }
            />
            <Route path="*" element={<LocationProbe />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

let project: Project

beforeEach(() => {
  vi.clearAllMocks()
  project = makeProject()
  api.getProject.mockImplementation(async () => project)
  api.updateProject.mockImplementation(async (_id: string, body: Partial<Project>) => {
    project = { ...project, ...body, version: project.version + 1 }
    return project
  })
  api.archiveProject.mockImplementation(async () => {
    project = { ...project, status: 'archived', archived_at: '2026-12-23T01:00:00.000Z' }
    return { project, affected_task_count: 2 }
  })
  api.restoreProject.mockImplementation(async () => {
    project = { ...project, status: 'active', archived_at: null }
    return { project, affected_task_count: 2 }
  })
  api.conversations.mockResolvedValue({
    items: [
      {
        id: 'c1',
        title: '季度复盘对话',
        status: 'replied',
        version: 1,
        updated_at: '2026-12-22T09:00:00.000Z',
      },
    ],
  })
  api.files.mockResolvedValue({
    items: [
      {
        id: 'f1',
        file_id: 'file1',
        name: 'notes.md',
        ext: '.md',
        size: 2048,
        excerpt: '项目资料摘录内容',
        readable: true,
        created_at: '2026-12-21T08:00:00.000Z',
      },
    ],
  })
  api.memories.mockResolvedValue({
    items: [{ id: 'm1', content: '汇报保持简洁', created_at: '2026-12-21T08:00:00.000Z' }],
  })
  api.listTodos.mockResolvedValue({
    items: [
      {
        id: 't1',
        title: '整理季度数据',
        status: 'doing',
        priority: 'high',
        repeat: 'none',
        due_date: '2026-12-24',
        version: 1,
      },
    ],
    next_cursor: null,
  })
  api.listArtifacts.mockResolvedValue({
    items: [
      {
        id: 'a1',
        name: '季度复盘.md',
        type: 'markdown',
        revision: 2,
        version_count: 2,
        version: 1,
        updated_at: '2026-12-22T10:00:00.000Z',
      },
    ],
    next_cursor: null,
  })
  api.listKbs.mockResolvedValue({
    items: [
      {
        id: 'kb1',
        name: '季度知识库',
        embedding_model_id: 'm-embed',
        status: 'ready',
        document_count: 3,
      },
      {
        id: 'kb2',
        name: '补充知识库',
        embedding_model_id: 'm-embed',
        status: 'ready',
        document_count: 1,
      },
    ],
    next_cursor: null,
  })
})

afterEach(() => cleanup())

describe('ProjectDetailPage', () => {
  it('shows real project context and routes to project chat, todo and scheduled creation', async () => {
    const user = userEvent.setup()
    renderPage()
    expect(await screen.findByRole('heading', { name: '季度复盘' })).toBeInTheDocument()
    expect(screen.getByText('项目资料摘录内容')).toBeInTheDocument()
    expect(screen.getByText('季度复盘对话')).toBeInTheDocument()
    expect(screen.getByText('整理季度数据')).toBeInTheDocument()
    expect(screen.getByText('季度复盘.md')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '在此项目中对话' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/chat?project=p1')
  })

  it('opens project creation entries with the project preselected', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('heading', { name: '季度复盘' })
    await user.click(screen.getByRole('button', { name: '新建待办任务' }))
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/workspace?tab=tasks&create=todo&project=p1',
    )
  })

  it('disables project actions when archived while keeping project editing available', async () => {
    project = makeProject({ status: 'archived', archived_at: '2026-12-22T11:00:00.000Z' })
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('项目已归档')
    const chat = screen.getByRole('button', { name: '在此项目中对话' })
    expect(chat).toBeDisabled()
    expect(screen.getByRole('button', { name: '新建待办任务' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '新建定时任务' })).toBeDisabled()
    expect(screen.getByLabelText('上传项目资料')).toBeDisabled()
    expect(screen.getByLabelText('项目记忆内容')).toBeDisabled()
    expect(screen.getByRole('button', { name: '保存关联' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: /季度知识库/ })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '编辑项目' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑项目' })
    const nameInput = within(dialog).getByLabelText('项目名称')
    await user.clear(nameInput)
    await user.type(nameInput, '归档后改名')
    await user.click(within(dialog).getByRole('button', { name: '保存项目' }))
    await waitFor(() => expect(api.updateProject).toHaveBeenCalled())
    expect(api.updateProject).toHaveBeenCalledWith('p1', {
      name: '归档后改名',
      description: '汇总季度结果',
      instructions: '先给结论，再列证据',
    })
  })

  it('archives and restores a project with affected task counts', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('heading', { name: '季度复盘' })
    await user.click(screen.getByRole('button', { name: '归档项目' }))
    await screen.findByText('项目已归档')
    expect(api.archiveProject).toHaveBeenCalledWith('p1')
    expect(screen.getByText(/2 个关联定时任务已暂停/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '恢复项目' }))
    await waitFor(() => expect(api.restoreProject).toHaveBeenCalledWith('p1'))
    await waitFor(() => expect(screen.queryByText('项目已归档')).not.toBeInTheDocument())
  })
})
