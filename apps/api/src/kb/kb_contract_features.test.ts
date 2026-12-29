import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import 'reflect-metadata'
import { describe, expect, it } from 'vitest'
import { RequestMethod } from '@nestjs/common'
import { parse } from 'yaml'
import { KnowledgeBasesController } from './knowledge_bases_controller.js'
import {
  BLANK_DOCUMENT_MAX_CHARS,
  blankDocumentSchema,
  imageDatasetSchema,
  kbExportSchema,
  normalizeBlankDocumentName,
  normalizeDocFolderName,
  normalizeKbExportContents,
  templateImportFileError,
} from './knowledge_bases_service.js'

describe('blank document creation', () => {
  it('accepts 1..200000 chars with optional name and rejects extra fields', () => {
    expect(blankDocumentSchema.safeParse({ content: '一段文本' }).success).toBe(true)
    expect(blankDocumentSchema.safeParse({ name: '空白资料', content: '内容' }).success).toBe(true)
    expect(blankDocumentSchema.safeParse({ content: '' }).success).toBe(false)
    expect(
      blankDocumentSchema.safeParse({ content: 'x'.repeat(BLANK_DOCUMENT_MAX_CHARS + 1) }).success,
    ).toBe(false)
    expect(blankDocumentSchema.safeParse({ content: 'ok', extra: 1 }).success).toBe(false)
  })

  it('normalizes blank document names and enforces limits', () => {
    expect(normalizeBlankDocumentName(undefined)).toBe('空白文档')
    expect(normalizeBlankDocumentName('   ')).toBe('空白文档')
    expect(normalizeBlankDocumentName('  新资料  ')).toBe('新资料')
    expect(() => normalizeBlankDocumentName('a'.repeat(81))).toThrowError()
    expect(() => normalizeBlankDocumentName('bad\u0000name')).toThrowError()
  })
})

describe('document folder names', () => {
  it('trims and enforces 1..30 chars', () => {
    expect(normalizeDocFolderName('  产品文档 ')).toBe('产品文档')
    expect(() => normalizeDocFolderName('   ')).toThrowError()
    expect(() => normalizeDocFolderName('名'.repeat(31))).toThrowError()
    expect(() => normalizeDocFolderName('bad\u0007')).toThrowError()
  })
})

describe('image dataset and kb export contracts', () => {
  it('validates image dataset payloads (1..20 unique file ids, optional folder)', () => {
    const id = '0193c2f0-1111-7000-8000-111111111111'
    const id2 = '0193c2f0-2222-7000-8000-222222222222'
    expect(imageDatasetSchema.safeParse({ file_ids: [id] }).success).toBe(true)
    expect(imageDatasetSchema.safeParse({ file_ids: [id, id2], folder_id: null }).success).toBe(
      true,
    )
    expect(imageDatasetSchema.safeParse({ file_ids: [] }).success).toBe(false)
    expect(
      imageDatasetSchema.safeParse({ file_ids: Array.from({ length: 21 }, () => id) }).success,
    ).toBe(false)
    expect(imageDatasetSchema.safeParse({ file_ids: [id], extra: 1 }).success).toBe(false)
  })

  it('normalizes kb export contents with default both sheets', () => {
    expect(normalizeKbExportContents(undefined)).toEqual(['chunks', 'original'])
    expect(normalizeKbExportContents(['original'])).toEqual(['original'])
    expect(normalizeKbExportContents(['original', 'chunks'])).toEqual(['chunks', 'original'])
    expect(kbExportSchema.safeParse({}).success).toBe(true)
    expect(kbExportSchema.safeParse({ contents: ['chunks'] }).success).toBe(true)
    expect(kbExportSchema.safeParse({ contents: [] }).success).toBe(false)
    expect(kbExportSchema.safeParse({ contents: ['raw'] }).success).toBe(false)
    expect(kbExportSchema.safeParse({ extra: true }).success).toBe(false)
  })
})

describe('template import file validation', () => {
  it('only allows csv for import-csv and csv/xlsx for bulk import under 10MB', () => {
    expect(templateImportFileError('template.csv', 1024, 'csv')).toBeNull()
    expect(templateImportFileError('template.xlsx', 1024, 'csv')).not.toBeNull()
    expect(templateImportFileError('template.xlsx', 1024, 'bulk')).toBeNull()
    expect(templateImportFileError('template.CSV', 1024, 'bulk')).toBeNull()
    expect(templateImportFileError('template.pdf', 1024, 'bulk')).not.toBeNull()
    expect(templateImportFileError('template.csv', 10 * 1024 * 1024 + 1, 'bulk')).not.toBeNull()
  })
})

function openapiKbRoutes(): Set<string> {
  const spec = parse(
    readFileSync(fileURLToPath(new URL('../../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
  ) as {
    paths: Record<string, Record<string, unknown>>
  }
  const out = new Set<string>()
  const scope = /^\/(kb-folders|doc-folders|knowledge-bases|documents|chunks)(\/|$)/
  for (const [path, methods] of Object.entries(spec.paths)) {
    if (!scope.test(path)) continue
    for (const method of Object.keys(methods)) {
      if (!['get', 'post', 'patch', 'put', 'delete'].includes(method)) continue
      out.add(`${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, ':p')}`)
    }
  }
  return out
}

function controllerRoutes(): Set<string> {
  const out = new Set<string>()
  const prefix = String(Reflect.getMetadata('path', KnowledgeBasesController) ?? '')
  const proto = KnowledgeBasesController.prototype as unknown as Record<string, unknown>
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === 'constructor') continue
    const handler = proto[name]
    if (typeof handler !== 'function') continue
    const pathMeta = Reflect.getMetadata('path', handler) as string | undefined
    const methodMeta = Reflect.getMetadata('method', handler) as RequestMethod | undefined
    if (pathMeta === undefined || methodMeta === undefined) continue
    const method = RequestMethod[methodMeta]
    const full = `/${[prefix, pathMeta].filter(Boolean).join('/')}`.replace(/\/+/g, '/')
    const normalized = full.replace(/^\/v1/, '').replace(/:[^/]+/g, ':p')
    out.add(`${method} ${normalized}`)
  }
  return out
}

describe('knowledge base contract ↔ route bidirectional guard', () => {
  it('keeps controller routes and docs/openapi.yaml in sync', () => {
    const specRoutes = openapiKbRoutes()
    const routes = controllerRoutes()
    expect([...routes].sort()).toEqual([...specRoutes].sort())
  })

  it('documents the new paths in docs/api_contract.md as well', () => {
    const md = readFileSync(
      fileURLToPath(new URL('../../../../docs/api_contract.md', import.meta.url)),
      'utf8',
    )
    for (const path of [
      '/knowledge-bases/{id}/documents/bulk-import',
      '/knowledge-bases/{id}/image-datasets',
      '/knowledge-bases/{id}/export',
      '/knowledge-bases/{id}/doc-folders',
      '/doc-folders/{id}',
    ]) {
      expect(md).toContain(path)
    }
  })
})
