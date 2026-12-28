export const RESOURCE_NAME_MAX_CHARS = 30
export const RESOURCE_DESCRIPTION_MAX_CHARS = 200
export const SKILL_CONTENT_MAX_CHARS = 20000
export const PROMPT_CONTENT_MAX_CHARS = 8000
export const PROMPT_VARIABLE_MAX_OCCURRENCES = 20

export const PROMPT_VARIABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export type PromptTemplateIssueReason =
  | 'unmatched_closing_braces'
  | 'unclosed_variable'
  | 'nested_variable'
  | 'empty_variable'
  | 'invalid_variable_name'
  | 'too_many_occurrences'

export interface PromptTemplateIssue {
  reason: PromptTemplateIssueReason
  message: string
  /** 1-based character position in the template. */
  position: number
  variable?: string
}

export interface PromptVariableStat {
  name: string
  count: number
}

export type PromptTemplateAnalysis =
  { ok: true; variables: PromptVariableStat[] } | { ok: false; issue: PromptTemplateIssue }

function charPosition(content: string, index: number): number {
  return Array.from(content.slice(0, index)).length + 1
}

/**
 * Validates the prompt placeholder syntax. Only flat `{{ name }}` placeholders are
 * supported; expressions, nesting and unmatched double braces are rejected with a
 * 1-based character position so callers can show the exact location.
 */
export function analyzePromptTemplate(content: string): PromptTemplateAnalysis {
  let cursor = 0
  const order: string[] = []
  const counts = new Map<string, number>()

  while (cursor < content.length) {
    const open = content.indexOf('{{', cursor)
    const close = content.indexOf('}}', cursor)

    if (close !== -1 && (open === -1 || close < open)) {
      const position = charPosition(content, close)
      return {
        ok: false,
        issue: {
          reason: 'unmatched_closing_braces',
          position,
          message: `第 ${position} 个字符处存在多余的 }}`,
        },
      }
    }
    if (open === -1) break

    const end = content.indexOf('}}', open + 2)
    const position = charPosition(content, open)
    if (end === -1) {
      return {
        ok: false,
        issue: {
          reason: 'unclosed_variable',
          position,
          message: `第 ${position} 个字符处的 {{ 缺少闭合的 }}`,
        },
      }
    }

    const inner = content.slice(open + 2, end)
    if (inner.includes('{{')) {
      return {
        ok: false,
        issue: {
          reason: 'nested_variable',
          position,
          message: `第 ${position} 个字符处存在嵌套变量`,
        },
      }
    }

    const name = inner.trim()
    if (name.length === 0) {
      return {
        ok: false,
        issue: {
          reason: 'empty_variable',
          position,
          message: `第 ${position} 个字符处的变量缺少名称`,
        },
      }
    }
    if (!PROMPT_VARIABLE_NAME_RE.test(name)) {
      return {
        ok: false,
        issue: {
          reason: 'invalid_variable_name',
          position,
          message: `第 ${position} 个字符处的变量名不合法：变量名只能包含字母、数字与下划线，且不能以数字开头`,
        },
      }
    }

    const nextCount = (counts.get(name) ?? 0) + 1
    if (nextCount > PROMPT_VARIABLE_MAX_OCCURRENCES) {
      return {
        ok: false,
        issue: {
          reason: 'too_many_occurrences',
          position,
          variable: name,
          message: `第 ${position} 个字符处的变量 ${name} 超过单个变量最多出现 ${PROMPT_VARIABLE_MAX_OCCURRENCES} 次的限制`,
        },
      }
    }
    if (!counts.has(name)) order.push(name)
    counts.set(name, nextCount)
    cursor = end + 2
  }

  return {
    ok: true,
    variables: order.map((name) => ({ name, count: counts.get(name) ?? 0 })),
  }
}

/**
 * Renders `{{ name }}` placeholders using the same placeholder rules as
 * {@link analyzePromptTemplate}. Placeholders without a provided value (or with an
 * unsupported name shape) stay literal so an unfilled template never loses text.
 */
export function renderPromptTemplate(
  content: string,
  values: Record<string, string | undefined>,
): string {
  return content.replace(/\{\{([^{}]*)\}\}/g, (match, inner: string) => {
    const name = inner.trim()
    if (!PROMPT_VARIABLE_NAME_RE.test(name)) return match
    const value = values[name]
    return value === undefined ? match : value
  })
}

/** Agent binding to a specific immutable prompt template version. */
export interface PromptVersionRef {
  prompt_id: string
  prompt_version: number
}

/** Lightweight entry for a prompt template version list. */
export interface ResourceVersionSummary {
  version: number
  created_at: string
  is_current: boolean
  name: string
  preview: string
}
