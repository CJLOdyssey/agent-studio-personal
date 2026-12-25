// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyTheme,
  getStoredThemePreference,
  initTheme,
  normalizeThemePreference,
  resolveTheme,
} from './theme'

const STORAGE_KEY = 'agentstudio.theme'

function mockMatchMedia(matches: boolean) {
  let listener: (() => void) | null = null
  const removeEventListener = vi.fn()
  const media = {
    matches,
    addEventListener: vi.fn((_event: string, cb: () => void) => {
      listener = cb
    }),
    removeEventListener,
  }
  const matchMedia = vi.fn(() => media) as unknown as typeof window.matchMedia
  vi.stubGlobal('matchMedia', matchMedia)
  return {
    media,
    matchMedia,
    removeEventListener,
    emitChange: () => listener?.(),
  }
}

beforeEach(() => {
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.themePreference
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('theme preference normalization', () => {
  it('accepts known preferences and falls back to system for anything else', () => {
    expect(normalizeThemePreference('light')).toBe('light')
    expect(normalizeThemePreference('dark')).toBe('dark')
    expect(normalizeThemePreference('system')).toBe('system')
    expect(normalizeThemePreference(null)).toBe('system')
    expect(normalizeThemePreference('sepia')).toBe('system')
  })

  it('resolves explicit preferences independently and system via the media flag', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
})

describe('theme application and storage', () => {
  it('applies the resolved theme and persists the normalized preference by default', () => {
    mockMatchMedia(true)
    expect(applyTheme('system')).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.themePreference).toBe('system')
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('system')
  })

  it('does not overwrite stored preference when persistence is disabled and tolerates storage failures', () => {
    mockMatchMedia(false)
    window.localStorage.setItem(STORAGE_KEY, 'dark')
    applyTheme('light', { persist: false })
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('light')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    expect(() => applyTheme('dark')).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('reads valid stored preferences and falls back on invalid storage values', () => {
    expect(getStoredThemePreference()).toBe('system')
    window.localStorage.setItem(STORAGE_KEY, 'dark')
    expect(getStoredThemePreference()).toBe('dark')
    window.localStorage.setItem(STORAGE_KEY, 'bogus')
    expect(getStoredThemePreference()).toBe('system')
  })

  it('initializes theme, reacts to system changes only in system mode, and cleans up listener', () => {
    const media = mockMatchMedia(false)
    const cleanup = initTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.themePreference).toBe('system')

    media.media.matches = true
    media.emitChange()
    expect(document.documentElement.dataset.theme).toBe('dark')

    window.localStorage.setItem(STORAGE_KEY, 'light')
    media.media.matches = true
    media.emitChange()
    expect(document.documentElement.dataset.theme).toBe('dark')

    cleanup()
    expect(media.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function))
  })
})
