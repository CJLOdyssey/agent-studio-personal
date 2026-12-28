import { describe, expect, it } from 'vitest'
import { DEFAULT_ASSISTANT_PROMPT, resolveAgentPromptText } from './prompt_resolution.js'

const base = {
  promptId: '00000000-0000-0000-0000-000000000001',
  promptVersion: 2,
  resource: { status: 'enabled' as const, content: '当前版：{{description}}' },
  versionContent: '历史版：{{description}}',
  description: '产品助手',
  systemPrompt: '系统提示词',
}

describe('resolveAgentPromptText', () => {
  it('falls back to system_prompt when prompt_id is empty', () => {
    expect(resolveAgentPromptText({ ...base, promptId: null })).toEqual({
      text: '系统提示词',
      source: 'system_prompt',
      versionMissing: false,
    })
  })

  it('falls back to system_prompt when the bound prompt resource is missing', () => {
    expect(resolveAgentPromptText({ ...base, resource: null })).toEqual({
      text: '系统提示词',
      source: 'system_prompt',
      versionMissing: false,
    })
  })

  it('falls back to system_prompt when the bound prompt is disabled', () => {
    expect(
      resolveAgentPromptText({
        ...base,
        resource: { status: 'disabled', content: '已停用模板：{{description}}' },
      }),
    ).toEqual({
      text: '系统提示词',
      source: 'system_prompt',
      versionMissing: false,
    })
  })

  it('uses the exact bound version content and renders description', () => {
    expect(resolveAgentPromptText(base)).toEqual({
      text: '历史版：产品助手',
      source: 'prompt_version',
      versionMissing: false,
    })
  })

  it('falls back to current content when the bound version is missing', () => {
    expect(resolveAgentPromptText({ ...base, versionContent: null })).toEqual({
      text: '当前版：产品助手',
      source: 'prompt_current',
      versionMissing: true,
    })
    expect(resolveAgentPromptText({ ...base, promptVersion: null })).toEqual({
      text: '当前版：产品助手',
      source: 'prompt_current',
      versionMissing: true,
    })
  })

  it('keeps description placeholder literal when description is empty', () => {
    expect(resolveAgentPromptText({ ...base, description: null })).toEqual({
      text: '历史版：{{description}}',
      source: 'prompt_version',
      versionMissing: false,
    })
    expect(resolveAgentPromptText({ ...base, description: '   ' })).toEqual({
      text: '历史版：{{description}}',
      source: 'prompt_version',
      versionMissing: false,
    })
  })

  it('falls back to system_prompt when rendering yields an empty string', () => {
    expect(resolveAgentPromptText({ ...base, versionContent: '   \n  ' })).toEqual({
      text: '系统提示词',
      source: 'system_prompt',
      versionMissing: false,
    })
  })

  it('falls back to the built-in default when system_prompt is also empty', () => {
    expect(
      resolveAgentPromptText({
        ...base,
        promptId: null,
        systemPrompt: '   ',
      }),
    ).toEqual({
      text: DEFAULT_ASSISTANT_PROMPT,
      source: 'default',
      versionMissing: false,
    })
    expect(
      resolveAgentPromptText({
        ...base,
        versionContent: '   ',
        systemPrompt: '',
      }),
    ).toEqual({
      text: DEFAULT_ASSISTANT_PROMPT,
      source: 'default',
      versionMissing: false,
    })
  })
})
