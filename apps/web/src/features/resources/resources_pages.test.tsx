// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ApiError } from '../../auth_store'
import { ToastProvider } from '../../components/ui/toast'
import { resourcesApi, type ResourceItem } from '../../api/endpoints'
import { ResourcesPage } from './resources_page'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const listResources = vi.mocked(resourcesApi.list)
const createResource = vi.mocked(resourcesApi.create)
const updateResource = vi.mocked(resourcesApi.update)
const removeResource = vi.mocked(resourcesApi.remove)
const listReferences = vi.mocked(resourcesApi.references)
const bulkResources = vi.mocked(resourcesApi.bulk)

function makeSkill(overrides: Partial<ResourceItem> = {}): ResourceItem {
  return {
    id: 'skill-1',
    type: 'skill',
    name: '需求拆解',
    description: '把需求拆解为可执行步骤',
    content: '步骤一：读取输入\n步骤二：输出结果',
    status: 'enabled',
    tool: null,
    mcp: null,
    reference_count: 2,
    version: 3,
    created_at: '2026-12-21T08:00:00.000Z',
    updated_at: '2026-12-22T08:00:00.000Z',
    ...overrides,
  }
}

function makePrompt(overrides: Partial<ResourceItem> = {}): ResourceItem {
  return {
    id: 'prompt-1',
    type: 'prompt',
    name: '周报生成',
    description: '按主题整理周报',
    content: '请围绕 {{topic}} 为 {{audience}} 输出周报，再次强调 {{ topic }}。',
    status: 'enabled',
    tool: null,
    mcp: null,
    reference_count: 1,
    version: 4,
    created_at: '2026-12-21T09:00:00.000Z',
    updated_at: '2026-12-22T09:00:00.000Z',
    ...overrides,
  }
}

function renderAt(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ToastProvider>
          <Routes>
            <Route path="/resources" element={<ResourcesPage />} />
            <Route path="/agents/:id" element={<div>智能体详情路由</div>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
  vi.clearAllMocks()
  listResources.mockResolvedValue({
    items: [
      makeSkill(),
      makePrompt(),
      makePrompt({
        id: 'prompt-2',
        name: '会议纪要',
        description: '提炼会议结论',
        content: '整理会议纪要',
        reference_count: 0,
        version: 1,
      }),
    ],
  } as never)
  listReferences.mockResolvedValue({
    items: [{ id: 'agent-1', name: '报告助手', description: '生成周报', icon: '报' }],
  } as never)
})

afterEach(() => {
  cleanup()
})

