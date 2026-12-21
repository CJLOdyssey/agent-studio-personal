import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  SENSITIVE_FILTER_RULE_VERSION,
  SENSITIVE_OUTPUT_REPLACEMENT,
  SensitiveContentFilter,
} from './sensitive_filter.js'
import { SensitiveStreamBuffer } from './sensitive_stream.js'

describe('SensitiveContentFilter', () => {
  const filter = new SensitiveContentFilter()
  const cleanupDirs: string[] = []

  afterEach(async () => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop()!
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('detects built-in phone, ID card, bank card and API key categories without returning raw text', () => {
    const phoneText = '联系电话：13800138000，谢谢'
    const phone = filter.detect(phoneText)
    expect(phone).toEqual({
      categories: ['phone'],
      matchIndex: phoneText.indexOf('13800138000'),
      ruleVersion: SENSITIVE_FILTER_RULE_VERSION,
    })
    expect(JSON.stringify(phone)).not.toContain('13800138000')

    expect(filter.detect('海外号码 +86 138-0013-8000')?.categories).toEqual(['phone'])

    const idText = '身份证号 11010519491231002X 请核对'
    expect(filter.detect(idText)).toEqual({
      categories: ['id_card'],
      matchIndex: idText.indexOf('11010519491231002X'),
      ruleVersion: SENSITIVE_FILTER_RULE_VERSION,
    })

    const bankText = '银行卡 6222021234567890123 已绑定'
    expect(filter.detect(bankText)).toEqual({
      categories: ['bank_card'],
      matchIndex: bankText.indexOf('6222021234567890123'),
      ruleVersion: SENSITIVE_FILTER_RULE_VERSION,
    })

    expect(filter.detect('sk-proj-abcdefghijklmnop123456')?.categories).toEqual(['api_key'])
    expect(filter.detect('AKIAIOSFODNN7EXAMPLE')?.categories).toEqual(['api_key'])
    expect(
      filter.detect('Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789')?.categories,
    ).toEqual(['api_key'])
  })

  it('returns all hit categories in stable order and the earliest match index', () => {
    const text = '密钥 sk-abcdefghijklmnop123456，电话 13800138000，银行卡 6222021234567890123'
    const detection = filter.detect(text)
    expect(detection).toEqual({
      categories: ['phone', 'bank_card', 'api_key'],
      matchIndex: text.indexOf('sk-'),
      ruleVersion: SENSITIVE_FILTER_RULE_VERSION,
    })
  })

  it('does not flag ordinary prose or short numbers', () => {
    expect(filter.detect('版本 2026 年 12 月 22 日，数量 42 个。')).toBeNull()
    expect(filter.detect('模型名称 deepseek-chat，耗时 128ms。')).toBeNull()
    expect(filter.detect('')).toBeNull()
  })

  it('computes streaming holdback lengths for partial sensitive prefixes', () => {
    const normal = '你好，世界！'
    expect(filter.safeStreamLength(normal)).toBe(normal.length)

    const digits = '号码 1380013'
    const safeDigits = filter.safeStreamLength(digits)
    expect(safeDigits).toBeLessThanOrEqual(digits.indexOf('1380013'))
    expect(digits.slice(safeDigits)).toContain('1380013')

    expect(filter.safeStreamLength('普通文字sk')).toBe(4)
    expect(filter.safeStreamLength('sk-')).toBe(0)

    const key = 'sk-abcdefghijklmnop123456'
    expect(filter.detect(key)?.categories).toEqual(['api_key'])
  })

  it('hot reloads custom terms from the configured rules file and keeps previous rules on bad JSON', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'm206-rules-'))
    cleanupDirs.push(dir)
    const rulesPath = path.join(dir, 'rules.json')
    const warnings: string[] = []
    await writeFile(
      rulesPath,
      JSON.stringify({ version: 'custom-v1', custom_terms: ['项目代号', 'x'] }),
    )
    const t1 = new Date('2026-12-22T00:00:00.000Z')
    await utimes(rulesPath, t1, t1)
    const customFilter = new SensitiveContentFilter({
      rulesPath,
      logger: { warn: (_obj, msg) => warnings.push(msg) },
    })
    expect(customFilter.ruleVersion).toBe('custom-v1')
    expect(customFilter.detect('这是项目代号，请勿外传')).toEqual({
      categories: ['custom'],
      matchIndex: 2,
      ruleVersion: 'custom-v1',
    })
    expect(customFilter.detect('单独的 x 不生效')).toBeNull()

    await writeFile(rulesPath, '{not-valid-json')
    const t2 = new Date('2026-12-22T00:00:05.000Z')
    await utimes(rulesPath, t2, t2)
    expect(customFilter.ruleVersion).toBe('custom-v1')
    expect(customFilter.detect('项目代号仍然命中')?.categories).toEqual(['custom'])
    expect(warnings.length).toBeGreaterThanOrEqual(1)

    await writeFile(rulesPath, JSON.stringify({ version: 'custom-v2', custom_terms: ['新敏感词'] }))
    const t3 = new Date('2026-12-22T00:00:10.000Z')
    await utimes(rulesPath, t3, t3)
    expect(customFilter.ruleVersion).toBe('custom-v2')
    expect(customFilter.detect('项目代号不再命中')).toBeNull()
    expect(customFilter.detect('这里包含新敏感词')).toEqual({
      categories: ['custom'],
      matchIndex: 4,
      ruleVersion: 'custom-v2',
    })
  })
})

