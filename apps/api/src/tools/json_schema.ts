export interface SchemaIssue {
  path: string
  message: string
}

type Schema = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function typeMatches(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isRecord(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return true
  }
}

function displayPath(path: string): string {
  return path.length > 0 ? path : 'arguments'
}

function validateNode(schema: unknown, value: unknown, path: string, issues: SchemaIssue[]): void {
  if (schema === true || schema === undefined || schema === null) return
  if (schema === false) {
    issues.push({ path: displayPath(path), message: '不允许传入该值' })
    return
  }
  if (!isRecord(schema)) return

  if (Array.isArray(schema.allOf)) {
    for (const item of schema.allOf) validateNode(item, value, path, issues)
  }
  if (Array.isArray(schema.anyOf)) {
    const matched = schema.anyOf.some((item) => validateNodeCollect(item, value, path))
    if (!matched) issues.push({ path: displayPath(path), message: '不满足任意一种允许的结构' })
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((item) => validateNodeCollect(item, value, path)).length
    if (matches !== 1) issues.push({ path: displayPath(path), message: '须严格匹配一种允许的结构' })
  }

  const nullable = schema.nullable === true
  if (value === null && nullable) return

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (
      types.length > 0 &&
      !types.some((type) => typeof type === 'string' && typeMatches(type, value))
    ) {
      issues.push({ path: displayPath(path), message: '值类型不符合定义' })
      return
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((item) => Object.is(item, value))) {
    issues.push({ path: displayPath(path), message: '值不在允许的枚举范围内' })
  }
  if ('const' in schema && !Object.is(schema.const, value)) {
    issues.push({ path: displayPath(path), message: '值必须等于固定常量' })
  }

  if (typeof value === 'string') {
    const length = Array.from(value).length
    if (typeof schema.minLength === 'number' && length < schema.minLength) {
      issues.push({ path: displayPath(path), message: `长度不能少于 ${schema.minLength}` })
    }
    if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
      issues.push({ path: displayPath(path), message: `长度不能超过 ${schema.maxLength}` })
    }
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern).test(value)) {
          issues.push({ path: displayPath(path), message: '格式不符合要求' })
        }
      } catch {
        // An invalid declared pattern cannot be evaluated; leave schema authoring validation to the caller.
      }
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      issues.push({ path: displayPath(path), message: `值不能小于 ${schema.minimum}` })
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      issues.push({ path: displayPath(path), message: `值不能大于 ${schema.maximum}` })
    }
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
      issues.push({ path: displayPath(path), message: `值必须大于 ${schema.exclusiveMinimum}` })
    }
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
      issues.push({ path: displayPath(path), message: `值必须小于 ${schema.exclusiveMaximum}` })
    }
    if (
      typeof schema.multipleOf === 'number' &&
      schema.multipleOf > 0 &&
      Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-9
    ) {
      issues.push({ path: displayPath(path), message: `值必须是 ${schema.multipleOf} 的倍数` })
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      issues.push({ path: displayPath(path), message: `至少需要 ${schema.minItems} 项` })
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      issues.push({ path: displayPath(path), message: `最多允许 ${schema.maxItems} 项` })
    }
    if (schema.uniqueItems === true) {
      const seen = new Set(value.map((item) => JSON.stringify(item)))
      if (seen.size !== value.length) {
        issues.push({ path: displayPath(path), message: '数组元素不能重复' })
      }
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        validateNode(schema.items, value[index], `${path}[${index}]`, issues)
      }
    }
  }

  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {}
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key !== 'string') continue
        if (!(key in value)) {
          issues.push({
            path: path.length > 0 ? `${path}.${key}` : key,
            message: '必填字段缺失',
          })
        }
      }
    }
    for (const [key, item] of Object.entries(value)) {
      const fieldPath = path.length > 0 ? `${path}.${key}` : key
      if (key in properties) {
        validateNode(properties[key], item, fieldPath, issues)
        continue
      }
      if (schema.additionalProperties === true) continue
      if (isRecord(schema.additionalProperties)) {
        validateNode(schema.additionalProperties, item, fieldPath, issues)
        continue
      }
      issues.push({ path: fieldPath, message: '未知字段' })
    }
  }
}

function validateNodeCollect(schema: unknown, value: unknown, path: string): boolean {
  const issues: SchemaIssue[] = []
  validateNode(schema, value, path, issues)
  return issues.length === 0
}

/**
 * Validates tool arguments against the declared JSON Schema subset used by OpenAPI/custom tools.
 * Unknown object fields are rejected unless the schema explicitly allows them.
 */
export function validateToolArguments(
  schema: Record<string, unknown>,
  value: unknown,
): SchemaIssue[] {
  const issues: SchemaIssue[] = []
  validateNode(schema, value, '', issues)
  return issues
}
