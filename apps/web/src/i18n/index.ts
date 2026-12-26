/**
 * 国际化基础层。
 *
 * 背景（改造前实测）：项目没有 i18n 目录，所有界面文案直接写死在 JSX 里，
 * `Intl` 调用各自硬编码 `'zh-CN'`（`lib/format.ts` 两处、`workspace_utils.ts` 一处），
 * 状态词表在三处重复维护（`workspace_utils.TODO_STATUS_LABEL`、
 * `project_detail_page.PROJECT_TODO_STATUS`、`scheduled_tab` 的作业状态），
 * 同一状态在不同页面可能改出不同措辞。
 *
 * 这里做两件事，且只做这两件：
 *   1. 单一 locale 源：任何 Intl 与格式化都经 `formatLocale()`，不再各写 'zh-CN'；
 *   2. 单一状态/公共词表：跨页面复用的状态名从 `messages` 取，不再各页面自建映射。
 *
 * 未做（明确边界）：全站业务长文案未抽取成字典。一次性把上千条 JSX 文案搬进字典
 * 会在没有第二语言需求的前提下引入大面积回归，收益与风险不匹配。迁移路径见
 * `docs/i18n_spec.md`：新增文案先入字典，存量按页面增量迁移。
 */

/** 应用当前唯一交付语言。新增语言时这里改为从用户设置读取。 */
export const DEFAULT_LOCALE = 'zh-CN' as const

export type Locale = typeof DEFAULT_LOCALE

/** Intl 与日期/数字格式化的统一入口，避免各处硬编码 locale。 */
export function formatLocale(): string {
  return DEFAULT_LOCALE
}

const MESSAGES = {
  'todo.status.todo': '待处理',
  'todo.status.doing': '进行中',
  'todo.status.done': '已完成',
  'todo.priority.high': '高',
  'todo.priority.medium': '中',
  'todo.priority.low': '低',
  'todo.repeat.none': '不重复',
  'todo.repeat.daily': '每天',
  'todo.repeat.weekly': '每周',
  'todo.repeat.monthly': '每月',
  'run.status.queued': '排队中',
  'run.status.running': '运行中',
  'run.status.succeeded': '已完成',
  'run.status.failed': '失败',
  'run.status.canceled': '已取消',
  'common.retry': '重试',
  'common.loading': '正在加载…',
  'common.empty': '暂无数据',
  'common.unknown': '未知',
} as const

export type MessageKey = keyof typeof MESSAGES

/**
 * 取词。缺 key 时回退为 key 本身，而不是空串——空串会让界面出现无解释的空白，
 * 排查时也看不出是漏配还是数据缺失。
 */
export function t(key: MessageKey): string {
  return MESSAGES[key] ?? key
}

/** 词表导出，供需要按枚举批量渲染的地方（如筛选下拉）直接遍历。 */
export function messages<K extends MessageKey>(
  keys: readonly K[],
): Array<{ key: K; label: string }> {
  return keys.map((key) => ({ key, label: t(key) }))
}