describe('SensitiveStreamBuffer', () => {
  const filter = new SensitiveContentFilter()

  it('streams safe prefixes and replaces split API keys without leaking raw characters', () => {
    const buffer = new SensitiveStreamBuffer(filter, 1000)
    const first = buffer.push('开头正常 sk-abcdefgh')
    expect(first).toBe('开头正常 ')
    expect(buffer.hit).toBeNull()

    const second = buffer.push('ijklmnop123456')
    expect(second).toBe(SENSITIVE_OUTPUT_REPLACEMENT)
    expect(buffer.hit?.categories).toEqual(['api_key'])
    expect(buffer.content).toBe(`开头正常 ${SENSITIVE_OUTPUT_REPLACEMENT}`)
    expect(buffer.content).not.toContain('sk-')
    expect(buffer.content).not.toContain('abcdefgh')

    expect(buffer.push('后续内容不应出现')).toBe('')
    expect(buffer.finish()).toEqual({ text: '', hit: buffer.hit })
    expect(buffer.content).not.toContain('后续内容')
  })

  it('replaces split phone numbers and drops trailing model text', () => {
    const buffer = new SensitiveStreamBuffer(filter, 1000)
    expect(buffer.push('价格 138')).toBe('价格 ')
    const rest = buffer.push('00138000 元')
    expect(rest).toBe(SENSITIVE_OUTPUT_REPLACEMENT)
    expect(buffer.hit?.categories).toEqual(['phone'])
    expect(buffer.content).toBe(`价格 ${SENSITIVE_OUTPUT_REPLACEMENT}`)
    expect(buffer.content).not.toContain('13800138000')
  })

  it('flushes ordinary text on finish and enforces the max character budget', () => {
    const buffer = new SensitiveStreamBuffer(filter, 5)
    const chunks = ['你好', '世界', '！', '多余']
    const emitted = chunks.map((chunk) => buffer.push(chunk)).join('')
    const tail = buffer.finish()
    expect(emitted + tail.text).toBe('你好世界！')
    expect(buffer.rawLength).toBe(5)
    expect(buffer.content).toBe('你好世界！')
    expect(buffer.hit).toBeNull()

    const empty = new SensitiveStreamBuffer(filter, 10)
    expect(empty.push('普通文本')).toBe('普通文本')
    expect(empty.finish()).toEqual({ text: '', hit: null })
    expect(empty.content).toBe('普通文本')
  })
})
