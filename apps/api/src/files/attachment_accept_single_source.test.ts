import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CHAT_ATTACHMENT_ACCEPT,
  CHAT_ATTACHMENT_EXTENSIONS,
  CHAT_ATTACHMENT_TEXT_EXTENSIONS,
  isProjectFileExtensionAllowed,
} from '@agentstudio/contracts'
import { validateChatAttachment, validateProjectFileUpload } from './files_validation.js'

const REPO_ROOT = process.cwd()
const COMPOSER = join(REPO_ROOT, 'apps/web/src/features/chat/chat_composer.tsx')
const WEB_VALIDATOR = join(REPO_ROOT, 'apps/web/src/features/chat/attachments.ts')
const API_FILE_VALIDATION = join(REPO_ROOT, 'apps/api/src/files/files_validation.ts')
const API_PROJECTS_SERVICE = join(REPO_ROOT, 'apps/api/src/projects/projects_service.ts')

const TEXT_BYTES = Buffer.from('hello', 'utf8')

describe('对话附件白名单单源守卫', () => {
  it('accept 声明由契约固定后缀列表加 text/* 生成', () => {
    const entries = CHAT_ATTACHMENT_ACCEPT.split(',')
    expect(entries).toEqual([...CHAT_ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`), 'text/*'])
    expect(CHAT_ATTACHMENT_EXTENSIONS).toHaveLength(20)
  })

  it('accept 声明的每一类都被后端校验接受', () => {
    for (const entry of CHAT_ATTACHMENT_ACCEPT.split(',')) {
      if (entry === 'text/*') {
        const samples = ['deploy.sh', 'init.sql', 'config.toml', 'app.ini', 'nginx.conf', 'run.bat']
        for (const name of samples) {
          expect(
            validateChatAttachment({ name, mime: 'text/plain', bytes: TEXT_BYTES }),
            `${entry} -> ${name}`,
          ).toBeNull()
        }
        continue
      }
      const ext = entry.slice(1)
      expect(
        validateChatAttachment({ name: `sample.${ext}`, mime: 'text/plain', bytes: TEXT_BYTES }),
        entry,
      ).toBeNull()
    }
    expect(CHAT_ATTACHMENT_TEXT_EXTENSIONS).toEqual(
      expect.arrayContaining(['sh', 'sql', 'toml', 'ini', 'conf', 'bat']),
    )
  })

  it('前端 accept 与选择前校验都引用契约包，不各自维护字面量', () => {
    const composer = readFileSync(COMPOSER, 'utf8')
    expect(composer).toContain('CHAT_ATTACHMENT_ACCEPT')
    expect(composer).toContain('accept={CHAT_ATTACHMENT_ACCEPT}')
    expect(composer).not.toContain('text/*')

    const validator = readFileSync(WEB_VALIDATOR, 'utf8')
    expect(validator).toContain('isChatAttachmentNameAllowed')
    expect(validator).toContain("from '@agentstudio/contracts'")
    expect(validator).not.toContain('ALLOWED_EXTENSIONS')
  })

  it('项目资料白名单归一到契约包，不在后端另起第二份常量', () => {
    for (const ext of CHAT_ATTACHMENT_EXTENSIONS) {
      expect(isProjectFileExtensionAllowed(ext), ext).toBe(true)
      expect(isProjectFileExtensionAllowed(ext.toUpperCase()), ext).toBe(true)
      expect(
        validateProjectFileUpload({
          name: `sample.${ext}`,
          mime: 'text/plain',
          bytes: TEXT_BYTES,
        }),
        ext,
      ).toBeNull()
    }
    expect(isProjectFileExtensionAllowed('sh')).toBe(false)
    expect(isProjectFileExtensionAllowed('sql')).toBe(false)
    expect(isProjectFileExtensionAllowed('docx')).toBe(false)
    expect(
      validateProjectFileUpload({ name: 'deploy.sh', mime: 'text/plain', bytes: TEXT_BYTES })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    const fileValidation = readFileSync(API_FILE_VALIDATION, 'utf8')
    expect(fileValidation).toContain('isProjectFileExtensionAllowed')
    expect(fileValidation).not.toContain('PROJECT_FILE_EXTENSIONS')
    expect(fileValidation).not.toContain('CHAT_ATTACHMENT_EXTENSIONS')

    const projectsService = readFileSync(API_PROJECTS_SERVICE, 'utf8')
    expect(projectsService).toContain('isProjectFileExtensionAllowed')
    expect(projectsService).not.toContain('PROJECT_FILE_EXTENSIONS')
  })
})
