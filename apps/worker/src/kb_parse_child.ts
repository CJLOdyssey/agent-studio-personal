import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  KB_PARSER_NAME,
  KB_PARSER_VERSION,
  KbParseError,
  parseDocumentFile,
  renderPdfPageImages,
} from './kb_parser.js'

interface ChildPayload {
  ok: boolean
  text?: string
  metadata?: Record<string, unknown>
  pages?: Array<{ page: number; file: string }>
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
    const visionPages = Array.isArray(parsed.metadata.vision_pages)
      ? (parsed.metadata.vision_pages as number[])
      : []
    if (extension === 'pdf' && visionPages.length > 0) {
      // 页图渲染失败不影响文本解析结果，只是少掉图片理解模型的输入。
      try {
        const buffer = await readFile(inputPath)
        const shots = await renderPdfPageImages(buffer, visionPages)
        if (shots.length > 0) {
          const dir = path.join(path.dirname(outputPath), 'vision')
          await mkdir(dir, { recursive: true })
          const pages: Array<{ page: number; file: string }> = []
          for (const shot of shots) {
            const file = path.join(dir, `page-${shot.page}.png`)
            await writeFile(file, shot.png)
            pages.push({ page: shot.page, file })
          }
          payload.pages = pages
        }
      } catch (err) {
        process.stderr.write(
          `vision render failed: ${err instanceof Error ? err.message : 'unknown'}\n`,
        )
      }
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
