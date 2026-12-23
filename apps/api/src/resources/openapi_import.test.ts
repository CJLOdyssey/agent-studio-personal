import { describe, expect, it } from 'vitest'
import { AppError } from '../errors.js'
import {
  normalizeToolAuth,
  parseOpenApiDocument,
  validateIntegrationUrl,
} from './integration_resources.js'

const OPENAPI_YAML = `openapi: 3.0.3
info:
  title: Pet API
  version: "1.0.0"
servers:
  - url: https://api.example.com/v1
paths:
  /pets:
    get:
      operationId: listPets
      summary: 查询宠物列表
      parameters:
        - name: limit
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
      responses:
        "200":
          description: ok
    post:
      summary: 创建宠物
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                name:
                  type: string
              required:
                - name
      responses:
        "201":
          description: created
  /pets/{id}:
    get:
      operationId: getPet
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          description: ok
`

function expectValidationError(fn: () => unknown): AppError {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    return err as AppError
  }
  throw new Error('expected AppError')
}

describe('OpenAPI/Swagger local import', () => {
  it('parses pasted YAML into normalized, risk-classified operations', async () => {
    const parsed = await parseOpenApiDocument(OPENAPI_YAML)
    expect(parsed.baseUrl).toBe('https://api.example.com/v1')
    expect(parsed.definitions).toHaveLength(3)
    const list = parsed.definitions.find((item) => item.name === 'listPets')
    expect(list).toMatchObject({
      method: 'GET',
      path: '/pets',
      risk_level: 'read_only',
      description: '查询宠物列表',
    })
    expect(list?.parameters_schema.properties).toHaveProperty('limit')
    const create = parsed.definitions.find((item) => item.name === 'post_pets')
    expect(create).toMatchObject({ method: 'POST', risk_level: 'side_effect' })
    expect(create?.parameters_schema.properties).toHaveProperty('body')
    const get = parsed.definitions.find((item) => item.name === 'getPet')
    expect(get?.parameters_schema.required).toEqual(['id'])
    expect(parsed.normalizedDocument.openapi).toBe('3.0.3')
  })

  it('supports Swagger 2.0 with body and query parameters', async () => {
    const swagger = JSON.stringify({
      swagger: '2.0',
      info: { title: 'Legacy API', version: '1.0' },
      host: 'legacy.example.com',
      basePath: '/api',
      schemes: ['https'],
      paths: {
        '/items': {
          post: {
            operationId: 'createItem',
            parameters: [
              { name: 'dry_run', in: 'query', type: 'boolean' },
              {
                name: 'payload',
                in: 'body',
                required: true,
                schema: { type: 'object', properties: { title: { type: 'string' } } },
              },
            ],
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    })
    const parsed = await parseOpenApiDocument(swagger)
    expect(parsed.baseUrl).toBe('https://legacy.example.com/api')
    expect(parsed.definitions[0]).toMatchObject({
      name: 'createItem',
      method: 'POST',
      risk_level: 'side_effect',
    })
    expect(parsed.definitions[0]?.parameters_schema.properties).toHaveProperty('dry_run')
    expect(parsed.definitions[0]?.parameters_schema.properties).toHaveProperty('body')
  })

  it('rejects malformed YAML, external refs, and invalid specs with VALIDATION_ERROR', async () => {
    for (const bad of ['openapi: [', 'openapi: 3.0.3\ninfo: {}', 'swagger: "1.2"\ninfo: {}']) {
      let error: unknown
      try {
        await parseOpenApiDocument(bad)
      } catch (err) {
        error = err
      }
      expect(error).toBeInstanceOf(AppError)
      expect((error as AppError).code).toBe('VALIDATION_ERROR')
    }
    const external = `openapi: 3.0.3
info:
  title: Bad
  version: "1"
servers:
  - url: https://api.example.com
paths: {}
components:
  schemas:
    Pet:
      $ref: https://evil.example.com/pet.json
`
    let error: unknown
    try {
      await parseOpenApiDocument(external)
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe('VALIDATION_ERROR')
    expect(error).toMatchObject({
      details: [expect.objectContaining({ reason: 'external_ref_not_allowed' })],
    })
  })

  it('enforces raw byte size, operation count and schema size limits', async () => {
    await expect(parseOpenApiDocument('x'.repeat(512 * 1024 + 1))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    const manyPaths = Object.fromEntries(
      Array.from({ length: 51 }, (_, index) => [
        `/item${index}`,
        { get: { operationId: `getItem${index}`, responses: { '200': { description: 'ok' } } } },
      ]),
    )
    await expect(
      parseOpenApiDocument(
        JSON.stringify({
          openapi: '3.0.3',
          info: { title: 'Many', version: '1' },
          servers: [{ url: 'https://api.example.com' }],
          paths: manyPaths,
        }),
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ reason: 'too_many_operations' })],
    })
    const bigSchema = {
      openapi: '3.0.3',
      info: { title: 'Big', version: '1' },
      servers: [{ url: 'https://api.example.com' }],
      paths: {
        '/big': {
          post: {
            operationId: 'bigOp',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    description: 'x'.repeat(33 * 1024),
                  },
                },
              },
            },
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    }
    await expect(parseOpenApiDocument(JSON.stringify(bigSchema))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ reason: 'schema_too_large' })],
    })
  })

  it('requires HTTPS public URLs and validates API key auth fields', () => {
    expect(validateIntegrationUrl('https://api.example.com/v1', 'base_url')).toBe(
      'https://api.example.com/v1',
    )
    for (const bad of [
      'http://api.example.com',
      'https://127.0.0.1/v1',
      'https://user:pass@api.example.com',
      'https://api.example.com:8443/v1',
      'https://localhost/v1',
    ]) {
      expect(() => validateIntegrationUrl(bad, 'base_url')).toThrowError(
        expect.objectContaining({ code: 'VALIDATION_ERROR' }),
      )
    }
    expect(
      normalizeToolAuth({
        type: 'api_key',
        location: 'header',
        key_name: 'X-API-Key',
        value: 'secret-value',
      }),
    ).toMatchObject({ type: 'api_key', location: 'header', key_name: 'X-API-Key' })
    expectValidationError(() =>
      normalizeToolAuth({ type: 'api_key', location: 'header', key_name: 'bad name', value: 'x' }),
    )
  })
})
