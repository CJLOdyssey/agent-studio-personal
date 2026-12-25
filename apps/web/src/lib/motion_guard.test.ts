// @vitest-environment node
/**
 * Motion guard: transition durations must come from the motion tokens, and every decorative
 * infinite animation must be switched off under `prefers-reduced-motion: reduce`.
 *
 * Expectations come from outside the stylesheets:
 * - docs/design_tokens.json §motion: fast 120ms / base 180ms / slow 260ms, collapsed to
 *   0.01ms under `prefers-reduced-motion: reduce`.
 * - WCAG 2.2.2 Pause, Stop, Hide and 2.3.3 Animation from Interactions: users who ask for
 *   less motion must not keep receiving decorative looping animation.
 * - Looping progress indicators (spinners) are content, not decoration, and stay animated;
 *   they are registered below with that reason instead of being switched off.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname

interface AnimationOwner {
  file: string
  selector: string
  /** true: the loop carries status (loading), so it may keep running under reduce. */
  essential: boolean
  reason: string
}

const INFINITE_ANIMATION_OWNERS: AnimationOwner[] = [
  {
    file: 'components/ui/ui.module.css',
    selector: '.spinner',
    essential: true,
    reason: '旋转是唯一的加载中状态指示，停转会让用户失去进度反馈',
  },
  {
    file: 'features/chat/chat_page.module.css',
    selector: '.spinner',
    essential: true,
    reason: '同上，对话内联加载指示',
  },
  {
    file: 'features/chat/chat_page.module.css',
    selector: '.typingDots span',
    essential: false,
    reason: '装饰性呼吸点，已有 reduce 降级',
  },
  {
    file: 'features/chat/chat_page.module.css',
    selector: '.streamingCursor',
    essential: false,
    reason: '装饰性闪烁光标，已有 reduce 降级',
  },
  {
    file: 'features/agents/agent_trial_panel.module.css',
    selector: '.dots span',
    essential: false,
    reason: '装饰性呼吸点，与对话页同类，须同样降级',
  },
  {
    file: 'features/agents/agent_trial_panel.module.css',
    selector: '.cursor',
    essential: false,
    reason: '装饰性闪烁光标，与对话页同类，须同样降级',
  },
]

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.css')) out.push(full)
  }
  return out
}

const CSS_FILES = walk(SRC_ROOT)

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Extracts the body of every `@media (prefers-reduced-motion: reduce)` block. */
function reducedMotionBlocks(source: string): string[] {
  const css = stripComments(source)
  const blocks: string[] = []
  const marker = '@media (prefers-reduced-motion: reduce)'
  let from = 0
  for (;;) {
    const start = css.indexOf(marker, from)
    if (start === -1) break
    const open = css.indexOf('{', start)
    let depth = 0
    let end = open
    for (let index = open; index < css.length; index += 1) {
      if (css[index] === '{') depth += 1
      else if (css[index] === '}') {
        depth -= 1
        if (depth === 0) {
          end = index
          break
        }
      }
    }
    blocks.push(css.slice(open + 1, end))
    from = end + 1
  }
  return blocks
}

/** Literal time values inside `transition:` shorthand declarations. */
function literalTransitionTimes(source: string): string[] {
  const css = stripComments(source)
  const found: string[] = []
  const declarations = css.match(/transition:[^;{}]+/g) ?? []
  for (const declaration of declarations) {
    const times = declaration.match(/(?<![\w-])\d+(?:\.\d+)?m?s\b/g) ?? []
    found.push(...times)
  }
  return found
}

describe('transition durations come from motion tokens', () => {
  it('has no literal second/ms values in transition declarations', () => {
    const offenders: string[] = []
    for (const file of CSS_FILES) {
      const times = literalTransitionTimes(readFileSync(file, 'utf8'))
      if (times.length > 0) offenders.push(`${file}: ${times.join(', ')}`)
    }
    expect(offenders).toEqual([])
  })
})

describe('decorative infinite animations respect reduced motion', () => {
  for (const owner of INFINITE_ANIMATION_OWNERS) {
    it(`${owner.selector} in ${owner.file} ${owner.essential ? 'stays running as status' : 'stops'}`, () => {
      const source = readFileSync(join(SRC_ROOT, owner.file), 'utf8')
      expect(source, `${owner.selector} is no longer animated`).toContain('animation:')
      if (owner.essential) return
      const blocks = reducedMotionBlocks(source)
      expect(blocks.length, `${owner.file} has no reduced-motion block`).toBeGreaterThan(0)
      const stopsIt = blocks.some(
        (block) => block.includes(owner.selector) && /animation:\s*none/.test(block),
      )
      expect(stopsIt, `${owner.selector} keeps looping under reduce (${owner.reason})`).toBe(true)
    })
  }

  it('keeps exactly the essential loaders registered as exceptions', () => {
    const essential = INFINITE_ANIMATION_OWNERS.filter((owner) => owner.essential)
    expect(essential).toHaveLength(2)
    for (const owner of essential) {
      expect(readFileSync(join(SRC_ROOT, owner.file), 'utf8')).toContain('animation: spin')
    }
  })
})
