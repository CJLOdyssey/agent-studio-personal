import { describe, expect, it } from 'vitest'
import type { ChatModelConnection } from './kb_qa_extract.js'
import {
  buildVisionMessages,
  captionDocumentPages,
  captionPageImage,
  loadVisionModelConnection,
  VISION_MAX_CHARS,
  VISION_PROMPT,
  VisionCaptionError,
} from './kb_vision_caption.js'

const CONNECTION: ChatModelConnection = {
  modelId: '11111111-1111-4111-8111-111111111111',
  modelName: 'vision-model',
  modelKey: 'vlm-key',
  providerId: '22222222-2222-4222-8222-222222222222',
  providerName: 'provider',
  baseUrl: 'https://vlm.example/v1',
  apiKey: 'secret',
  contextWindowTokens: null,
}

const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

function jsonFetch(status: number, body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch
}

describe('vision messages', () => {
  it('sends the page as a data url with the instruction text', () => {
    const messages = buildVisionMessages(PNG.toString('base64'))
    expect(messages[0]?.content[0]).toEqual({ type: 'text', text: VISION_PROMPT })
    const image = messages[0]?.content[1]
    expect(image?.type).toBe('image_url')
    expect(image && 'image_url' in image ? image.image_url.url : '').toBe(
      `data:image/png;base64,${PNG.toString('base64')}`,
    )
  })
})

describe('captionPageImage', () => {
  it('returns provider usage when present', async () => {
    const outcome = await captionPageImage({
      connection: CONNECTION,
      pngBase64: PNG.toString('base64'),
      fetchImpl: jsonFetch(200, {
        choices: [{ message: { content: '第一页写着退款说明。' } }],
        usage: { prompt_tokens: 900, completion_tokens: 25 },
      }),
    })
    expect(outcome.text).toBe('第一页写着退款说明。')
    expect(outcome.inputTokens).toBe(900)
    expect(outcome.outputTokens).toBe(25)
    expect(outcome.usageEstimated).toBe(false)
  })

  it('trims over-long captions to the cap', async () => {
    const outcome = await captionPageImage({
      connection: CONNECTION,
      pngBase64: PNG.toString('base64'),
      fetchImpl: jsonFetch(200, {
        choices: [{ message: { content: '字'.repeat(VISION_MAX_CHARS + 50) } }],
      }),
    })
    expect(outcome.text).toHaveLength(VISION_MAX_CHARS)
    expect(outcome.usageEstimated).toBe(true)
  })

  it('maps auth failures and empty output to explicit codes', async () => {
    await expect(
      captionPageImage({
        connection: CONNECTION,
        pngBase64: PNG.toString('base64'),
        fetchImpl: jsonFetch(401, { error: 'unauthorized' }),
      }),
    ).rejects.toMatchObject({ code: 'VISION_MODEL_AUTH_FAILED' })
    await expect(
      captionPageImage({
        connection: CONNECTION,
        pngBase64: PNG.toString('base64'),
        fetchImpl: jsonFetch(200, { choices: [{ message: { content: '   ' } }] }),
      }),
    ).rejects.toBeInstanceOf(VisionCaptionError)
  })
})

describe('captionDocumentPages', () => {
  it('keeps successful pages and records the failed ones', async () => {
    let call = 0
    const routing: typeof fetch = (async () => {
      call += 1
      if (call === 1) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '第 1 页：退款流程。' } }],
            usage: { prompt_tokens: 800, completion_tokens: 12 },
          }),
          { status: 200 },
        )
      }
      return new Response('rate limited', { status: 429 })
    }) as unknown as typeof fetch

    const outcome = await captionDocumentPages({
      connection: CONNECTION,
      pages: [
        { page: 1, png: PNG },
        { page: 2, png: PNG },
      ],
      fetchImpl: routing,
    })
    expect(outcome.captions).toEqual([{ page: 1, text: '第 1 页：退款流程。' }])
    expect(outcome.failedPages).toEqual([2])
    expect(outcome.errorCode).toBe('VISION_MODEL_RATE_LIMITED')
    expect(outcome.inputTokens).toBe(800)
    expect(outcome.outputTokens).toBe(12)
  })

  it('returns nothing when there are no pages', async () => {
    const outcome = await captionDocumentPages({ connection: CONNECTION, pages: [] })
    expect(outcome.captions).toEqual([])
    expect(outcome.failedPages).toEqual([])
    expect(outcome.errorCode).toBeNull()
  })
})

describe('loadVisionModelConnection', () => {
  it('rejects a model without vision capability', async () => {
    const pool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes('FROM models m')) {
            return {
              rows: [
                {
                  model_id: CONNECTION.modelId,
                  model_name: CONNECTION.modelName,
                  model_key: CONNECTION.modelKey,
                  model_type: 'chat',
                  model_status: 'enabled',
                  has_vision: false,
                  provider_id: CONNECTION.providerId,
                  provider_name: CONNECTION.providerName,
                  vendor_option: 'openai',
                  base_url: null,
                  key_status: 'active',
                  credential_ciphertext: null,
                  credential_iv: null,
                  credential_tag: null,
                  credential_dek_wrapped: null,
                  credential_kms_key_id: null,
                },
              ],
            }
          }
          return { rows: [] }
        },
        release: () => undefined,
      }),
    } as unknown as Parameters<typeof loadVisionModelConnection>[0]['pool']

    await expect(
      loadVisionModelConnection({
        pool,
        userId: '33333333-3333-4333-8333-333333333333',
        modelId: CONNECTION.modelId,
        kmsConfig: {} as never,
      }),
    ).rejects.toMatchObject({ code: 'VISION_MODEL_UNAVAILABLE' })
  })
})
