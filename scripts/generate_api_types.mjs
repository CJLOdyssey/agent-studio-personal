#!/usr/bin/env node
// Generates TypeScript API contract types from docs/openapi.yaml.
// No hand-written request/response shapes are allowed in app code.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const specPath = resolve(root, 'docs/openapi.yaml')
const outPath = resolve(root, 'apps/web/src/api/api_types.ts')
const spec = parse(readFileSync(specPath, 'utf8'))

function refName(ref) {
  const match = /^#\/components\/(schemas|parameters|responses|requestBodies)\/(.+)$/.exec(ref)
  if (!match) throw new Error(`Unsupported $ref: ${ref}`)
  return { kind: match[1], name: match[2] }
}

function literal(value) {
  return JSON.stringify(value)
}

function propKey(name) {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : `'${name.replaceAll("'", "\\'")}'`
}

function schemaType(schema, indent = 0) {
  if (schema === undefined || schema === null) return 'unknown'
  if (typeof schema === 'boolean') return schema ? 'unknown' : 'never'
  if (schema.$ref) {
    const ref = refName(schema.$ref)
    if (ref.kind === 'schemas') return ref.name
    return schemaType(spec.components[ref.kind][ref.name], indent)
  }
  if ('const' in schema) return literal(schema.const)
  if (schema.oneOf) return schema.oneOf.map((s) => schemaType(s, indent)).join(' | ')
  if (schema.anyOf) return schema.anyOf.map((s) => schemaType(s, indent)).join(' | ')
  if (schema.allOf) return schema.allOf.map((s) => schemaType(s, indent)).join(' & ')
  if (schema.enum) return schema.enum.map((v) => literal(v)).join(' | ')
  if (Array.isArray(schema.type)) {
    return schema.type.map((t) => schemaType({ ...schema, type: t }, indent)).join(' | ')
  }
  const type = schema.type
  if (type === 'string') return 'string'
  if (type === 'number' || type === 'integer') return 'number'
  if (type === 'boolean') return 'boolean'
  if (type === 'null') return 'null'
  if (type === 'array') return `Array<${schemaType(schema.items ?? {}, indent)}>`
  if (type === 'object' || schema.properties || schema.additionalProperties) {
    const props = schema.properties ?? {}
    const required = new Set(schema.required ?? [])
    const entries = Object.entries(props)
    const lines = entries.map(([key, value]) => {
      const optional = required.has(key) ? '' : '?'
      return `${' '.repeat(indent + 2)}${propKey(key)}${optional}: ${schemaType(value, indent + 2)}`
    })
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      lines.push(
        `${' '.repeat(indent + 2)}[key: string]: ${schemaType(schema.additionalProperties, indent + 2)}`,
      )
    } else if (entries.length === 0 && schema.additionalProperties !== false) {
      return 'Record<string, unknown>'
    } else if (schema.additionalProperties === true) {
      lines.push(`${' '.repeat(indent + 2)}[key: string]: unknown`)
    }
    if (lines.length === 0) return 'Record<string, never>'
    return `{\n${lines.join('\n')}\n${' '.repeat(indent)}}`
  }
  return 'unknown'
}

function resolveParam(param) {
  if (param.$ref) return spec.components.parameters[refName(param.$ref).name]
  return param
}

function resolveResponse(response) {
  if (response.$ref) return spec.components.responses[refName(response.$ref).name]
  return response
}

function contentType(content) {
  if (!content) return 'undefined'
  if (content['application/json']?.schema) return schemaType(content['application/json'].schema)
  if (content['text/event-stream']) return 'string'
  if (
    content['application/octet-stream'] ||
    content['application/pdf'] ||
    content['application/zip']
  ) {
    return 'Blob'
  }
  if (content['multipart/form-data']?.schema) return 'FormData'
  const first = Object.values(content)[0]
  return first?.schema ? schemaType(first.schema) : 'unknown'
}

function operationType(path, method, op) {
  const params = (op.parameters ?? []).map(resolveParam)
  const pathParams = []
  const query = []
  const headers = []
  for (const p of params) {
    const target =
      p.in === 'path' ? pathParams : p.in === 'query' ? query : p.in === 'header' ? headers : null
    if (!target) continue
    const key = propKey(p.name)
    const optional = p.required ? '' : '?'
    const type = schemaType(p.schema ?? { type: 'string' })
    target.push(`${key}${optional}: ${type}`)
  }
  const formatRecord = (entries) => (entries.length === 0 ? '{}' : `{ ${entries.join('; ')} }`)
  const responses = {}
  for (const [status, raw] of Object.entries(op.responses ?? {})) {
    const res = resolveResponse(raw)
    responses[status] = res.content ? contentType(res.content) : 'void'
  }
  const success = Object.entries(responses).find(([status]) => /^2\d\d$/.test(status))
  let requestBody = op.requestBody
  if (requestBody?.$ref) requestBody = spec.components.requestBodies[refName(requestBody.$ref).name]
  const bodyType = requestBody?.content ? contentType(requestBody.content) : 'undefined'
  const responseFields = Object.entries(responses)
    .map(([status, type]) => `${propKey(status)}: ${type}`)
    .join('; ')
  return [
    `  '${method.toUpperCase()} ${path}': {`,
    `    path: ${formatRecord(pathParams)}`,
    `    query: ${formatRecord(query)}`,
    `    headers: ${formatRecord(headers)}`,
    `    body: ${bodyType}`,
    `    response: ${success ? success[1] : 'unknown'}`,
    `    responses: { ${responseFields} }`,
    `  }`,
  ].join('\n')
}

function isPlainObjectSchema(schema) {
  return (
    schema &&
    typeof schema === 'object' &&
    !schema.$ref &&
    !schema.oneOf &&
    !schema.anyOf &&
    !schema.allOf &&
    !schema.enum &&
    !('const' in schema) &&
    (schema.type === 'object' || schema.properties || schema.additionalProperties)
  )
}

const schemaBlocks = Object.entries(spec.components.schemas).map(([name, schema]) => {
  const keyword = isPlainObjectSchema(schema) ? 'interface' : 'type'
  const separator = keyword === 'interface' ? '' : ' ='
  return `export ${keyword} ${name}${separator} ${schemaType(schema)}`
})

const componentSchemaMap = Object.keys(spec.components.schemas)
  .map((name) => `    ${propKey(name)}: ${name}`)
  .join('\n')

const operationBlocks = []
for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const op = pathItem[method]
    if (!op) continue
    operationBlocks.push(operationType(path, method, op))
  }
}

const output = `// AUTO-GENERATED by scripts/generate_api_types.mjs from docs/openapi.yaml.
// Do not edit by hand. Run \`pnpm run api:types\` after contract changes.

${schemaBlocks.join('\n\n')}

export interface components {
  schemas: {
${componentSchemaMap}
  }
}

export interface operations {
${operationBlocks.join('\n')}
}

export type OperationKey = keyof operations
export type ApiErrorBody = components['schemas']['Error']
`

if (process.argv.includes('--check')) {
  const current = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
  if (current !== output) {
    console.error('API types are out of date. Run `pnpm run api:types`.')
    process.exit(1)
  }
  console.log('API types match docs/openapi.yaml')
} else {
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, output)
  console.log(`Generated ${outPath}`)
}