describe('ResourcesPage tabs, search and references', () => {
  it('switches between skills and prompts, filters with search and opens the references dialog', async () => {
    const user = userEvent.setup()
    renderAt('/resources')
    await screen.findByText('需求拆解')
    expect(screen.getByRole('tab', { name: /^技能/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: /^提示词/ })).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByText('技能包 · SKILL.md')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /引用智能体（2）/ })).toHaveTextContent('引用 2')

    await user.click(screen.getByRole('tab', { name: /^提示词/ }))
    await screen.findByText('周报生成')
    expect(screen.getByRole('tab', { name: /^提示词/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('系统提示词 · 2 个变量')).toBeInTheDocument()
    expect(screen.queryByText('需求拆解')).not.toBeInTheDocument()

    const search = screen.getByRole('searchbox', { name: '搜索提示词' })
    await user.type(search, '不存在')
    expect(screen.getByText('没有找到匹配的提示词')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清空搜索' }))
    expect(await screen.findByText('会议纪要')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /查看提示词 周报生成 的引用智能体（1）/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('引用「周报生成」的智能体')).toBeInTheDocument()
    const link = await within(dialog).findByRole('link', { name: '查看智能体' })
    expect(link).toHaveAttribute('href', '/agents/agent-1')
    expect(within(dialog).getByText('报告助手')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('opens directly on the prompts tab from the query string', async () => {
    renderAt('/resources?tab=prompts')
    expect(await screen.findByText('周报生成')).toBeInTheDocument()
    expect(screen.queryByText('需求拆解')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^提示词/ })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('ResourcesPage editor', () => {
  it('validates a new skill, creates it and maps duplicate name errors inline', async () => {
    const user = userEvent.setup()
    const created = makeSkill({
      id: 'skill-new',
      name: '复盘',
      description: null,
      reference_count: 0,
      version: 1,
    })
    createResource.mockResolvedValueOnce(created as never)
    renderAt('/resources')
    await screen.findByText('需求拆解')

    await user.click(screen.getByRole('button', { name: '新建技能' }))
    let dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: '创建技能' }))
    expect(within(dialog).getByText('请输入资源名称')).toBeInTheDocument()
    expect(within(dialog).getByText('请输入技能内容')).toBeInTheDocument()
    expect(createResource).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText('技能名称'), '  复盘  ')
    await user.type(within(dialog).getByLabelText('技能内容'), '整理本周结论与下周计划')
    await user.click(within(dialog).getByRole('button', { name: '创建技能' }))
    await waitFor(() => {
      expect(createResource).toHaveBeenCalledWith({
        type: 'skill',
        name: '复盘',
        description: null,
        content: '整理本周结论与下周计划',
      })
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(screen.getByText('已创建技能「复盘」')).toBeInTheDocument()

    createResource.mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', '技能名称已存在', undefined, [
        { field: 'name', reason: 'duplicate' },
      ]),
    )
    await user.click(screen.getByRole('button', { name: '新建技能' }))
    dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('技能名称'), '需求拆解')
    await user.type(within(dialog).getByLabelText('技能内容'), '重复的技能内容')
    await user.click(within(dialog).getByRole('button', { name: '创建技能' }))
    expect(
      await within(dialog).findByText('同类资源中已存在同名项，请更换名称'),
    ).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('validates prompt variables and previews recognized variables before creating', async () => {
    const user = userEvent.setup()
    createResource.mockResolvedValue(makePrompt({ id: 'prompt-new', name: '选题构思' }) as never)
    renderAt('/resources?tab=prompts')
    await screen.findByText('周报生成')

    await user.click(screen.getByRole('button', { name: '新建提示词' }))
    const dialog = await screen.findByRole('dialog')
    const content = within(dialog).getByLabelText('提示词内容')
    await user.type(within(dialog).getByLabelText('提示词名称'), '选题构思')
    fireEvent.change(content, { target: { value: '请围绕 {{ bad-name }} 输出选题' } })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('变量名不合法')
    await user.click(within(dialog).getByRole('button', { name: '创建提示词' }))
    expect(createResource).not.toHaveBeenCalled()

    fireEvent.change(content, { target: { value: '请围绕 {{topic}} 与 {{ topic }} 输出选题' } })
    expect(within(dialog).getByText('识别到的变量')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('topic 出现 2 次')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '创建提示词' }))
    await waitFor(() => {
      expect(createResource).toHaveBeenCalledWith({
        type: 'prompt',
        name: '选题构思',
        description: null,
        content: '请围绕 {{topic}} 与 {{ topic }} 输出选题',
      })
    })
  })

  it('edits a prompt with optimistic locking, status and conflict feedback', async () => {
    const user = userEvent.setup()
    updateResource.mockResolvedValueOnce(
      makePrompt({
        name: '周报生成器',
        content: '请围绕 {{topic}} 输出周报。',
        status: 'disabled',
        version: 5,
      }) as never,
    )
    renderAt('/resources?tab=prompts')
    await screen.findByText('周报生成')

    await user.click(screen.getByRole('button', { name: /编辑提示词周报生成/ }))
    let dialog = await screen.findByRole('dialog')
    const nameInput = within(dialog).getByLabelText('提示词名称')
    expect(nameInput).toHaveValue('周报生成')
    await user.clear(nameInput)
    await user.type(nameInput, '周报生成器')
    const content = within(dialog).getByLabelText('提示词内容')
    fireEvent.change(content, { target: { value: '请围绕 {{topic}} 输出周报。' } })
    await user.selectOptions(within(dialog).getByLabelText('提示词状态'), 'disabled')
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }))
    await waitFor(() => {
      expect(updateResource).toHaveBeenCalledWith(
        'prompt-1',
        {
          name: '周报生成器',
          description: '按主题整理周报',
          content: '请围绕 {{topic}} 输出周报。',
          status: 'disabled',
        },
        4,
      )
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(screen.getByText('已保存提示词「周报生成器」')).toBeInTheDocument()

    updateResource.mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', '资源已被其他操作修改，请刷新后重试', undefined, {
        field: 'version',
        current: 5,
      }),
    )
    await user.click(screen.getByRole('button', { name: /编辑提示词周报生成/ }))
    dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '资源已被其他操作修改，请刷新后重试',
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('ResourcesPage deletion and batch management', () => {
  it('shows the referencing agent count before deleting a skill', async () => {
    const user = userEvent.setup()
    removeResource.mockResolvedValue(undefined as never)
    renderAt('/resources')
    await screen.findByText('需求拆解')

    await user.click(screen.getByRole('button', { name: '删除技能 需求拆解' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('删除技能「需求拆解」')).toBeInTheDocument()
    expect(within(dialog).getByText(/当前有/)).toHaveTextContent('2 个智能体引用')
    await user.click(within(dialog).getByRole('button', { name: '删除技能' }))
    await waitFor(() => {
      expect(removeResource).toHaveBeenCalledWith('skill-1')
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(screen.getByText('已删除技能「需求拆解」')).toBeInTheDocument()
  })

  it('supports batch enable and batch delete with referenced agent counts', async () => {
    const user = userEvent.setup()
    bulkResources
      .mockResolvedValueOnce({ affected: 1 } as never)
      .mockResolvedValueOnce({ affected: 2 } as never)
    listResources.mockResolvedValue({
      items: [
        makeSkill(),
        makeSkill({
          id: 'skill-2',
          name: '客服质检',
          description: null,
          reference_count: 1,
          version: 1,
        }),
      ],
    } as never)
    renderAt('/resources')
    await screen.findByText('需求拆解')

    await user.click(screen.getByRole('button', { name: '批量管理' }))
    expect(screen.getByRole('button', { name: '退出批量管理' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /选择技能需求拆解/ }))
    expect(screen.getByText('已选 1 项')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '批量启用' }))
    await waitFor(() => {
      expect(bulkResources).toHaveBeenCalledWith({ action: 'enable', ids: ['skill-1'] })
    })
    expect(screen.getByText('已启用 1 项技能')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '批量管理' }))
    await user.click(screen.getByLabelText('全选当前列表'))
    expect(screen.getByText('已选 2 项')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '批量删除' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('批量删除 2 项技能')).toBeInTheDocument()
    expect(within(dialog).getByText(/共有/)).toHaveTextContent('3 处智能体引用')
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() => {
      expect(bulkResources).toHaveBeenCalledWith({
        action: 'delete',
        ids: ['skill-1', 'skill-2'],
      })
    })
    expect(screen.getByText('已删除 2 项技能')).toBeInTheDocument()
  })
})
