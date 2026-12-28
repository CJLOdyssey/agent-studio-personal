/**
 * 知识库「语义模型」字段 → 真实消费点（`文件:行`）。
 *
 * 口径：`knowledge_bases` 上每个可配置的语义模型绑定必须在业务链路上有真实读取点，
 * 只做外键约束、删除守卫或导出不算消费。`reindex_from_model_id` 是重建痕迹而非绑定，
 * 不计入本表。
 *
 * 守卫：`kb_config_consumers.test.ts` 断言「字段常量集合 === 本表键集合」，
 * 并逐个校验消费点在仓库中存在且行号有效；新增模型字段不登记即红。
 */
export const KB_MODEL_FIELDS = ['embedding_model_id', 'agent_model_id', 'vlm_model_id'] as const

export type KbModelField = (typeof KB_MODEL_FIELDS)[number]

export const KB_MODEL_FIELDS_CONSUMERS: Readonly<Record<KbModelField, string>> = Object.freeze({
  embedding_model_id: 'apps/api/src/kb/kb_retrieval.ts:176',
  agent_model_id: 'apps/worker/src/kb_ingest.ts:927',
  vlm_model_id: 'apps/worker/src/kb_ingest.ts:1057',
})
