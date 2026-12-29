import { CAPABILITY_KEYS } from '@agentstudio/contracts'

export type ModelCapabilityKey = (typeof CAPABILITY_KEYS)[number]

/**
 * 每个 `models.capabilities` 键的真实消费点（`仓库相对路径:行号`）。
 * 守卫用例逐条核对文件存在、行号未越界、该行确实出现键名，避免「表单能填、后端不读」的幽灵配置。
 */
export const MODEL_CAPABILITY_CONSUMERS: Record<ModelCapabilityKey, string[]> = {
  context_window: [
    'apps/api/src/chat/context_budget.ts:55',
    'apps/worker/src/kb_qa_extract.ts:202',
  ],
  max_output_tokens: [
    'apps/api/src/chat/context_budget.ts:56',
    'apps/api/src/chat/agent_model_params.ts:69',
    'apps/api/src/agents/agents_validation.ts:331',
  ],
  supports_reasoning: [
    'apps/api/src/chat/agent_model_params.ts:77',
    'apps/api/src/agents/agents_validation.ts:269',
  ],
  reasoning_levels: [
    'apps/api/src/chat/agent_model_params.ts:80',
    'apps/api/src/agents/agents_validation.ts:270',
  ],
  supports_temperature: [
    'apps/api/src/chat/agent_model_params.ts:59',
    'apps/api/src/agents/agents_validation.ts:305',
  ],
  temperature_min: ['apps/api/src/agents/agents_validation.ts:190'],
  temperature_max: ['apps/api/src/agents/agents_validation.ts:195'],
  temperature_step: ['apps/api/src/agents/agents_validation.ts:201'],
  temperature_requires_reasoning_off: ['apps/api/src/agents/agents_validation.ts:377'],
  context_tiers: [
    'apps/api/src/chat/context_budget.ts:30',
    'apps/api/src/agents/agents_validation.ts:362',
  ],
  supports_vision: [
    'apps/api/src/kb/knowledge_bases_service.ts:783',
    'apps/worker/src/kb_vision_caption.ts:78',
  ],
  supports_streaming: [
    'apps/api/src/chat/chat.service.ts:2459',
    'apps/api/src/models/provider_adapter.ts:212',
  ],
  supports_tools: [
    'apps/api/src/tools/tool_loop_runtime.ts:485',
    'apps/api/src/agents/agents_service.ts:462',
    'apps/worker/src/scheduled_tasks_executor.ts:475',
  ],
  max_tokens: ['apps/worker/src/kb_embedding.ts:223'],
  max_batch_size: ['apps/worker/src/kb_embedding.ts:214'],
  max_batch_tokens: ['apps/worker/src/kb_embedding.ts:217'],
}
