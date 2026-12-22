// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

describe('renderMarkdown', () => {
  it('renders safe GFM markdown structures', () => {
    const html = renderMarkdown(
      '## 标题\n\n- 项目一\n- **项目二**\n\n```ts\nconst a = 1 < 2\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |',
    )
    expect(html).toContain('<h2>标题</h2>')
    expect(html).toContain('<strong>项目二</strong>')
    expect(html).toContain('<pre>')
    expect(html).toContain('<table>')
    expect(html).toContain('const a = 1 &lt; 2')
  })

  it('strips scripts, event handlers, iframes and javascript links', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(2)" alt="xss">\n\n<iframe src="https://evil.test"></iframe>\n\n[危险链接](javascript:alert(3))\n\n<button onclick="alert(4)">按钮</button>',
    )
    expect(html).not.toContain('<script')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('危险链接')
  })

  it('omits remote images and shows a text placeholder instead of loading them', () => {
    const html = renderMarkdown('![远程图](https://example.test/a.png)')
    expect(html).not.toContain('<img')
    expect(html).toContain('[图片已省略：远程图]')
  })

  it('hardens external links with target and rel while removing unsafe protocols', () => {
    const html = renderMarkdown(
      '[文档](https://example.test/doc) [信](mailto:a@example.test) [本地](/settings)',
    )
    const container = document.createElement('div')
    container.innerHTML = html
    const links = Array.from(container.querySelectorAll('a'))
    expect(links).toHaveLength(3)
    const external = links.find((a) => a.textContent === '文档')!
    expect(external.getAttribute('href')).toBe('https://example.test/doc')
    expect(external.getAttribute('target')).toBe('_blank')
    expect(external.getAttribute('rel')).toContain('noopener')
    expect(external.getAttribute('rel')).toContain('noreferrer')
    const relative = links.find((a) => a.textContent === '本地')!
    expect(relative.hasAttribute('href')).toBe(false)
    const mail = links.find((a) => a.textContent === '信')!
    expect(mail.getAttribute('target')).toBe('_blank')
  })
})
