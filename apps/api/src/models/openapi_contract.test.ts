import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const lines = readFileSync(path.resolve(process.cwd(), 'docs/openapi.yaml'), 'utf8').split(/\r?\n/)

type Method = 'get' | 'post' | 'patch' | 'delete' | 'put'

function pathOperations(): Map<string, Map<string, string[]>> {
  const result = new Map<string, Map<string, string[]>>()
  let inPaths = false
  let currentPath: string | null = null
  let currentMethod: string | null = null
  for (const line of lines) {
    if (line === 'paths:') {
      inPaths = true
      continue
    }
    if (!inPaths) continue
    if (line !== '' && !line.startsWith(' ') && !line.startsWith('#')) break
    const indent = line.length - line.trimStart().length
    const trimmed = line.trim()
    if (indent === 2 && trimmed.endsWith(':')) {
      currentPath = trimmed.slice(0, -1).replace(/^['"]|['"]$/g, '')
      currentMethod = null
      result.set(currentPath, new Map())
      continue
    }
    if (indent === 4 && currentPath && /^(get|post|patch|delete|put):$/.test(trimmed)) {
      currentMethod = trimmed.slice(0, -1)
      result.get(currentPath)!.set(currentMethod, [line])
      continue
    }
    if (currentMethod && currentPath) result.get(currentPath)!.get(currentMethod)!.push(line)
  }
  return result
}

function schemaBlock(name: string): string {
  const componentsIndex = lines.findIndex((line) => line === 'components:')
  const schemasIndex = lines.findIndex(
    (line, index) => index > componentsIndex && line === '  schemas:',
  )
  const start = lines.findIndex((line, index) => index > schemasIndex && line === `    ${name}:`)
  if (start === -1) throw new Error(`schema ${name} missing`)
  const block: string[] = []
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index]!
    if (index > start && line !== '' && line.length - line.trimStart().length <= 4) break
    block.push(line)
  }
  return block.join('\n')
}

function requiredFields(block: string): string[] {
  const requestIndex = block.indexOf('requestBody:')
  if (requestIndex === -1) return []
  const afterLines = block.slice(requestIndex).split('\n').slice(1)
  let collecting = false
  const fields: string[] = []
  for (const line of afterLines) {
    const trimmed = line.trim()
    if (!collecting) {
      if (trimmed === 'required:') collecting = true
      continue
    }
    if (trimmed.startsWith('- ')) {
      fields.push(trimmed.slice(2).replace(/^['"]|['"]$/g, ''))
    } else if (trimmed !== '' && !trimmed.startsWith('#')) {
      break
    }
  }
  return fields
}

describe('OpenAPI contract for M2 provider/model export endpoints', () => {
  const operations = pathOperations()

  it('documents every provider, model, export, import and job operation used by the API', () => {
    const expected: Array<[string, Method, number[]]> = [
      ['/providers', 'get', [200]],
      ['/providers', 'post', [201, 400]],
      ['/providers/{id}', 'patch', [200, 400]],
      ['/providers/{id}', 'delete', [200, 409]],
      ['/providers/{id}/credential', 'patch', [200, 400]],
      ['/providers/{id}/verify', 'post', [200]],
      ['/providers/{id}/remote-models', 'get', [200]],
      ['/models', 'get', [200]],
      ['/models', 'post', [201, 400]],
      ['/models/{id}', 'patch', [200, 409]],
      ['/models/{id}', 'delete', [204, 409]],
      ['/models/{id}/test', 'post', [200]],
      ['/exports', 'post', [202]],
      ['/imports', 'post', [202]],
      ['/jobs/{id}', 'get', [200, 404]],
    ]
    for (const [route, method, statuses] of expected) {
      const blockLines = operations.get(route)?.get(method)
      expect(blockLines, `${method.toUpperCase()} ${route} must be documented`).toBeDefined()
      const block = blockLines!.join('\n')
      for (const status of statuses) {
        expect(block, `${status} for ${method.toUpperCase()} ${route}`).toMatch(
          new RegExp(`^\\s{8}'?${status}'?:`, 'm'),
        )
      }
    }
  })

  it('documents required request fields for provider, model and export creation', () => {
    const req = (route: string, method: Method) =>
      requiredFields(operations.get(route)!.get(method)!.join('\n'))
    expect(req('/providers', 'post')).toEqual(expect.arrayContaining(['vendor_option', 'api_key']))
    expect(req('/models', 'post')).toEqual(
      expect.arrayContaining(['name', 'provider_id', 'model_key', 'type']),
    )
    expect(req('/exports', 'post')).toEqual(['types'])
    expect(req('/imports', 'post')).toEqual(['file_id'])
  })

  it('keeps Provider/Model response schemas free of secret or ciphertext fields', () => {
    for (const name of ['Provider', 'Model']) {
      const block = schemaBlock(name)
      expect(block).not.toMatch(
        /^\s+(api_key|credential_ciphertext|credential_iv|credential_tag|credential_dek_wrapped|credential_kms_key_id|credential):/m,
      )
    }
    const provider = schemaBlock('Provider')
    expect(provider).toContain('key_hint:')
    expect(provider).toContain('key_status:')
    const model = schemaBlock('Model')
    expect(model).toContain('provider_id:')
    expect(model).toContain('embedding_dim:')
  })

  it('allows null Job.result to match queued job responses', () => {
    expect(schemaBlock('Job')).toMatch(
      /result:\n\s+type:\n\s+- object\n\s+- 'null'\n\s+additionalProperties: true/,
    )
  })
})
