import { writeFile } from 'node:fs/promises'
import { KB_PARSER_NAME, KB_PARSER_VERSION, KbParseError, parseDocumentFile } from './kb_parser.js'

interface ChildPayload {
  ok: boolean
  text?: string
  metadata?: Record<string, unknown>
  code?: string
  message?: string
}

async function run(): Promise<void> {
  const [inputPath, outputPath, extension] = process.argv.slice(2)
  if (!inputPath || !outputPath || !extension) {
    process.exitCode = 2
    return
  }
  let payload: ChildPayload
  try {
    const parsed = await parseDocumentFile(inputPath, extension)
    payload = {
      ok: true,
      text: parsed.text,
      metadata: {
        ...parsed.metadata,
        parser: KB_PARSER_NAME,
        parser_version: KB_PARSER_VERSION,
      },
    }
  } catch (err) {
    if (err instanceof KbParseError) {
      payload = { ok: false, code: err.code, message: err.message }
    } else {
      payload = {
        ok: false,
        code: 'PARSE_CORRUPTED',
        message: '文件已损坏或受密码保护，无法解析',
      }
    }
    process.exitCode = 1
  }
  await writeFile(outputPath, JSON.stringify(payload), { mode: 0o600 })
  // Short-lived isolated parser process: exit explicitly after flushing result,
  // so parser library handles/timers can never keep the sandbox alive.
  process.exit(payload.ok ? 0 : 1)
}

void run().catch(() => {
  process.exit(1)
})
